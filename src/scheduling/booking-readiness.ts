import type { ServiceOption } from '../domain/types.js';
import {
  findAvailableSlots,
  localDateKey,
  staffIsQualified,
  type StaffBusy,
  type StaffMember,
} from './availability.js';
import { dispatchOrigin, inGreaterMontreal } from './dispatch-origin.js';

/**
 * Why can a customer not book online?
 *
 * Two production symptoms looked identical from the booking page and had
 * different causes: every address answering "No route to that address", and
 * an empty "Time" step for every day. This module answers both from real data
 * so the admin cutover page names the cause instead of the owner guessing.
 * Nothing here reads a secret or changes anything.
 */

export type OriginStatus = 'MISSING' | 'INVALID' | 'OUTSIDE_SERVICE_AREA' | 'OK';

export interface OriginReadiness {
  status: OriginStatus;
  detail: string;
}

/**
 * The dispatch origin as the Routes API will receive it, judged against the
 * Greater Montréal service area. A positive longitude or swapped coordinates
 * are corrected by `dispatchOrigin`; this reports when nothing sensible is
 * left to correct.
 */
export function assessDispatchOrigin(env: Record<string, string | undefined>): OriginReadiness {
  const lat = env.BUSINESS_ORIGIN_LAT?.trim();
  const lng = env.BUSINESS_ORIGIN_LNG?.trim();
  if (!lat || !lng) {
    return {
      status: 'MISSING',
      detail:
        'BUSINESS_ORIGIN_LAT and BUSINESS_ORIGIN_LNG are not set, so travel distance cannot be priced.',
    };
  }
  const origin = dispatchOrigin(env);
  if (!origin || !Number.isFinite(origin.latitude) || !Number.isFinite(origin.longitude)) {
    return { status: 'INVALID', detail: 'The dispatch origin is not a pair of numbers.' };
  }
  if (!inGreaterMontreal(origin.latitude, origin.longitude)) {
    return {
      status: 'OUTSIDE_SERVICE_AREA',
      detail:
        `The dispatch origin (${origin.latitude}, ${origin.longitude}) is outside Greater Montréal ` +
        '(about 45.5, -73.6). Every address would fail with "No route to that address".',
    };
  }
  const corrected =
    Number(lat) !== origin.latitude || Number(lng) !== origin.longitude;
  return {
    status: 'OK',
    detail: corrected
      ? `Dispatch origin ${origin.latitude}, ${origin.longitude} (sign or order corrected from the setting).`
      : `Dispatch origin ${origin.latitude}, ${origin.longitude}.`,
  };
}

export type ServiceBlocker =
  | 'QUOTE_ONLY'
  | 'NO_CLEANERS'
  | 'NO_WEEKLY_HOURS'
  | 'NOT_ENOUGH_QUALIFIED'
  | 'NO_OPEN_SLOT';

export interface ServiceReadiness {
  serviceId: string;
  name: string;
  /** First local day with a slot the customer would be offered, if any. */
  firstOpenDate: string | null;
  blocker: ServiceBlocker | null;
}

export interface ReadinessInput {
  services: ServiceOption[];
  staff: StaffMember[];
  busy: StaffBusy[];
  now: Date;
  /** How many local days ahead to look. The booking page shows 30. */
  days?: number;
}

/** Run the real slot engine for each bookable service over the coming days. */
export function probeBookingReadiness(input: ReadinessInput): ServiceReadiness[] {
  const { services, staff, busy, now } = input;
  const days = input.days ?? 30;
  const withHours = staff.filter((s) => s.active && s.weeklyAvailability.length > 0);

  return services
    .filter((s) => s.active)
    .map((service): ServiceReadiness => {
      const base = { serviceId: service.id, name: service.name.en };
      if (service.appointmentDurationMinutes === null) {
        return { ...base, firstOpenDate: null, blocker: 'QUOTE_ONLY' };
      }
      const activeStaff = staff.filter((s) => s.active);
      if (activeStaff.length === 0) return { ...base, firstOpenDate: null, blocker: 'NO_CLEANERS' };
      if (withHours.length === 0) return { ...base, firstOpenDate: null, blocker: 'NO_WEEKLY_HOURS' };
      const qualified = withHours.filter((s) => staffIsQualified(s, service));
      if (qualified.length < service.requiredStaffCount) {
        return { ...base, firstOpenDate: null, blocker: 'NOT_ENOUGH_QUALIFIED' };
      }
      for (let i = 0; i < days; i++) {
        const dateKey = localDateKey(new Date(now.getTime() + i * 86_400_000));
        const slots = findAvailableSlots({
          service,
          dateKey,
          staff,
          busy,
          now,
          preferredStaffId: null,
        });
        if (slots.length > 0) return { ...base, firstOpenDate: dateKey, blocker: null };
      }
      return { ...base, firstOpenDate: null, blocker: 'NO_OPEN_SLOT' };
    });
}

const BLOCKER_TEXT: Record<ServiceBlocker, string> = {
  QUOTE_ONLY: 'priced by quote, not scheduled online',
  NO_CLEANERS: 'no active cleaner. Add cleaners under Staff & Cleaners',
  NO_WEEKLY_HOURS: 'no cleaner has weekly hours. Set each cleaner\'s availability',
  NOT_ENOUGH_QUALIFIED: 'not enough qualified cleaners with weekly hours for this crew size',
  NO_OPEN_SLOT: 'every slot in the window is taken, too short for the job, or inside the lead time',
};

export interface ReadinessSummary {
  ready: boolean;
  bookable: number;
  open: number;
  detail: string;
}

/** One line for the cutover page. Quote-only services are not counted. */
export function summarizeReadiness(rows: ServiceReadiness[], days = 30): ReadinessSummary {
  const bookable = rows.filter((r) => r.blocker !== 'QUOTE_ONLY');
  const open = bookable.filter((r) => r.firstOpenDate !== null);
  if (bookable.length === 0) {
    return { ready: false, bookable: 0, open: 0, detail: 'No bookable service in the catalogue.' };
  }
  if (open.length === bookable.length) {
    const first = open.map((r) => r.firstOpenDate!).sort()[0];
    return {
      ready: true,
      bookable: bookable.length,
      open: open.length,
      detail: `All ${bookable.length} online services have a slot in the next ${days} days (earliest ${first}).`,
    };
  }
  const blocked = bookable.filter((r) => r.blocker !== null);
  const counts = new Map<ServiceBlocker, number>();
  for (const r of blocked) counts.set(r.blocker!, (counts.get(r.blocker!) ?? 0) + 1);
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
  return {
    ready: false,
    bookable: bookable.length,
    open: open.length,
    detail:
      `${open.length} of ${bookable.length} online services have a slot in the next ${days} days. ` +
      `Most common reason: ${BLOCKER_TEXT[top]}.`,
  };
}
