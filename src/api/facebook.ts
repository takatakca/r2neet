import express, { Router, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import {
  bookingReply,
  parseFacebookWebhook,
  verifyFacebookSignature,
  verifySubscription,
  type FacebookConfig,
  type FacebookEvent,
  type FacebookGraph,
} from '../integrations/facebook.js';

const REPLY_EVERY_MS = 24 * 3600_000;
const LEAD_LEASE_MS = 30_000;
const MAX_LEAD_ATTEMPTS = 3;

/** Short, token-free reason kept on the row for staff. */
function reason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return /^Facebook Graph error \d{1,6}$/.test(m) ? m : 'Facebook follow-up could not be confirmed.';
}

/**
 * Stores what the Page receives and does the slow part (Messenger answer,
 * reading a lead's fields) after Facebook has had its 200.
 */
export class FacebookRequestService {
  private inFlight = new Set<Promise<void>>();
  /** Follow-ups run one after another: two quick messages from one person get one answer. */
  private chain: Promise<void> = Promise.resolve();
  private recovery: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly graph: FacebookGraph | null,
    private readonly publicUrl: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Saves each event once; returns the ids that were new. */
  async store(events: FacebookEvent[]): Promise<string[]> {
    const created: string[] = [];
    for (const ev of events) {
      const externalId = ev.kind === 'MESSAGE' ? ev.externalId : `lead:${ev.leadgenId}`;
      const exists = await this.prisma.facebookServiceRequest.findUnique({ where: { externalId }, select: { id: true } });
      if (exists) continue;
      try {
        const row = await this.prisma.facebookServiceRequest.create({
          data:
            ev.kind === 'MESSAGE'
              ? {
                  channel: 'MESSENGER',
                  pageId: ev.pageId,
                  externalId,
                  senderPsid: ev.psid,
                  message: ev.text,
                  receivedAt: ev.receivedAt ?? this.now(),
                  replyStatus: !ev.receivedAt ? 'SKIPPED' : this.graph ? 'NONE' : 'NOT_CONFIGURED',
                  lastError: !ev.receivedAt ? 'The message timestamp could not be verified. Staff follow-up required.' : null,
                }
              : {
                  channel: 'LEAD_AD',
                  pageId: ev.pageId,
                  externalId,
                  leadFormId: ev.formId,
                  message: 'Formulaire Facebook / Facebook lead form',
                  receivedAt: ev.receivedAt,
                  replyStatus: 'SKIPPED',
                  detailStatus: 'PENDING',
                  lastError: this.graph ? null : 'FACEBOOK_PAGE_ACCESS_TOKEN is not set.',
                },
        });
        created.push(row.id);
      } catch (e) {
        // Two deliveries of the same event racing: the unique index wins.
        if ((e as { code?: string }).code === 'P2002') continue;
        throw e;
      }
    }
    return created;
  }

  /** Runs the follow-up in the background; idle() waits for it (tests, shutdown). */
  followUp(ids: string[]): void {
    if (!this.graph || ids.length === 0) return;
    const p = this.chain
      .then(() => this.runFollowUp(ids))
      .catch((e) => console.error(`[facebook] follow-up failed: ${reason(e)}`))
      .finally(() => this.inFlight.delete(p));
    this.chain = p;
    this.inFlight.add(p);
  }

  async idle(): Promise<void> {
    while (this.inFlight.size) await Promise.all([...this.inFlight]);
  }

  /** Recover committed work even if the process died after acknowledging the webhook. */
  recoverPending(): Promise<void> {
    if (!this.graph) return Promise.resolve();
    // Repeated timer ticks and shutdown must wait for the same active scan.
    if (this.recovery) return this.recovery;
    this.recovery = (async () => {
      const at = this.now();
      const rows = await this.prisma.facebookServiceRequest.findMany({
        where: {
          OR: [
            { channel: 'MESSENGER', replyStatus: { in: ['NONE', 'NOT_CONFIGURED'] } },
            { channel: 'LEAD_AD', detailStatus: { in: ['PENDING', 'PROCESSING'] },
              OR: [{ detailNextAttemptAt: null }, { detailNextAttemptAt: { lte: at } }] },
          ],
        },
        orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
        take: 100,
        select: { id: true },
      });
      this.followUp(rows.map(row => row.id));
      await this.idle();
    })().finally(() => { this.recovery = null; });
    return this.recovery;
  }

  /** Commit the one-per-day reservation BEFORE making the non-idempotent send. */
  private async reserveReply(id: string): Promise<string | null> {
    return this.prisma.$transaction(async tx => {
      const row = await tx.facebookServiceRequest.findUnique({ where: { id } });
      if (!row?.senderPsid || !['NONE', 'NOT_CONFIGURED'].includes(row.replyStatus)) return null;
      // The lock is shared by every process, not just this service's Promise chain.
      const key = `r2nette:facebook:${row.pageId}:${row.senderPsid}`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
      const current = await tx.facebookServiceRequest.findUniqueOrThrow({ where: { id } });
      if (!['NONE', 'NOT_CONFIGURED'].includes(current.replyStatus)) return null;
      const at = this.now();
      const cutoff = new Date(at.getTime() - REPLY_EVERY_MS);
      // Delayed deliveries/recovery must not open a new 24-hour messaging window.
      if (current.receivedAt <= cutoff || current.receivedAt.getTime() > at.getTime() + 300_000) {
        await tx.facebookServiceRequest.update({ where: { id }, data: { replyStatus: 'SKIPPED', lastError: 'The reply window has expired or could not be verified. Staff follow-up required.' } });
        return null;
      }
      const recent = await tx.facebookServiceRequest.count({
        where: { pageId: row.pageId, senderPsid: row.senderPsid,
          replyStatus: { in: ['SENDING', 'SENT', 'UNKNOWN', 'FAILED'] }, repliedAt: { gt: cutoff } },
      });
      if (recent > 0) {
        await tx.facebookServiceRequest.update({ where: { id }, data: { replyStatus: 'SKIPPED' } });
        return null;
      }
      await tx.facebookServiceRequest.update({
        where: { id }, data: { replyStatus: 'SENDING', repliedAt: at, lastError: 'Send reserved; if interrupted, check Messenger before any manual reply.' },
      });
      return row.senderPsid;
    });
  }

