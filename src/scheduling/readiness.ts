import type { ServiceOption } from '../domain/types.js';
import {
  findAvailableSlots,
  localDateKey,
  staffIsQualified,
  type StaffBusy,
  type StaffMember,
} from './availability.js';

/**
 * Scheduling capacity: can a customer book anything at all?
 *
 * Issue #73 (2026-12-05): every service returned zero times for every day in
 * production, and nothing told the owner why. A booking page with no times
 * looks broken to a customer and silent to the owner. This module answers the
 * question with counts only — never a name, an id, an email or a working hour
 * — so the answer can be printed in public CI logs and shown to customers.
 *
 * It reuses `findAvailableSlots` with the same defaults as the public
 * `/api/v1/availability` route, so "bookable here" means "bookable there".
 */

export type CapacityDiagnosis =
  /** At least one service has a bookable time in the window. */
  | 'OK'
  /** The roster has no active cleaner. */
  | 'NO_ACTIVE_STAFF'
  /** Active cleaners exist, but none has weekly hours. */
  | 'NO_WEEKLY_HOURS'
  /** No service has enough qualified cleaners with hours (skills or team size). */
  | 'NOT_ENOUGH_QUALIFIED_STAFF'
  /** Even with an empty calendar, the weekly hours fit no appointment. */
  | 'HOURS_FIT_NO_APPOINTMENT'
  /** Hours would fit, but bookings, holds or time off fill every one. */
  | 'FULLY_COMMITTED';

export interface ServiceCapacity {
  serviceOptionId: string;
  requiredStaffCount: number;
  /** Active cleaners allowed to do this service. */
  qualifiedStaff: number;
  /** Of those, how many have at least one weekly window. */
  qualifiedWithHours: number;
  /** Days in the window with at least one bookable time. */
  bookableDays: number;
  /** Bookable start times in the whole window. */
  bookableSlots: number;
}

export interface CapacityReport {
  fromDateKey: string;
  days: number;
  activeStaff: number;
  staffWithHours: number;
  services: ServiceCapacity[];
  /** Services with at least one bookable time in the window. */
  bookableServices: number;
  diagnosis: CapacityDiagnosis;
}

export interface DayAvailability {
  date: string;
  available: boolean;
}

/** True for services a customer can schedule online (fixed duration). */
export function isSchedulable(service: ServiceOption): boolean {
  return (
    service.active &&
    service.publiclyBookable &&
    service.durationMode !== 'QUOTE_REQUIRED' &&
    service.appointmentDurationMinutes !== null
  );
}

/**
 * Toronto calendar days starting with the day of `from`. Calendar
 * arithmetic, not "+24 hours": stepping a day of milliseconds from late
 * evening skips a date on the night clocks spring forward.
 */
export function torontoDateKeys(from: Date, days: number): string[] {
  const [y, m, d] = localDateKey(from).split('-').map(Number) as [number, number, number];
  const keys: string[] = [];
  for (let i = 0; i < days; i++) {
    const dt = new Date(Date.UTC(y, m - 1, d + i));
    keys.push(
      `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`,
    );
  }
  return keys;
}

/** Number of bookable start times per day, same rules as the public route. */
export function countSlotsByDay(input: {
  service: ServiceOption;
  dateKeys: string[];
  staff: StaffMember[];
  busy: StaffBusy[];
  now: Date;
}): number[] {
  return input.dateKeys.map(
    (dateKey) =>
      findAvailableSlots({
        service: input.service,
        dateKey,
        staff: input.staff,
        busy: input.busy,
        now: input.now,
        preferredStaffId: null,
      }).length,
  );
}

/**
 * Day-by-day "is anything open?" for one service. Booleans only: the
 * customer needs to know which days to skip, not how many cleaners we have.
 */
export function summarizeAvailability(input: {
  service: ServiceOption;
  dateKeys: string[];
  staff: StaffMember[];
  busy: StaffBusy[];
  now: Date;
}): DayAvailability[] {
  const counts = countSlotsByDay(input);
  return input.dateKeys.map((date, i) => ({ date, available: (counts[i] ?? 0) > 0 }));
}

