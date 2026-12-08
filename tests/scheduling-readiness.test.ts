import { describe, it, expect } from 'vitest';
import { SERVICES } from '../src/data/catalogue.js';
import type { StaffBusy, StaffMember } from '../src/scheduling/availability.js';
import { findAvailableSlots, localToUtc } from '../src/scheduling/availability.js';
import {
  assessCapacity,
  formatCapacityReport,
  isSchedulable,
  summarizeAvailability,
  torontoDateKeys,
} from '../src/scheduling/readiness.js';

/**
 * Issue #73: production offered zero times for every service and day, and
 * nothing said why. These tests pin the diagnosis and the public-log text.
 */

// Saturday 2026-12-05, 22:45 in Montréal.
const NOW = new Date('2026-12-06T03:45:00Z');
const svc = (id: string) => SERVICES.find((s) => s.id === id)!;

const weekdays8to17 = [1, 2, 3, 4, 5].map((weekday) => ({
  weekday,
  startMinute: 8 * 60,
  endMinute: 17 * 60,
}));

const cleaner = (id: string, over: Partial<StaffMember> = {}): StaffMember => ({
  id,
  displayName: `Private ${id}`,
  active: true,
  skills: [],
  weeklyAvailability: weekdays8to17,
  ...over,
});

describe('torontoDateKeys', () => {
  it('starts on the local day, not the UTC day', () => {
    // 03:45 UTC on the 6th is still the 5th in Montréal.
    expect(torontoDateKeys(NOW, 3)).toEqual(['2026-12-05', '2026-12-06', '2026-12-07']);
  });

  it('does not skip a date across the spring-forward night', () => {
    // 23:30 EST on 2026-03-07; clocks go forward early on the 8th.
    const lateEvening = new Date('2026-03-08T04:30:00Z');
    expect(torontoDateKeys(lateEvening, 3)).toEqual(['2026-03-07', '2026-03-08', '2026-03-09']);
  });

  it('crosses a month end', () => {
    expect(torontoDateKeys(new Date('2026-12-30T17:00:00Z'), 4)).toEqual([
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
    ]);
  });
});

