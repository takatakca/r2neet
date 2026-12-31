/**
 * API client and booking flow state.
 *
 * The rule this file enforces: the frontend renders server truth and never
 * computes it. There is no tax maths here, no discount resolution, no
 * distance, no booking number. Every money figure comes from a quote
 * response; every slot comes from the availability endpoint.
 */

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** Present on QUOTE_REPRICE_REQUIRED: old vs new totals and the new lines. */
    readonly reprice?: unknown,
  ) {
    super(message);
  }
}

async function call<T>(
  path: string,
  init: RequestInit & { idempotencyKey?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((init.headers as Record<string, string>) ?? {}),
  };
  if (init.idempotencyKey) headers['Idempotency-Key'] = init.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(path, {
      ...init,
      headers,
      // The session is an HttpOnly cookie. Nothing identity-related is ever
      // put in localStorage.
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError('NETWORK', 'Network request failed', 0);
  }

  // Reverse proxies and CDNs can return HTML/empty bodies during an outage.
  // Never let JSON.parse throw a raw SyntaxError into the booking UI or
  // display a proxy error page as if it came from our API.
  let text: string;
  try {
    text = await res.text();
  } catch {
    throw new ApiError('NETWORK', 'Network request failed', 0);
  }

  let json: unknown = {};
  if (text) {
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new ApiError(
        res.ok ? 'INVALID_RESPONSE' : 'API_UNAVAILABLE',
        res.ok ? 'The server returned an invalid response.' : 'The service is temporarily unavailable.',
        res.status,
      );
    }
  }
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    throw new ApiError('INVALID_RESPONSE', 'The server returned an invalid response.', res.status);
  }

  if (!res.ok) {
    const parsed = json as { error?: { code?: string; message?: string }; reprice?: unknown };
    throw new ApiError(
      parsed.error?.code ?? 'GENERIC',
      parsed.error?.message ?? 'Request failed',
      res.status,
      parsed.reprice,
    );
  }
  return json as T;
}

/* ---------------- types mirroring the API ---------------- */

export interface ChecklistTask {
  id: string;
  bookingId: string;
  label: string;
  required: boolean;
  completedAt: string | null;
  version: number;
}

type ChecklistRole = 'admin' | 'crew';

function checklistPath(role: ChecklistRole, bookingId: string) {
  const route = role === 'crew' ? 'crew/jobs' : 'admin/bookings';
  return `/api/v1/${route}/${encodeURIComponent(bookingId)}/checklist`;
}

export function readChecklist(role: ChecklistRole, bookingId: string) {
  return call<{ tasks: ChecklistTask[] }>(checklistPath(role, bookingId), { cache: 'no-store' });
}

