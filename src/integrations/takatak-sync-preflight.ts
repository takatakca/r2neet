import type { PrismaClient } from '@prisma/client';

/**
 * Read-only readiness gate for turning on the R2NETTE -> TAKATAK data sync.
 *
 * Enabling the sender is TAKATAK's call; this answers "is it safe to?" from
 * real data, so the call is made on evidence. Nothing here writes, and no
 * secret value is ever returned: configuration is reported as present, absent
 * or weak, never echoed.
 */

export interface PreflightCheck {
  key: string;
  /** A failed blocking check means: do not enable. */
  blocking: boolean;
  ok: boolean;
  detail: string;
}

export interface LegacyIdentityRow {
  status: string;
  affectedEvents: number;
  affectedCustomers: number;
}

export interface SyncPreflight {
  /** True only when every blocking check passed. Sender state is not judged. */
  ready: boolean;
  senderEnabled: boolean;
  checks: PreflightCheck[];
  outbox: Record<string, number>;
  legacyIdentity: LegacyIdentityRow[];
}

type Env = Record<string, string | undefined>;

function strongSecret(value: string): boolean {
  const v = value.trim();
  return v.length >= 32 && new Set(v).size >= 8;
}

/** Configuration the sender needs, checked without revealing any value. */
export function checkSyncEnvironment(env: Env): PreflightCheck[] {
  const url = env.TAKATAK_R2NETTE_SYNC_URL?.trim();
  const clientId = env.TAKATAK_R2NETTE_SYNC_CLIENT_ID?.trim();
  const secret = env.TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET?.trim();

  let urlOk = false;
  let urlDetail = 'TAKATAK_R2NETTE_SYNC_URL is not set.';
  if (url) {
    try {
      const parsed = new URL(url);
      urlOk = parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.search && !parsed.hash;
      urlDetail = urlOk
        ? `Receiver URL is a clean HTTPS URL on ${parsed.hostname}.`
        : 'TAKATAK_R2NETTE_SYNC_URL must be a clean HTTPS URL (no credentials, query or fragment).';
    } catch {
      urlDetail = 'TAKATAK_R2NETTE_SYNC_URL is not a valid URL.';
    }
  }

  return [
    { key: 'receiver-url', blocking: true, ok: urlOk, detail: urlDetail },
    {
      key: 'client-id',
      blocking: true,
      ok: Boolean(clientId),
      detail: clientId ? 'Client id is set.' : 'TAKATAK_R2NETTE_SYNC_CLIENT_ID is not set.',
    },
    {
      key: 'webhook-secret',
      blocking: true,
      ok: Boolean(secret) && strongSecret(secret!),
      detail: !secret
        ? 'TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET is not set.'
        : strongSecret(secret)
          ? 'Webhook secret is set and long enough.'
          : 'Webhook secret is too weak; use at least 32 high-entropy characters.',
    },
  ];
}

/**
 * Attempted profile events that cannot prove the customer's current verified
 * email. The V1 receiver resolves an existing source profile before trying a
 * verified-email match, so a later corrected event would not repair these.
 * Same query as docs/TAKATAK_INTEGRATION.md.
 */
export async function legacyIdentityRows(db: PrismaClient): Promise<LegacyIdentityRow[]> {
  const rows = await db.$queryRaw<
    { status: string; affected_events: bigint; affected_customers: bigint }[]
  >`
    SELECT
      e.status,
      COUNT(*) AS affected_events,
      COUNT(DISTINCT e."externalUserId") AS affected_customers
    FROM "TakatakSyncEvent" AS e
    JOIN "Customer" AS c ON c.id = e."externalUserId"
    WHERE e."eventType" IN (
      'CUSTOMER_REGISTERED',
      'PROFILE_UPDATED',
      'ADDRESS_UPDATED',
      'ACCOUNT_STATUS_UPDATED'
    )
      AND c.email IS NOT NULL
      AND c."emailVerifiedAt" IS NOT NULL
      AND (
        e.status IN ('RETRY', 'DELIVERED', 'DEAD')
        OR (
          e.status = 'PENDING'
          AND (
            e.attempts > 0
            OR e."claimedBy" IS NOT NULL
            OR e."claimedUntil" IS NOT NULL
          )
        )
      )
      AND NOT (
        COALESCE(e.payload->'verifiedFields', '[]'::jsonb) ? 'email'
        AND LOWER(BTRIM(COALESCE(e.payload->'collectedFields'->>'email', ''))) =
            LOWER(BTRIM(c.email))
      )
    GROUP BY e.status
    ORDER BY e.status`;
  return rows.map((r) => ({
    status: r.status,
    affectedEvents: Number(r.affected_events),
    affectedCustomers: Number(r.affected_customers),
  }));
}

export async function outboxCounts(db: PrismaClient): Promise<Record<string, number>> {
  const groups = await db.takatakSyncEvent.groupBy({ by: ['status'], _count: { _all: true } });
  return Object.fromEntries(groups.map((g) => [g.status, g._count._all]));
}

/** Customers with no queued event at all: the one-time backfill has not covered them. */
async function customersWithoutEvents(db: PrismaClient): Promise<number> {
  const rows = await db.$queryRaw<{ n: bigint }[]>`
    SELECT COUNT(*) AS n
    FROM "Customer" c
    WHERE NOT EXISTS (
      SELECT 1 FROM "TakatakSyncEvent" e WHERE e."externalUserId" = c.id
    )`;
  return Number(rows[0]?.n ?? 0);
}

export async function runSyncPreflight(db: PrismaClient, env: Env): Promise<SyncPreflight> {
  const [legacy, outbox, uncovered] = await Promise.all([
    legacyIdentityRows(db),
    outboxCounts(db),
    customersWithoutEvents(db),
  ]);

  const legacyTotal = legacy.reduce((sum, r) => sum + r.affectedCustomers, 0);
  const checks: PreflightCheck[] = [
    ...checkSyncEnvironment(env),
    {
      key: 'backfill',
      blocking: true,
      ok: uncovered === 0,
      detail:
        uncovered === 0
          ? 'Every customer has at least one queued sync event.'
          : `${uncovered} customer(s) have no queued event. Run npm run sync:takatak-backfill while delivery is off.`,
    },
    {
      key: 'legacy-identity',
      blocking: true,
      ok: legacy.length === 0,
      detail:
        legacy.length === 0
          ? 'No attempted profile event lacks proof of the current verified email.'
          : `${legacyTotal} customer(s) have attempted events without matching email proof (${legacy
              .map((r) => `${r.status}: ${r.affectedEvents}`)
              .join(', ')}). Reconcile on the TAKATAK V1 side before enabling.`,
    },
    {
      key: 'dead-events',
      blocking: false,
      ok: (outbox.DEAD ?? 0) === 0,
      detail:
        (outbox.DEAD ?? 0) === 0
          ? 'No dead events in the outbox.'
          : `${outbox.DEAD} event(s) are DEAD (retries exhausted). Review before enabling.`,
    },
  ];

  return {
    ready: checks.filter((c) => c.blocking).every((c) => c.ok),
    senderEnabled: env.TAKATAK_R2NETTE_SYNC_ENABLED === 'true',
    checks,
    outbox,
    legacyIdentity: legacy,
  };
}