describe('assessCapacity', () => {
  it('reports NO_ACTIVE_STAFF for an empty roster (the production state of #73)', () => {
    const r = assessCapacity({ services: SERVICES, staff: [], busy: [], now: NOW });
    expect(r.diagnosis).toBe('NO_ACTIVE_STAFF');
    expect(r.activeStaff).toBe(0);
    expect(r.bookableServices).toBe(0);
    expect(r.services.every((s) => s.bookableSlots === 0)).toBe(true);
  });

  it('ignores inactive cleaners', () => {
    const r = assessCapacity({
      services: SERVICES,
      staff: [cleaner('a', { active: false })],
      busy: [],
      now: NOW,
    });
    expect(r.diagnosis).toBe('NO_ACTIVE_STAFF');
  });

  it('reports NO_WEEKLY_HOURS when cleaners exist without hours', () => {
    const r = assessCapacity({
      services: SERVICES,
      staff: [cleaner('a', { weeklyAvailability: [] })],
      busy: [],
      now: NOW,
    });
    expect(r.diagnosis).toBe('NO_WEEKLY_HOURS');
    expect(r.activeStaff).toBe(1);
    expect(r.staffWithHours).toBe(0);
  });

  it('is OK with one weekday cleaner, and only one-cleaner services open', () => {
    const r = assessCapacity({ services: SERVICES, staff: [cleaner('a')], busy: [], now: NOW });
    expect(r.diagnosis).toBe('OK');
    const one = r.services.find((s) => s.serviceOptionId === 'svc_basic_1x3')!;
    const two = r.services.find((s) => s.serviceOptionId === 'svc_basic_2x3')!;
    expect(one.bookableSlots).toBeGreaterThan(0);
    // Mon–Fri in the 14 days from Sat 5 Dec: 7–11 and 14–18 Dec.
    expect(one.bookableDays).toBe(10);
    expect(two.bookableSlots).toBe(0);
    expect(two.qualifiedWithHours).toBe(1);
  });

  it('counts the same times as the public availability route', () => {
    const staff = [cleaner('a'), cleaner('b')];
    const r = assessCapacity({ services: SERVICES, staff, busy: [], now: NOW });
    const direct = torontoDateKeys(NOW, 14).reduce(
      (n, dateKey) =>
        n +
        findAvailableSlots({
          service: svc('svc_basic_2x3'),
          dateKey,
          staff,
          busy: [],
          now: NOW,
          preferredStaffId: null,
        }).length,
      0,
    );
    expect(r.services.find((s) => s.serviceOptionId === 'svc_basic_2x3')!.bookableSlots).toBe(direct);
  });

  it('reports NOT_ENOUGH_QUALIFIED_STAFF when skills exclude every service', () => {
    const r = assessCapacity({
      services: SERVICES.filter((s) => s.id === 'svc_basic_2x3'),
      staff: [cleaner('a'), cleaner('b', { skills: ['svc_carpet'] })],
      busy: [],
      now: NOW,
    });
    expect(r.diagnosis).toBe('NOT_ENOUGH_QUALIFIED_STAFF');
  });

  it('reports HOURS_FIT_NO_APPOINTMENT when the hours are too short for any visit', () => {
    const r = assessCapacity({
      services: SERVICES,
      staff: [
        cleaner('a', {
          weeklyAvailability: [1, 2, 3, 4, 5].map((weekday) => ({
            weekday,
            startMinute: 8 * 60,
            endMinute: 9 * 60 + 30,
          })),
        }),
      ],
      busy: [],
      now: NOW,
    });
    expect(r.diagnosis).toBe('HOURS_FIT_NO_APPOINTMENT');
  });

  it('reports FULLY_COMMITTED when time off covers every opening', () => {
    const start = localToUtc(2026, 12, 5, 0);
    const end = localToUtc(2026, 12, 20, 0);
    const busy: StaffBusy[] = [{ staffId: 'a', startUtc: start, endUtc: end, kind: 'TIME_OFF' }];
    const r = assessCapacity({ services: SERVICES, staff: [cleaner('a')], busy, now: NOW });
    expect(r.diagnosis).toBe('FULLY_COMMITTED');
  });

  it('skips quote-only services', () => {
    const r = assessCapacity({ services: SERVICES, staff: [], busy: [], now: NOW });
    expect(SERVICES.some((s) => !isSchedulable(s))).toBe(true);
    expect(r.services.map((s) => s.serviceOptionId)).not.toContain('svc_window');
  });
});

describe('formatCapacityReport', () => {
  it('prints counts and a diagnosis, never a cleaner name or id', () => {
    const staff = [cleaner('staff-uuid-1234', { displayName: 'Marie Secret' })];
    const lines = formatCapacityReport(
      assessCapacity({ services: SERVICES, staff, busy: [], now: NOW }),
    ).join('\n');
    expect(lines).toContain('active cleaners: 1');
    expect(lines).toContain('diagnosis: OK');
    expect(lines).not.toContain('Marie');
    expect(lines).not.toContain('staff-uuid-1234');
    // Working hours stay private: neither as clock times nor as minutes.
    for (const hidden of ['08:00', '17:00', '480', '1020']) expect(lines).not.toContain(hidden);
  });

  it('tells the owner what to do when the roster is empty', () => {
    const lines = formatCapacityReport(
      assessCapacity({ services: SERVICES, staff: [], busy: [], now: NOW }),
    ).join('\n');
    expect(lines).toContain('diagnosis: NO_ACTIVE_STAFF');
    expect(lines).toContain('/admin › Roster');
  });
});

describe('summarizeAvailability', () => {
  it('marks each day open or full with booleans only', () => {
    const dateKeys = torontoDateKeys(NOW, 7); // Sat 5 → Fri 11
    const days = summarizeAvailability({
      service: svc('svc_basic_1x3'),
      dateKeys,
      staff: [cleaner('a')],
      busy: [],
      now: NOW,
    });
    expect(days.map((d) => d.available)).toEqual([false, false, true, true, true, true, true]);
    expect(Object.keys(days[0]!).sort()).toEqual(['available', 'date']);
  });
});