// An offline edit must keep the version observed when the user made it.
// On conflict return fresh state for review without replaying the write.
export async function syncChecklistTask(role: ChecklistRole, observed: Pick<ChecklistTask, 'id' | 'bookingId' | 'version'>, completed: boolean) {
  const { bookingId, id, version } = observed;
  const path = checklistPath(role, bookingId);
  try {
    const task = await call<ChecklistTask>(`${path}/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ completed, expectedVersion: version }),
    });
    return { kind: 'saved' as const, task };
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409 && error.code === 'TASK_VERSION_CONFLICT')) {
      throw error;
    }
    const { tasks } = await readChecklist(role, bookingId);
    return { kind: 'conflict' as const, tasks };
  }
}

export interface ServiceOption {
  id: string;
  slug: string;
  categoryId: string;
  name: { en: string; fr: string };
  pricingMode: 'FIXED' | 'QUOTE_REQUIRED';
  basePriceCents: number | null;
  appointmentDurationMinutes: number | null;
  requiredStaffCount: number;
  labourMinutes: number | null;
  allowedFrequencies: string[];
  productSupplyMode: string;
  allowedProductOptions: string[];
}

export interface ProductSupplyOption {
  type: string;
  name: { en: string; fr: string };
  amountCents: number;
}

export interface FrequencyRule {
  frequency: string;
  label: { en: string; fr: string };
  discountPercent: number;
}

export interface AddOnOption {
  id: string;
  slug: string;
  name: { en: string; fr: string };
  unitAmountCents: number;
  unitLabel: { en: string; fr: string };
  quantityEnabled: boolean;
  maxQuantity: number;
}

export interface QuoteLine {
  type: string;
  code?: string;
  description: string;
  quantity: number;
  unitAmountCents: number;
  subtotalCents: number;
  taxable: boolean;
}

export interface VisitPricing {
  baseServiceCents: number;
  discountedServiceCents: number;
  appliedDiscount: { source: string; amountCents: number; percentage?: number } | null;
}

export interface Quote {
  id: string;
  lines: QuoteLine[];
  subtotalBeforeTaxCents: number;
  taxLines: { name: string; amountCents: number }[];
  taxTotalCents: number;
  grandTotalCents: number;
  expiresAt: string;
  warningCodes?: string[];
  firstVisit?: VisitPricing;
  subsequentVisitPricingPreview?: VisitPricing;
  snapshot?: { serviceStartAt?: string | null; serviceWeekday?: number | null };
}

export interface SavedAddress {
  /** Null for a guest selection: nothing is saved without an account. */
  id: string | null;
  placeId?: string | null;
  label: string | null;
  formattedAddress: string;
  city: string;
  postalCode: string;
  unit: string | null;
  isDefault: boolean;
}

export interface CustomerContext {
  customer: {
    id: string;
    firstName: string | null;
    lastName: string | null;
    email: string | null;
    verifiedPhone: string | null;
    isReturningCustomer: boolean;
  };
  addresses: SavedAddress[];
  usualClean: {
    serviceOptionId: string;
    serviceName: string;
    requiredStaffCount: number;
    appointmentDurationMinutes: number | null;
    frequency: string;
    addressId: string | null;
    addressSummary: string | null;
    property: {
      propertyType: string;
      propertySize: string | null;
      isShortTermRental: boolean;
      bedrooms: number;
      bathrooms: number;
    } | null;
  } | null;
}

export interface Slot {
  startAt: string;
  endAt: string;
  preferredStaffAvailable: boolean;
}

export interface Hold {
  id: string;
  startAt: string;
  endAt: string;
  expiresAt: string;
}

export interface Booking {
  id: string;
  bookingNumber: string;
  startAt: string;
  endAt: string;
  status: string;
  grandTotalCents: number;
  paymentStatus: string;
  paymentPolicy: string;
  crewSize: number;
  serviceDetails: {
    propertyType?: string;
    propertySize?: string | null;
    isShortTermRental?: boolean;
    bedrooms?: number;
    bathrooms?: number;
    serviceNotes?: string;
  } | null;
}

export interface PaymentConfig {
  publishableKey: string | null;
  currency: string;
  country: string;
  configured: boolean;
}

/* ---------------- endpoints ---------------- */

export const api = {
  /** Cheap reachability probe used during boot. Exposes nothing sensitive. */
  health: () => call<{ ok: boolean }>('/api/v1/health'),

  publicPromotions: () =>
    call<{ newCustomer: { code: string; amountCents: number; valueWithTaxCents: number | null; categoryId: string | null }[]; maxAmountCents: number | null; maxValueWithTaxCents: number | null }>(
      '/api/v1/promotions/public',
    ),

  reviewSummary: () =>
    call<{ averageRating: number | null; reviewCount: number }>('/api/v1/reviews/summary'),

  reviews: (limit = 6) =>
    call<{ reviews: { id: string; source: string; customerDisplayName: string; rating: number; reviewText: string | null }[] }>(
      `/api/v1/reviews?limit=${limit}`,
    ),

  requestCallback: (phoneE164: string, delay: 'NOW' | 'IN_FIVE_MINUTES' = 'NOW') =>
    call<{ callbackId: string; status: string }>('/api/v1/callbacks', {
      method: 'POST',
      body: JSON.stringify({ phoneE164, delay }),
    }),

  services: () =>
    call<{
      services: ServiceOption[];
      addOns: AddOnOption[];
      productSupplyOptions: ProductSupplyOption[];
      frequencyRules: FrequencyRule[];
    }>('/api/v1/services'),

  context: () => call<CustomerContext>('/api/v1/customer/context'),

  updateProfile: (input: { firstName?: string; lastName?: string; email?: string }) =>
    call<{ firstName: string | null; lastName: string | null; email: string | null }>(
      '/api/v1/account/profile',
      { method: 'PATCH', body: JSON.stringify(input) },
    ),

  autocomplete: (q: string, sessionId?: string) =>
    call<{ sessionId: string; suggestions: { placeId: string; primaryText: string; secondaryText: string }[] }>(
      `/api/v1/address/autocomplete?q=${encodeURIComponent(q)}${sessionId ? `&sessionId=${sessionId}` : ''}`,
    ),

  selectAddress: (placeId: string, sessionId: string, unit?: string) =>
    call<{ address: SavedAddress; travel: { distanceKm: number; durationMinutes: number }; guest?: boolean }>(
      '/api/v1/address/select',
      { method: 'POST', body: JSON.stringify({ placeId, sessionId, unit }) },
    ),

  /**
   * Note what is NOT sent: no total, no tax, no distance. The server resolves
   * distance from addressId and prices everything itself.
   */
  quote: (input: {
    serviceOptionId: string;
    frequency: string;
    productSupplyOption?: string;
    addressId?: string;
    /** Guest selection: the server derives distance from the place. */
    placeId?: string;
    addOns?: { id: string; quantity: number }[];
    extraCleaner?: boolean;
    promotionCode?: string;
    /** Visit start: weekday promotions price from this day. */
    startAt?: string;
  }) => call<{ quote: Quote }>('/api/v1/quotes', { method: 'POST', body: JSON.stringify(input) }),

  emailSignup: (email: string, locale: string) =>
    call<{ ok: boolean; promoCode: string; discountCents: number }>('/api/v1/leads/email-signup', {
      method: 'POST',
      body: JSON.stringify({ email, consent: true, locale }),
    }),

  availability: (serviceOptionId: string, date: string, extraCleaner = false) =>
    call<{ date: string; slots: Slot[] }>(
      `/api/v1/availability?serviceOptionId=${encodeURIComponent(serviceOptionId)}&date=${date}${extraCleaner ? '&extraCleaner=1' : ''}`,
    ),

  createHold: (quoteId: string, startAt: string, idempotencyKey: string) =>
    call<{ hold: Hold }>('/api/v1/booking-holds', {
      method: 'POST',
      body: JSON.stringify({ quoteId, startAt }),
      idempotencyKey,
    }),

  paymentConfig: (bookingId?: string, quoteId?: string) =>
    call<PaymentConfig>(
      `/api/v1/payment-config${bookingId ? `?bookingId=${encodeURIComponent(bookingId)}` : quoteId ? `?quoteId=${encodeURIComponent(quoteId)}` : ''}`,
    ),

  /** Re-check promotion eligibility BEFORE any Stripe object is created. */
  revalidate: (quoteId: string) =>
    call<{ status: 'VALID'; quoteId: string; grandTotalCents: number }>(
      `/api/v1/quotes/${quoteId}/revalidate`,
      { method: 'POST' },
    ),

  quoteById: (id: string) => call<{ quote: Quote }>(`/api/v1/quotes/${id}`),

  setupIntent: (idempotencyKey: string) =>
    call<{ clientSecret: string; paymentId: string }>('/api/v1/payments/setup-intent', {
      method: 'POST',
      body: JSON.stringify({}),
      idempotencyKey,
    }),

  createBooking: (
    input: {
      holdId: string;
      quoteId: string;
      addressId: string;
      paymentChoice?: 'card' | 'interac';
      serviceDetails?: {
        propertyType: string;
        propertySize?: string | null;
        isShortTermRental: boolean;
        bedrooms: number;
        bathrooms: number;
        serviceNotes?: string;
      };
    },
    idempotencyKey: string,
  ) =>
    call<{ booking: Booking }>('/api/v1/bookings', {
      method: 'POST',
      body: JSON.stringify(input),
      idempotencyKey,
    }),

  paymentIntent: (bookingId: string, idempotencyKey: string) =>
    call<{
      amountDueNowCents: number;
      policy: string;
      clientSecret: string | null;
      paymentId: string | null;
      bookingTotalCents: number | null;
      remainingBalanceCents: number | null;
      message: string | null;
    }>('/api/v1/payments/payment-intent', {
      method: 'POST',
      body: JSON.stringify({ bookingId }),
      idempotencyKey,
    }),

  payment: (id: string) =>
    call<{ payment: { id: string; status: string; requiresAction: boolean } }>(
      `/api/v1/payments/${id}`,
    ),
};

/* ---------------- booking flow state ---------------- */

export type Step =
  | 'service'
  | 'identity'
  | 'welcome'
  | 'property'
  | 'products'
  | 'frequency'
  | 'address'
  | 'slots'
  | 'details'
  | 'checkout'
  | 'confirmation';

export interface BookingDraft {
  step: Step;
  serviceOptionId: string | null;
  propertyType: string | null;
  propertySize: string | null;
  isShortTermRental: boolean;
  bedrooms: number;
  bathrooms: number;
  productSupplyOption: string | null;
  frequency: string | null;
  addOns: Record<string, number>;
  /** Second employee taken by the client (Basic +$35/h, Deep +$45/h). */
  extraCleaner: boolean;
  addressId: string | null;
  /** Guest-selected place, in memory only — never persisted to storage. */
  addressPlaceId: string | null;
  addressSummary: string | null;
  slotStartAt: string | null;
  name: string;
  email: string;
  notes: string;
}

export const emptyDraft: BookingDraft = {
  step: 'service',
  serviceOptionId: null,
  propertyType: null,
  propertySize: null,
  isShortTermRental: false,
  bedrooms: 2,
  bathrooms: 1,
  productSupplyOption: null,
  frequency: null,
  addOns: {},
  extraCleaner: false,
  addressId: null,
  addressPlaceId: null,
  addressSummary: null,
  slotStartAt: null,
  name: '',
  email: '',
  notes: '',
};

const DRAFT_KEY = 'r2n_draft';

/**
 * The draft is shared browser storage, not a private authenticated session.
 * Persist only an explicit allowlist of non-identifying selections. In
 * particular, a street address, an address ID or a previous held slot must
 * never outlive the current in-memory booking flow.
 */
const RESUMABLE_STEPS: Step[] = [
  'service', 'identity', 'welcome', 'property', 'products', 'frequency', 'address',
];

function safeDraftSelections(d: Partial<BookingDraft>): Partial<BookingDraft> {
  const step: Step = d.step && RESUMABLE_STEPS.includes(d.step) ? d.step
    : d.step === 'slots' || d.step === 'details' || d.step === 'checkout'
      ? 'address'
      : 'service';
  const addOns = Object.fromEntries(
    Object.entries(d.addOns ?? {}).filter(([, quantity]) =>
      typeof quantity === 'number' && Number.isSafeInteger(quantity) && quantity > 0),
  );

  return {
    step,
    serviceOptionId: typeof d.serviceOptionId === 'string' ? d.serviceOptionId : null,
    propertyType: typeof d.propertyType === 'string' ? d.propertyType : null,
    propertySize: typeof d.propertySize === 'string' ? d.propertySize : null,
    isShortTermRental: d.isShortTermRental === true,
    bedrooms: Number.isSafeInteger(d.bedrooms) && (d.bedrooms ?? -1) >= 0 ? d.bedrooms : 2,
    bathrooms: Number.isSafeInteger(d.bathrooms) && (d.bathrooms ?? -1) >= 0 ? d.bathrooms : 1,
    productSupplyOption: typeof d.productSupplyOption === 'string' ? d.productSupplyOption : null,
    frequency: typeof d.frequency === 'string' ? d.frequency : null,
    addOns,
    extraCleaner: d.extraCleaner === true,
  };
}

export function saveDraft(d: BookingDraft): void {
  try {
    // Confirmation is terminal: never resurrect a finished booking.
    if (d.step === 'confirmation') {
      clearDraft();
      return;
    }
    localStorage.setItem(DRAFT_KEY, JSON.stringify(safeDraftSelections(d)));
  } catch {
    /* unavailable storage must not prevent booking */
  }
}

export function loadDraft(): Partial<BookingDraft> | null {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      clearDraft();
      return null;
    }
    const d = parsed as Partial<BookingDraft>;
    if (d.step === 'confirmation') {
      clearDraft();
      return null;
    }
    const safe = safeDraftSelections(d);
    // Rewrite legacy drafts that previously contained address text or PII.
    localStorage.setItem(DRAFT_KEY, JSON.stringify(safe));
    return safe;
  } catch {
    clearDraft();
    return null;
  }
}

export function clearDraft(): void {
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    /* ignore */
  }
}

/** Local YYYY-MM-DD in Toronto, for the availability endpoint. */
export function torontoDateKey(d: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Toronto',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function formatSlotTime(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', {
    timeZone: 'America/Toronto',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(iso));
}

export function formatSlotDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', {
    timeZone: 'America/Toronto',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
  }).format(new Date(iso));
}

/** Countdown against the SERVER's expiry. The client never invents one. */
export function remainingMs(expiresAt: string, now: number = Date.now()): number {
  return Math.max(0, new Date(expiresAt).getTime() - now);
}

export function formatCountdown(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** RFC 5545 TEXT values must escape delimiters and never introduce raw lines. */
function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

/** RFC 5545 folds content lines at 75 UTF-8 octets, not 75 JS characters. */
function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  let result = '';
  let octets = 0;
  for (const char of line) {
    const size = encoder.encode(char).byteLength;
    if (octets + size > 75) {
      result += '\r\n ';
      octets = 1; // The continuation space counts toward the 75-octet limit.
    }
    result += char;
    octets += size;
  }
  return result;
}

/** Build a calendar file from the PERSISTED booking, never a held time. */
export function buildIcs(booking: Booking, summary: string, location: string): string {
  const stamp = (iso: string) => new Date(iso).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//R2NETTE//Booking//EN',
    'BEGIN:VEVENT',
    `UID:${encodeURIComponent(booking.bookingNumber)}@r2nette.ca`,
    `DTSTAMP:${stamp(new Date().toISOString())}`,
    `DTSTART:${stamp(booking.startAt)}`,
    `DTEND:${stamp(booking.endAt)}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(location)}`,
    `DESCRIPTION:R2NETTE booking ${escapeIcsText(booking.bookingNumber)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].map(foldIcsLine).join('\r\n');
}