export function assessCapacity(input: {
  services: ServiceOption[];
  staff: StaffMember[];
  busy: StaffBusy[];
  now: Date;
  days?: number;
}): CapacityReport {
  const days = input.days ?? 14;
  const dateKeys = torontoDateKeys(input.now, days);
  const active = input.staff.filter((s) => s.active);
  const withHours = active.filter((s) => s.weeklyAvailability.length > 0);
  const schedulable = input.services.filter(isSchedulable);

  const services: ServiceCapacity[] = schedulable.map((service) => {
    const qualified = active.filter((s) => staffIsQualified(s, service));
    const counts = countSlotsByDay({
      service,
      dateKeys,
      staff: active,
      busy: input.busy,
      now: input.now,
    });
    return {
      serviceOptionId: service.id,
      requiredStaffCount: service.requiredStaffCount,
      qualifiedStaff: qualified.length,
      qualifiedWithHours: qualified.filter((s) => s.weeklyAvailability.length > 0).length,
      bookableDays: counts.filter((n) => n > 0).length,
      bookableSlots: counts.reduce((a, n) => a + n, 0),
    };
  });

  const bookableServices = services.filter((s) => s.bookableSlots > 0).length;

  let diagnosis: CapacityDiagnosis;
  if (active.length === 0) diagnosis = 'NO_ACTIVE_STAFF';
  else if (withHours.length === 0) diagnosis = 'NO_WEEKLY_HOURS';
  else if (bookableServices > 0) diagnosis = 'OK';
  else if (!services.some((s) => s.qualifiedWithHours >= s.requiredStaffCount)) {
    diagnosis = 'NOT_ENOUGH_QUALIFIED_STAFF';
  } else {
    // Same check against an empty calendar: if nothing fits even then, the
    // weekly hours themselves are the problem, not the bookings.
    const fitsEmptyCalendar = schedulable.some((service) =>
      countSlotsByDay({ service, dateKeys, staff: active, busy: [], now: input.now }).some(
        (n) => n > 0,
      ),
    );
    diagnosis = fitsEmptyCalendar ? 'FULLY_COMMITTED' : 'HOURS_FIT_NO_APPOINTMENT';
  }

  return {
    fromDateKey: dateKeys[0]!,
    days,
    activeStaff: active.length,
    staffWithHours: withHours.length,
    services,
    bookableServices,
    diagnosis,
  };
}

/** What the owner should do next, in plain words. */
export const DIAGNOSIS_ADVICE: Record<CapacityDiagnosis, string> = {
  OK: 'Customers can book online.',
  NO_ACTIVE_STAFF:
    'No active cleaner on the roster, so customers see no times. Add the real cleaners in /admin › Roster.',
  NO_WEEKLY_HOURS:
    'Active cleaners have no weekly hours, so customers see no times. Set their weekly hours in /admin › Roster.',
  NOT_ENOUGH_QUALIFIED_STAFF:
    'No service has enough qualified cleaners with hours (check skills and team size in /admin › Roster).',
  HOURS_FIT_NO_APPOINTMENT:
    'Weekly hours exist but fit no appointment between 08:00 and 17:00 at least two hours from now. Widen the hours in /admin › Roster.',
  FULLY_COMMITTED:
    'Every opening in the window is taken by bookings, holds or time off.',
};

/**
 * Public-log text. Counts only; safe for a public repository's CI log.
 */
export function formatCapacityReport(r: CapacityReport): string[] {
  const lines = [
    `Scheduling capacity, ${r.days} days from ${r.fromDateKey} (America/Toronto):`,
    `  active cleaners: ${r.activeStaff}; with weekly hours: ${r.staffWithHours}; services bookable online: ${r.bookableServices}/${r.services.length}`,
  ];
  for (const s of r.services) {
    lines.push(
      `  ${s.serviceOptionId} (needs ${s.requiredStaffCount}): qualified ${s.qualifiedStaff}, with hours ${s.qualifiedWithHours}, open days ${s.bookableDays}, times ${s.bookableSlots}`,
    );
  }
  lines.push(`  diagnosis: ${r.diagnosis} — ${DIAGNOSIS_ADVICE[r.diagnosis]}`);
  return lines;
}