  /** Lead reads are safe to retry; a lease token fences an expired worker's result. */
  private async readLead(id: string): Promise<void> {
    const at = this.now();
    const row = await this.prisma.facebookServiceRequest.findUniqueOrThrow({ where: { id } });
    if (!['PENDING', 'PROCESSING'].includes(row.detailStatus) || (row.detailNextAttemptAt && row.detailNextAttemptAt > at)) return;
    if (row.detailAttempts >= MAX_LEAD_ATTEMPTS) {
      await this.prisma.facebookServiceRequest.updateMany({
        where: { id, detailStatus: row.detailStatus, detailAttempts: row.detailAttempts, detailLeaseToken: row.detailLeaseToken },
        data: { detailStatus: 'FAILED', detailLeaseToken: null, lastError: 'Lead read could not be confirmed after three attempts. Staff review required.' },
      });
      return;
    }
    const token = randomUUID();
    const claimed = await this.prisma.facebookServiceRequest.updateMany({
      where: { id, detailStatus: row.detailStatus, detailAttempts: row.detailAttempts, detailLeaseToken: row.detailLeaseToken,
        OR: [{ detailNextAttemptAt: null }, { detailNextAttemptAt: { lte: at } }] },
      data: { detailStatus: 'PROCESSING', detailLeaseToken: token, detailAttempts: { increment: 1 }, detailNextAttemptAt: new Date(at.getTime() + LEAD_LEASE_MS) },
    });
    if (claimed.count !== 1) return;
    try {
      const d = await this.graph!.readLead(row.externalId.replace(/^lead:/, ''));
      await this.prisma.facebookServiceRequest.updateMany({
        where: { id, detailLeaseToken: token, detailStatus: 'PROCESSING' },
        data: { contactName: d.contactName, email: d.email, phone: d.phone, message: d.message, detailStatus: 'READ', detailLeaseToken: null, detailNextAttemptAt: null, lastError: null },
      });
    } catch (e) {
      await this.prisma.facebookServiceRequest.updateMany({
        where: { id, detailLeaseToken: token, detailStatus: 'PROCESSING' },
        data: { detailStatus: row.detailAttempts + 1 >= MAX_LEAD_ATTEMPTS ? 'FAILED' : 'PENDING', detailLeaseToken: null,
          detailNextAttemptAt: new Date(this.now().getTime() + 30_000 * 2 ** row.detailAttempts), lastError: reason(e) },
      });
    }
  }

  private async runFollowUp(ids: string[]): Promise<void> {
    const graph = this.graph!;
    const rows = await this.prisma.facebookServiceRequest.findMany({ where: { id: { in: ids } }, orderBy: { receivedAt: 'asc' } });
    for (const row of rows) {
      if (row.channel === 'LEAD_AD') {
        await this.readLead(row.id);
        continue;
      }
      if (row.channel !== 'MESSENGER') continue;
      const psid = await this.reserveReply(row.id);
      if (!psid) continue;
      try {
        await graph.sendMessage(psid, bookingReply(this.publicUrl));
        await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { replyStatus: 'SENT', lastError: null } });
      } catch (e) {
        // A lost response can follow an accepted send. NEVER resend automatically.
        await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { replyStatus: 'UNKNOWN', lastError: reason(e) } });
      }
    }
  }
}

/**
 * GET  /api/v1/facebook/webhook  subscribe handshake (verify token).
 * POST /api/v1/facebook/webhook  signed Page events. Mounted BEFORE
 * express.json(): the signature covers the exact raw bytes.
 */
export function facebookWebhookRoutes(config: FacebookConfig | null, service: FacebookRequestService): Router {
  const router = Router();
  const notConfigured = (res: Response) =>
    res.status(503).json({ error: { code: 'INTEGRATION_NOT_CONFIGURED', message: 'Facebook is not connected.' } });

  router.get('/api/v1/facebook/webhook', (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!config) return void notConfigured(res);
    const challenge = verifySubscription(req.query as Record<string, unknown>, config.verifyToken);
    if (!challenge) return void res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Verification failed.' } });
    res.type('text/plain').send(challenge);
  });

  router.post(
    '/api/v1/facebook/webhook',
    express.raw({ type: '*/*', limit: '512kb' }),
    (req: Request, res: Response, next) => {
      void (async () => {
        res.setHeader('Cache-Control', 'no-store');
        if (!config) return void notConfigured(res);
        const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (!verifyFacebookSignature(raw, req.get('x-hub-signature-256'), config.appSecret)) {
          // Never say why.
          return void res.status(401).json({ error: { code: 'WEBHOOK_BAD_SIGNATURE', message: 'Signature verification failed.' } });
        }
        let body: unknown;
        try {
          body = JSON.parse(raw.toString('utf8'));
        } catch {
          return void res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid JSON.' } });
        }
        const ids = await service.store(parseFacebookWebhook(body, config.pageId));
        res.json({ received: true, stored: ids.length });
        service.followUp(ids);
      })().catch(next);
    },
  );
  return router;
}
