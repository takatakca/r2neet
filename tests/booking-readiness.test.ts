import { describe, it, expect } from 'vitest';
import { dispatchOrigin } from '../src/scheduling/dispatch-origin.js';
import {
  assessDispatchOrigin,
  probeBookingReadiness,
  summarizeReadiness,
} from '../src/scheduling/booking-readiness.js';
import type { StaffMember } from '../src/scheduling/availability.js';
import { SERVICES } from '../src/data/catalogue.js';

const NOW = new Date('2026-12-14T15:00:00Z'); // Monday 10:00 in Toronto

function cleaner(id: string, opts: Partial<StaffMember> = {}): StaffMember {
  return {
    id,
    displayName: id,
    active: true,
    skills: [],
    // Monday to Friday, 08:00 to 17:00 local.
    weeklyAvailability: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, startMinute: 480, endMinute: 1020 })),
    ...opts,
  };
}

describe('dispatch origin', () => {
  it('keeps a correct Montréal origin as typed', () => {
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '45.5', BUSINESS_ORIGIN_LNG: '-73.6' })).toEqual({
      latitude: 45.5,
      longitude: -73.6,
    });
  });

  it('turns a positive west longitude into a negative one', () => {
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '45.5', BUSINESS_ORIGIN_LNG: '73.6' })).toEqual({
      latitude: 45.5,
      longitude: -73.6,
    });
  });

  it('untangles swapped fields, with or without the sign', () => {
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '-73.6', BUSINESS_ORIGIN_LNG: '45.5' })).toEqual({
      latitude: 45.5,
      longitude: -73.6,
    });
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '73.6', BUSINESS_ORIGIN_LNG: '45.5' })).toEqual({
      latitude: 45.5,
      longitude: -73.6,
    });
  });

  it('returns nothing when a field is blank and the raw numbers when nothing fits', () => {
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '45.5' })).toBeUndefined();
    expect(dispatchOrigin({ BUSINESS_ORIGIN_LAT: '48.8', BUSINESS_ORIGIN_LNG: '2.3' })).toEqual({
      latitude: 48.8,
      longitude: 2.3,
    });
  });
});

describe('dispatch origin readiness', () => {
  it('names each way the origin can be wrong', () => {
    expect(assessDispatchOrigin({}).status).toBe('MISSING');
    expect(assessDispatchOrigin({ BUSINESS_ORIGIN_LAT: 'x', BUSINESS_ORIGIN_LNG: 'y' }).status).toBe('INVALID');
    const paris = assessDispatchOrigin({ BUSINESS_ORIGIN_LAT: '48.8', BUSINESS_ORIGIN_LNG: '2.3' });
    expect(paris.status).toBe('OUTSIDE_SERVICE_AREA');
    expect(paris.detail).toMatch(/No route to that address/);
  });

  it('reports a corrected origin as OK and says it was corrected', () => {
    const r = assessDispatchOrigin({ BUSINESS_ORIGIN_LAT: '45.5', BUSINESS_ORIGIN_LNG: '73.6' });
    expect(r.status).toBe('OK');
    expect(r.detail).toMatch(/corrected/);
    expect(assessDispatchOrigin({ BUSINESS_ORIGIN_LAT: '45.5', BUSINESS_ORIGIN_LNG: '-73.6' }).detail).not.toMatch(
      /corrected/,
    );
  });
});

describe('booking readiness probe', () => {
  const online = SERVICES.filter((s) => s.active);

  it('explains an empty Time step when no cleaner exists', () => {
    const rows = probeBookingReadiness({ services: online, staff: [], busy: [], now: NOW });
    const bookable = rows.filter((r) => r.blocker !== 'QUOTE_ONLY');
    expect(bookable.length).toBeGreaterThan(0);
    expect(bookable.every((r) => r.blocker === 'NO_CLEANERS' && r.firstOpenDate === null)).toBe(true);
    const s = summarizeReadiness(rows);
    expect(s.ready).toBe(false);
    expect(s.open).toBe(0);
    expect(s.detail).toMatch(/Add cleaners/);
  });

  it('separates "cleaners exist" from "cleaners have hours"', () => {
    const staff = [cleaner('a', { weeklyAvailability: [] }), cleaner('b', { weeklyAvailability: [] })];
    const rows = probeBookingReadiness({ services: online, staff, busy: [], now: NOW });
    expect(rows.filter((r) => r.blocker !== 'QUOTE_ONLY').every((r) => r.blocker === 'NO_WEEKLY_HOURS')).toBe(
      true,
    );
    expect(summarizeReadiness(rows).detail).toMatch(/weekly hours/);
  });

  it('needs a full crew for two-cleaner services', () => {
    const rows = probeBookingReadiness({ services: online, staff: [cleaner('solo')], busy: [], now: NOW });
    const oneCleaner = rows.find((r) => r.serviceId === 'svc_basic_1x3')!;
    const twoCleaners = rows.find((r) => r.serviceId === 'svc_basic_2x3')!;
    expect(oneCleaner.blocker).toBeNull();
    expect(oneCleaner.firstOpenDate).toMatch(/^2026-12-1[4-9]$/);
    expect(twoCleaners.blocker).toBe('NOT_ENOUGH_QUALIFIED');
    expect(summarizeReadiness(rows).ready).toBe(false);
  });

  it('is ready when two cleaners have weekday hours, using the same engine as the booking page', () => {
    const rows = probeBookingReadiness({
      services: online,
      staff: [cleaner('a'), cleaner('b')],
      busy: [],
      now: NOW,
    });
    const s = summarizeReadiness(rows);
    expect(s.ready).toBe(true);
    expect(s.open).toBe(s.bookable);
    expect(s.detail).toMatch(/next 30 days/);
  });

  it('skips services that are priced by quote instead of blocking on them', () => {
    const quoteOnly = SERVICES.filter((s) => s.active && s.appointmentDurationMinutes === null);
    if (quoteOnly.length === 0) return;
    const rows = probeBookingReadiness({ services: online, staff: [cleaner('a'), cleaner('b')], busy: [], now: NOW });
    for (const q of quoteOnly) {
      expect(rows.find((r) => r.serviceId === q.id)!.blocker).toBe('QUOTE_ONLY');
    }
    expect(summarizeReadiness(rows).ready).toBe(true);
  });

  it('reports a window that is fully booked as NO_OPEN_SLOT', () => {
    const staff = [cleaner('a'), cleaner('b')];
    const busy = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29].flatMap(
      (day) =>
        staff.map((s) => ({
          staffId: s.id,
          startUtc: new Date(NOW.getTime() + (day - 1) * 86_400_000),
          endUtc: new Date(NOW.getTime() + (day + 1) * 86_400_000),
          kind: 'BOOKING' as const,
          bookingId: `b-${s.id}-${day}`,
        })),
    );
    const rows = probeBookingReadiness({ services: online, staff, busy, now: NOW });
    expect(rows.find((r) => r.serviceId === 'svc_basic_1x3')!.blocker).toBe('NO_OPEN_SLOT');
  });
});
