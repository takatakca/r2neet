import { commercialRoutes } from './commercial.js';
import { FacebookRequestService, facebookWebhookRoutes } from './facebook.js';
import { facebookConfigFromEnv, liveFacebookGraph, type FacebookConfig, type FacebookGraph } from '../integrations/facebook.js';
import { publicProfiles } from './public-experience.js';
import { emailFirstRoutes } from './email-first.js';
import { SupabaseEmailAuthProvider, type EmailAuthProvider } from '../identity/email-auth.js';
import { takatakOAuthRoutes } from './takatak-oauth.js';
import { takatakSignInRoutes } from './takatak-signin.js';
import { SupabaseTakatakOAuthProvider, type TakatakOAuthProvider } from '../identity/takatak-oauth.js';
import express, {
  type Request,
  type Response,
  type NextFunction,
} from 'express';
import cookieParser from 'cookie-parser';
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';

import { createQuote, effectiveStaffCount } from '../engine/quote.js';
import { GUEST } from '../engine/discounts.js';
import { SERVICES, ADD_ONS, PRODUCT_OPTIONS } from '../data/catalogue.js';
import { CleaningFrequency, ProductSupplyType } from '../domain/types.js';
import { FREQUENCY_RULES } from '../data/config.js';
import {
  findAvailableSlots,
  localToUtc,
  localWeekday,
  verifySlotStillOpen,
} from '../scheduling/availability.js';
import { PROMOTIONS } from '../data/promotions.js';
import { BookingService, BookingError } from '../booking/booking.js';
import {
  PrismaSchedulingRepo,
  PrismaQuoteRepo,
  PrismaCustomerRepo,
  acquireCapacityLocks,
  loadBusy,
  loadStaff,
} from '../db/prisma-repositories.js';
import {
  IdentityService,
  IdentityError,
  RateLimiter,
  type VerificationProvider,
} from '../identity/identity.js';
import {
  SupabaseGoogleAuthProvider,
  type GoogleAuthProvider,
} from '../identity/google-auth.js';
import {
  PrismaSessionStore,
  PrismaRegistrationSessionStore,
  PrismaIdempotencyStore,
  IdempotencyConflict,
} from '../db/durable-stores.js';
import {
  PaymentService,
  PaymentError,
  amountDueNowCents,
} from '../payments/payment-service.js';
import { QuoteRevalidator, REPRICE_COPY } from '../payments/reprice.js';
import { PromotionClaimService, NEW_CUSTOMER_FAMILY } from '../promotions/claims.js';
import {
  securityHeaders,
  requireHttps,
  rateLimit,
  requestLogger,
  RateLimiter as EdgeRateLimiter,
  livenessHandler,
  readinessHandler,
  type LogSink,
} from './hardening.js';
import { clearAuthCookie } from './cookies.js';
import { ReviewService } from '../reviews/review-service.js';
import { RecurrenceService, SkipOccurrenceError } from '../booking/recurrence-service.js';
import {
  CallbackService,
  type VoiceProvider,
} from '../callbacks/callback-service.js';
import { createOpsApi } from './ops.js';
import { AuthError } from '../auth/staff-auth.js';
import { RosterError } from '../staff/roster-service.js';
import { normalizePhone, maskPhone } from '../identity/identity.js';
import {
  SessionTokenManager,
  PlacesError,
  type PlacesProvider,
} from '../integrations/places.js';
import {
  StripeError,
  type StripeProvider,
} from '../payments/stripe-provider.js';
import { enqueueCustomerProfile } from '../integrations/takatak-sync.js';
import {
  NotificationService,
  HttpEmailProvider,
  TwilioSmsProvider,
  notifyOwnerNewBooking,
  notifyCustomerBookingConfirmed,
} from '../notifications/notification-service.js';

/**
 * R2NETTE HTTP API (v1).
 *
 * Two rules govern every route here:
 *
 *   1. Customer identity comes from the session cookie, never from the
 *      request body. A `customerId` in a payload is ignored.
 *   2. Money comes from the server. A `total` in a payload is ignored.
 *
 * Both are enforced by tests, not just by convention.
 */

export const SESSION_COOKIE = 'r2n_session';
export const REGISTRATION_COOKIE = 'r2n_registration';
export const GOOGLE_LINK_COOKIE = 'r2n_google_link';
const GOOGLE_STATE_COOKIE = 'r2n_google_state';
const GOOGLE_VERIFIER_COOKIE = 'r2n_google_verifier';
const TERMS_VERSION = '2026-09-16';
const PRIVACY_VERSION = '2026-09-16';
const SESSION_TTL_MS = 60 * 60 * 1000;
const GOOGLE_OAUTH_TTL_MS = 60 * 60 * 1000;
const GOOGLE_STATE_TTL_MS = 10 * 60 * 1000;

/** Service with the crew this booking actually consumes (base 1, +extra = 2). */
function withEffectiveCrew<T extends { categoryId: string; requiredStaffCount: number; appointmentDurationMinutes: number | null; labourMinutes: number | null }>(
  service: T,
  extraCleaner: boolean,
): T {
  const staff = effectiveStaffCount(service, extraCleaner);
  return {
    ...service,
    requiredStaffCount: staff,
    labourMinutes: (service.appointmentDurationMinutes ?? 0) * staff,
  };
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

interface SessionRecord {
  customerId: string;
  verifiedAt: Date;
  expiresAt: Date;
}

/**
 * Opaque server-side sessions. The cookie carries a random id and nothing
 * else — no customer data ever rides in the browser.
 *
 * Backed by a Map here; the interface is what matters, and a `Session` table
 * or Redis slots in without touching route code. Documented as a
 * multi-instance requirement in docs/reservation-system/api.md.
 */
export class SessionStore {
  private readonly sessions = new Map<string, SessionRecord>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  create(customerId: string): { id: string; expiresAt: Date } {
    const id = randomUUID();
    const at = this.now();
    const expiresAt = new Date(at.getTime() + SESSION_TTL_MS);
    this.sessions.set(id, { customerId, verifiedAt: at, expiresAt });
    return { id, expiresAt };
  }

  get(id: string | undefined): SessionRecord | null {
    if (!id) return null;
    const s = this.sessions.get(id);
    if (!s) return null;
    if (s.expiresAt <= this.now()) {
      this.sessions.delete(id);
      return null;
    }
    return s;
  }

  destroy(id: string | undefined): void {
    if (id) this.sessions.delete(id);
  }
}

/* ------------------------------------------------------------------ */
/* idempotency                                                         */
/* ------------------------------------------------------------------ */

function fingerprint(body: unknown): string {
  return createHash('sha256')
    .update(JSON.stringify(body ?? {}))
    .digest('hex');
}

/**
 * Durable idempotency, scoped to (customer, route, key).
 *
 * Same key + same payload returns the stored result. Same key + a materially
 * different payload is a 409 rather than a silent second command — a retry
 * that changed its mind is a bug, not a retry.
 */
export class IdempotencyStore {
  private readonly entries = new Map<
    string,
    { fingerprint: string; status: number; body: unknown }
  >();

  private key(customerId: string, route: string, key: string): string {
    return `${customerId}:${route}:${key}`;
  }

  lookup(
    customerId: string,
    route: string,
    key: string,
    body: unknown,
  ): { status: number; body: unknown } | null {
    const entry = this.entries.get(this.key(customerId, route, key));
    if (!entry) return null;
    if (entry.fingerprint !== fingerprint(body)) {
      throw new ApiError(
        409,
        'IDEMPOTENCY_CONFLICT',
        'This Idempotency-Key was already used with a different request.',
      );
    }
    return { status: entry.status, body: entry.body };
  }

  save(
    customerId: string,
    route: string,
    key: string,
    body: unknown,
    status: number,
    result: unknown,
  ): void {
    this.entries.set(this.key(customerId, route, key), {
      fingerprint: fingerprint(body),
      status,
      body: result,
    });
  }
}

/* ------------------------------------------------------------------ */
/* validation                                                          */
/* ------------------------------------------------------------------ */

const authIntentSchema = z.enum(['login', 'signup', 'google']);

const callbackRequestSchema = z.object({
  phoneE164: z.string().trim().min(1).max(40),
  reason: z.string().trim().max(300).optional(),
  delay: z.enum(['NOW', 'IN_FIVE_MINUTES']).default('NOW'),
});

const phoneSchema = z.object({
  phone: z.string().min(1),
  intent: authIntentSchema,
});

const verifySchema = z.object({
  phone: z.string().min(1),
  code: z.string().min(4).max(10),
  intent: authIntentSchema,
});

const completeRegistrationSchema = z.object({
  firstName: z.string().trim().min(1).max(80),
  lastName: z.string().trim().min(1).max(80),

  email: z
    .string()
    .trim()
    .email()
    .max(254)
    .transform((value) => value.toLowerCase()),

  locale: z.enum(['en', 'fr']),

  termsAccepted: z.literal(true),
  privacyAccepted: z.literal(true),

  marketingConsent: z.boolean().default(false),

  address: z
    .object({
      placeId: z.string().min(1),
      sessionId: z.string().optional(),
      unit: z.string().trim().max(30).optional(),
      label: z.string().trim().max(50).optional(),
    })
    .optional(),
});

const quoteSchema = z
  .object({
    serviceOptionId: z.string(),
    frequency: z.string(),
    productSupplyOption: z.string().optional(),
    addOns: z
      .array(z.object({ id: z.string(), quantity: z.number().int().min(0) }))
      .optional(),
    /** Server resolves distance from this. A distanceKm in the body is ignored. */
    addressId: z.string().optional(),
    /** Guest address selection: server resolves distance from this place. */
    placeId: z.string().min(1).max(512).optional(),
    /** Discount code presented by the customer (e.g. email-signup BIENVENUE12). */
    promotionCode: z.string().trim().max(64).optional(),
    /** Optional second employee: Basic +$35/h, Deep +$45/h, max 2 total. */
    extraCleaner: z.boolean().optional(),
    distanceKm: z.number().min(0).max(500).optional(),
    // Deliberately permissive: clients may send these, and we ignore them.
    // Rejecting outright would break naive clients for no security benefit,
    // since the server never reads them.
  })
  .passthrough();

const holdSchema = z
  .object({
    quoteId: z.string(),
    startAt: z.string().refine((v) => !Number.isNaN(Date.parse(v)), 'Choose a valid time.'),
  })
  .passthrough();

const bookingSchema = z
  .object({
    holdId: z.string(),
    quoteId: z.string(),
    addressId: z.string(),
    paymentChoice: z.enum(['card', 'interac']).optional(),
    serviceDetails: z
      .object({
        propertyType: z.string().trim().min(1).max(80),
        propertySize: z.string().trim().max(40).nullable().optional(),
        isShortTermRental: z.boolean(),
        bedrooms: z.number().int().min(0).max(20),
        bathrooms: z.number().int().min(0).max(20),
        serviceNotes: z.string().trim().max(1000).optional(),
      })
      .optional(),
  })
  .passthrough();

/* ------------------------------------------------------------------ */
/* app                                                                 */
/* ------------------------------------------------------------------ */

export interface ApiDeps {
  prisma: PrismaClient;
  verification: VerificationProvider;
  stripe?: StripeProvider;
  stripeWebhookSecret?: string;
  places?: PlacesProvider;
  /** Production hardening. Off by default so tests stay fast and quiet. */
  hardening?: {
    enabled?: boolean;
    hsts?: boolean;
    requireHttps?: boolean;
    rateLimit?: boolean;
    log?: LogSink | null;
    isShuttingDown?: () => boolean;
  };
  /** R2NETTE dispatch origin. Never sent to the browser. */
  origin?: { latitude: number; longitude: number };
  /** Canonical HTTPS origin used for OAuth callbacks. */
  publicUrl?: string;
  googleAuth?: GoogleAuthProvider;
  emailAuth?: EmailAuthProvider;
  /** "Continuer avec TAKATAK" (OAuth 2.1 + PKCE against the TAKATAK identity). */
  takatakOAuth?: TakatakOAuthProvider;
  /** Explicit migration/test compatibility only. Production defaults to email-first registration. */
  legacyPhoneRegistration?: boolean;
  /**
   * Phone-number sign-in (SMS code at /phone-login, and the Google link that
   * asked for a phone). Owner order 2026-11-12: email code and Google only,
   * so server.ts turns it off unless R2NETTE_PHONE_LOGIN=true. Left on here
   * so the older integration tests keep exercising those routes.
   */
  phoneLogin?: boolean;
  now?: () => Date;
  /** Twilio Voice for the callback dialler. Unset = queue for a manual call. */
  voice?: VoiceProvider | null;
  /**
   * Facebook Page service requests. Omitted = read from the environment
   * (FACEBOOK_*); null config = the webhook answers 503 NOT_CONFIGURED.
   */
  facebook?: { config: FacebookConfig | null; graph: FacebookGraph | null; service?: FacebookRequestService };
  /** Owner booking alerts. Omitted = providers from the environment. */
  notifications?: NotificationService;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      requestId: string;
      customerId?: string;
      sessionId?: string;
    }
  }
}

