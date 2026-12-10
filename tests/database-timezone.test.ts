import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { PrismaClient } from '@prisma/client';
import { BillingScheduler } from '../src/payments/billing-scheduler.js';
import { PaymentService } from '../src/payments/payment-service.js';
import { FakeStripeProvider } from '../src/payments/stripe-provider.js';
import { CallbackService } from '../src/callbacks/callback-service.js';
import { assertDestructiveAllowed } from '../src/db/safety.js';

/**
 * The workers' claim queries are raw SQL. Prisma binds a Date there as
 * `timestamptz`, while the columns are `timestamp(3)` holding UTC wall-clock
 * time, so PostgreSQL converts with the session's TimeZone. On a database set
 * to Montréal time (a managed PostgreSQL can be), charges and "call me"
 * dials were claimed five hours late — found 2026-12-08 when the billing
 * suite failed only on a Montréal-time test database.
 *
 * Each test talks to the database through a connection whose TimeZone is
 * America/Toronto (libpq `options`), without changing the database itself.
 */

const URL = process.env.TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;

function montrealSession(url: string): string {
  const u = new globalThis.URL(url);
  u.searchParams.set('options', '-c TimeZone=America/Toronto');
  return u.toString();
}

d('claims do not depend on the database time zone', () => {
  let prisma: PrismaClient;
  let customerId: string;

  beforeAll(async () => {
    assertDestructiveAllowed(process.env);
    prisma = new PrismaClient({ datasources: { db: { url: montrealSession(URL!) } } });
    await prisma.$connect();
    const rows = await prisma.$queryRaw<{ tz: string }[]>`SELECT current_setting('TimeZone') AS tz`;
    expect(rows[0]?.tz).toBe('America/Toronto');
  });
  afterAll(async () => {
    await prisma.$disconnect();
  });

  beforeEach(async () => {
    await prisma.billingAttempt.deleteMany();
    await prisma.callbackRequest.deleteMany();
    customerId = (await prisma.customer.create({ data: { firstName: 'Fuseau' } })).id;
  });

  it('claims a charge that came due a second ago, and leases it from now', async () => {
    const now = new Date();
    const billing = new BillingScheduler(
      prisma,
      new PaymentService(prisma, new FakeStripeProvider()),
      () => now,
    );
    await prisma.billingAttempt.create({
      data: {
        bookingId: 'tz-booking',
        customerId,
        attemptNumber: 1,
        amountCents: 10000,
        status: 'SCHEDULED',
        scheduledFor: new Date(now.getTime() - 1000),
      },
    });
    const claimed = await billing.claimNext('tz-worker', 120_000);
    expect(claimed).not.toBeNull();
    expect(claimed!.startedAt!.getTime()).toBe(now.getTime());
    expect(claimed!.claimedUntil!.getTime()).toBe(now.getTime() + 120_000);
  });

  it('does not claim a charge due in an hour', async () => {
    const now = new Date();
    const billing = new BillingScheduler(
      prisma,
      new PaymentService(prisma, new FakeStripeProvider()),
      () => now,
    );
    await prisma.billingAttempt.create({
      data: {
        bookingId: 'tz-booking-later',
        customerId,
        attemptNumber: 1,
        amountCents: 10000,
        status: 'SCHEDULED',
        scheduledFor: new Date(now.getTime() + 3_600_000),
      },
    });
    expect(await billing.claimNext('tz-worker')).toBeNull();
  });

  it('claims a call-me request that is due, not one five hours out', async () => {
    const now = new Date();
    const callbacks = new CallbackService(prisma, null, () => now);
    const due = await prisma.callbackRequest.create({
      data: {
        phoneE164: '+15145550101',
        status: 'QUEUED',
        requestedFor: new Date(now.getTime() - 1000),
      },
    });
    await prisma.callbackRequest.create({
      data: {
        phoneE164: '+15145550102',
        status: 'QUEUED',
        requestedFor: new Date(now.getTime() + 4 * 3_600_000),
      },
    });
    const first = await callbacks.claimNext('tz-worker', 60_000);
    expect(first?.id).toBe(due.id);
    expect(first!.claimedUntil!.getTime()).toBe(now.getTime() + 60_000);
    expect(await callbacks.claimNext('tz-worker-2')).toBeNull();
  });
});
