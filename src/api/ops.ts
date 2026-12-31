import express, { type Request, type Response, type NextFunction } from 'express';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ReviewService } from '../reviews/review-service.js';
import { CallbackService, type VoiceProvider } from '../callbacks/callback-service.js';
import { integrationStatus } from '../data/repositories.js';
import { DunningService } from '../payments/dunning-service.js';
import { WorkerHealthService, AlertService } from '../workers/health.js';
import { RosterService, RosterError } from '../staff/roster-service.js';
import { CATEGORIES, PRODUCT_OPTIONS, SERVICES } from '../data/catalogue.js';
import { FREQUENCY_RULES } from '../data/config.js';
import {
  FIRST_PRODUCTS_CREDIT_CENTS,
  FIRST_PRODUCTS_CREDIT_VALUE_WITH_TAX_CENTS,
} from '../data/promotions.js';
import { extraCleanerRateCents } from '../engine/quote.js';
import type { FacebookGraph } from '../integrations/facebook.js';
import { workerExpectations, offHostConfigured } from '../workers/expectations.js';
import { runSyncPreflight } from '../integrations/takatak-sync-preflight.js';
import { localToUtc, findStaffConflict, DEFAULT_BUFFERS } from '../scheduling/availability.js';
import {
  assessDispatchOrigin,
  probeBookingReadiness,
  summarizeReadiness,
} from '../scheduling/booking-readiness.js';
import { acquireCapacityLocks, loadBusy, loadStaff } from '../db/prisma-repositories.js';
import type { VerificationProvider } from '../identity/identity.js';
import cookieParser from 'cookie-parser';
import { clearAuthCookie } from './cookies.js';
import {
  StaffAuthService,
  AuthError,
  can,
  permissionsFor,
  twoFactorRecommended,
  type Permission,
  type StaffPrincipal,
} from '../auth/staff-auth.js';

/**
 * Operations API: admin dispatch and the cleaner app.
 *
 * Staff auth is a bearer token from the environment. That is deliberately
 * simple for now and clearly marked — it is not the customer session system
 * and must be replaced with real staff accounts before this is public.
 */

export const STAFF_COOKIE = 'r2n_staff';

export interface OpsDeps {
  prisma: PrismaClient;
  voice?: VoiceProvider | null;
  now?: () => Date;
  /** Customer phone-OTP provider, probed live on the integrations page. */
  verification?: VerificationProvider;
  /** Graph API with the Page token; null = Facebook not connected. */
  facebookGraph?: FacebookGraph | null;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      staff?: StaffPrincipal;
      staffToken?: string;
    }
  }
}