export function createApi(deps: ApiDeps) {
  const { prisma, verification } = deps;
  const now = deps.now ?? (() => new Date());
  const googleAuth = deps.googleAuth ?? new SupabaseGoogleAuthProvider();
  const publicUrl = deps.publicUrl ?? process.env.PUBLIC_URL;
  // Both stores are Postgres-backed: sessions and payment idempotency must
  // survive a restart and be shared across instances.
  const sessions = new PrismaSessionStore(prisma, now);
  const registrationSessions = new PrismaRegistrationSessionStore(prisma, now);
  const idempotency = new PrismaIdempotencyStore(prisma, now);

  const customers = new PrismaCustomerRepo(prisma);
  const identity = new IdentityService(
    verification,
    customers,
    new RateLimiter(),
    now,
  );
  const scheduling = new PrismaSchedulingRepo(prisma);
  const quotes = new PrismaQuoteRepo(prisma);
  const bookings = new BookingService(scheduling, quotes, now, () =>
    randomUUID(),
  );

  const notifications =
    deps.notifications ??
    new NotificationService(prisma, {
      EMAIL: new HttpEmailProvider(),
      SMS: new TwilioSmsProvider(),
    });

  const paymentService = deps.stripe
    ? new PaymentService(prisma, deps.stripe, now)
    : null;
  const webhookSecret =
    deps.stripeWebhookSecret ?? process.env.STRIPE_WEBHOOK_SECRET;

  const app = express();
  const hard = deps.hardening ?? {};

  // Behind a proxy, x-forwarded-* is how we learn the real scheme and client.
  if (process.env.TRUST_PROXY === 'true') app.set('trust proxy', 1);
  app.disable('x-powered-by');

  if (hard.enabled) {
    if (hard.log !== null) app.use(requestLogger(hard.log ?? undefined));
    app.use(securityHeaders({ hsts: hard.hsts }));
  }

  // Liveness must never touch the database: restarting the app because
  // Postgres blipped turns a blip into an outage.
  //
  // Probes are registered BEFORE the HTTPS redirect and the rate limiter.
  // Docker and the deploy script call them over plain http inside the
  // container; a 308 to https://127.0.0.1:3000 can never succeed, so the
  // container would never become healthy and every deploy would roll back.
  // They return a status word only, so plain http exposes nothing.
  app.get('/healthz', livenessHandler());
  app.get(
    '/readyz',
    readinessHandler(
      { ping: async () => void (await prisma.$queryRaw`SELECT 1`) },
      hard.isShuttingDown ?? (() => false),
    ),
  );

  if (hard.enabled) {
    app.use(requireHttps(hard.requireHttps ?? false, publicUrl));
    if (hard.rateLimit !== false) app.use(rateLimit(new EdgeRateLimiter()));
  }

  // The webhook needs the RAW body: signature verification is over exact
  // bytes, and JSON round-tripping would change them.
  app.use('/api/v1/stripe/webhook', express.raw({ type: '*/*' }));
  // Facebook Page webhook: signed over the raw body too, so before express.json().
  const facebookConfig = deps.facebook ? deps.facebook.config : facebookConfigFromEnv();
  const facebookGraph = deps.facebook ? deps.facebook.graph : liveFacebookGraph(facebookConfig);
  const facebookRequests =
    deps.facebook?.service ??
    new FacebookRequestService(prisma, facebookGraph, publicUrl ?? 'https://r2nette.ca', now);
  app.use(facebookWebhookRoutes(facebookConfig, facebookRequests));
  app.use(express.json());
  app.use(cookieParser());

  app.use((req, _res, next) => {
    req.requestId = randomUUID();
    const token = req.cookies?.[SESSION_COOKIE] as string | undefined;
    sessions
      .get(token)
      .then((session) => {
        if (session) {
          req.customerId = session.customerId;
          req.sessionId = token;
        }
        next();
      })
      .catch(next);
  });

  /** Identity is server-derived. Any customerId in the body is ignored. */
  function requireCustomer(req: Request): string {
    if (!req.customerId) {
      throw new ApiError(
        401,
        'UNAUTHORIZED',
        'Sign in to continue.',
      );
    }
    return req.customerId;
  }

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) => {
      fn(req, res).catch(next);
    };

  app.use('/api/v1', emailFirstRoutes(prisma, deps.emailAuth ?? new SupabaseEmailAuthProvider(), verification, now));
  const takatakOAuth = deps.takatakOAuth ?? new SupabaseTakatakOAuthProvider();
  app.use('/api/v1', takatakOAuthRoutes(prisma, takatakOAuth, { publicUrl, now }));
  app.use('/api/v1', takatakSignInRoutes(prisma, takatakOAuth, { publicUrl, now }));

  app.use(commercialRoutes(prisma, now));
  app.post('/api/v1/privacy/consent', wrap(async (req, res) => {
    if (req.get('sec-fetch-site') === 'cross-site' || !req.is('application/json')) throw new ApiError(403, 'REQUEST_REJECTED', 'Use the form on this website.');
    const input = z.object({ version: z.literal('2026-10-29'), analytics: z.boolean(), marketing: z.boolean() }).strict().parse(req.body);
    const candidate = req.cookies?.r2n_privacy_visitor;
    const token = typeof candidate === 'string' && /^[A-Za-z0-9_-]{43}$/.test(candidate) ? candidate : randomBytes(32).toString('base64url');
    await prisma.privacyConsent.create({ data: { ...input, visitorHash: createHash('sha256').update(token).digest('hex'), recordedAt: now() } });
    res.cookie('r2n_privacy_visitor', token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', path: '/', maxAge: 180 * 86400000 });
    res.setHeader('Cache-Control', 'no-store'); res.json({ recorded: true });
  }));
  app.get('/api/v1/public/experience' , (_req, res) => {
    res.json({ profiles: publicProfiles(process.env.R2NETTE_PUBLIC_PROFILES_JSON),
      metaPixelId: /^\d{10,20}$/.test(process.env.R2NETTE_META_PIXEL_ID ?? '') ? process.env.R2NETTE_META_PIXEL_ID : null });
  });

  /* ---------------- auth ---------------- */

  function oauthOrigin(): string {
    if (!publicUrl) {
      throw new ApiError(
        503,
        'GOOGLE_AUTH_NOT_CONFIGURED',
        'Google sign-in is not configured.',
      );
    }
    try {
      const url = new URL(publicUrl);
      if (
        !url.hostname ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        (url.protocol !== 'https:' &&
          !(url.protocol === 'http:' &&
            ['localhost', '127.0.0.1'].includes(url.hostname)))
      ) {
        throw new Error('invalid');
      }
      return url.origin;
    } catch {
      throw new ApiError(
        503,
        'GOOGLE_AUTH_NOT_CONFIGURED',
        'Google sign-in is not configured.',
      );
    }
  }

  const tokenHash = (token: string) =>
    createHash('sha256').update(token).digest('hex');

  const safeReturnTo = (requested: unknown, origin: string): string => {
    if (typeof requested !== 'string' || requested.length > 2048) {
      return '/account';
    }
    try {
      const url = new URL(requested, origin);
      if (url.origin === origin) {
        const path = url.pathname + url.search + url.hash;
        // 'https://this.site//evil.example' is not ours: the path '//evil.example' leaves for another site.
        if (!/^\/[\/\\]/.test(path)) return path;
      }
    } catch {
      // Invalid paths return to the account page.
    }
    return '/account';
  };

  async function pendingGoogleLink(linkToken: string | undefined) {
    if (!linkToken) {
      throw new ApiError(
        401,
        'GOOGLE_LINK_REQUIRED',
        'Restart Google sign-in before verifying your phone.',
      );
    }
    const transaction = await prisma.googleAuthTransaction.findUnique({
      where: { linkTokenHash: tokenHash(linkToken) },
    });
    if (
      !transaction ||
      transaction.completedAt ||
      transaction.expiresAt <= now() ||
      !transaction.googleAuthSubject
    ) {
      throw new ApiError(
        401,
        'GOOGLE_LINK_EXPIRED',
        'Your Google sign-in expired. Please start again.',
      );
    }
    return transaction;
  }

  async function markGooglePhoneVerified(
    linkToken: string,
    phoneE164: string,
  ): Promise<void> {
    const result = await prisma.googleAuthTransaction.updateMany({
      where: {
        linkTokenHash: tokenHash(linkToken),
        googleAuthSubject: { not: null },
        completedAt: null,
        expiresAt: { gt: now() },
        OR: [{ verifiedPhone: null }, { verifiedPhone: phoneE164 }],
      },
      data: { verifiedPhone: phoneE164 },
    });
    if (result.count !== 1) {
      throw new ApiError(
        401,
        'GOOGLE_LINK_EXPIRED',
        'Your Google sign-in expired. Please start again.',
      );
    }
  }

  async function completeGoogleLink(
    transaction: Prisma.TransactionClient,
    linkToken: string,
    phoneE164: string,
    customerId: string,
  ): Promise<void> {
    const at = now();
    const pending = await transaction.googleAuthTransaction.findUnique({
      where: { linkTokenHash: tokenHash(linkToken) },
    });
    if (
      !pending ||
      !pending.googleAuthSubject ||
      pending.verifiedPhone !== phoneE164 ||
      pending.completedAt ||
      pending.expiresAt <= at
    ) {
      throw new ApiError(
        401,
        'GOOGLE_PHONE_NOT_VERIFIED',
        'Verify the same mobile number before linking Google.',
      );
    }

    const customer = await transaction.customer.findUnique({
      where: { id: customerId },
      select: { googleAuthSubject: true },
    });
    if (!customer) {
      throw new ApiError(404, 'ACCOUNT_NOT_FOUND', 'Account not found.');
    }
    if (
      customer.googleAuthSubject &&
      customer.googleAuthSubject !== pending.googleAuthSubject
    ) {
      throw new ApiError(
        409,
        'GOOGLE_ACCOUNT_ALREADY_LINKED',
        'A different Google account is already linked to this customer.',
      );
    }

    const claimed = await transaction.googleAuthTransaction.updateMany({
      where: {
        id: pending.id,
        completedAt: null,
        expiresAt: { gt: at },
        verifiedPhone: phoneE164,
      },
      data: { completedAt: at },
    });
    if (claimed.count !== 1) {
      throw new ApiError(
        409,
        'GOOGLE_LINK_ALREADY_USED',
        'This Google sign-in has already been used.',
      );
    }

    try {
      await transaction.customer.update({
        where: { id: customerId },
        data: { googleAuthSubject: pending.googleAuthSubject },
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ApiError(
          409,
          'GOOGLE_ACCOUNT_ALREADY_LINKED',
          'This Google account is already linked to another R2NETTE customer.',
        );
      }
      throw error;
    }
  }

  app.use(['/api/v1/auth/phone', '/api/v1/auth/registration', '/api/v1/auth/google'], (_req, _res, next) => {
    if (deps.phoneLogin === false) {
      next(new ApiError(410, 'PHONE_LOGIN_DISABLED', 'Phone sign-in is turned off. Sign in with your email or Google.'));
      return;
    }
    next();
  });

  app.get(
    '/api/v1/auth/google/start',
    wrap(async (req, res) => {
      if (!googleAuth.configured) {
        throw new ApiError(
          503,
          'GOOGLE_AUTH_NOT_CONFIGURED',
          'Google sign-in is not configured.',
        );
      }
      const origin = oauthOrigin();
      const state = randomBytes(32).toString('base64url');
      const verifier = randomBytes(32).toString('base64url');
      const challenge = createHash('sha256')
        .update(verifier)
        .digest('base64url');
      const expiresAt = new Date(now().getTime() + GOOGLE_OAUTH_TTL_MS);

      const authorizeUrl = googleAuth.authorizationUrl(origin, challenge);
      await prisma.googleAuthTransaction.create({
        data: {
          stateHash: tokenHash(state),
          returnTo: safeReturnTo(req.query.returnTo, origin),
          expiresAt,
        },
      });

      const secure = process.env.NODE_ENV === 'production';
      clearAuthCookie(res, GOOGLE_LINK_COOKIE);
      res.cookie(GOOGLE_STATE_COOKIE, state, {
        httpOnly: true,
        secure,
        sameSite: 'lax',
        path: '/api/v1/auth/google',
        maxAge: GOOGLE_STATE_TTL_MS,
      });
      res.cookie(GOOGLE_VERIFIER_COOKIE, verifier, {
        httpOnly: true,
        secure,
        sameSite: 'lax',
        path: '/api/v1/auth/google',
        maxAge: GOOGLE_STATE_TTL_MS,
      });
      res.redirect(authorizeUrl);
    }),
  );

  app.get(
    '/api/v1/auth/google/callback',
    wrap(async (req, res) => {
      const clearOAuthCookies = () => {
        clearAuthCookie(res, GOOGLE_STATE_COOKIE, '/api/v1/auth/google');
        clearAuthCookie(res, GOOGLE_VERIFIER_COOKIE, '/api/v1/auth/google');
      };
      const code = typeof req.query.code === 'string' ? req.query.code : undefined;
      const stateCookie = req.cookies?.[GOOGLE_STATE_COOKIE] as
        | string
        | undefined;
      const verifier = req.cookies?.[GOOGLE_VERIFIER_COOKIE] as
        | string
        | undefined;

      if (req.query.error || !stateCookie || !code || !verifier) {
        clearOAuthCookies();
        clearAuthCookie(res, GOOGLE_LINK_COOKIE);
        res.redirect('/login?google=error');
        return;
      }

      try {
        const transaction = await prisma.googleAuthTransaction.findUnique({
          where: { stateHash: tokenHash(stateCookie) },
        });
        const stateStillFresh =
          transaction &&
          now().getTime() - transaction.createdAt.getTime() <= GOOGLE_STATE_TTL_MS &&
          transaction.expiresAt > now() &&
          !transaction.completedAt &&
          !transaction.googleAuthSubject;
        if (!stateStillFresh) {
          clearOAuthCookies();
          res.redirect('/login?google=error');
          return;
        }

        const identity = await googleAuth.exchangeCode(code, verifier);
        const origin = oauthOrigin();
        const existingCustomer = await prisma.customer.findUnique({
          where: { googleAuthSubject: identity.subject },
          select: { id: true },
        });
        if (existingCustomer) {
          const at = now();
          const claimed = await prisma.googleAuthTransaction.updateMany({
            where: {
              id: transaction.id,
              googleAuthSubject: null,
              linkTokenHash: null,
              completedAt: null,
              expiresAt: { gt: at },
            },
            data: {
              googleAuthSubject: identity.subject,
              completedAt: at,
            },
          });
          if (claimed.count !== 1) {
            clearOAuthCookies();
            res.redirect('/login?google=error');
            return;
          }

          const session = await sessions.create(existingCustomer.id, {
            userAgent: req.header('user-agent') ?? undefined,
            ip: req.ip ?? undefined,
          });
          clearOAuthCookies();
          clearAuthCookie(res, GOOGLE_LINK_COOKIE);
          res.cookie(SESSION_COOKIE, session.token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            expires: session.expiresAt,
          });
          res.redirect(new URL(transaction.returnTo, origin).toString());
          return;
        }

        const linkToken = randomBytes(32).toString('base64url');
        const claimed = await prisma.googleAuthTransaction.updateMany({
          where: {
            id: transaction.id,
            googleAuthSubject: null,
            linkTokenHash: null,
            completedAt: null,
            expiresAt: { gt: now() },
          },
          data: {
            googleAuthSubject: identity.subject,
            linkTokenHash: tokenHash(linkToken),
          },
        });
        if (claimed.count !== 1) {
          clearOAuthCookies();
          res.redirect('/login?google=error');
          return;
        }

        clearOAuthCookies();
        res.cookie(GOOGLE_LINK_COOKIE, linkToken, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          expires: transaction.expiresAt,
        });

        const loginUrl = new URL('/login', origin);
        loginUrl.searchParams.set('google', 'phone');
        loginUrl.searchParams.set('returnTo', transaction.returnTo);
        res.redirect(loginUrl.toString());
      } catch {
        clearOAuthCookies();
        clearAuthCookie(res, GOOGLE_LINK_COOKIE);
        res.redirect('/login?google=error');
      }
    }),
  );

  app.post(
    '/api/v1/auth/phone/send',
    wrap(async (req, res) => {
      const { phone, intent } = phoneSchema.parse(req.body);
      if (intent === 'google') {
        await pendingGoogleLink(
          req.cookies?.[GOOGLE_LINK_COOKIE] as string | undefined,
        );
      }
      const phoneE164 = normalizePhone(phone);
      if (!deps.legacyPhoneRegistration) {
        const known = await prisma.customerPhone.findUnique({ where: { phoneE164 }, include: { customer: true } });
        if (!known?.verifiedAt) {
          // Neutral response: unknown/new numbers never trigger a paid SMS.
          res.json({ sent: true, message: 'Enter the code we sent you.', maskedPhone: maskPhone(phoneE164), intent });
          return;
        }
      }

      // Legacy compatibility: keep the public response neutral. Answering "no account" or
      // "already registered" before the caller proves they own the phone
      // would let anyone enumerate customers by number. Those outcomes
      // (ACCOUNT_NOT_FOUND / ACCOUNT_ALREADY_EXISTS) come from /verify, after
      // the code is checked.
      const ip = req.ip ?? 'unknown';

      const out = await identity.startVerification(phoneE164, ip);

      res.json({
        sent: true,
        message: out.message,
        maskedPhone: out.masked,
        intent,
      });
    }),
  );

  app.post(
    '/api/v1/auth/phone/verify',
    wrap(async (req, res) => {
      const { phone, code, intent } = verifySchema.parse(req.body);
      if (!deps.legacyPhoneRegistration) {
        const known = await prisma.customerPhone.findUnique({ where: { phoneE164: normalizePhone(phone) } });
        if (!known?.verifiedAt) throw new ApiError(401, 'OTP_INVALID', 'The code is invalid or expired.');
      }
      const googleLinkToken = req.cookies?.[GOOGLE_LINK_COOKIE] as
        | string
        | undefined;

      if (intent === 'google') {
        await pendingGoogleLink(googleLinkToken);
      } else if (googleLinkToken) {
        clearAuthCookie(res, GOOGLE_LINK_COOKIE);
      }

      const verified = await identity.verifyPhone(phone, code);

      const existingPhone = await prisma.customerPhone.findUnique({
        where: {
          phoneE164: verified.phoneE164,
        },
        include: {
          customer: true,
        },
      });

      const hasCompleteAccount = Boolean(
        existingPhone?.verifiedAt &&
        (existingPhone.customer.registrationCompletedAt ||
          (existingPhone.customer.firstName?.trim() && existingPhone.customer.lastName?.trim())),
      );

      /** Carry the proven phone to the profile form in a single-use cookie. */
      const issueRegistration = async () => {
        const registration = await registrationSessions.create(verified.phoneE164, {
          userAgent: req.header('user-agent') ?? undefined,
          ip: req.ip ?? undefined,
        });
        res.cookie(REGISTRATION_COOKIE, registration.token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          expires: registration.expiresAt,
        });
        return registration;
      };

      if (intent === 'google' && googleLinkToken) {
        if (existingPhone && hasCompleteAccount) {
          // The OTP has just proved this phone. Persist that proof before
          // completeGoogleLink requires a matching verifiedPhone on the
          // pending OAuth transaction. Never link on Google identity alone.
          await markGooglePhoneVerified(googleLinkToken, verified.phoneE164);
          await prisma.$transaction((transaction) =>
            completeGoogleLink(
              transaction,
              googleLinkToken,
              verified.phoneE164,
              existingPhone.customerId,
            ),
          );
          const created = await sessions.create(existingPhone.customerId, {
            userAgent: req.header('user-agent') ?? undefined,
            ip: req.ip ?? undefined,
          });
          res.cookie(SESSION_COOKIE, created.token, {
            httpOnly: true,
            secure: process.env.NODE_ENV === 'production',
            sameSite: 'lax',
            path: '/',
            expires: created.expiresAt,
          });
          clearAuthCookie(res, GOOGLE_LINK_COOKIE);
          clearAuthCookie(res, REGISTRATION_COOKIE);
          res.json({
            outcome: 'AUTHENTICATED',
            intent,
            customer: {
              id: existingPhone.customer.id,
              firstName: existingPhone.customer.firstName,
              lastName: existingPhone.customer.lastName,
              email: existingPhone.customer.email,
              verifiedPhone: verified.phoneE164,
            },
          });
          return;
        }

        await markGooglePhoneVerified(googleLinkToken, verified.phoneE164);
        const registration = await issueRegistration();
        res.json({
          outcome: 'PROFILE_REQUIRED',
          intent: 'signup',
          registration: {
            verifiedPhone: verified.phoneE164,
            expiresAt: registration.expiresAt.toISOString(),
          },
        });
        return;
      }

      if (intent === 'login') {
        if (!existingPhone || !hasCompleteAccount) {
          // The phone is proven, so go straight to the profile form instead
          // of spending a second code on a sign-up. Customers imported from
          // Setmore land here on their first sign-in.
          await issueRegistration();
          throw new ApiError(
            404,
            'ACCOUNT_NOT_FOUND',
            'No completed R2NETTE account was found for this number. Add your details to finish signing up.',
          );
        }

        const created = await sessions.create(existingPhone.customerId, {
          userAgent: req.header('user-agent') ?? undefined,
          ip: req.ip ?? undefined,
        });

        res.cookie(SESSION_COOKIE, created.token, {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/',
          expires: created.expiresAt,
        });

        clearAuthCookie(res, REGISTRATION_COOKIE);

        res.json({
          outcome: 'AUTHENTICATED',
          intent,
          customer: {
            id: existingPhone.customer.id,
            firstName: existingPhone.customer.firstName,
            lastName: existingPhone.customer.lastName,
            email: existingPhone.customer.email,
            verifiedPhone: verified.phoneE164,
          },
        });

        return;
      }

      if (hasCompleteAccount) {
        throw new ApiError(
          409,
          'ACCOUNT_ALREADY_EXISTS',
          'An R2NETTE account already exists for this number. Please log in instead.',
        );
      }

      const registration = await issueRegistration();

      res.json({
        outcome: 'PROFILE_REQUIRED',
        intent,
        registration: {
          verifiedPhone: verified.phoneE164,
          expiresAt: registration.expiresAt.toISOString(),
        },
      });
    }),
  );

  app.post(
    '/api/v1/auth/registration/complete',
    wrap(async (req, res) => {
      const input = completeRegistrationSchema.parse(req.body);

      const registrationToken = req.cookies?.[REGISTRATION_COOKIE] as
        string | undefined;

      const registration = await registrationSessions.get(registrationToken);

      if (!registration) {
        throw new ApiError(
          401,
          'REGISTRATION_SESSION_EXPIRED',
          'Your verified registration session expired. Please verify your number again.',
        );
      }

      let resolvedAddress: Awaited<
        ReturnType<PlacesProvider['details']>
      > | null = null;

      if (input.address) {
        const provider = requirePlaces();

        const addressSessionId = input.address.sessionId ?? req.requestId;

        const addressToken = tokens.acquire(addressSessionId);

        try {
          resolvedAddress = await provider.details(
            input.address.placeId,
            addressToken,
          );
        } finally {
          tokens.retire(addressSessionId);
        }
      }

      const completedAt = now();

      let customer: {
        id: string;
        firstName: string | null;
        lastName: string | null;
        email: string | null;
        preferredLocale: string;
      };

      try {
        customer = await prisma.$transaction(async (transaction) => {
          // Claim the temporary proof inside the same transaction as
          // customer creation. Only one concurrent submission can win.
          const claimed = await transaction.registrationSession.updateMany({
            where: {
              id: registration.id,
              consumedAt: null,
              expiresAt: {
                gt: completedAt,
              },
            },
            data: {
              consumedAt: completedAt,
            },
          });

          if (claimed.count !== 1) {
            throw new ApiError(
              409,
              'REGISTRATION_ALREADY_COMPLETED',
              'This registration has already been completed.',
            );
          }

          const existingPhone = await transaction.customerPhone.findUnique({
            where: {
              phoneE164: registration.phoneE164,
            },
            include: {
              customer: true,
            },
          });

          const existingIsComplete = Boolean(
            existingPhone?.customer.registrationCompletedAt ||
            (existingPhone?.verifiedAt &&
              existingPhone.customer.firstName?.trim() &&
              existingPhone.customer.lastName?.trim()),
          );

          if (existingPhone && existingIsComplete) {
            throw new ApiError(
              409,
              'ACCOUNT_ALREADY_EXISTS',
              'An R2NETTE account already exists for this number. Please log in instead.',
            );
          }

          const customerData = {
            firstName: input.firstName,
            lastName: input.lastName,
            email: input.email,
            preferredLocale: input.locale,
            registrationCompletedAt: completedAt,
            termsAcceptedAt: completedAt,
            termsVersion: TERMS_VERSION,
            privacyAcceptedAt: completedAt,
            privacyVersion: PRIVACY_VERSION,
            marketingConsent: input.marketingConsent,
            marketingConsentUpdatedAt: completedAt,
          };

          const savedCustomer = existingPhone
            ? await transaction.customer.update({
                where: {
                  id: existingPhone.customerId,
                },
                data: customerData,
              })
            : await transaction.customer.create({
                data: {
                  ...customerData,
                  phones: {
                    create: {
                      phoneE164: registration.phoneE164,
                      verifiedAt: registration.phoneVerifiedAt,
                      isPrimary: true,
                    },
                  },
                },
              });

          if (existingPhone) {
            await transaction.customerPhone.update({
              where: {
                id: existingPhone.id,
              },
              data: {
                verifiedAt: registration.phoneVerifiedAt,
                isPrimary: true,
              },
            });
          }

          if (resolvedAddress && input.address) {
            await transaction.customerAddress.updateMany({
              where: {
                customerId: savedCustomer.id,
                isDefault: true,
              },
              data: {
                isDefault: false,
              },
            });

            await transaction.customerAddress.create({
              data: {
                customerId: savedCustomer.id,
                label: input.address.label?.trim() || 'Home',
                formattedAddress: resolvedAddress.formattedAddress,
                streetNumber: resolvedAddress.streetNumber,
                route: resolvedAddress.route,
                unit: input.address.unit?.trim() || null,
                city: resolvedAddress.city,
                province: resolvedAddress.province,
                postalCode: resolvedAddress.postalCode,
                country: resolvedAddress.country,
                placeId: resolvedAddress.placeId,
                latitude: resolvedAddress.latitude,
                longitude: resolvedAddress.longitude,
                isDefault: true,
              },
            });
          }

          const googleLinkToken = req.cookies?.[GOOGLE_LINK_COOKIE] as
            | string
            | undefined;
          if (googleLinkToken) {
            await completeGoogleLink(
              transaction,
              googleLinkToken,
              registration.phoneE164,
              savedCustomer.id,
            );
          }

          await enqueueCustomerProfile(
            transaction,
            savedCustomer.id,
            'CUSTOMER_REGISTERED',
            completedAt,
          );

          return {
            id: savedCustomer.id,
            firstName: savedCustomer.firstName,
            lastName: savedCustomer.lastName,
            email: savedCustomer.email,
            preferredLocale: savedCustomer.preferredLocale,
          };
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          throw new ApiError(
            409,
            'EMAIL_ALREADY_IN_USE',
            'This email address is already connected to another account.',
          );
        }

        throw error;
      }

      const session = await sessions.create(customer.id, {
        userAgent: req.header('user-agent') ?? undefined,
        ip: req.ip ?? undefined,
      });

      res.cookie(SESSION_COOKIE, session.token, {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax',
        path: '/',
        expires: session.expiresAt,
      });

      clearAuthCookie(res, REGISTRATION_COOKIE);
      if (req.cookies?.[GOOGLE_LINK_COOKIE]) {
        clearAuthCookie(res, GOOGLE_LINK_COOKIE);
      }

      res.status(201).json({
        customer: {
          ...customer,
          verifiedPhone: registration.phoneE164,
        },
      });
    }),
  );

  app.post(
    '/api/v1/auth/logout',
    wrap(async (req, res) => {
      await sessions.destroy(req.sessionId);
      clearAuthCookie(res, SESSION_COOKIE);
      clearAuthCookie(res, GOOGLE_LINK_COOKIE);
      res.json({ ok: true });
    }),
  );

  /* ---------------- customer ---------------- */

  app.get(
    '/api/v1/customer/me',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const c = await prisma.customer.findUniqueOrThrow({
        where: { id: customerId },
        include: { phones: true },
      });
      res.json({
        customer: {
          id: c.id,
          firstName: c.firstName,
          lastName: c.lastName,
          email: c.email,
          verifiedPhone: c.phones[0]?.phoneE164 ?? null,
          isReturningCustomer: c.lastServiceOptionId !== null,
        },
      });
    }),
  );

  app.get(
    '/api/v1/customer/addresses',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      // Scoped by session customer — there is no path to another customer's rows.
      const rows = await prisma.customerAddress.findMany({
        where: { customerId },
      });
      res.json({ addresses: rows });
    }),
  );

  /**
   * Returning-customer context: profile, saved places, and a REUSABLE
   * BOOKING TEMPLATE.
   *
   * The template is an explicit allowlist, not a dump of the last booking.
   * Deliberately excluded: entry instructions, door codes, buzzer numbers,
   * internal/staff notes, previous hold and payment state, assigned staff,
   * and prior price snapshots. Those are either stale, private to that
   * visit, or staff-only — a door code from six months ago should not be
   * silently reused, and pricing must always come from a fresh quote.
   *
   * Session-owned: identity comes from the cookie, so there is no path by
   * which one customer requests another's previous setup.
   */
  app.get(
    '/api/v1/customer/context',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);

      const c = await prisma.customer.findUniqueOrThrow({
        where: { id: customerId },
        include: {
          phones: true,
          addresses: { orderBy: { isDefault: 'desc' } },
        },
      });

      const lastBooking = await prisma.booking.findFirst({
        where: { customerId, status: { notIn: ['CANCELLED', 'NO_SHOW'] } },
        orderBy: { createdAt: 'desc' },
        include: { service: true, address: true, quote: true },
      });

      // Only offer to reuse an address the customer still has saved.
      const addressStillSaved =
        lastBooking && c.addresses.some((a) => a.id === lastBooking.addressId);

      // Property context is safe to reuse as a convenience; visit-specific
      // service notes are intentionally excluded so stale instructions or
      // access details never carry into a new cleaning.
      const rawServiceDetails =
        lastBooking?.serviceDetails &&
        typeof lastBooking.serviceDetails === 'object' &&
        !Array.isArray(lastBooking.serviceDetails)
          ? (lastBooking.serviceDetails as Record<string, unknown>)
          : null;
      const reusableProperty =
        rawServiceDetails && typeof rawServiceDetails.propertyType === 'string'
          ? {
              propertyType: rawServiceDetails.propertyType,
              propertySize:
                typeof rawServiceDetails.propertySize === 'string'
                  ? rawServiceDetails.propertySize
                  : null,
              isShortTermRental: rawServiceDetails.isShortTermRental === true,
              bedrooms:
                typeof rawServiceDetails.bedrooms === 'number'
                  ? rawServiceDetails.bedrooms
                  : 0,
              bathrooms:
                typeof rawServiceDetails.bathrooms === 'number'
                  ? rawServiceDetails.bathrooms
                  : 0,
            }
          : null;

      const bookingTemplate =
        lastBooking &&
        lastBooking.service.active &&
        lastBooking.service.publiclyBookable
          ? {
              serviceOptionId: lastBooking.serviceOptionId,
              serviceName: lastBooking.service.nameEn,
              serviceNameFr: lastBooking.service.nameFr,
              requiredStaffCount: effectiveStaffCount(lastBooking.service, rawServiceDetails?.extraCleaner === true),
              appointmentDurationMinutes:
                lastBooking.service.appointmentDurationMinutes,
              productSupplyMode: lastBooking.service.productSupplyMode,
              allowedFrequencies: lastBooking.service.allowedFrequencies,
              frequency: lastBooking.quote.frequency,
              addressId: addressStillSaved ? lastBooking.addressId : null,
              addressSummary: addressStillSaved
                ? lastBooking.address.formattedAddress
                : null,
              lastBookedAt: lastBooking.createdAt,
              property: reusableProperty,
            }
          : null;

      res.json({
        customer: {
          id: c.id,
          firstName: c.firstName,
          lastName: c.lastName,
          email: c.email,
          verifiedPhone: c.phones[0]?.phoneE164 ?? null,
          isReturningCustomer: lastBooking !== null,
        },
        addresses: c.addresses.map((a) => ({
          id: a.id,
          label: a.label,
          formattedAddress: a.formattedAddress,
          city: a.city,
          postalCode: a.postalCode,
          unit: a.unit,
          isDefault: a.isDefault,
        })),
        bookingTemplate,
        // legacy alias for the current UI
        usualClean: bookingTemplate,
      });
    }),
  );

  app.get(
    '/api/v1/customer/bookings',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const rows = await prisma.booking.findMany({
        where: { customerId },
        orderBy: { startAt: 'desc' },
        include: { staff: true },
      });
      res.json({ bookings: rows.map(publicBooking) });
    }),
  );

  /**
   * Everything the account area needs: upcoming and past bookings, saved
   * places, recurring plans, and saved payment methods. All session-scoped,
   * so there is no path to another customer's record.
   */
  app.get(
    '/api/v1/account/overview',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const at = now();

      const [customer, bookings, addresses, series, methods] =
        await Promise.all([
          prisma.customer.findUniqueOrThrow({
            where: { id: customerId },
            include: { phones: true },
          }),
          prisma.booking.findMany({
            where: { customerId },
            orderBy: { startAt: 'desc' },
            take: 40,
            include: {
              service: true,
              address: true,
              payments: true,
              staff: true,
            },
          }),
          prisma.customerAddress.findMany({
            where: { customerId },
            orderBy: { isDefault: 'desc' },
          }),
          prisma.recurrenceSeries.findMany({
            where: { customerId, status: { in: ['ACTIVE', 'PAUSED'] } },
            include: { service: true, address: true },
          }),
          prisma.paymentMethodReference.findMany({ where: { customerId } }),
        ]);

      const CANCELLABLE = ['CONFIRMED', 'ASSIGNED', 'PENDING_PAYMENT'];
      const shape = (b: (typeof bookings)[number]) => {
        const hoursAway = (b.startAt.getTime() - at.getTime()) / 3600000;
        const paid = b.payments.some((p) => p.status === 'SUCCEEDED');
        return {
          id: b.id,
          bookingNumber: b.bookingNumber,
          startAt: b.startAt.toISOString(),
          endAt: b.endAt.toISOString(),
          status: b.status,
          serviceName: b.service.nameEn,
          serviceNameFr: b.service.nameFr,
          serviceOptionId: b.serviceOptionId,
          requiredStaffCount: b.service.requiredStaffCount,
          crewAssigned: b.staff.length,
          addressSummary: b.address.formattedAddress,
          serviceDetails: b.serviceDetails,
          grandTotalCents: b.grandTotalCents,
          paymentStatus: paid ? 'PAID' : 'NOT_COLLECTED',
          // The 24-hour policy is enforced server-side; the flag only tells
          // the UI whether to offer the action at all.
          canCancel: CANCELLABLE.includes(b.status) && hoursAway >= 24,
          canReschedule: CANCELLABLE.includes(b.status) && hoursAway >= 24,
          withinCutoff: hoursAway < 24 && hoursAway > 0,
        };
      };

      res.json({
        customer: {
          id: customer.id,
          firstName: customer.firstName,
          lastName: customer.lastName,
          email: customer.email,
          verifiedPhone: customer.phones[0]?.phoneE164 ?? null,
        },
        upcoming: bookings
          .filter((b) => b.startAt >= at && b.status !== 'CANCELLED')
          .reverse()
          .map(shape),
        past: bookings
          .filter((b) => b.startAt < at || b.status === 'CANCELLED')
          .map(shape),
        addresses: addresses.map((a) => ({
          id: a.id,
          label: a.label,
          formattedAddress: a.formattedAddress,
          unit: a.unit,
          isDefault: a.isDefault,
        })),
        plans: series.map((p) => ({
          id: p.id,
          frequency: p.frequency,
          serviceName: p.service.nameEn,
          addressSummary: p.address.formattedAddress,
          status: p.status,
          startAt: p.startAt.toISOString(),
          canPause: p.status === 'ACTIVE',
          canResume: p.status === 'PAUSED',
        })),
        // Display crumbs only — never a PAN.
        paymentMethods: methods.map((m) => ({
          id: m.id,
          brand: m.brand,
          last4: m.last4,
          expMonth: m.expMonth,
          expYear: m.expYear,
          isDefault: m.isDefault,
        })),
      });
    }),
  );

  /** Cancel. The 24-hour policy is enforced here, not in the browser. */
  app.post(
    '/api/v1/account/bookings/:id/cancel',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const booking = await prisma.booking.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!booking || booking.customerId !== customerId) {
        throw new ApiError(
          404,
          'BOOKING_NOT_FOUND',
          'We could not find that booking.',
        );
      }
      if (booking.status === 'CANCELLED') {
        res.json({ status: 'CANCELLED', alreadyCancelled: true });
        return;
      }
      const hoursAway = (booking.startAt.getTime() - now().getTime()) / 3600000;
      if (hoursAway < 24) {
        throw new ApiError(
          409,
          'CANCELLATION_WINDOW_CLOSED',
          'Cleanings can be changed up to 24 hours before. Please call us.',
        );
      }
      await prisma.$transaction(async (tx) => {
        await tx.booking.update({
          where: { id: booking.id },
          data: { status: 'CANCELLED' },
        });
        await tx.bookingStatusHistory.create({
          data: {
            bookingId: booking.id,
            status: 'CANCELLED',
            actor: `CUSTOMER:${customerId}`,
            reason: (req.body as { reason?: string })?.reason ?? null,
          },
        });
        // A cancelled booking must give the welcome offer back.
        const claim = await tx.promotionClaim.findFirst({
          where: {
            bookingId: booking.id,
            status: { in: ['RESERVED', 'REDEEMED'] },
          },
        });
        if (claim) {
          await tx.promotionClaim.update({
            where: { id: claim.id },
            data: {
              status: 'RELEASED',
              releasedAt: now(),
              releaseReason: 'BOOKING_CANCELLED',
            },
          });
        }
      });
      res.json({ status: 'CANCELLED' });
    }),
  );

  /**
   * Reschedule. Re-runs the same capacity check as a new booking, so a
   * customer can never move onto a slot we cannot staff.
   */
  app.post(
    '/api/v1/account/bookings/:id/reschedule',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const { startAt } = req.body as { startAt?: string };
      if (!startAt)
        throw new ApiError(400, 'VALIDATION_ERROR', 'A new time is required.');

      const booking = await prisma.booking.findUnique({
        where: { id: String(req.params.id) },
        include: { staff: true },
      });
      if (!booking || booking.customerId !== customerId) {
        throw new ApiError(
          404,
          'BOOKING_NOT_FOUND',
          'We could not find that booking.',
        );
      }
      const hoursAway = (booking.startAt.getTime() - now().getTime()) / 3600000;
      if (hoursAway < 24) {
        throw new ApiError(
          409,
          'CANCELLATION_WINDOW_CLOSED',
          'Cleanings can be changed up to 24 hours before. Please call us.',
        );
      }
      const service = SERVICES.find((s) => s.id === booking.serviceOptionId);
      if (!service || service.appointmentDurationMinutes === null) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'That service cannot be rescheduled online.',
        );
      }

      const newStart = new Date(startAt);
      if (Number.isNaN(newStart.getTime())) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a valid time.');
      }
      const newEnd = new Date(
        newStart.getTime() + service.appointmentDurationMinutes * 60000,
      );

      // One transaction holds the capacity locks and does every read and
      // write. A second pooled connection while holding the lock can wait
      // behind same-day writers queued on that lock and time out.
      const window = { startUtc: newStart, endUtc: newEnd };
      await prisma.$transaction(
        async (tx) => {
          await acquireCapacityLocks(tx, window);

          // Re-read under the lock: it may have been cancelled or moved.
          const current = await tx.booking.findUnique({ where: { id: booking.id } });
          if (
            !current ||
            ['CANCELLED', 'NO_SHOW', 'COMPLETED', 'IN_PROGRESS'].includes(current.status)
          ) {
            throw new ApiError(
              409,
              'BOOKING_NOT_RESCHEDULABLE',
              'This booking can no longer be changed online. Please call us.',
            );
          }

          const staff = await loadStaff(tx);
          // The booking's own current assignment must not block its move.
          const busy = (await loadBusy(tx, window)).filter(
            (b) => !(b.kind === 'BOOKING' && b.bookingId === booking.id),
          );

          // Preserve the employees the client took (1 base, 2 with checkbox);
          // legacy bookings keep their assigned crew size.
          const details = booking.serviceDetails as { extraCleaner?: boolean } | null;
          const crewService = {
            ...service,
            requiredStaffCount:
              booking.staff.length > 0
                ? booking.staff.length
                : effectiveStaffCount(service, details?.extraCleaner === true),
          };
          const check = verifySlotStillOpen(crewService, newStart, staff, busy, now());
          if (!check.ok) {
            throw new ApiError(409, 'SLOT_UNAVAILABLE', 'That time is no longer free.');
          }

          await tx.booking.update({
            where: { id: booking.id },
            data: { startAt: newStart, endAt: newEnd, status: 'CONFIRMED' },
          });
          await tx.bookingStaff.deleteMany({
            where: { bookingId: booking.id },
          });
          await tx.bookingStaff.createMany({
            data: check.staffIds.map((staffId) => ({
              bookingId: booking.id,
              staffId,
            })),
          });
          await tx.bookingStatusHistory.create({
            data: {
              bookingId: booking.id,
              status: 'RESCHEDULED',
              actor: `CUSTOMER:${customerId}`,
              reason: `Moved to ${newStart.toISOString()}`,
            },
          });
        },
        { timeout: 20000 },
      );

      res.json({
        rescheduled: true,
        startAt: newStart.toISOString(),
        endAt: newEnd.toISOString(),
      });
    }),
  );

  /** Upcoming dates for a plan, so the customer can see their rhythm. */
  app.get(
    '/api/v1/account/plans/:id/upcoming',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const series = await prisma.recurrenceSeries.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!series || series.customerId !== customerId) {
        throw new ApiError(404, 'NOT_FOUND', 'We could not find that plan.');
      }
      const dates = await new RecurrenceService(prisma, now).upcomingDates(
        String(req.params.id),
        6,
      );
      res.json({ upcoming: dates.map((x) => x.toISOString()) });
    }),
  );

  /** Pause, resume or cancel a recurring plan. */
  app.post(
    '/api/v1/account/plans/:id/status',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const status = String((req.body as { status?: string }).status ?? '');
      if (!['ACTIVE', 'PAUSED', 'CANCELLED'].includes(status)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown plan status.');
      }
      try {
        const updated = await new RecurrenceService(prisma, now).setStatus(
          String(req.params.id),
          status as 'ACTIVE' | 'PAUSED' | 'CANCELLED',
          customerId,
        );
        res.json({ status: updated.status });
      } catch {
        throw new ApiError(404, 'NOT_FOUND', 'We could not find that plan.');
      }
    }),
  );

  /** Skip a single visit without breaking the rhythm. */
  app.post(
    '/api/v1/account/plans/:id/skip',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const dateKey = String((req.body as { date?: string } | undefined)?.date ?? '');
      try {
        res.json(
          await new RecurrenceService(prisma, now).skipOccurrence(
            String(req.params.id),
            dateKey,
            customerId,
          ),
        );
      } catch (error) {
        if (!(error instanceof SkipOccurrenceError)) throw error;
        if (error.code === 'NOT_FOUND') throw new ApiError(404, error.code, error.message);
        if (error.code === 'INVALID_DATE') {
          throw new ApiError(400, 'VALIDATION_ERROR', error.message);
        }
        throw new ApiError(409, error.code, error.message);
      }
    }),
  );

  app.post(
    '/api/v1/account/addresses/:id/default',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const addr = await prisma.customerAddress.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!addr || addr.customerId !== customerId) {
        throw new ApiError(404, 'NOT_FOUND', 'We could not find that address.');
      }
      await prisma.$transaction(async (transaction) => {
        await transaction.customerAddress.updateMany({
          where: { customerId },
          data: { isDefault: false },
        });
        await transaction.customerAddress.update({
          where: { id: addr.id },
          data: { isDefault: true },
        });
        await enqueueCustomerProfile(
          transaction,
          customerId,
          'ADDRESS_UPDATED',
          now(),
        );
      });
      res.json({ ok: true });
    }),
  );

  app.delete(
    '/api/v1/account/addresses/:id',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const addr = await prisma.customerAddress.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!addr || addr.customerId !== customerId) {
        res.json({ ok: true }); // idempotent
        return;
      }
      // A booking or a recurring plan keeps pointing at its address (the database refuses to
      // delete it). Upcoming cleanings and live plans: ask the customer to move or cancel them.
      // Past or cancelled ones: say so plainly, instead of failing with a server error.
      const [inUse, activePlans, history] = await Promise.all([
        prisma.booking.count({
          where: {
            addressId: addr.id,
            startAt: { gte: now() },
            status: { notIn: ['CANCELLED'] },
          },
        }),
        prisma.recurrenceSeries.count({
          where: { addressId: addr.id, status: { in: ['ACTIVE', 'PAUSED'] } },
        }),
        prisma.booking.count({ where: { addressId: addr.id } }),
      ]);
      if (inUse > 0 || activePlans > 0) {
        throw new ApiError(
          409,
          'ADDRESS_IN_USE',
          'This address has an upcoming cleaning. Cancel or move it first.',
        );
      }
      if (history > 0 || (await prisma.recurrenceSeries.count({ where: { addressId: addr.id } })) > 0) {
        throw new ApiError(
          409,
          'ADDRESS_HAS_HISTORY',
          'This address is part of past or cancelled cleanings, so it cannot be removed.',
        );
      }
      await prisma.$transaction(async (transaction) => {
        await transaction.customerAddress.delete({ where: { id: addr.id } });
        await enqueueCustomerProfile(
          transaction,
          customerId,
          'ADDRESS_UPDATED',
          now(),
        );
      });
      res.json({ ok: true });
    }),
  );

  app.patch(
    '/api/v1/account/profile',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const body = req.body as {
        firstName?: string;
        lastName?: string;
        email?: string;
      };
      if (body.email !== undefined && !/^\S+@\S+\.\S{2,}$/.test(body.email)) {
        throw new ApiError(
          400,
          'VALIDATION_ERROR',
          'Enter a valid email address.',
        );
      }
      const updated = await prisma.$transaction(async (transaction) => {
        const current = await transaction.customer.findUniqueOrThrow({ where: { id: customerId } });
        if (current.emailAuthSubject && body.email !== undefined && body.email.trim().toLowerCase() !== current.email) {
          throw new ApiError(409, 'EMAIL_REVERIFICATION_REQUIRED', 'Your sign-in email must be changed through a verified email-change flow.');
        }
        const saved = await transaction.customer.update({
          where: { id: customerId },
          data: {
            firstName: body.firstName?.trim() || undefined,
            lastName: body.lastName?.trim() || undefined,
            email: body.email?.trim().toLowerCase() || undefined,
          },
        });
        await enqueueCustomerProfile(
          transaction,
          customerId,
          'PROFILE_UPDATED',
          now(),
        );
        return saved;
      });
      res.json({
        firstName: updated.firstName,
        lastName: updated.lastName,
        email: updated.email,
      });
    }),
  );

  /* ---------------- services ---------------- */

  app.get(
    '/api/v1/services',
    wrap(async (_req, res) => {
      // Internal migration-review notes are never exposed publicly.
      res.json({
        services: SERVICES.filter((s) => s.active && s.publiclyBookable).map(
          (s) => ({
            id: s.id,
            slug: s.slug,
            categoryId: s.categoryId,
            name: s.name,
            pricingMode: s.pricingMode,
            durationMode: s.durationMode,
            basePriceCents: s.basePriceCents,
            appointmentDurationMinutes: s.appointmentDurationMinutes,
            requiredStaffCount: s.requiredStaffCount,
            labourMinutes: s.labourMinutes,
            allowedFrequencies: s.allowedFrequencies,
            productSupplyMode: s.productSupplyMode,
            allowedProductOptions: s.allowedProductOptions,
          }),
        ),
        productSupplyOptions: Object.values(PRODUCT_OPTIONS).map((option) => ({
          type: option.type,
          name: option.name,
          amountCents: option.amountCents,
        })),
        frequencyRules: Object.values(FREQUENCY_RULES).map((rule) => ({
          frequency: rule.frequency,
          label: rule.label,
          discountPercent: rule.discountRate / 1_000_000,
        })),
        addOns: ADD_ONS.filter((addOn) => addOn.active).map((addOn) => ({
          id: addOn.id,
          slug: addOn.slug,
          name: addOn.name,
          unitAmountCents: addOn.unitAmountCents,
          unitLabel: addOn.unitLabel,
          quantityEnabled: addOn.quantityEnabled,
          maxQuantity: addOn.maxQuantity,
        })),
      });
    }),
  );

  /* ---------------- quotes ---------------- */

  app.post(
    '/api/v1/quotes',
    wrap(async (req, res) => {
      const input = quoteSchema.parse(req.body);
      const service = SERVICES.find((s) => s.id === input.serviceOptionId);
      if (!service)
        throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown service.');

      // Authoritative distance: derived server-side from the saved address,
      // never from anything the browser sends. distanceKm in the payload is
      // only honoured when no address is supplied (legacy/dev path).
      let distanceKm = input.distanceKm ?? 0;
      if (input.addressId) {
        const customerId = requireCustomer(req);
        const addr = await prisma.customerAddress.findUnique({
          where: { id: input.addressId },
        });
        if (!addr || addr.customerId !== customerId) {
          throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown address.');
        }
        if (deps.places && addr.placeId) {
          const route = await deps.places.computeRoute(origin, {
            placeId: addr.placeId,
          });
          distanceKm = route.distanceKm;
        }
      } else if (input.placeId) {
        // Guest flow: the address was selected without an account, so
        // nothing was saved. Distance is still derived server-side from
        // the place, never from anything the browser sends.
        if (!deps.places) {
          throw new ApiError(
            503,
            'INTEGRATION_NOT_CONFIGURED',
            'Address lookup is not configured. Add GOOGLE_MAPS_API_KEY.',
          );
        }
        const route = await deps.places.computeRoute(origin, {
          placeId: input.placeId,
        });
        distanceKm = route.distanceKm;
      }

      let quote;
      try {
        quote = createQuote({
          serviceOptionId: input.serviceOptionId,
          frequency: input.frequency as CleaningFrequency,
          productSupplyOption: input.productSupplyOption as
            ProductSupplyType | undefined,
          transport: { distanceKm },
          addOns: input.addOns,
          extraCleaner: input.extraCleaner === true,
          promotionCode: input.promotionCode ?? null,
          eligibility: GUEST,
          startAt: (input.startAt as string | undefined) ?? null,
        });
      } catch (e) {
        throw new ApiError(400, 'VALIDATION_ERROR', (e as Error).message);
      }

      const persisted = await prisma.quote.create({
        data: {
          customerId: req.customerId ?? null,
          serviceOptionId: input.serviceOptionId,
          frequency: input.frequency,
          baseServiceCents: quote.firstVisit?.baseServiceCents ?? 0,
          frequencyDiscountCents: 0,
          promotionDiscountCents: 0,
          subtotalCents: quote.subtotalBeforeTaxCents,
          gstCents: quote.taxLines[0]?.amountCents ?? 0,
          qstCents: quote.taxLines[1]?.amountCents ?? 0,
          taxTotalCents: quote.taxTotalCents,
          grandTotalCents: quote.grandTotalCents,
          gstRateMicroPercent: 5_000_000,
          qstRateMicroPercent: 9_975_000,
          pricingVersion: quote.pricingVersion ?? '1',
          warningCodes: quote.warningCodes ?? [],
          winningDiscountSource:
            quote.firstVisit?.appliedDiscount?.source ?? null,
          // Everything needed to rebuild this quote faithfully at
          // revalidation time — selections only, never money.
          requestSnapshot: {
            productSupplyOption: input.productSupplyOption ?? null,
            addressId: input.addressId ?? null,
            placeId: input.placeId ?? null,
            distanceKm,
            addOns: input.addOns ?? [],
            extraCleaner: input.extraCleaner === true,
            promotionCode: input.promotionCode ?? null,
            startAt: input.startAt ?? null,
          } as never,
          firstVisit: (quote.firstVisit ?? null) as never,
          subsequentVisitPreview: (quote.subsequentVisitPricingPreview ??
            null) as never,
          priceSnapshot: JSON.parse(JSON.stringify(quote)),
          expiresAt: quote.expiresAt,
          lines: {
            create: quote.lines.map((l, i) => ({
              type: l.type,
              description: l.description,
              quantity: l.quantity ?? 1,
              unitAmountCents: l.unitAmountCents ?? l.subtotalCents,
              subtotalCents: l.subtotalCents,
              taxable: l.taxable ?? true,
              sortOrder: i,
            })),
          },
        },
      });

      res.json({ quote: { ...quote, id: persisted.id } });
    }),
  );

  app.get(
    '/api/v1/quotes/:id',
    wrap(async (req, res) => {
      const q = await prisma.quote.findUnique({
        where: { id: String(req.params.id) },
        include: { lines: true },
      });
      if (!q)
        throw new ApiError(
          404,
          'QUOTE_NOT_FOUND',
          'We could not find that price.',
        );
      if (q.customerId && q.customerId !== req.customerId) {
        throw new ApiError(
          404,
          'QUOTE_NOT_FOUND',
          'We could not find that price.',
        );
      }
      res.json({ quote: q });
    }),
  );

  /* ---------------- availability ---------------- */

  app.get(
    '/api/v1/availability',
    wrap(async (req, res) => {
      const serviceOptionId = String(req.query.serviceOptionId ?? '');
      const date = String(req.query.date ?? '');
      const service = SERVICES.find((s) => s.id === serviceOptionId);
      if (!service || !service.active || !service.publiclyBookable)
        throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown service.');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Use date=YYYY-MM-DD.');
      }

      const [y, m, d] = date.split('-').map(Number);
      const dayStart = localToUtc(y!, m!, d!, 0);
      const dayEnd = localToUtc(y!, m!, d!, 24 * 60);
      const staff = await scheduling.listStaff();
      const busy = await scheduling.listBusy({
        startUtc: dayStart,
        endUtc: dayEnd,
      });

      let slots;
      try {
        slots = findAvailableSlots({
          service: withEffectiveCrew(service, req.query.extraCleaner === '1'),
          dateKey: date,
          staff,
          busy,
          now: now(),
          preferredStaffId: null,
        });
      } catch (e) {
        throw new ApiError(400, 'VALIDATION_ERROR', (e as Error).message);
      }

      // Staff identities are internal; the customer gets times only.
      res.json({
        date,
        slots: slots.map((s) => ({
          startAt: s.startUtc.toISOString(),
          endAt: s.endUtc.toISOString(),
          preferredStaffAvailable: s.preferredStaffAvailable,
        })),
      });
    }),
  );

  /* ---------------- holds ---------------- */

  app.post(
    '/api/v1/booking-holds',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const input = holdSchema.parse(req.body);
      const key = req.header('Idempotency-Key');

      let recordId: string | null = null;
      if (key) {
        const begun = await idempotency.begin(
          'booking-holds',
          customerId,
          key,
          req.body,
        );
        if (begun.kind === 'REPLAY') {
          res.status(begun.result.status).json(begun.result.body);
          return;
        }
        if (begun.kind === 'IN_PROGRESS') {
          throw new ApiError(
            409,
            'IDEMPOTENCY_IN_PROGRESS',
            'That request is still running.',
          );
        }
        recordId = begun.recordId;
      }

      const quote = await prisma.quote.findUnique({
        where: { id: input.quoteId },
      });
      if (!quote)
        throw new ApiError(
          404,
          'QUOTE_NOT_FOUND',
          'We could not find that price.',
        );
      if (quote.customerId && quote.customerId !== customerId) {
        throw new ApiError(
          404,
          'QUOTE_NOT_FOUND',
          'We could not find that price.',
        );
      }
      const service = SERVICES.find((s) => s.id === quote.serviceOptionId);
      if (!service)
        throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown service.');

      const quoteExtra =
        (quote.requestSnapshot as { extraCleaner?: boolean } | null)?.extraCleaner === true;
      const hold = await bookings.holdSlot({
        service: withEffectiveCrew(service, quoteExtra),
        startUtc: new Date(input.startAt),
        customerId,
      });
      await prisma.bookingHold.update({
        where: { id: hold.id },
        data: { quoteId: quote.id },
      });

      const body = {
        hold: {
          id: hold.id,
          startAt: hold.startUtc.toISOString(),
          endAt: hold.endUtc.toISOString(),
          expiresAt: hold.expiresAt.toISOString(),
        },
      };
      if (recordId) await idempotency.complete(recordId, 201, body);
      res.status(201).json(body);
    }),
  );

  app.get(
    '/api/v1/booking-holds/:id',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const h = await prisma.bookingHold.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!h || h.customerId !== customerId) {
        throw new ApiError(404, 'HOLD_NOT_FOUND', 'That reservation has gone.');
      }
      res.json({ hold: h });
    }),
  );

  app.delete(
    '/api/v1/booking-holds/:id',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const h = await prisma.bookingHold.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!h || h.customerId !== customerId) {
        // Idempotent: releasing an already-released hold is a success.
        res.json({ ok: true });
        return;
      }
      await prisma.bookingHold.update({
        where: { id: h.id },
        data: { status: 'CANCELLED' },
      });
      res.json({ ok: true });
    }),
  );

  /* ---------------- bookings ---------------- */

  app.post(
    '/api/v1/bookings',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const input = bookingSchema.parse(req.body);
      const key = req.header('Idempotency-Key');

      let recordId: string | null = null;
      if (key) {
        const begun = await idempotency.begin(
          'bookings',
          customerId,
          key,
          req.body,
        );
        if (begun.kind === 'REPLAY') {
          res.status(begun.result.status).json(begun.result.body);
          return;
        }
        if (begun.kind === 'IN_PROGRESS') {
          throw new ApiError(
            409,
            'IDEMPOTENCY_IN_PROGRESS',
            'That request is still running.',
          );
        }
        recordId = begun.recordId;
      }

      const hold = await prisma.bookingHold.findUnique({
        where: { id: input.holdId },
      });
      if (!hold)
        throw new ApiError(404, 'HOLD_NOT_FOUND', 'That reservation has gone.');
      const service = SERVICES.find((s) => s.id === hold.serviceOptionId);
      if (!service)
        throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown service.');

      const address = await prisma.customerAddress.findUnique({
        where: { id: input.addressId },
      });
      if (!address || address.customerId !== customerId) {
        throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown address.');
      }

      const quoteRow = await prisma.quote.findUnique({
        where: { id: input.quoteId },
        select: {
          requestSnapshot: true,
          priceSnapshot: true,
          serviceOptionId: true,
          frequency: true,
          grandTotalCents: true,
        },
      });
      // First-service products credit (Matt 2026-12-19 06:23): $12 toward
      // products, once per customer. Guest quotes apply it provisionally;
      // verify + reserve the claim before confirming so a returning
      // customer never collects it twice.
      const promotionApplied = (
        quoteRow?.priceSnapshot as {
          snapshot?: { promotionApplied?: { id: string; code: string; amountCents: number } | null };
        } | null
      )?.snapshot?.promotionApplied ?? null;
      // Weekday promotions (Matt 2026-12-27) price from the visit day. If
      // the held slot is not the day the quote was priced for, the total
      // the customer saw is no longer the total for this visit: refuse and
      // make them re-price, never silently charge a different amount.
      const quoteStartAt = (
        quoteRow?.requestSnapshot as { startAt?: string | null } | null
      )?.startAt;
      const appliedPromo = promotionApplied
        ? PROMOTIONS.find((promo) => promo.code === promotionApplied.code)
        : undefined;
      const holdWeekday = localWeekday(hold.startAt);
      let dayMismatch =
        appliedPromo?.eligibleWeekdays != null &&
        !appliedPromo.eligibleWeekdays.includes(holdWeekday);
      if (!dayMismatch && quoteStartAt && quoteRow) {
        const snap = (quoteRow.requestSnapshot ?? {}) as {
          productSupplyOption?: string | null;
          distanceKm?: number;
          addOns?: { id: string; quantity: number }[];
          extraCleaner?: boolean;
          promotionCode?: string | null;
        };
        try {
          const repriced = createQuote({
            serviceOptionId: quoteRow.serviceOptionId,
            frequency: quoteRow.frequency as CleaningFrequency,
            productSupplyOption: (snap.productSupplyOption ?? undefined) as
              ProductSupplyType | undefined,
            transport: { distanceKm: snap.distanceKm ?? 0 },
            addOns: snap.addOns ?? [],
            extraCleaner: snap.extraCleaner === true,
            promotionCode: snap.promotionCode ?? null,
            eligibility: GUEST,
            startAt: hold.startAt,
          });
          dayMismatch = repriced.grandTotalCents !== quoteRow.grandTotalCents;
        } catch {
          dayMismatch = true;
        }
      }
      if (dayMismatch) {
        throw new ApiError(
          409,
          'QUOTE_REPRICE_REQUIRED',
          'The price depends on the visit day. Refresh your price for this date to continue.',
        );
      }
      const claims = new PromotionClaimService(prisma, now);
      let productsClaim: { id: string } | null = null;
      if (promotionApplied?.code === 'BIENVENUE12') {
        const priorBookings = await prisma.booking.count({
          where: { customerId, status: { not: 'CANCELLED' } },
        });
        if (priorBookings > 0 || !(await claims.isEligible(customerId, NEW_CUSTOMER_FAMILY))) {
          throw new ApiError(
            409,
            'QUOTE_REPRICE_REQUIRED',
            'The first-service products credit has already been used on this account. Refresh your price to continue.',
          );
        }
        productsClaim = await claims.reserve({
          customerId,
          promotionId: promotionApplied.id,
          promotionFamily: NEW_CUSTOMER_FAMILY,
          amountCents: promotionApplied.amountCents,
          quoteId: input.quoteId,
        });
      }
      const extraCleaner =
        (quoteRow?.requestSnapshot as { extraCleaner?: boolean } | null)?.extraCleaner === true;
      const effectiveService = withEffectiveCrew(service, extraCleaner);

      let booking;
      try {
        booking = await bookings.confirmBooking({
          holdId: input.holdId,
          quoteId: input.quoteId,
          customerId, // from session, never from body
          addressId: input.addressId,
          service: effectiveService,
          serviceDetails: {
            ...(input.serviceDetails ?? {}),
            paymentChoice: input.paymentChoice ?? 'card',
            extraCleaner,
          },
        });
      } catch (e) {
        if (productsClaim) await claims.release(productsClaim.id, 'BOOKING_FAILED').catch(() => {});
        // Free the key so a genuine retry can run.
        if (recordId) await idempotency.abandon(recordId);
        throw e;
      }
      if (productsClaim) {
        await claims.redeem(productsClaim.id, booking.id).catch(() => {});
      }

      // Owner order 2026-12-18: Matt is pinged (email, plus SMS when a
      // number is configured) on every new booking; the managing stays on
      // our side. Matt 2026-12-27: the customer also gets a BOOKING_CONFIRMED
      // email + SMS. A failed/unconfigured alert is recorded
      // SUPPRESSED/FAILED by the notification service and never fails the
      // customer's booking; owner and customer alerts are independent.
      try {
        const customer = await prisma.customer.findUnique({
          where: { id: customerId },
          include: { phones: true },
        });
        const hours = Math.round(((service.appointmentDurationMinutes ?? (booking.endUtc.getTime() - booking.startUtc.getTime()) / 60000) / 60) * 10) / 10;
        const whenFr = new Intl.DateTimeFormat('fr-CA', {
          timeZone: 'America/Toronto',
          dateStyle: 'full',
          timeStyle: 'short',
        }).format(booking.startUtc);
        const addressText = [address.unit, address.formattedAddress]
          .filter(Boolean)
          .join(', ');
        const amountText = `${(booking.grandTotalCents / 100).toFixed(2)} $ CAD`;
        try {
          await notifyOwnerNewBooking(notifications, {
            bookingId: booking.id,
            vars: {
              bookingNumber: booking.bookingNumber,
              service: `${service.name.fr} — ${hours} h (équipe interne prévue : ${effectiveService.requiredStaffCount}${extraCleaner ? ', 2e employé pris par le client' : ''})`,
              when: whenFr,
              address: addressText,
              customer: [
                [customer?.firstName, customer?.lastName].filter(Boolean).join(' ') || 'Client',
                customer?.email,
                customer?.phones[0]?.phoneE164,
              ]
                .filter(Boolean)
                .join(' · '),
              amount: amountText,
              payment:
                input.paymentChoice === 'interac'
                  ? 'Virement Interac en attente'
                  : 'Carte (Stripe) / paiement plus tard — aucun montant collecté à la réservation',
            },
          });
        } catch {
          // Owner alerting must never break a confirmed booking.
        }
        try {
          const locale = customer?.preferredLocale === 'en' ? 'en' : 'fr';
          await notifyCustomerBookingConfirmed(notifications, {
            bookingId: booking.id,
            customerId,
            email: customer?.email ?? null,
            phoneE164: customer?.phones[0]?.phoneE164 ?? null,
            locale,
            vars: {
              firstName: customer?.firstName ?? null,
              bookingNumber: booking.bookingNumber,
              when:
                locale === 'en'
                  ? new Intl.DateTimeFormat('en-CA', {
                      timeZone: 'America/Toronto',
                      dateStyle: 'full',
                      timeStyle: 'short',
                    }).format(booking.startUtc)
                  : whenFr,
              address: addressText,
              amount: amountText,
            },
          });
        } catch {
          // Customer confirmation must never break a confirmed booking;
          // the notification row is the evidence, not a 500.
        }
      } catch {
        // Alerting must never break a confirmed booking.
      }

      const body = { booking: publicBooking(booking) };
      if (recordId) await idempotency.complete(recordId, 201, body);
      res.status(201).json(body);
    }),
  );

  app.get(
    '/api/v1/bookings/:id',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const b = await prisma.booking.findUnique({
        where: { id: String(req.params.id) },
        include: { staff: true },
      });
      if (!b || b.customerId !== customerId) {
        throw new ApiError(
          404,
          'BOOKING_NOT_FOUND',
          'We could not find that booking.',
        );
      }
      res.json({ booking: publicBooking(b) });
    }),
  );

  /* ---------------- address ---------------- */

  const tokens = new SessionTokenManager();
  const origin = deps.origin ?? { latitude: 45.4419, longitude: -73.6764 };

  function requirePlaces(): PlacesProvider {
    if (!deps.places) {
      throw new ApiError(
        503,
        'INTEGRATION_NOT_CONFIGURED',
        'Address lookup is not configured. Add GOOGLE_MAPS_API_KEY.',
      );
    }
    return deps.places;
  }

  app.get(
    '/api/v1/address/autocomplete',
    wrap(async (req, res) => {
      const provider = requirePlaces();
      const input = String(req.query.q ?? '').trim();
      const sessionId = String(req.query.sessionId ?? '') || req.requestId;
      if (input.length < 3) {
        res.json({ sessionId, suggestions: [] });
        return;
      }
      // One token per search session; Google groups the keystrokes with the
      // eventual Place Details call.
      const token = tokens.acquire(sessionId);
      const suggestions = await provider.autocomplete(input, token);
      res.json({ sessionId, suggestions });
    }),
  );

  app.post(
    '/api/v1/address/select',
    wrap(async (req, res) => {
      // Guests may select an address to see their price and the available
      // times; only a signed-in customer gets it saved to their account.
      // The login gate lives at the slot hold, not at the address click.
      const customerId = req.customerId ?? null;
      const provider = requirePlaces();
      const { placeId, sessionId, unit, label } = req.body as {
        placeId?: string;
        sessionId?: string;
        unit?: string;
        label?: string;
      };
      if (!placeId)
        throw new ApiError(400, 'VALIDATION_ERROR', 'placeId is required.');

      const sid = sessionId ?? req.requestId;
      const token = tokens.acquire(sid);
      const address = await provider.details(placeId, token);
      // Place Details ends the session; the next search must use a new token.
      tokens.retire(sid);

      // Validate the trip before saving the address or queueing a profile update.
      const route = await provider.computeRoute(origin, { placeId });

      if (!customerId) {
        res.json({
          address: {
            id: null,
            placeId: address.placeId,
            formattedAddress: address.formattedAddress,
            city: address.city,
            postalCode: address.postalCode,
            unit: unit ?? null,
          },
          travel: {
            distanceKm: Math.round(route.distanceKm * 10) / 10,
            durationMinutes: Math.round(route.durationSeconds / 60),
          },
          guest: true,
        });
        return;
      }

      const saved = await prisma.$transaction(async (transaction) => {
        const created = await transaction.customerAddress.create({
          data: {
            customerId,
            label: label ?? null,
            formattedAddress: address.formattedAddress,
            streetNumber: address.streetNumber,
            route: address.route,
            unit: unit ?? null,
            city: address.city,
            province: address.province,
            postalCode: address.postalCode,
            country: address.country,
            placeId: address.placeId,
            latitude: address.latitude,
            longitude: address.longitude,
          },
        });
        await enqueueCustomerProfile(
          transaction,
          customerId,
          'ADDRESS_UPDATED',
          now(),
        );
        return created;
      });

      res.json({
        address: {
          id: saved.id,
          placeId: saved.placeId,
          formattedAddress: saved.formattedAddress,
          city: saved.city,
          postalCode: saved.postalCode,
          unit: saved.unit,
        },
        travel: {
          distanceKm: Math.round(route.distanceKm * 10) / 10,
          durationMinutes: Math.round(route.durationSeconds / 60),
        },
      });
    }),
  );

  // Codex — assistant OpenAI · 2026-10-29: range-bounded customer calendar.
  app.get('/api/v1/account/calendar', wrap(async (req, res) => {
    const customerId = requireCustomer(req);
    const range = z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const parseDay = (key: string) => {
      const [y, m, d] = key.split('-').map(Number);
      const date = new Date(Date.UTC(y!, m! - 1, d!));
      if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== key) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid date.');
      return localToUtc(y!, m!, d!, 0);
    };
    const from = parseDay(range.from), to = parseDay(range.to);
    if (to <= from || to.getTime() - from.getTime() > 44 * 86400000) throw new ApiError(400, 'VALIDATION_ERROR', 'Choose a range up to 43 days.');
    const rows = await prisma.booking.findMany({ where: { customerId, startAt: { gte: from, lt: to } }, include: { service: true, address: true }, orderBy: { startAt: 'asc' }, take: 501 });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ truncated: rows.length > 500, bookings: rows.slice(0,500).map(b => ({ id: b.id, bookingNumber: b.bookingNumber, startAt: b.startAt, endAt: b.endAt, status: b.status,
      service: b.service.nameEn, serviceFr: b.service.nameFr, address: b.address.formattedAddress })) });
  }));

  /* ---------------- payments ---------------- */

  function requirePayments(): PaymentService {
    if (!paymentService) {
      throw new ApiError(
        503,
        'INTEGRATION_NOT_CONFIGURED',
        'Payments are not configured. Add STRIPE_SECRET_KEY.',
      );
    }
    return paymentService;
  }

  const revalidator = new QuoteRevalidator(prisma, now);

  /**
   * Client-safe payment configuration. Publishable key only — the secret key
   * and webhook secret never leave the server.
   *
   * Optionally scoped to a booking so the client learns the authoritative
   * amount due today rather than guessing from the quote.
   */
  app.get(
    '/api/v1/payment-config',
    wrap(async (req, res) => {
      const cfg = await prisma.businessConfiguration.findUnique({
        where: { id: 'default' },
      });
      const body: Record<string, unknown> = {
        publishableKey: paymentService ? (process.env.STRIPE_PUBLISHABLE_KEY ?? null) : null,
        currency: 'CAD',
        country: 'CA',
        configured: Boolean(paymentService),
        recurringPaymentTiming:
          cfg?.recurringPaymentTiming ?? '24_HOURS_BEFORE',
        defaultPaymentPolicy: cfg?.defaultPaymentPolicy ?? 'PAY_LATER',
      };

      const bookingId = req.query.bookingId
        ? String(req.query.bookingId)
        : null;
      if (bookingId && req.customerId) {
        const b = await prisma.booking.findUnique({
          where: { id: bookingId },
          include: { service: true },
        });
        if (b && b.customerId === req.customerId) {
          const policy = b.service.paymentPolicy;
          body.paymentPolicy = policy;
          body.amountDueNowCents = amountDueNowCents(policy, b.grandTotalCents);
          body.bookingTotalCents = b.grandTotalCents;
          body.remainingBalanceCents =
            b.grandTotalCents - (body.amountDueNowCents as number);
          body.recurringPaymentRequired = policy === 'CARD_ON_FILE';
        }
      }
      if (req.query.bookingId && !body.paymentPolicy) throw new ApiError(404, 'BOOKING_NOT_FOUND', 'We could not find that booking.');
      if (req.query.quoteId && !bookingId) {
        const quote = await prisma.quote.findUnique({ where: { id: String(req.query.quoteId) } });
        if (!quote || (quote.customerId && quote.customerId !== req.customerId)) throw new ApiError(404, 'QUOTE_NOT_FOUND', 'We could not find that quote.');
        const service = await prisma.serviceOption.findUnique({ where: { id: quote.serviceOptionId } });
        if (!service) throw new ApiError(404, 'VALIDATION_ERROR', 'Unknown service.');
        body.paymentPolicy = service.paymentPolicy;
        body.amountDueNowCents = amountDueNowCents(service.paymentPolicy, quote.grandTotalCents);
        body.bookingTotalCents = quote.grandTotalCents;
        body.recurringPaymentRequired = service.paymentPolicy === 'CARD_ON_FILE';
      }
      // A charge cannot be presented as ready without its signed receipt path.
      body.configured = Boolean(paymentService && webhookSecret && body.publishableKey);
      res.setHeader('Cache-Control', 'no-store');
      res.json(body);
    }),
  );

  /**
   * Re-check a quote against the verified customer's real eligibility.
   *
   * Called BEFORE any Stripe object is created. If the welcome offer turned
   * out to be already used, we return the new quote and refuse to continue
   * until the customer has seen and accepted it.
   */
  app.post(
    '/api/v1/quotes/:id/revalidate',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const quote = await prisma.quote.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!quote || (quote.customerId && quote.customerId !== customerId)) {
        throw new ApiError(
          404,
          'QUOTE_NOT_FOUND',
          'We could not find that price.',
        );
      }

      const result = await revalidator.revalidate(
        String(req.params.id),
        customerId,
      );
      if (result.status === 'VALID') {
        res.json({
          status: 'VALID',
          quoteId: result.quoteId,
          grandTotalCents: result.grandTotalCents,
        });
        return;
      }

      const lines = await prisma.quoteLine.findMany({
        where: { quoteId: result.quoteId },
        orderBy: { sortOrder: 'asc' },
      });
      res.status(409).json({
        error: {
          code: 'QUOTE_REPRICE_REQUIRED',
          message: REPRICE_COPY[result.reason!].en,
          requestId: req.requestId,
        },
        reprice: {
          reason: result.reason,
          copy: REPRICE_COPY[result.reason!],
          previousQuoteId: result.previous!.quoteId,
          previousTotalCents: result.previous!.grandTotalCents,
          newQuoteId: result.quoteId,
          newTotalCents: result.grandTotalCents,
          differenceCents: result.differenceCents,
          lines: lines.map((l) => ({
            type: l.type,
            description: l.description,
            subtotalCents: l.subtotalCents,
          })),
        },
      });
    }),
  );

  app.post(
    '/api/v1/payments/payment-intent',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const svc = requirePayments();
      const bookingId = String(
        (req.body as { bookingId?: string }).bookingId ?? '',
      );
      if (!bookingId)
        throw new ApiError(400, 'VALIDATION_ERROR', 'bookingId is required.');

      // Eligibility is settled BEFORE Stripe is touched. If the price moved,
      // no PaymentIntent is created and the customer must accept the new
      // total first.
      const booking = await prisma.booking.findUnique({
        where: { id: bookingId },
      });
      if (booking && booking.customerId === customerId) {
        const check = await revalidator.revalidate(booking.quoteId, customerId);
        if (check.status === 'REPRICE_REQUIRED') {
          throw new ApiError(
            409,
            'QUOTE_REPRICE_REQUIRED',
            REPRICE_COPY[check.reason!].en,
          );
        }
      }

      // Any amount in the body is ignored: the server reads the persisted
      // booking total, which is itself a frozen quote snapshot.
      const out = await svc.createPaymentIntentForBooking({
        bookingId,
        customerId,
        idempotencyKey: req.header('Idempotency-Key') ?? undefined,
      });

      res.json({
        amountDueNowCents: out.amountDueNowCents,
        policy: out.policy,
        clientSecret: out.clientSecret ?? null,
        paymentId: out.payment?.id ?? null,
        bookingTotalCents: out.bookingTotalCents ?? null,
        remainingBalanceCents: out.remainingBalanceCents ?? null,
        message: out.message ?? null,
      });
    }),
  );

  app.post(
    '/api/v1/payments/setup-intent',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const svc = requirePayments();
      const out = await svc.createSetupIntent(
        customerId,
        req.header('Idempotency-Key') ?? undefined,
      );
      res.json({ clientSecret: out.clientSecret, paymentId: out.payment.id });
    }),
  );

  app.get(
    '/api/v1/payments/:id',
    wrap(async (req, res) => {
      const customerId = requireCustomer(req);
      const p = await prisma.payment.findUnique({
        where: { id: String(req.params.id) },
      });
      if (!p || p.customerId !== customerId) {
        throw new ApiError(
          404,
          'PAYMENT_NOT_FOUND',
          'We could not find that payment.',
        );
      }
      res.json({
        payment: {
          id: p.id,
          status: p.status,
          amountCents: p.amountCents,
          currency: p.currency,
          requiresAction: p.requiresAction,
          paidAt: p.paidAt,
          // failureCode is safe to surface; internal risk data is not.
          failureCode: p.failureCode,
        },
      });
    }),
  );

  app.post(
    '/api/v1/stripe/webhook',
    wrap(async (req, res) => {
      const svc = requirePayments();
      if (!webhookSecret) {
        throw new ApiError(
          503,
          'INTEGRATION_NOT_CONFIGURED',
          'Webhook secret is not set.',
        );
      }
      const signature = req.header('stripe-signature');
      if (!signature)
        throw new ApiError(400, 'WEBHOOK_BAD_SIGNATURE', 'Missing signature.');

      const raw = Buffer.isBuffer(req.body)
        ? req.body.toString('utf8')
        : String(req.body);
      let event;
      try {
        event = deps.stripe!.verifyWebhook(raw, signature, webhookSecret);
      } catch {
        // Never reveal why verification failed.
        throw new ApiError(
          400,
          'WEBHOOK_BAD_SIGNATURE',
          'Signature verification failed.',
        );
      }

      const result = await svc.handleWebhookEvent(event);
      res.json({ received: true, processed: result.processed });
    }),
  );

  /* ---------------- public health, reviews, callback ---------------- */

  app.get(
    '/api/v1/health',
    wrap(async (_req, res) => {
      // Reachability only. No versions, no config, no secrets.
      res.json({ ok: true });
    }),
  );

  /**
   * Publicly advertisable welcome offers, read from the promotion engine.
   * Matt 2026-12-19 06:23: no $15 / 15% signup discount. First service,
   * R2NETTE supplies the cleaning products: $12 credit, $13.80 value with
   * GST/QST. Returns whatever is seeded/active so marketing cannot drift.
   */
  app.get(
    '/api/v1/promotions/public',
    wrap(async (_req, res) => {
      const promos = await prisma.promotion.findMany({
        where: {
          active: true,
          family: 'NEW_CUSTOMER',
          ownerReviewRequired: false,
        },
        orderBy: { amountCents: 'desc' },
      });
      res.json({
        newCustomer: promos.map((p) => ({
          code: p.code,
          label: p.label,
          amountCents: p.amountCents,
          // $12.00 + 5% GST + 9.975% QST = $13.80 taxes included.
          valueWithTaxCents: p.amountCents === null ? null : Math.round(p.amountCents * 1.14975),
          categoryId: p.categoryId,
        })),
        maxAmountCents: promos[0]?.amountCents ?? null,
        maxValueWithTaxCents:
          promos[0]?.amountCents == null ? null : Math.round(promos[0].amountCents * 1.14975),
      });
    }),
  );

  app.get(
    '/api/v1/reviews/summary',
    wrap(async (_req, res) => {
      res.json(await new ReviewService(prisma, now).summary());
    }),
  );

  app.get(
    '/api/v1/reviews',
    wrap(async (req, res) => {
      const limit = Math.min(Number(req.query.limit ?? 10), 50);
      res.json({
        reviews: await new ReviewService(prisma, now).listPublished({ limit }),
      });
    }),
  );

  app.post(
    '/api/v1/callbacks',
    wrap(async (req, res) => {
      const body = callbackRequestSchema.parse(req.body);
      const svc = new CallbackService(prisma, null, now);
      const out = await svc.request({
        phoneE164: normalizePhone(body.phoneE164),
        customerId: req.customerId ?? null,
        reason: body.reason,
        source: 'BOOKING_FLOW',
        requestedFor:
          body.delay === 'IN_FIVE_MINUTES'
            ? new Date(now().getTime() + 5 * 60_000)
            : null,
      });
      res
        .status(201)
        .json({ callbackId: out.callback.id, status: out.callback.status });
    }),
  );


  // Email-signup popup (first service: cleaning products supplied, $12
  // credit = $13.80 with tax). Capture only, explicit consent; sends NO email.
  app.post(
    '/api/v1/leads/email-signup',
    wrap(async (req, res) => {
      const body = z
        .object({
          email: z.string().trim().toLowerCase().email().max(254),
          consent: z.literal(true),
          locale: z.enum(['fr', 'en', 'es']).optional(),
        })
        .parse(req.body);
      const lead = await prisma.emailLead.upsert({
        where: { email: body.email },
        create: {
          email: body.email,
          locale: body.locale ?? 'fr',
          consentAt: now(),
          promoCode: 'BIENVENUE12',
        },
        update: { locale: body.locale ?? undefined, consentAt: now(), promoCode: 'BIENVENUE12' },
      });
      res.status(201).json({ ok: true, promoCode: 'BIENVENUE12', discountCents: 1200, valueWithTaxCents: 1380 });
    }),
  );

  /* ---------------- operations (admin + crew) ----------------
   * Staff routes live in createOpsApi. They were previously only mounted
   * in tests, which meant /admin and /crew had a UI and no working API.
   */
  app.use(createOpsApi({ prisma, voice: deps.voice ?? null, now, verification, facebookGraph }));

  /* ---------------- errors ---------------- */

  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = req.requestId;
    if (err instanceof RosterError) {
      res
        .status(err.status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (err instanceof AuthError) {
      res
        .status(err.status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (err instanceof PlacesError) {
      const status = err.code === 'INTEGRATION_NOT_CONFIGURED' ? 503 : 502;
      res
        .status(status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (err instanceof PaymentError) {
      const status =
        err.code === 'IDEMPOTENCY_CONFLICT'
          ? 409
          : err.code.includes('NOT_FOUND')
            ? 404
            : 400;
      res
        .status(status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (err instanceof StripeError) {
      res.status(502).json({
        error: {
          code: 'PAYMENT_PROVIDER_ERROR',
          message: 'Payment could not be processed.',
          requestId,
        },
      });
      return;
    }
    if (err instanceof IdempotencyConflict) {
      res.status(409).json({
        error: {
          code: 'IDEMPOTENCY_CONFLICT',
          message: err.message,
          requestId,
        },
      });
      return;
    }
    if (err instanceof ApiError) {
      res
        .status(err.status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (err instanceof z.ZodError) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Check the highlighted fields.',
          requestId,
        },
      });
      return;
    }
    if (err instanceof IdentityError) {
      const status = err.code.includes('LIMIT') || err.code === 'OTP_COOLDOWN'
        ? 429
        : err.code.includes('PROVIDER_UNAVAILABLE') || err.code === 'VERIFY_NOT_CONFIGURED'
          ? 503
          : 400;
      res
        .status(status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    const parseFailure = err as { type?: string; status?: number };
    if (
      parseFailure?.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && parseFailure.status === 400)
    ) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'The request body is not valid JSON.',
          requestId,
        },
      });
      return;
    }
    if (err instanceof BookingError) {
      const status =
        err.code === 'SLOT_UNAVAILABLE'
          ? 409
          : err.code.includes('NOT_FOUND')
            ? 404
            : 400;
      res
        .status(status)
        .json({ error: { code: err.code, message: err.message, requestId } });
      return;
    }
    if (process.env.NODE_ENV !== 'production') {
      console.error('[api 500]', req.method, req.path, err);
    }
    // Never leak a stack trace to a customer.
    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong.',
        requestId,
      },
    });
  });

  return app;
}

interface BookingLike {
  id: string;
  bookingNumber: string;
  startAt?: Date;
  endAt?: Date;
  startUtc?: Date;
  endUtc?: Date;
  status: string;
  grandTotalCents: number;
  serviceDetails?: unknown;
  staff?: { staffId: string }[];
  staffIds?: string[];
}

function publicBooking(b: BookingLike) {
  return {
    id: b.id,
    bookingNumber: b.bookingNumber,
    startAt: (b.startAt ?? b.startUtc)?.toISOString(),
    endAt: (b.endAt ?? b.endUtc)?.toISOString(),
    status: b.status,
    grandTotalCents: b.grandTotalCents,
    serviceDetails: b.serviceDetails ?? null,
    // PAY_LATER is the seeded default: a booking exists, no money moved.
    paymentStatus: 'NOT_COLLECTED',
    paymentPolicy: 'PAY_LATER',
    crewSize: b.staff?.length ?? b.staffIds?.length ?? 0,
  };
}
