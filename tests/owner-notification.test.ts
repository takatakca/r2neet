import { describe, expect, it } from 'vitest';
import {
  NotificationService,
  FakeNotificationProvider,
  notifyOwnerNewBooking,
  notifyCustomerBookingConfirmed,
  ownerNotificationTargets,
  render,
} from '../src/notifications/notification-service.js';

/**
 * Owner order 2026-12-18: Matt is pinged on every new booking, email and
 * texto; the managing stays on our side. No real email/SMS is sent here —
 * fake providers only.
 */

function fakePrisma() {
  const rows: Record<string, unknown>[] = [];
  return {
    rows,
    notification: {
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (rows.some((r) => r.dedupeKey === data.dedupeKey)) {
          const e = new Error('unique') as Error & { code?: string };
          e.code = 'P2002';
          // NotificationService checks PrismaClientKnownRequestError; a plain
          // error would rethrow, so mimic via prototype name check fallback:
          throw Object.assign(e, { name: 'PrismaClientKnownRequestError' });
        }
        const row = { id: `n${rows.length + 1}`, attempts: 0, ...data };
        rows.push(row);
        return row;
      },
      update: async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const row = rows.find((r) => r.id === where.id)!;
        Object.assign(row, data);
        return row;
      },
      findMany: async () => [],
    },
    customer: { findUnique: async () => null },
  };
}

const vars = {
  bookingNumber: 'R2N-2026-0001',
  service: 'Femme de ménage — 3 h (équipe interne prévue : 1)',
  when: 'samedi 19 décembre 2026 à 10 h 00',
  address: '6280 Av. Somerled, Montréal, QC',
  customer: 'Cliente Test · cliente@example.com',
  amount: '126.47 $ CAD',
  payment: 'Virement Interac en attente',
};

describe('owner new-booking alert', () => {
  it('defaults email to the business inbox and invents no SMS number', () => {
    expect(ownerNotificationTargets({})).toEqual({
      email: 'r2nette.ca@gmail.com',
      sms: null,
    });
    expect(
      ownerNotificationTargets({ OWNER_NOTIFY_EMAIL: 'matt@takatak.ca', OWNER_NOTIFY_SMS: '+15140000000' }),
    ).toEqual({ email: 'matt@takatak.ca', sms: '+15140000000' });
  });

  it('renders service, when, address, customer, amount, payment, reference', () => {
    const m = render('OWNER_NEW_BOOKING', 'fr', vars);
    expect(m.subject).toContain('R2N-2026-0001');
    for (const part of [vars.service, vars.when, vars.address, vars.customer, vars.amount, vars.payment]) {
      expect(m.body).toContain(part);
    }
  });

  it('emails the owner and texts only when a number is configured', async () => {
    const prisma = fakePrisma();
    const email = new FakeNotificationProvider('EMAIL');
    const sms = new FakeNotificationProvider('SMS');
    const svc = new NotificationService(prisma as never, { EMAIL: email, SMS: sms });

    const noSms = await notifyOwnerNewBooking(svc, { bookingId: 'b1', vars }, {});
    expect(noSms.email.sent).toBe(true);
    expect(noSms.sms).toBeNull();
    expect(email.sent[0]!.to).toBe('r2nette.ca@gmail.com');
    expect(sms.sent).toHaveLength(0);

    const withSms = await notifyOwnerNewBooking(
      svc,
      { bookingId: 'b2', vars },
      { OWNER_NOTIFY_SMS: '+15140000000' },
    );
    expect(withSms.email.sent).toBe(true);
    expect(withSms.sms?.sent).toBe(true);
    expect(sms.sent[0]!.to).toBe('+15140000000');
    expect(sms.sent[0]!.message.body).toContain('Virement Interac en attente');
  });

  it('records SUPPRESSED instead of faking a send when unconfigured', async () => {
    const prisma = fakePrisma();
    const svc = new NotificationService(prisma as never, {});
    const res = await notifyOwnerNewBooking(svc, { bookingId: 'b3', vars }, {});
    expect(res.email).toEqual({ sent: false, reason: 'NOT_CONFIGURED' });
    expect(prisma.rows[0]!.status).toBe('SUPPRESSED');
  });
});

describe('customer booking confirmation (Matt 2026-12-27)', () => {
  it('emails and texts the customer once, deduped per booking/channel', async () => {
    const prisma = fakePrisma();
    const email = new FakeNotificationProvider('EMAIL');
    const sms = new FakeNotificationProvider('SMS');
    const svc = new NotificationService(prisma as never, { EMAIL: email, SMS: sms });
    const input = {
      bookingId: 'b-client-1',
      customerId: 'c1',
      email: 'cliente@example.com',
      phoneE164: '+15140000000',
      locale: 'fr' as const,
      vars: { firstName: 'Cliente', bookingNumber: 'R2N-2026-0002', when: 'lundi', address: '6280 Somerled', amount: '129.92 $ CAD' },
    };
    const res = await notifyCustomerBookingConfirmed(svc, input);
    expect(res.email?.sent).toBe(true);
    expect(res.sms?.sent).toBe(true);
    expect(email.sent[0]!.to).toBe('cliente@example.com');
    expect(email.sent[0]!.message.subject).toContain('R2N-2026-0002');
    expect(sms.sent[0]!.to).toBe('+15140000000');
    expect(prisma.rows.map((r) => r.dedupeKey)).toEqual([
      'BOOKING_CONFIRMED:EMAIL:b-client-1',
      'BOOKING_CONFIRMED:SMS:b-client-1',
    ]);
  });

  it('records SUPPRESSED instead of faking a send when unconfigured', async () => {
    const prisma = fakePrisma();
    const svc = new NotificationService(prisma as never, {});
    const res = await notifyCustomerBookingConfirmed(svc, {
      bookingId: 'b-client-2', customerId: 'c2', email: 'a@example.com', phoneE164: null,
      vars: { bookingNumber: 'R2N-2026-0003' },
    });
    expect(res.email).toEqual({ sent: false, reason: 'NOT_CONFIGURED' });
    expect(res.sms).toBeNull();
    expect(prisma.rows[0]!.status).toBe('SUPPRESSED');
  });
});
