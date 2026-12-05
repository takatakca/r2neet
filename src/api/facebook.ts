import express, { Router, type Request, type Response } from 'express';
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

/** Short, token-free reason kept on the row for staff. */
function reason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  return m.replace(/[A-Za-z0-9_-]{40,}/g, '***').slice(0, 200);
}

/**
 * Stores what the Page receives and does the slow part (Messenger answer,
 * reading a lead's fields) after Facebook has had its 200.
 */
export class FacebookRequestService {
  private inFlight = new Set<Promise<void>>();
  /** Follow-ups run one after another: two quick messages from one person get one answer. */
  private chain: Promise<void> = Promise.resolve();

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
                  receivedAt: ev.receivedAt,
                  replyStatus: this.graph ? 'NONE' : 'NOT_CONFIGURED',
                }
              : {
                  channel: 'LEAD_AD',
                  pageId: ev.pageId,
                  externalId,
                  leadFormId: ev.formId,
                  message: 'Formulaire Facebook / Facebook lead form',
                  receivedAt: ev.receivedAt,
                  replyStatus: 'SKIPPED',
                  detailStatus: this.graph ? 'PENDING' : 'FAILED',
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

  private async runFollowUp(ids: string[]): Promise<void> {
    const graph = this.graph!;
    const rows = await this.prisma.facebookServiceRequest.findMany({ where: { id: { in: ids } }, orderBy: { receivedAt: 'asc' } });
    const answered = new Set<string>();
    for (const row of rows) {
      if (row.channel === 'LEAD_AD' && row.detailStatus === 'PENDING') {
        const leadgenId = row.externalId.replace(/^lead:/, '');
        try {
          const d = await graph.readLead(leadgenId);
          await this.prisma.facebookServiceRequest.update({
            where: { id: row.id },
            data: { contactName: d.contactName, email: d.email, phone: d.phone, message: d.message, detailStatus: 'READ', lastError: null },
          });
        } catch (e) {
          await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { detailStatus: 'FAILED', lastError: reason(e) } });
        }
        continue;
      }
      if (row.channel !== 'MESSENGER' || row.replyStatus !== 'NONE' || !row.senderPsid) continue;
      // One automatic answer per person per day; staff answer the rest.
      const recent =
        answered.has(row.senderPsid) ||
        (await this.prisma.facebookServiceRequest.count({
          where: {
            senderPsid: row.senderPsid,
            replyStatus: 'SENT',
            repliedAt: { gt: new Date(this.now().getTime() - REPLY_EVERY_MS) },
          },
        })) > 0;
      if (recent) {
        await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { replyStatus: 'SKIPPED' } });
        continue;
      }
      answered.add(row.senderPsid);
      try {
        await graph.sendMessage(row.senderPsid, bookingReply(this.publicUrl));
        await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { replyStatus: 'SENT', repliedAt: this.now(), lastError: null } });
      } catch (e) {
        await this.prisma.facebookServiceRequest.update({ where: { id: row.id }, data: { replyStatus: 'FAILED', lastError: reason(e) } });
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
