import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import { assertDestructiveAllowed } from '../src/db/safety.js';
import { enqueueCustomerProfile } from '../src/integrations/takatak-sync.js';
import {
  checkSyncEnvironment,
  runSyncPreflight,
} from '../src/integrations/takatak-sync-preflight.js';

const GOOD_ENV = {
  TAKATAK_R2NETTE_SYNC_URL: 'https://takatak.ca/api/integrations/r2nette/events',
  TAKATAK_R2NETTE_SYNC_CLIENT_ID: 'r2nette',
  TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET: 'q7Vx2mLp9ZrTb4NcKd8WfHs1YgJe6UaX',
};

describe('sync environment checks', () => {
  const byKey = (env: Record<string, string | undefined>) =>
    Object.fromEntries(checkSyncEnvironment(env).map((c) => [c.key, c]));

  it('passes a complete HTTPS configuration', () => {
    const c = byKey(GOOD_ENV);
    expect(c['receiver-url']!.ok && c['client-id']!.ok && c['webhook-secret']!.ok).toBe(true);
  });

  it('flags every missing piece without inventing defaults', () => {
    const c = byKey({});
    expect(c['receiver-url']!.ok).toBe(false);
    expect(c['client-id']!.ok).toBe(false);
    expect(c['webhook-secret']!.ok).toBe(false);
  });

  it('refuses plain HTTP, embedded credentials and a weak secret', () => {
    expect(byKey({ ...GOOD_ENV, TAKATAK_R2NETTE_SYNC_URL: 'http://takatak.ca/x' })['receiver-url']!.ok).toBe(false);
    expect(
      byKey({ ...GOOD_ENV, TAKATAK_R2NETTE_SYNC_URL: 'https://u:p@takatak.ca/x' })['receiver-url']!.ok,
    ).toBe(false);
    expect(byKey({ ...GOOD_ENV, TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' })['webhook-secret']!.ok).toBe(false);
  });

  it('never repeats a secret value in its output', () => {
    const text = JSON.stringify(checkSyncEnvironment(GOOD_ENV));
    expect(text).not.toContain(GOOD_ENV.TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET);
  });
});

const suite = process.env.TEST_DATABASE_URL ? describe : describe.skip;
suite('sync activation preflight (real PostgreSQL)', () => {
  let prisma: PrismaClient;

  beforeAll(async () => {
    assertDestructiveAllowed(process.env);
    prisma = new PrismaClient({ datasources: { db: { url: process.env.TEST_DATABASE_URL } } });
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "TakatakSyncEvent", "Customer" CASCADE');
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    await prisma.$executeRawUnsafe('TRUNCATE "TakatakSyncEvent", "Customer" CASCADE');
  });

  async function customer(opts: { verified: boolean }) {
    const id = randomUUID();
    return prisma.customer.create({
      data: {
        id,
        email: `${id}@example.test`,
        emailVerifiedAt: opts.verified ? new Date() : null,
        firstName: 'Test',
        lastName: 'Customer',
      },
    });
  }

  const check = (r: Awaited<ReturnType<typeof runSyncPreflight>>, key: string) =>
    r.checks.find((c) => c.key === key)!;

  it('is ready on an empty database with a complete configuration, while the sender is still off', async () => {
    const r = await runSyncPreflight(prisma, { ...GOOD_ENV, TAKATAK_R2NETTE_SYNC_ENABLED: 'false' });
    expect(r.ready).toBe(true);
    expect(r.senderEnabled).toBe(false);
  });

  it('is not ready without configuration, whatever the data says', async () => {
    const r = await runSyncPreflight(prisma, {});
    expect(r.ready).toBe(false);
    expect(check(r, 'receiver-url').ok).toBe(false);
  });

  it('blocks until every customer has been backfilled into the outbox', async () => {
    const c = await customer({ verified: true });
    const before = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(before, 'backfill').ok).toBe(false);
    expect(before.ready).toBe(false);

    await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    const after = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(after, 'backfill').ok).toBe(true);
    expect(after.outbox.PENDING).toBe(1);
    expect(after.ready).toBe(true);
  });

  it('leaves unattempted pending events alone: the backfill refreshes them in place', async () => {
    const c = await customer({ verified: true });
    await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    const r = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(r, 'legacy-identity').ok).toBe(true);
    expect(r.legacyIdentity).toEqual([]);
  });

  it('blocks when an already-delivered event cannot prove the verified email', async () => {
    const c = await customer({ verified: true });
    const event = await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    // Simulate a legacy event: sent before email proof existed.
    const payload = event.payload as Record<string, unknown>;
    await prisma.takatakSyncEvent.update({
      where: { id: event.id },
      data: {
        status: 'DELIVERED',
        attempts: 1,
        deliveredAt: new Date(),
        payload: { ...payload, verifiedFields: [] } as never,
      },
    });
    const r = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(r, 'legacy-identity').ok).toBe(false);
    expect(r.legacyIdentity).toEqual([{ status: 'DELIVERED', affectedEvents: 1, affectedCustomers: 1 }]);
    expect(r.ready).toBe(false);
  });

  it('accepts a delivered event that already carries the matching email proof', async () => {
    const c = await customer({ verified: true });
    const event = await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    await prisma.takatakSyncEvent.update({
      where: { id: event.id },
      data: { status: 'DELIVERED', attempts: 1, deliveredAt: new Date() },
    });
    const r = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(r, 'legacy-identity').ok).toBe(true);
    expect(r.ready).toBe(true);
  });

  it('ignores customers whose email was never verified', async () => {
    const c = await customer({ verified: false });
    const event = await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    await prisma.takatakSyncEvent.update({
      where: { id: event.id },
      data: { status: 'DELIVERED', attempts: 1, deliveredAt: new Date() },
    });
    expect(check(await runSyncPreflight(prisma, GOOD_ENV), 'legacy-identity').ok).toBe(true);
  });

  it('warns about dead events without blocking', async () => {
    const c = await customer({ verified: true });
    const event = await enqueueCustomerProfile(prisma, c.id, 'PROFILE_UPDATED');
    await prisma.takatakSyncEvent.update({ where: { id: event.id }, data: { status: 'DEAD', attempts: 9 } });
    const r = await runSyncPreflight(prisma, GOOD_ENV);
    expect(check(r, 'dead-events').ok).toBe(false);
    expect(check(r, 'dead-events').blocking).toBe(false);
  });
});