export function createOpsApi(deps: OpsDeps) {
  const { prisma } = deps;
  const now = deps.now ?? (() => new Date());
  const reviews = new ReviewService(prisma, now);
  const callbacks = new CallbackService(prisma, deps.voice ?? null, now);
  const auth = new StaffAuthService(prisma, now);

  const app = express.Router();
  app.use(express.json());
  app.use(cookieParser());

  // Resolve the staff session once per request. There is no shared token and
  // no `?token=` query parameter — those leak into logs and browser history.
  app.use((req, _res, next) => {
    const token = req.cookies?.[STAFF_COOKIE] as string | undefined;
    if (!token) return next();
    auth
      .resolve(token)
      .then((principal) => {
        if (principal) {
          req.staff = principal;
          req.staffToken = token;
        }
        next();
      })
      .catch(next);
  });

  function setStaffCookie(res: Response, token: string, expiresAt: Date): void {
    res.cookie(STAFF_COOKIE, token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      expires: expiresAt,
    });
  }

  /** Signed in at all. */
  function requireStaff(req: Request): StaffPrincipal {
    if (!req.staff) {
      throw new AuthError('Please sign in.', 'UNAUTHORIZED', 401);
    }
    return req.staff;
  }

  /** Signed in AND permitted. Role is checked per action, not per page. */
  function requirePermission(req: Request, permission: Permission): StaffPrincipal {
    const principal = requireStaff(req);
    if (!can(principal.role, permission)) {
      throw new AuthError('You do not have access to that.', 'FORBIDDEN', 403);
    }
    return principal;
  }

  const wrap =
    (fn: (req: Request, res: Response) => Promise<void>) =>
    (req: Request, res: Response, next: NextFunction) =>
      fn(req, res).catch(next);

  const dayBounds = (dateKey: string) => {
    const [y, m, d] = dateKey.split('-').map(Number);
    return { start: localToUtc(y!, m!, d!, 0), end: localToUtc(y!, m!, d!, 24 * 60) };
  };

  const todayKey = () =>
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Toronto',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now());

  /* ---------------- dashboard ---------------- */

  app.get(
    '/api/v1/admin/dashboard',
    wrap(async (req, res) => {
      requirePermission(req, 'dashboard.view');
      const key = String(req.query.date ?? todayKey());
      const { start, end } = dayBounds(key);

      const [todays, unassigned, waitingCallbacks, paymentIssues, pendingReviews, activeStaff] =
        await Promise.all([
          prisma.booking.count({
            where: { startAt: { gte: start, lt: end }, status: { notIn: ['CANCELLED'] } },
          }),
          prisma.booking.count({
            where: { startAt: { gte: start, lt: end }, staff: { none: {} } },
          }),
          prisma.callbackRequest.count({
            where: { status: { in: ['REQUESTED', 'QUEUED', 'STAFF_RINGING'] } },
          }),
          prisma.payment.count({
            where: { status: { in: ['FAILED', 'REQUIRES_ACTION'] } },
          }),
          prisma.review.count({ where: { status: 'PENDING' } }),
          prisma.staff.count({ where: { active: true } }),
        ]);

      const revenue = await prisma.booking.aggregate({
        where: { startAt: { gte: start, lt: end }, status: { notIn: ['CANCELLED'] } },
        _sum: { grandTotalCents: true },
      });

      const next = await prisma.booking.findMany({
        where: { startAt: { gte: now() }, status: { notIn: ['CANCELLED'] } },
        orderBy: { startAt: 'asc' },
        take: 6,
        include: { service: true, address: true, customer: true, staff: true },
      });

      res.json({
        date: key,
        today: {
          bookings: todays,
          cleanersActive: activeStaff,
          revenueCents: revenue._sum.grandTotalCents ?? 0,
          unassigned,
        },
        needsAttention: {
          callbacksWaiting: waitingCallbacks,
          dunningCases: await prisma.dunningCase.count({ where: { status: 'OPEN' } }),
          paymentIssues,
          reviewsPendingModeration: pendingReviews,
          unassignedJobs: unassigned,
          integrationErrors: integrationStatus(process.env).filter(
            (i) => i.status !== 'CONNECTED',
          ).length,
        },
        upcoming: next.map((b) => ({
          id: b.id,
          bookingNumber: b.bookingNumber,
          startAt: b.startAt.toISOString(),
          endAt: b.endAt.toISOString(),
          service: b.service.nameEn,
          customerName: b.customer.firstName ?? 'Customer',
          address: b.address.formattedAddress,
          serviceDetails: b.serviceDetails,
          crewSize: b.staff.length,
          requiredStaffCount: b.service.requiredStaffCount,
          status: b.status,
        })),
      });
    }),
  );

  /* ---------------- dispatch ---------------- */

  app.get(
    '/api/v1/admin/dispatch',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      const key = String(req.query.date ?? todayKey());
      const { start, end } = dayBounds(key);

      const [bookings, staff, timeOff] = await Promise.all([
        prisma.booking.findMany({
          where: { startAt: { gte: start, lt: end }, status: { notIn: ['CANCELLED'] } },
          orderBy: { startAt: 'asc' },
          include: { service: true, address: true, customer: true, staff: true },
        }),
        prisma.staff.findMany({
          where: { active: true },
          include: { availability: true },
          orderBy: { displayName: 'asc' },
        }),
        prisma.staffTimeOff.findMany({ where: { startAt: { lt: end }, endAt: { gt: start } } }),
      ]);

      res.json({
        date: key,
        staff: staff.map((s) => ({
          id: s.id,
          displayName: s.displayName,
          onTimeOff: timeOff.some((t) => t.staffId === s.id),
        })),
        bookings: bookings.map((b) => ({
          id: b.id,
          bookingNumber: b.bookingNumber,
          startAt: b.startAt.toISOString(),
          endAt: b.endAt.toISOString(),
          durationMinutes: Math.round((b.endAt.getTime() - b.startAt.getTime()) / 60000),
          service: b.service.nameEn,
          requiredStaffCount: b.service.requiredStaffCount,
          assignedStaffIds: b.staff.map((a) => a.staffId),
          customerName: b.customer.firstName ?? 'Customer',
          address: b.address.formattedAddress,
          city: b.address.city,
          serviceDetails: b.serviceDetails,
          status: b.status,
          grandTotalCents: b.grandTotalCents,
        })),
      });
    }),
  );

  /** Assign a cleaner, refusing anything that would break capacity rules. */
  app.post(
    '/api/v1/admin/bookings/:id/assign',
    wrap(async (req, res) => {
      const actor = requirePermission(req, 'dispatch.assign');
      const bookingId = String(req.params.id);
      const staffId = String((req.body as { staffId?: string }).staffId ?? '');
      const booking = await prisma.booking.findUnique({ where: { id: bookingId } });
      if (!booking) throw Object.assign(new Error('Booking not found.'), { status: 404 });

      // Never let a dispatcher double-book someone. Assigning consumes
      // capacity like a hold or a confirmation, so it takes the same locks
      // and judges the cleaner by the same busy view: other jobs with travel
      // time, customers' live holds, and time off.
      const window = { startUtc: booking.startAt, endUtc: booking.endAt };
      const outcome = await prisma.$transaction(
        async (tx) => {
          await acquireCapacityLocks(tx, window);
          const current = await tx.booking.findUniqueOrThrow({
            where: { id: bookingId },
            include: { service: true, staff: true },
          });
          if (current.staff.some((a) => a.staffId === staffId)) {
            return { kind: 'ok' as const, crewSize: current.staff.length };
          }
          if (current.staff.length >= current.service.requiredStaffCount) {
            return { kind: 'full' as const };
          }

          const busy = (await loadBusy(tx, window)).filter(
            (b) => !(b.kind === 'BOOKING' && b.bookingId === bookingId),
          );
          const conflict = findStaffConflict(staffId, window, busy, now(), DEFAULT_BUFFERS);
          if (conflict) {
            const other =
              conflict.kind === 'BOOKING' && conflict.bookingId
                ? await tx.booking.findUnique({
                    where: { id: conflict.bookingId },
                    select: { bookingNumber: true },
                  })
                : null;
            return { kind: 'conflict' as const, conflict, otherNumber: other?.bookingNumber };
          }

          await tx.bookingStaff.create({ data: { bookingId, staffId } });
          const crewSize = current.staff.length + 1;
          if (crewSize >= current.service.requiredStaffCount) {
            await tx.booking.update({ where: { id: bookingId }, data: { status: 'ASSIGNED' } });
            await tx.bookingStatusHistory.create({
              data: { bookingId, status: 'ASSIGNED', actor: 'DISPATCH', reason: 'Crew complete' },
            });
          }
          return { kind: 'ok' as const, crewSize };
        },
        { timeout: 20000 },
      );

      if (outcome.kind === 'full') {
        res.status(409).json({
          error: { code: 'CREW_FULL', message: 'This job already has a full crew.' },
        });
        return;
      }
      if (outcome.kind === 'conflict') {
        const { conflict, otherNumber } = outcome;
        const message =
          conflict.kind === 'TIME_OFF'
            ? 'That cleaner is off at this time.'
            : conflict.kind === 'HOLD'
              ? 'That cleaner is held for a customer who is checking out at this time.'
              : `That cleaner is already on ${otherNumber ?? 'another job'} at this time, or too close to it to travel.`;
        res.status(409).json({ error: { code: 'STAFF_CONFLICT', message } });
        return;
      }
      res.json({ assigned: true, crewSize: outcome.crewSize });
    }),
  );

  app.delete(
    '/api/v1/admin/bookings/:id/assign/:staffId',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.assign');
      await prisma.bookingStaff.deleteMany({
        where: { bookingId: String(req.params.id), staffId: String(req.params.staffId) },
      });
      res.json({ removed: true });
    }),
  );

  /* ---------------- Phase 1: Today / week / customers / price book ----------------
   * Housecall Pro-like operations surface (Matt 2026-12-19). Read models over
   * existing data only; assign/status reuse the dispatch rules above.
   * Customer data never leaves the staff-authenticated admin API. */

  const JOB_INCLUDE = {
    service: true,
    address: true,
    customer: { include: { phones: true } },
    staff: { include: { staff: true } },
    payments: { orderBy: { createdAt: 'desc' as const } },
    quote: { include: { lines: { orderBy: { sortOrder: 'asc' as const } } } },
  };

  type JobRow = Awaited<ReturnType<typeof prisma.booking.findMany<{ include: typeof JOB_INCLUDE }>>>[number];

  const paymentState = (b: JobRow) => {
    const paidCents = b.payments
      .filter((pay) => pay.status === 'SUCCEEDED')
      .reduce((sum, pay) => sum + pay.amountCents - pay.refundedAmountCents, 0);
    const latest = b.payments[0] ?? null;
    const details = (b.serviceDetails ?? {}) as { paymentChoice?: string };
    const state =
      paidCents >= b.grandTotalCents && b.grandTotalCents > 0
        ? 'PAID'
        : paidCents > 0
          ? 'PARTIAL'
          : latest && ['FAILED', 'REQUIRES_ACTION'].includes(latest.status)
            ? 'FAILED'
            : details.paymentChoice === 'interac'
              ? 'INTERAC_AWAITING'
              : 'DUE_AT_SERVICE';
    return {
      state,
      choice: details.paymentChoice ?? 'card',
      paidCents,
      dueCents: Math.max(0, b.grandTotalCents - paidCents),
      latestStatus: latest?.status ?? null,
    };
  };

  const jobDto = (b: JobRow) => {
    const details = (b.serviceDetails ?? {}) as Record<string, unknown>;
    const snapshot = (b.priceSnapshot ?? {}) as {
      lines?: Array<{ type?: string; description?: string; subtotalCents?: number; meta?: Record<string, unknown> }>;
    };
    const lines = (snapshot.lines?.length ? snapshot.lines : b.quote.lines).map((l) => ({
      type: l.type ?? 'LINE',
      description: l.description ?? '',
      subtotalCents: l.subtotalCents ?? 0,
      valueWithTaxCents:
        typeof (l as { meta?: { valueWithTaxCents?: unknown } }).meta?.valueWithTaxCents === 'number'
          ? ((l as { meta: { valueWithTaxCents: number } }).meta.valueWithTaxCents)
          : null,
    }));
    return {
      id: b.id,
      bookingNumber: b.bookingNumber,
      startAt: b.startAt.toISOString(),
      endAt: b.endAt.toISOString(),
      durationMinutes: Math.round((b.endAt.getTime() - b.startAt.getTime()) / 60000),
      status: b.status,
      service: { id: b.service.id, nameEn: b.service.nameEn, nameFr: b.service.nameFr, categoryId: b.service.categoryId },
      requiredStaffCount: b.service.requiredStaffCount,
      assignedStaff: b.staff.map((a) => ({ id: a.staffId, displayName: a.staff.displayName })),
      customer: {
        id: b.customer.id,
        name: [b.customer.firstName, b.customer.lastName].filter(Boolean).join(' ') || 'Customer',
        email: b.customer.email,
        phone: b.customer.phones.find((ph) => ph.isPrimary)?.phoneE164 ?? b.customer.phones[0]?.phoneE164 ?? null,
        preferredLocale: b.customer.preferredLocale,
      },
      address: {
        formattedAddress: b.address.formattedAddress,
        unit: b.address.unit,
        city: b.address.city,
        province: b.address.province,
        postalCode: b.address.postalCode,
        latitude: b.address.latitude,
        longitude: b.address.longitude,
      },
      serviceDetails: details,
      grandTotalCents: b.grandTotalCents,
      priceLines: lines,
      payment: paymentState(b),
    };
  };

  const validDateKey = (v: unknown): string => {
    const key = String(v ?? todayKey());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) {
      throw new AuthError('Date must be YYYY-MM-DD.', 'VALIDATION_ERROR', 400);
    }
    return key;
  };

  /** Admin Today: the day's jobs in time order, with crew + payment state. */
  app.get(
    '/api/v1/admin/today',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      res.setHeader('Cache-Control', 'no-store');
      const key = validDateKey(req.query.date);
      const { start, end } = dayBounds(key);
      const [bookings, staff, timeOff] = await Promise.all([
        prisma.booking.findMany({
          where: { startAt: { gte: start, lt: end }, status: { notIn: ['CANCELLED'] } },
          orderBy: { startAt: 'asc' },
          include: JOB_INCLUDE,
        }),
        prisma.staff.findMany({ where: { active: true }, orderBy: { displayName: 'asc' } }),
        prisma.staffTimeOff.findMany({ where: { startAt: { lt: end }, endAt: { gt: start } } }),
      ]);
      const jobs = bookings.map(jobDto);
      res.json({
        date: key,
        capacity: 2,
        summary: {
          jobs: jobs.length,
          unassigned: jobs.filter((j) => j.assignedStaff.length < j.requiredStaffCount).length,
          bookedValueCents: jobs.reduce((s, j) => s + j.grandTotalCents, 0),
          dueCents: jobs.reduce((s, j) => s + j.payment.dueCents, 0),
          done: jobs.filter((j) => j.status === 'COMPLETED').length,
        },
        staff: staff.map((s) => ({
          id: s.id,
          displayName: s.displayName,
          onTimeOff: timeOff.some((t) => t.staffId === s.id),
        })),
        jobs,
      });
    }),
  );

  /** Admin status advance, same forward-only ladder the crew app uses. */
  // A stale request must neither overwrite a newer status nor append a second event.
  async function advanceStatus(id: string, from: string, to: string, staffId?: string) {
    return prisma.$transaction(async (tx) => {
      const changed = await tx.booking.updateMany({
        where: {
          id, status: from,
          ...(staffId === undefined ? {} : { staff: { some: { staffId } } }),
        },
        data: { status: to },
      });
      if (changed.count !== 1) return false;
      // The update owns the booking lock. A fresh read sees any earlier committed edit.
      // Throwing rolls the status back before any history event can be appended.
      if (to === 'COMPLETED' && await tx.bookingTask.findFirst({
        where: { bookingId: id, required: true, completedAt: null },
        select: { id: true },
      })) {
        throw new AuthError('Complete required tasks first.', 'CHECKLIST_INCOMPLETE', 409);
      }
      await tx.bookingStatusHistory.create({
        data: {
          bookingId: id, status: to,
          ...(staffId === undefined
            ? { actor: 'DISPATCH', reason: 'Admin Today' }
            : { actor: `STAFF:${staffId}` }),
        },
      });
      return true;
    });
  }

  const ADMIN_TRANSITIONS: Record<string, string[]> = {
    CONFIRMED: ['EN_ROUTE'],
    ASSIGNED: ['EN_ROUTE'],
    EN_ROUTE: ['ARRIVED'],
    ARRIVED: ['IN_PROGRESS'],
    IN_PROGRESS: ['COMPLETED'],
  };
  // Serialize checklist edits on the same parent row locked by the status update.
  async function editableJob(tx: Prisma.TransactionClient, id: string, staffId?: string) {
    const [job] = await tx.$queryRaw<{ status: string }[]>
      `SELECT "status" FROM "Booking" WHERE "id" = ${id} FOR UPDATE`;
    if (!job) throw new AuthError('Booking not found.', 'NOT_FOUND', 404);
    if (staffId !== undefined) {
      const assigned = await tx.bookingStaff.findFirst({ where: { bookingId: id, staffId } });
      if (!assigned) throw new AuthError('This job is not yours.', 'NOT_ASSIGNED', 403);
    }
    if (!Object.hasOwn(ADMIN_TRANSITIONS, job.status)) {
      throw new AuthError('This checklist is locked.', 'CHECKLIST_LOCKED', 409);
    }
  }

  app.post('/api/v1/admin/bookings/:id/checklist', wrap(async (req, res) => {
    requirePermission(req, 'dispatch.assign');
    const bookingId = String(req.params.id);
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    const required = req.body?.required === undefined ? true : req.body.required;
    if (!label || label.length > 200 || label.includes('\0') || typeof required !== 'boolean') {
      throw new AuthError('Invalid checklist item.', 'VALIDATION_ERROR', 400);
    }
    const task = await prisma.$transaction(async (tx) => {
      await editableJob(tx, bookingId);
      return tx.bookingTask.create({ data: { bookingId, label, required } });
    });
    res.status(201).json(task);
  }));

  for (const route of ['admin/bookings', 'crew/jobs'] as const) {
    const path = `/api/v1/${route}/:id/checklist`;
    function checklistStaff(req: Request, write: boolean) {
      if (route === 'admin/bookings') {
        requirePermission(req, write ? 'dispatch.assign' : 'dispatch.view');
        return undefined;
      }
      const { staffId } = requirePermission(req, 'crew.ownJobs');
      if (!staffId) throw new AuthError('Staff assignment required.', 'NOT_ASSIGNED', 403);
      return staffId;
    }

    app.get(path, wrap(async (req, res) => {
      const staffId = checklistStaff(req, false);
      const job = await prisma.booking.findFirst({
        where: {
          id: String(req.params.id),
          ...(staffId === undefined ? {} : { staff: { some: { staffId } } }),
        },
        select: { tasks: { orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] } },
      });
      if (!job) throw new AuthError('Booking not found.', 'NOT_FOUND', 404);
      res.set('Cache-Control', 'private, no-store').json(job);
    }));

    app.patch(path + '/:taskId', wrap(async (req, res) => {
      const staffId = checklistStaff(req, true);
      const bookingId = String(req.params.id);
      const id = String(req.params.taskId);
      const completed = req.body?.completed;
      const expectedVersion = req.body?.expectedVersion;
      if (typeof completed !== 'boolean' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 0) {
        throw new AuthError('Expected a completion flag and task version.', 'VALIDATION_ERROR', 400);
      }
      const task = await prisma.$transaction(async (tx) => {
        await editableJob(tx, bookingId, staffId);
        const current = await tx.bookingTask.findUnique({ where: { id, bookingId } });
        if (!current) throw new AuthError('Task not found.', 'NOT_FOUND', 404);
        const unchanged = Boolean(current.completedAt) === completed;
        // A lost response can be retried once the desired state has been saved.
        // Older requests must not undo a later correction, even after two toggles.
        if (unchanged && expectedVersion === current.version - 1) return current;
        if (expectedVersion !== current.version) {
          throw new AuthError('Reload the task before editing.', 'TASK_VERSION_CONFLICT', 409);
        }
        if (unchanged) return current;
        return tx.bookingTask.update({
          where: { id, bookingId }, data: { completedAt: completed ? now() : null, version: { increment: 1 } },
        });
      });
      res.json(task);
    }));
  }

  app.post(
    '/api/v1/admin/bookings/:id/status',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.assign');
      const id = String(req.params.id);
      const to = String((req.body as { status?: string }).status ?? '');
      const booking = await prisma.booking.findUnique({ where: { id } });
      if (!booking) throw new AuthError('Booking not found.', 'NOT_FOUND', 404);
      if (!(ADMIN_TRANSITIONS[booking.status] ?? []).includes(to)) {
        res.status(409).json({
          error: { code: 'INVALID_TRANSITION', message: `Cannot go from ${booking.status} to ${to}.` },
        });
        return;
      }
      if (!(await advanceStatus(id, booking.status, to))) {
        res.status(409).json({
          error: { code: 'INVALID_TRANSITION', message: 'Job changed. Refresh and try again.' },
        });
        return;
      }
      res.json({ status: to });
    }),
  );

  /** Week dispatch: 7 local days, capacity 2, time-off visible. */
  app.get(
    '/api/v1/admin/week',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      res.setHeader('Cache-Control', 'no-store');
      const firstKey = validDateKey(req.query.start);
      const keys = Array.from({ length: 7 }, (_, i) => {
        const { start } = dayBounds(firstKey);
        const d = new Date(start.getTime() + i * 86_400_000 + 12 * 3_600_000);
        return new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(d);
      });
      const rangeStart = dayBounds(keys[0]!).start;
      const rangeEnd = dayBounds(keys[6]!).end;
      const [bookings, staff, timeOff] = await Promise.all([
        prisma.booking.findMany({
          where: { startAt: { gte: rangeStart, lt: rangeEnd }, status: { notIn: ['CANCELLED'] } },
          orderBy: { startAt: 'asc' },
          include: JOB_INCLUDE,
        }),
        prisma.staff.findMany({ where: { active: true }, orderBy: { displayName: 'asc' } }),
        prisma.staffTimeOff.findMany({ where: { startAt: { lt: rangeEnd }, endAt: { gt: rangeStart } } }),
      ]);
      const localKey = (d: Date) =>
        new Intl.DateTimeFormat('en-CA', {
          timeZone: 'America/Toronto', year: 'numeric', month: '2-digit', day: '2-digit',
        }).format(d);
      res.json({
        start: keys[0],
        capacity: 2,
        staff: staff.map((s) => ({ id: s.id, displayName: s.displayName })),
        days: keys.map((key) => {
          const { start, end } = dayBounds(key);
          const dayJobs = bookings.filter((b) => localKey(b.startAt) === key).map(jobDto);
          return {
            date: key,
            jobs: dayJobs,
            unassigned: dayJobs.filter((j) => j.assignedStaff.length < j.requiredStaffCount).length,
            bookedValueCents: dayJobs.reduce((s, j) => s + j.grandTotalCents, 0),
            timeOffStaffIds: timeOff
              .filter((t) => t.startAt < end && t.endAt > start)
              .map((t) => t.staffId),
          };
        }),
      });
    }),
  );

  /** Customer list + search over existing data. No invented rows. */
  app.get(
    '/api/v1/admin/customers',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      res.setHeader('Cache-Control', 'no-store');
      const q = String(req.query.q ?? '').trim();
      const where = q
        ? {
            OR: [
              { firstName: { contains: q, mode: 'insensitive' as const } },
              { lastName: { contains: q, mode: 'insensitive' as const } },
              { email: { contains: q, mode: 'insensitive' as const } },
              { phones: { some: { phoneE164: { contains: q.replace(/[^\d+]/g, '') } } } },
            ],
          }
        : {};
      const customers = await prisma.customer.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: 100,
        include: {
          phones: true,
          bookings: {
            where: { status: { notIn: ['CANCELLED'] } },
            orderBy: { startAt: 'desc' },
            select: { id: true, bookingNumber: true, startAt: true, status: true, grandTotalCents: true },
          },
        },
      });
      res.json({
        customers: customers.map((c) => {
          const upcoming = c.bookings.filter((b) => b.startAt >= now()).sort((a, b) => a.startAt.getTime() - b.startAt.getTime())[0];
          return {
            id: c.id,
            name: [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Customer',
            email: c.email,
            phone: c.phones.find((ph) => ph.isPrimary)?.phoneE164 ?? c.phones[0]?.phoneE164 ?? null,
            preferredLocale: c.preferredLocale,
            bookingsCount: c.bookings.length,
            totalBookedCents: c.bookings.reduce((s, b) => s + b.grandTotalCents, 0),
            lastBookingAt: c.bookings[0]?.startAt.toISOString() ?? null,
            nextBooking: upcoming
              ? { bookingNumber: upcoming.bookingNumber, startAt: upcoming.startAt.toISOString(), status: upcoming.status }
              : null,
          };
        }),
      });
    }),
  );

  app.get(
    '/api/v1/admin/customers/:id',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      res.setHeader('Cache-Control', 'no-store');
      const c = await prisma.customer.findUnique({
        where: { id: String(req.params.id) },
        include: {
          phones: true,
          addresses: { orderBy: { isDefault: 'desc' } },
          series: { include: { service: true }, orderBy: { createdAt: 'desc' } },
          bookings: {
            orderBy: { startAt: 'desc' },
            take: 50,
            include: JOB_INCLUDE,
          },
        },
      });
      if (!c) throw new AuthError('Customer not found.', 'NOT_FOUND', 404);
      res.json({
        customer: {
          id: c.id,
          name: [c.firstName, c.lastName].filter(Boolean).join(' ') || 'Customer',
          email: c.email,
          preferredLocale: c.preferredLocale,
          marketingConsent: c.marketingConsent,
          createdAt: c.createdAt.toISOString(),
          phones: c.phones.map((ph) => ({ phoneE164: ph.phoneE164, isPrimary: ph.isPrimary, verified: Boolean(ph.verifiedAt) })),
          addresses: c.addresses.map((a) => ({
            id: a.id, label: a.label, formattedAddress: a.formattedAddress, unit: a.unit,
            city: a.city, province: a.province, postalCode: a.postalCode, isDefault: a.isDefault,
          })),
          plans: c.series.map((s) => ({
            id: s.id, frequency: s.frequency, status: s.status,
            service: s.service.nameEn, startAt: s.startAt.toISOString(),
          })),
          bookings: c.bookings.map(jobDto),
          totalBookedCents: c.bookings
            .filter((b) => b.status !== 'CANCELLED')
            .reduce((s, b) => s + b.grandTotalCents, 0),
        },
      });
    }),
  );

  /** Price-book read view: catalogue as sold today. Editing stays in code/seed. */
  app.get(
    '/api/v1/admin/price-book',
    wrap(async (req, res) => {
      requirePermission(req, 'dashboard.view');
      res.json({
        currency: 'CAD',
        categories: CATEGORIES.map((cat) => ({
          id: cat.id,
          name: cat.name,
          services: SERVICES.filter((s) => s.categoryId === cat.id && s.active).map((s) => ({
            id: s.id,
            name: s.name,
            basePriceCents: s.basePriceCents,
            durationMinutes: s.appointmentDurationMinutes,
            requiredStaffCount: s.requiredStaffCount,
            publiclyBookable: s.publiclyBookable,
          })),
        })),
        secondEmployee: {
          basicRateCentsPerHour: extraCleanerRateCents('cat_basic'),
          deepRateCentsPerHour: extraCleanerRateCents('cat_deep'),
          maxEmployees: 2,
        },
        products: Object.values(PRODUCT_OPTIONS).map((p) => ({
          type: p.type, name: p.name, amountCents: p.amountCents,
        })),
        firstServiceProductsCredit: {
          creditCents: FIRST_PRODUCTS_CREDIT_CENTS,
          valueWithTaxCents: FIRST_PRODUCTS_CREDIT_VALUE_WITH_TAX_CENTS,
          code: 'BIENVENUE12',
        },
        frequencies: Object.values(FREQUENCY_RULES).map((f) => ({
          frequency: f.frequency,
          discountPercent: f.discountRate / 1_000_000,
          label: f.label,
        })),
      });
    }),
  );

  /* ---------------- roster ---------------- */

  const roster = new RosterService(prisma, now);

  app.get(
    '/api/v1/admin/roster',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.view');
      const [members, coverage] = await Promise.all([roster.list(), roster.coverage()]);
      res.json({
        staff: members,
        coverage,
        services: SERVICES.filter((s) => s.active).map((s) => ({
          id: s.id,
          name: s.name.en,
          categoryId: s.categoryId,
          requiredStaffCount: s.requiredStaffCount,
        })),
        categories: CATEGORIES.map((c) => ({ id: c.id, name: c.name.en })),
      });
    }),
  );

  app.post(
    '/api/v1/admin/roster',
    wrap(async (req, res) => {
      requirePermission(req, 'staff.manage');
      const body = req.body as {
        displayName?: string;
        useDefaultWeek?: boolean;
        skills?: string[];
      };
      const created = await roster.create({
        displayName: String(body.displayName ?? ''),
        skills: body.skills,
        // Omitted means "the usual week"; an empty array is a deliberate
        // choice to create someone unbookable for now.
        ...(body.useDefaultWeek === false ? { availability: [] } : {}),
      });
      res.status(201).json({ id: created.id, displayName: created.displayName });
    }),
  );

  app.put(
    '/api/v1/admin/roster/:id/availability',
    wrap(async (req, res) => {
      requirePermission(req, 'staff.manage');
      const windows = (req.body as { availability?: never[] }).availability ?? [];
      res.json(await roster.setAvailability(String(req.params.id), windows));
    }),
  );

  app.put(
    '/api/v1/admin/roster/:id/skills',
    wrap(async (req, res) => {
      requirePermission(req, 'staff.manage');

      const body = req.body as {
        skills?: string[];
      };

      const result = await roster.setSkills(
        String(req.params.id),
        body.skills ?? [],
      );

      res.json({
        ok: true,
        conflicts: result.conflicts,
      });
    }),
  );

  app.post(
    '/api/v1/admin/roster/:id/active',
    wrap(async (req, res) => {
      requirePermission(req, 'staff.manage');
      const active = Boolean((req.body as { active?: boolean }).active);
      await roster.setActive(String(req.params.id), active);
      res.json({ active });
    }),
  );

  app.post(
    '/api/v1/admin/roster/:id/time-off',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.assign');
      const body = req.body as {
        startAt?: string;
        endAt?: string;
        from?: string;
        through?: string;
        reason?: string;
      };
      const dayKey = (v?: string) => {
        const m = /^(\d{4}-\d{2}-\d{2})/.exec((v ?? '').trim());
        return m?.[1] ?? null;
      };
      const fromKey = dayKey(body.from) ?? dayKey(body.startAt);
      const throughKey = dayKey(body.through) ?? dayKey(body.endAt);
      if (!fromKey || !throughKey) {
        throw new RosterError('A start and end are required.', 'VALIDATION_ERROR');
      }
      // Inclusive through-date in America/Toronto, so "Sept 10–12" covers
      // those three local days rather than whatever the server's clock is.
      res.json(
        await roster.addTimeOff(
          String(req.params.id),
          dayBounds(fromKey).start,
          dayBounds(throughKey).end,
          body.reason,
        ),
      );
    }),
  );

  app.delete(
    '/api/v1/admin/roster/time-off/:id',
    wrap(async (req, res) => {
      requirePermission(req, 'dispatch.assign');
      await roster.removeTimeOff(String(req.params.id));
      res.json({ ok: true });
    }),
  );

  // Codex — assistant OpenAI · 2026-10-29: scoped commercial follow-up queue.
  app.get('/api/v1/admin/commercial', wrap(async (req, res) => {
    requirePermission(req, 'callbacks.view');
    res.setHeader('Cache-Control', 'no-store');
    const rows = await prisma.commercialEnquiry.findMany({ orderBy: { createdAt: 'desc' }, take: 100 });
    res.json({ enquiries: rows });
  }));
  app.patch('/api/v1/admin/commercial/:id', wrap(async (req, res) => {
    requirePermission(req, 'callbacks.act');
    if (req.get('sec-fetch-site') === 'cross-site' || !req.is('application/json')) throw new AuthError('Use the form on this website.', 'FORBIDDEN', 403);
    const status = req.body?.status;
    if (!['NEW', 'CONTACTED', 'CLOSED'].includes(status)) throw new AuthError('Invalid status.', 'VALIDATION_ERROR', 400);
    await prisma.commercialEnquiry.update({ where: { id: String(req.params.id) }, data: { status } });
    res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true });
  }));

  /* ---------------- Facebook Page service requests ---------------- */

  app.get('/api/v1/admin/facebook-requests', wrap(async (req, res) => {
    requirePermission(req, 'callbacks.view');
    res.setHeader('Cache-Control', 'no-store');
    const rows = await prisma.facebookServiceRequest.findMany({
      orderBy: { receivedAt: 'desc' },
      take: 100,
      // The page-scoped sender id stays on the server.
      select: {
        id: true, channel: true, contactName: true, email: true, phone: true, message: true,
        status: true, replyStatus: true, detailStatus: true, lastError: true, receivedAt: true,
      },
    });
    res.json({ connected: Boolean(deps.facebookGraph), requests: rows });
  }));
  app.patch('/api/v1/admin/facebook-requests/:id', wrap(async (req, res) => {
    requirePermission(req, 'callbacks.act');
    if (req.get('sec-fetch-site') === 'cross-site' || !req.is('application/json')) throw new AuthError('Use the form on this website.', 'FORBIDDEN', 403);
    const status = req.body?.status;
    if (!['NEW', 'CONTACTED', 'BOOKED', 'CLOSED'].includes(status)) throw new AuthError('Invalid status.', 'VALIDATION_ERROR', 400);
    const updated = await prisma.facebookServiceRequest.updateMany({ where: { id: String(req.params.id) }, data: { status } });
    if (updated.count === 0) throw new AuthError('Not found.', 'NOT_FOUND', 404);
    res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true });
  }));
  /** Owner: subscribe the Page to this app (messages, postbacks, leads). Safe to repeat. */
  app.post('/api/v1/admin/facebook/subscribe', wrap(async (req, res) => {
    requirePermission(req, 'staff.manage');
    if (req.get('sec-fetch-site') === 'cross-site' || !req.is('application/json')) throw new AuthError('Use the form on this website.', 'FORBIDDEN', 403);
    if (!deps.facebookGraph) throw new AuthError('Facebook is not connected.', 'INTEGRATION_NOT_CONFIGURED', 503);
    try {
      await deps.facebookGraph.subscribePage();
    } catch {
      throw new AuthError('Facebook refused the subscription. Check the Page token permissions.', 'UPSTREAM_ERROR', 502);
    }
    res.setHeader('Cache-Control', 'no-store'); res.json({ ok: true });
  }));

  /* ---------------- callbacks ---------------- */

  app.get(
    '/api/v1/admin/callbacks',
    wrap(async (req, res) => {
      requirePermission(req, 'callbacks.view');
      const rows = await prisma.callbackRequest.findMany({
        orderBy: { requestedAt: 'desc' },
        take: 100,
        include: { businessPhone: true },
      });
      const target = 5 * 60 * 1000;
      res.json({
        targetMinutes: 5,
        callbacks: rows.map((c) => {
          const ageMs = now().getTime() - c.requestedAt.getTime();
          const waiting = ['REQUESTED', 'QUEUED', 'STAFF_RINGING'].includes(c.status);
          return {
            id: c.id,
            phoneE164: c.phoneE164,
            status: c.status,
            reason: c.reason,
            source: c.source,
            requestedAt: c.requestedAt.toISOString(),
            ageMinutes: Math.floor(ageMs / 60000),
            overdue: waiting && ageMs > target,
            attemptCount: c.attemptCount,
            assignedLine: c.businessPhone?.displayNumber ?? null,
          };
        }),
      });
    }),
  );

  app.post(
    '/api/v1/admin/callbacks/:id/:action',
    wrap(async (req, res) => {
      requirePermission(req, 'callbacks.act');
      const id = String(req.params.id);
      const action = String(req.params.action);
      if (action === 'complete') res.json(await callbacks.complete(id));
      else if (action === 'cancel')
        res.json(await prisma.callbackRequest.update({ where: { id }, data: { status: 'CANCELLED' } }));
      else if (action === 'dial') res.json(await callbacks.dialStaffFirst(id));
      else res.status(400).json({ error: { code: 'UNKNOWN_ACTION', message: 'Unknown action.' } });
    }),
  );

  /* ---------------- billing & dunning ---------------- */

  const dunning = new DunningService(prisma, undefined, now);

  app.get(
    '/api/v1/admin/billing',
    wrap(async (req, res) => {
      requirePermission(req, 'dashboard.view');
      const [cases, summary, attempts] = await Promise.all([
        dunning.list(['OPEN', 'CONTACTED']),
        dunning.summary(),
        prisma.billingAttempt.findMany({
          where: { status: { in: ['HARD_FAILED', 'ABANDONED', 'SOFT_FAILED'] } },
          orderBy: { updatedAt: 'desc' },
          take: 50,
        }),
      ]);
      res.json({
        summary,
        cases,
        recentFailures: attempts.map((a) => ({
          id: a.id,
          bookingId: a.bookingId,
          amountCents: a.amountCents,
          status: a.status,
          attemptNumber: a.attemptNumber,
          failureCode: a.failureCode,
          nextRetryAt: a.nextRetryAt?.toISOString() ?? null,
          updatedAt: a.updatedAt.toISOString(),
        })),
      });
    }),
  );

  app.post(
    '/api/v1/admin/billing/cases/:id/:action',
    wrap(async (req, res) => {
      const actor = requirePermission(req, 'callbacks.act');
      const map: Record<string, 'CONTACTED' | 'RESOLVED' | 'WRITTEN_OFF'> = {
        contacted: 'CONTACTED',
        resolved: 'RESOLVED',
        writeoff: 'WRITTEN_OFF',
      };
      const status = map[String(req.params.action)];
      if (!status) {
        res.status(400).json({ error: { code: 'UNKNOWN_ACTION', message: 'Unknown action.' } });
        return;
      }
      const notes = (req.body as { notes?: string })?.notes;
      res.json(await dunning.setStatus(String(req.params.id), status, actor.email, notes));
    }),
  );

  /** Manually retry one failed charge, without waiting for the worker. */
  app.post(
    '/api/v1/admin/billing/attempts/:id/retry',
    wrap(async (req, res) => {
      requirePermission(req, 'callbacks.act');
      const attempt = await prisma.billingAttempt.findUnique({ where: { id: String(req.params.id) } });
      if (!attempt) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'No such attempt.' } });
        return;
      }
      await prisma.billingAttempt.update({
        where: { id: attempt.id },
        data: { status: 'SCHEDULED', nextRetryAt: null, claimedBy: null, claimedUntil: null },
      });
      res.json({ requeued: true });
    }),
  );

  /* ---------------- reviews ---------------- */

  app.get(
    '/api/v1/admin/reviews',
    wrap(async (req, res) => {
      requirePermission(req, 'reviews.view');
      const rows = await prisma.review.findMany({
        orderBy: { reviewDate: 'desc' },
        take: 200,
      });
      const sync = await prisma.reviewSyncState.findMany();
      res.json({
        summary: await reviews.summary(),
        syncState: sync,
        reviews: rows.map((r) => ({
          id: r.id,
          source: r.source,
          customerDisplayName: r.customerDisplayName,
          rating: r.rating,
          reviewText: r.reviewText,
          reviewDate: r.reviewDate.toISOString(),
          status: r.status,
          featured: r.featured,
        })),
      });
    }),
  );

  app.post(
    '/api/v1/admin/reviews/:id/:action',
    wrap(async (req, res) => {
      requirePermission(req, 'reviews.moderate');
      const id = String(req.params.id);
      const action = String(req.params.action);
      const map: Record<string, 'PUBLISHED' | 'HIDDEN' | 'REJECTED'> = {
        publish: 'PUBLISHED',
        hide: 'HIDDEN',
        reject: 'REJECTED',
      };
      if (action === 'feature') {
        const r = await prisma.review.findUniqueOrThrow({ where: { id } });
        res.json(
          await prisma.review.update({ where: { id }, data: { featured: !r.featured } }),
        );
        return;
      }
      const status = map[action];
      if (!status) {
        res.status(400).json({ error: { code: 'UNKNOWN_ACTION', message: 'Unknown action.' } });
        return;
      }
      res.json(await reviews.moderate(id, status, 'admin'));
    }),
  );

  /** Dry run first, always. */
  app.post(
    '/api/v1/admin/reviews/import',
    wrap(async (req, res) => {
      requirePermission(req, 'reviews.moderate');
      const body = req.body as { rows?: never[]; dryRun?: boolean };
      const report = await reviews.importLegacy(body.rows ?? [], { dryRun: body.dryRun !== false });
      res.json({ dryRun: body.dryRun !== false, report });
    }),
  );

  /* ---------------- integrations & cutover ---------------- */

  app.get(
    '/api/v1/admin/integrations',
    wrap(async (req, res) => {
      requirePermission(req, 'integrations.view');
      const [sync, phoneAuth] = await Promise.all([
        prisma.reviewSyncState.findMany(),
        // Env presence says the keys exist; this asks the TAKATAK project
        // whether phone sign-in and its SMS provider are actually on.
        deps.verification?.diagnose?.() ?? Promise.resolve(null),
      ]);
      res.json({
        integrations: integrationStatus(process.env),
        phoneAuth,
        reviewSync: sync,
      });
    }),
  );

  /**
   * Setmore replacement readiness. Every row is computed from real data —
   * this is the page that tells the owner what still blocks shutdown.
   */
  /** Worker health and open operational alerts. */
  app.get(
    '/api/v1/admin/operations',
    wrap(async (req, res) => {
      requirePermission(req, 'integrations.view');
      const health = new WorkerHealthService(prisma, workerExpectations(), now);
      const alerts = new AlertService(prisma, null, now);
      const [workers, blockers, open] = await Promise.all([
        health.health(),
        health.cutoverBlockers(),
        alerts.open(),
      ]);
      res.json({
        workers,
        blockers: blockers.map((b) => b.name),
        offHostBackupConfigured: offHostConfigured(),
        alerts: open.map((a) => ({
          key: a.key,
          severity: a.severity,
          category: a.category,
          title: a.title,
          message: a.message,
          openedAt: a.openedAt.toISOString(),
          observations: a.observations,
          deliveryStatus: a.deliveryStatus,
        })),
      });
    }),
  );

  app.get(
    '/api/v1/admin/cutover',
    wrap(async (req, res) => {
      requirePermission(req, 'cutover.view');
      const [migratedCustomers, migratedBookings] = await Promise.all([
        prisma.customer.count({ where: { legacyExternalId: { not: null } } }),
        prisma.booking.count({ where: { legacyExternalId: { not: null } } }),
      ]);
      const [services, customers, futureBookings, recurring, reviewCount, staff, phones] =
        await Promise.all([
          prisma.serviceOption.count({ where: { active: true } }),
          prisma.customer.count(),
          prisma.booking.count({ where: { startAt: { gte: now() }, status: { notIn: ['CANCELLED'] } } }),
          prisma.recurrenceSeries.count({ where: { status: 'ACTIVE' } }),
          prisma.review.count({ where: { status: 'PUBLISHED' } }),
          prisma.staff.count({ where: { active: true } }),
          prisma.businessPhone.count({ where: { enabled: true } }),
        ]);
      const integrations = integrationStatus(process.env);

      // The two reasons online booking is empty, from real data: the start
      // point of every travel-distance quote, and whether the slot engine the
      // booking page uses offers any day at all.
      const origin = assessDispatchOrigin(process.env);
      const horizonDays = 30;
      const nowUtc = now();
      const [probeStaff, probeBusy] = await Promise.all([
        loadStaff(prisma),
        loadBusy(prisma, {
          startUtc: nowUtc,
          endUtc: new Date(nowUtc.getTime() + (horizonDays + 1) * 86_400_000),
        }),
      ]);
      const readiness = summarizeReadiness(
        probeBookingReadiness({
          services: SERVICES,
          staff: probeStaff,
          busy: probeBusy,
          now: nowUtc,
          days: horizonDays,
        }),
        horizonDays,
      );
      // Read-only evidence for the TAKATAK sync go/no-go. It never enables
      // anything; the sender flag stays a protected production setting.
      const syncPreflight = await runSyncPreflight(prisma, process.env);
      const flag = (ok: boolean, blocked = false) =>
        blocked ? 'BLOCKED' : ok ? 'READY' : 'ACTION_REQUIRED';

      // A worker is READY only once it has actually succeeded here.
      const health = new WorkerHealthService(prisma, workerExpectations(), now);
      const workers = await health.health();
      const workerRows = workers.map((w) => ({
        key: `worker:${w.name}`,
        label: w.label,
        status:
          w.status === 'HEALTHY'
            ? 'READY'
            : w.status === 'NOT_CONFIGURED'
              ? 'ACTION_REQUIRED'
              : w.critical
                ? 'BLOCKED'
                : 'ACTION_REQUIRED',
        detail: w.summary,
      }));

      res.json({
        items: [
          { key: 'catalogue', label: 'Service catalogue', status: flag(services >= 11), detail: `${services} services seeded` },
          {
            key: 'staff',
            label: 'Cleaners',
            status: staff >= 2 ? 'READY' : 'ACTION_REQUIRED',
            detail:
              staff >= 2
                ? `${staff} active`
                : `${staff} active. Two-cleaner services cannot be booked with fewer than two.`,
          },
          {
            key: 'booking-origin',
            label: 'Dispatch origin (travel distance)',
            status: origin.status === 'OK' ? 'READY' : 'ACTION_REQUIRED',
            detail: origin.detail,
          },
          {
            key: 'booking-slots',
            label: 'Online booking: open times',
            status: readiness.ready ? 'READY' : 'ACTION_REQUIRED',
            detail: readiness.detail,
          },
          {
            key: 'takatak-sync-preflight',
            label: 'TAKATAK data sync: safe to enable',
            status: syncPreflight.ready ? 'READY' : 'ACTION_REQUIRED',
            detail: syncPreflight.ready
              ? `All blocking checks pass (sender ${syncPreflight.senderEnabled ? 'is on' : 'is still off'}).`
              : syncPreflight.checks
                  .filter((c) => c.blocking && !c.ok)
                  .map((c) => c.detail)
                  .join(' '),
          },
          { key: 'customers', label: 'Customers', status: flag(customers > 0), detail: `${customers} in database` },
          { key: 'bookings', label: 'Future bookings', status: flag(true), detail: `${futureBookings} upcoming` },
          { key: 'recurring', label: 'Recurring plans', status: flag(true), detail: `${recurring} active` },
          { key: 'reviews', label: 'Reviews', status: flag(reviewCount > 0), detail: `${reviewCount} published` },
          {
            key: 'setmore-data',
            label: 'Setmore customers & appointments',
            status: migratedCustomers > 0 ? 'READY' : 'ACTION_REQUIRED',
            detail:
              migratedCustomers > 0
                ? `${migratedCustomers} customers and ${migratedBookings} appointments migrated`
                : 'Not yet migrated. Run: npm run migrate:setmore',
          },
          { key: 'phones', label: 'Business phones', status: flag(phones > 0), detail: `${phones} configured` },
          ...workerRows,
          {
            key: 'backup-offhost',
            label: 'Off-host backup storage',
            status: offHostConfigured() ? 'READY' : 'ACTION_REQUIRED',
            detail: offHostConfigured()
              ? 'Configured'
              : 'Backups stay on this machine. Set BACKUP_S3_* to store them elsewhere.',
          },
          ...integrations.map((i) => ({
            key: i.key,
            label: i.label,
            status: i.status === 'CONNECTED' ? 'READY' : 'ACTION_REQUIRED',
            detail: i.status === 'CONNECTED' ? 'Connected' : `Missing: ${i.missingEnv.join(', ')}`,
          })),
        ],
      });
    }),
  );

  /* ---------------- cleaner app ---------------- */

  /**
   * A cleaner sees their own jobs and nothing else: no totals, no payment
   * state, no other cleaners' work, no admin notes.
   */
  app.get(
    '/api/v1/crew/jobs',
    wrap(async (req, res) => {
      const principal = requirePermission(req, 'crew.ownJobs');
      // A cleaner may only ever see their own jobs. The staffId comes from
      // their account, not from the query string, so `?staffId=` cannot be
      // edited to read a colleague's day.
      const staffId =
        principal.role === 'CLEANER'
          ? principal.staffId
          : String(req.query.staffId ?? principal.staffId ?? '');
      if (!staffId) {
        throw new AuthError('This account is not linked to a cleaner.', 'NO_STAFF_LINK', 400);
      }
      const key = String(req.query.date ?? todayKey());
      const { start, end } = dayBounds(key);

      const rows = await prisma.bookingStaff.findMany({
        where: {
          staffId,
          booking: { startAt: { gte: start, lt: end }, status: { notIn: ['CANCELLED'] } },
        },
        include: {
          booking: { include: { service: true, address: true, customer: true } },
        },
        orderBy: { booking: { startAt: 'asc' } },
      });

      res.json({
        date: key,
        jobs: rows.map(({ booking: b }) => ({
          id: b.id,
          bookingNumber: b.bookingNumber,
          startAt: b.startAt.toISOString(),
          endAt: b.endAt.toISOString(),
          service: b.service.nameEn,
          durationMinutes: Math.round((b.endAt.getTime() - b.startAt.getTime()) / 60000),
          crewSize: b.service.requiredStaffCount,
          customerFirstName: b.customer.firstName ?? 'Customer',
          address: b.address.formattedAddress,
          unit: b.address.unit,
          city: b.address.city,
          latitude: b.address.latitude,
          longitude: b.address.longitude,
          serviceDetails: b.serviceDetails,
          status: b.status,
          // No grandTotal, no payment status, no risk data.
        })),
      });
    }),
  );

  /** Cleaner status transitions, validated server-side. */
  const CREW_TRANSITIONS: Record<string, string[]> = {
    CONFIRMED: ['EN_ROUTE'],
    ASSIGNED: ['EN_ROUTE'],
    EN_ROUTE: ['ARRIVED'],
    ARRIVED: ['IN_PROGRESS'],
    IN_PROGRESS: ['COMPLETED'],
  };

  app.post(
    '/api/v1/crew/jobs/:id/status',
    wrap(async (req, res) => {
      requireStaff(req);
      const id = String(req.params.id);
      const principal = requirePermission(req, 'crew.ownJobs');
      const to = String((req.body as { status?: string }).status ?? '');
      // Identity from the session, never the body.
      const staffId = principal.staffId ?? String((req.body as { staffId?: string }).staffId ?? '');

      const assignment = await prisma.bookingStaff.findFirst({ where: { bookingId: id, staffId } });
      if (!assignment) {
        res.status(403).json({ error: { code: 'NOT_ASSIGNED', message: 'This job is not yours.' } });
        return;
      }
      const booking = await prisma.booking.findUniqueOrThrow({ where: { id } });
      const allowed = CREW_TRANSITIONS[booking.status] ?? [];
      if (!allowed.includes(to)) {
        res.status(409).json({
          error: {
            code: 'INVALID_TRANSITION',
            message: `Cannot go from ${booking.status} to ${to}.`,
          },
        });
        return;
      }
      if (!(await advanceStatus(id, booking.status, to, staffId))) {
        res.status(409).json({
          error: { code: 'INVALID_TRANSITION', message: 'Job changed. Refresh and try again.' },
        });
        return;
      }
      res.json({ status: to });
    }),
  );

  app.post(
    '/api/v1/crew/jobs/:id/issue',
    wrap(async (req, res) => {
      const principal = requirePermission(req, 'crew.ownJobs');
      const { type, note } = req.body as { type?: string; note?: string };
      const staffId = principal.staffId ?? 'unknown';
      await prisma.bookingStatusHistory.create({
        data: {
          bookingId: String(req.params.id),
          status: 'ISSUE_REPORTED',
          actor: `STAFF:${staffId}`,
          reason: type ?? 'OTHER',
          notes: note ?? null,
        },
      });
      res.json({ reported: true });
    }),
  );

  /* ---------------- auth ---------------- */

  app.post(
    '/api/v1/staff/login',
    wrap(async (req, res) => {
      const { email, password } = req.body as { email?: string; password?: string };
      if (!email || !password) {
        throw new AuthError('Enter your email and password.', 'VALIDATION_ERROR', 400);
      }
      const meta = { ip: req.ip ?? undefined, userAgent: req.header('user-agent') ?? undefined };
      const out = await auth.login(email, password, meta);

      // The password alone never sets a session cookie.
      if (out.status === 'TOTP_REQUIRED') {
        res.json({
          twoFactorRequired: true,
          challengeToken: out.challenge.challengeToken,
          displayName: out.challenge.displayName,
        });
        return;
      }

      setStaffCookie(res, out.token, out.expiresAt);
      res.json({
        user: {
          displayName: out.principal.displayName,
          role: out.principal.role,
          mustChangePassword: out.principal.mustChangePassword,
        },
        permissions: permissionsFor(out.principal.role),
      });
    }),
  );

  /** Second step. Only here is a real session issued. */
  app.post(
    '/api/v1/staff/login/totp',
    wrap(async (req, res) => {
      const { challengeToken, code } = req.body as { challengeToken?: string; code?: string };
      if (!challengeToken || !code) {
        throw new AuthError('Enter the code from your app.', 'VALIDATION_ERROR', 400);
      }
      const out = await auth.completeTwoFactor(challengeToken, code, {
        ip: req.ip ?? undefined,
        userAgent: req.header('user-agent') ?? undefined,
      });
      setStaffCookie(res, out.token, out.expiresAt);
      res.json({
        user: {
          displayName: out.principal.displayName,
          role: out.principal.role,
          mustChangePassword: out.principal.mustChangePassword,
        },
        permissions: permissionsFor(out.principal.role),
      });
    }),
  );

  /* ---------------- two-factor management ---------------- */

  app.post(
    '/api/v1/staff/totp/begin',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      res.json(await auth.beginTotpEnrolment(principal.userId));
    }),
  );

  app.post(
    '/api/v1/staff/totp/confirm',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      const code = String((req.body as { code?: string }).code ?? '');
      // Recovery codes are returned once and never again.
      res.json(await auth.confirmTotpEnrolment(principal.userId, code));
    }),
  );

  app.post(
    '/api/v1/staff/totp/disable',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      const password = String((req.body as { password?: string }).password ?? '');
      await auth.disableTotp(principal.userId, password);
      res.json({ ok: true });
    }),
  );

  app.post(
    '/api/v1/staff/totp/recovery-codes',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      const password = String((req.body as { password?: string }).password ?? '');
      res.json(await auth.regenerateRecoveryCodes(principal.userId, password));
    }),
  );

  app.post(
    '/api/v1/staff/logout',
    wrap(async (req, res) => {
      await auth.logout(req.staffToken);
      clearAuthCookie(res, STAFF_COOKIE);
      res.json({ ok: true });
    }),
  );

  app.get(
    '/api/v1/staff/me',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      const account = await prisma.staffUser.findUniqueOrThrow({
        where: { id: principal.userId },
        select: { totpEnabledAt: true, recoveryCodeHashes: true, role: true },
      });
      res.json({
        user: {
          displayName: principal.displayName,
          email: principal.email,
          role: principal.role,
          mustChangePassword: principal.mustChangePassword,
          staffId: principal.staffId,
          twoFactorEnabled: account.totpEnabledAt !== null,
          twoFactorRecommended: twoFactorRecommended(principal.role),
          recoveryCodesRemaining: account.recoveryCodeHashes.length,
        },
        permissions: permissionsFor(principal.role),
      });
    }),
  );

  app.post(
    '/api/v1/staff/password',
    wrap(async (req, res) => {
      const principal = requireStaff(req);
      const { currentPassword, newPassword } = req.body as {
        currentPassword?: string;
        newPassword?: string;
      };
      if (!currentPassword || !newPassword) {
        throw new AuthError('Enter your current and new password.', 'VALIDATION_ERROR', 400);
      }
      await auth.changePassword(principal.userId, currentPassword, newPassword, req.staffToken);
      res.json({ ok: true });
    }),
  );

  app.use((err: Error & { status?: number }, req: Request, res: Response, _n: NextFunction) => {
    if (err instanceof RosterError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (err instanceof AuthError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message } });
      return;
    }
    if (process.env.NODE_ENV !== 'production') console.error('[ops]', req.path, err);
    res.status(err.status ?? 500).json({
      error: {
        code: err.status === 401 ? 'UNAUTHORIZED' : err.status === 403 ? 'FORBIDDEN' : 'INTERNAL_ERROR',
        message: err.status && err.status < 500 ? err.message : 'Something went wrong.',
      },
    });
  });

  return app;
}
