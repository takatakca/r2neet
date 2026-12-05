import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import request from 'supertest';
import { createHmac } from 'node:crypto';
import { PrismaClient } from '@prisma/client';
import {
  bookingReply,
  facebookConfigFromEnv,
  leadDetails,
  LiveFacebookGraph,
  parseFacebookWebhook,
  verifyFacebookSignature,
  verifySubscription,
  type FacebookConfig,
  type FacebookGraph,
  type LeadDetails,
} from '../src/integrations/facebook.js';
import { FacebookRequestService } from '../src/api/facebook.js';
import { createApi } from '../src/api/app.js';
import { STAFF_COOKIE } from '../src/api/ops.js';
import { StaffAuthService } from '../src/auth/staff-auth.js';
import { FakeVerificationProvider } from '../src/identity/identity.js';
import { classifyRoute } from '../src/api/hardening.js';
import { integrationStatus } from '../src/data/repositories.js';

const PAGE = '1234567890';
const NOW = new Date('2026-12-05T20:00:00Z');
const CFG: FacebookConfig = {
  appSecret: 'test-app-secret-not-real',
  verifyToken: 'verify-token-fixture-0123456789',
  pageId: PAGE,
  pageAccessToken: 'page-token-fixture',
};
const sign = (raw: string, secret = CFG.appSecret) =>
  'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

const message = (mid: string, psid = 'psid-1', text = 'Bonjour, un ménage samedi ?') => ({
  object: 'page',
  entry: [{ id: PAGE, time: NOW.getTime(), messaging: [{ sender: { id: psid }, recipient: { id: PAGE }, timestamp: NOW.getTime(), message: { mid, text } }] }],
});
const lead = (leadgenId: string) => ({
  object: 'page',
  entry: [{ id: PAGE, time: 1764900000, changes: [{ field: 'leadgen', value: { leadgen_id: leadgenId, form_id: 'form-1', page_id: PAGE, created_time: 1764900000 } }] }],
});

describe('Facebook webhook: pure checks', () => {
  it('accepts only the exact signature of the exact bytes', () => {
    const raw = JSON.stringify(message('m1'));
    expect(verifyFacebookSignature(Buffer.from(raw), sign(raw), CFG.appSecret)).toBe(true);
    expect(verifyFacebookSignature(Buffer.from(raw + ' '), sign(raw), CFG.appSecret)).toBe(false);
    expect(verifyFacebookSignature(Buffer.from(raw), sign(raw, 'other'), CFG.appSecret)).toBe(false);
    expect(verifyFacebookSignature(Buffer.from(raw), undefined, CFG.appSecret)).toBe(false);
    expect(verifyFacebookSignature(Buffer.from(raw), 'sha1=abc', CFG.appSecret)).toBe(false);
  });

  it('answers the subscribe handshake only with the right token', () => {
    const q = { 'hub.mode': 'subscribe', 'hub.verify_token': CFG.verifyToken, 'hub.challenge': '1158201444' };
    expect(verifySubscription(q, CFG.verifyToken)).toBe('1158201444');
    expect(verifySubscription({ ...q, 'hub.verify_token': 'wrong' }, CFG.verifyToken)).toBeNull();
    expect(verifySubscription({ ...q, 'hub.mode': 'unsubscribe' }, CFG.verifyToken)).toBeNull();
    expect(verifySubscription({ ...q, 'hub.challenge': '<script>' }, CFG.verifyToken)).toBeNull();
  });

  it('keeps messages and leads for this page only, drops echoes and receipts', () => {
    const body = {
      object: 'page',
      entry: [
        {
          id: PAGE,
          messaging: [
            { sender: { id: 'p1' }, timestamp: 1764900000000, message: { mid: 'a', text: 'Hello' } },
            { sender: { id: PAGE }, timestamp: 1764900000000, message: { mid: 'b', text: 'echo', is_echo: true } },
            { sender: { id: 'p1' }, timestamp: 1764900000000, delivery: { mids: ['a'] } },
            { sender: { id: 'p2' }, timestamp: 1764900000000, message: { mid: 'c', attachments: [{ type: 'image' }] } },
            { sender: { id: 'p3' }, timestamp: 1764900000000, postback: { title: 'Réserver', payload: 'BOOK' } },
          ],
          changes: [{ field: 'leadgen', value: { leadgen_id: 'L1', form_id: 'F1', page_id: PAGE, created_time: 1764900000 } }],
        },
        { id: 'another-page', messaging: [{ sender: { id: 'x' }, message: { mid: 'z', text: 'not ours' } }] },
      ],
    };
    const events = parseFacebookWebhook(body, PAGE);
    expect(events.map((e) => (e.kind === 'MESSAGE' ? e.text : `lead:${e.leadgenId}`))).toEqual([
      'Hello',
      '[pièce jointe / attachment]',
      '[Réserver]',
      'lead:L1',
    ]);
    const leadEvent = events[3]!;
    expect(leadEvent.receivedAt?.toISOString()).toBe(new Date(1764900000 * 1000).toISOString());
    expect(parseFacebookWebhook({ object: 'instagram', entry: [] }, PAGE)).toEqual([]);
    expect(parseFacebookWebhook(null, PAGE)).toEqual([]);
  });

  it('reads a lead form into contact fields and the other answers', () => {
    const d = leadDetails([
      { name: 'full_name', values: ['Marie Tremblay'] },
      { name: 'email', values: ['marie@example.test'] },
      { name: 'phone_number', values: ['+15145550100'] },
      { name: 'type_de_menage', values: ['Grand ménage'] },
      { name: 'quand', values: ['Samedi matin'] },
    ]);
    expect(d).toEqual({
      contactName: 'Marie Tremblay',
      email: 'marie@example.test',
      phone: '+15145550100',
      message: 'type de menage: Grand ménage\nquand: Samedi matin',
    });
    expect(leadDetails([{ name: 'first_name', values: ['Ana'] }, { name: 'last_name', values: ['Roy'] }]).contactName).toBe('Ana Roy');
  });

  it('does not acknowledge a signed batch while silently dropping messages after 100 or entries after 50', () => {
    const payload = message('batch');
    payload.entry[0]!.messaging = Array.from({ length: 101 }, (_, i) => message(`batch-${i}`).entry[0]!.messaging[0]!);
    expect(parseFacebookWebhook(payload, PAGE)).toHaveLength(101);
    expect(parseFacebookWebhook({ object: 'page', entry: Array.from({ length: 51 }, (_, i) => message(`entry-${i}`).entry[0]) }, PAGE)).toHaveLength(51);
  });

  it('answers in French first, then English, with the booking link', () => {
    const text = bookingReply('https://r2nette.ca/');
    expect(text.indexOf('Merci')).toBeLessThan(text.indexOf('Thanks'));
    expect(text).toContain('https://r2nette.ca/book?utm_source=facebook&utm_medium=messenger');
    expect(text).toContain('taxes affichées avant de confirmer');
  });

  it('needs the app secret, verify token and page id; the page token is optional', () => {
    expect(facebookConfigFromEnv({})).toBeNull();
    expect(facebookConfigFromEnv({ FACEBOOK_APP_SECRET: 's', FACEBOOK_VERIFY_TOKEN: 't' })).toBeNull();
    expect(facebookConfigFromEnv({ FACEBOOK_APP_SECRET: 's', FACEBOOK_VERIFY_TOKEN: 't', FACEBOOK_PAGE_ID: 'p' })).toEqual({
      appSecret: 's', verifyToken: 't', pageId: 'p', pageAccessToken: undefined,
    });
    const fb = integrationStatus({}).find((i) => i.key === 'facebook_page')!;
    expect(fb.status).toBe('NOT_CONFIGURED');
    expect(fb.missingEnv).toContain('FACEBOOK_PAGE_ACCESS_TOKEN');
  });

  it('never rate-limits signed deliveries away', () => {
    // The POST is skipped by rateLimit() itself; the GET handshake stays a normal read.
    expect(classifyRoute('/api/v1/facebook/webhook', 'GET')).toBe('read');
  });

  it('calls the Graph API with an appsecret proof and keeps the token out of errors', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const ok = (async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return new Response(JSON.stringify({ recipient_id: 'psid-1', message_id: 'm' }), { status: 200 });
    }) as unknown as typeof fetch;
    const graph = new LiveFacebookGraph({ ...CFG, pageAccessToken: 'page-token-fixture' }, ok);
    await graph.sendMessage('psid-1', 'hi');
    expect(calls[0]!.url).toContain(`/v21.0/${PAGE}/messages?appsecret_proof=`);
    expect(calls[0]!.url).not.toContain('page-token-fixture');
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ recipient: { id: 'psid-1' }, messaging_type: 'RESPONSE', message: { text: 'hi' } });

    const bad = (async () => new Response(JSON.stringify({ error: { code: 190, message: 'Invalid OAuth access token page-token-fixture' } }), { status: 400 })) as unknown as typeof fetch;
    const err = await new LiveFacebookGraph({ ...CFG, pageAccessToken: 'page-token-fixture' }, bad).readLead('L1').catch((e: Error) => e);
    expect(String(err)).toContain('Facebook Graph error 190');
    expect(String(err)).not.toContain('page-token-fixture');
  });

  it('does not label a send successful without a matching recipient and message receipt', async () => {
    for (const payload of [{}, { recipient_id: 'other', message_id: 'm' }, { recipient_id: 'psid-1' }]) {
      const fetcher = (async () => new Response(JSON.stringify(payload), { status: 200 })) as typeof fetch;
      await expect(new LiveFacebookGraph({ ...CFG, pageAccessToken: 'page-token-fixture' }, fetcher).sendMessage('psid-1', 'hi')).rejects.toThrow('acknowledgement');
    }
  });

  it('requires a readable lead-field acknowledgement before marking a lead read', async () => {
    for (const body of ['{}', '{"field_data":null}', 'not json']) {
      const fetcher = (async () => new Response(body, { status: 200 })) as typeof fetch;
      await expect(new LiveFacebookGraph({ ...CFG, pageAccessToken: 'page-token-fixture' }, fetcher).readLead('L1')).rejects.toThrow('acknowledgement');
    }
    const fetcher = (async () => new Response(JSON.stringify({ field_data: [{ name: 'full_name', values: ['Marie'] }] }), { status: 200 })) as typeof fetch;
    expect((await new LiveFacebookGraph({ ...CFG, pageAccessToken: 'page-token-fixture' }, fetcher).readLead('L1')).contactName).toBe('Marie');
  });
});

class FakeGraph implements FacebookGraph {
  sent: { psid: string; text: string }[] = [];
  subscribed = 0;
  failSend = false;
  lead: LeadDetails = { contactName: 'Marie Tremblay', email: 'marie@example.test', phone: '+15145550100', message: 'quand: Samedi' };
  async sendMessage(psid: string, text: string) {
    if (this.failSend) throw new Error('Facebook Graph error 10');
    this.sent.push({ psid, text });
  }
  async readLead() { return this.lead; }
  async subscribePage() { this.subscribed++; }
}

const URL = process.env.TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;

d('Facebook Page → service requests (database)', () => {
  let prisma: PrismaClient;
  let graph: FakeGraph;
  let service: FacebookRequestService;
  let app: ReturnType<typeof createApi>;
  let clock = NOW;
  const OWNER = { email: 'fb-owner@example.test', password: 'MapleRiver47Sky' };
  const DISPATCH = { email: 'fb-dispatch@example.test', password: 'BlueHeron92Trail' };

  const post = (body: unknown, signature?: string) => {
    const raw = JSON.stringify(body);
    return request(app)
      .post('/api/v1/facebook/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Hub-Signature-256', signature ?? sign(raw))
      .send(raw);
  };
  const login = async (who: { email: string; password: string }) => {
    const res = await request(app).post('/api/v1/staff/login').send(who);
    expect(res.status).toBe(200);
    return (res.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith(STAFF_COOKIE))!.split(';')[0]!;
  };

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: URL } } });
    await prisma.$connect();
  });
  afterAll(async () => {
    await prisma.facebookServiceRequest.deleteMany();
    const users = await prisma.staffUser.findMany({ where: { email: { in: [OWNER.email, DISPATCH.email] } }, select: { id: true } });
    await prisma.staffSession.deleteMany({ where: { staffUserId: { in: users.map((u) => u.id) } } });
    await prisma.staffUser.deleteMany({ where: { id: { in: users.map((u) => u.id) } } });
    await prisma.$disconnect();
  });
  beforeEach(async () => {
    vi.restoreAllMocks();
    await prisma.facebookServiceRequest.deleteMany();
    clock = NOW;
    graph = new FakeGraph();
    service = new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock);
    app = createApi({
      prisma,
      verification: new FakeVerificationProvider('123456'),
      facebook: { config: CFG, graph, service },
    });
  });

  it('completes the Meta subscribe handshake', async () => {
    const ok = await request(app).get('/api/v1/facebook/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': CFG.verifyToken, 'hub.challenge': '424242' });
    expect(ok.status).toBe(200);
    expect(ok.text).toBe('424242');
    const no = await request(app).get('/api/v1/facebook/webhook').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '424242' });
    expect(no.status).toBe(403);
  });

  it('refuses an unsigned or forged delivery and stores nothing', async () => {
    expect((await post(message('m-forged'), sign('{}'))).status).toBe(401);
    expect((await post(message('m-forged'), 'sha256=' + '0'.repeat(64))).status).toBe(401);
    expect(await prisma.facebookServiceRequest.count()).toBe(0);
  });

  it('queues a Messenger request once and answers with the booking link once a day', async () => {
    const first = await post(message('m-1'));
    expect(first.status).toBe(200);
    expect(first.body).toEqual({ received: true, stored: 1 });
    // Facebook retries the same delivery: still one request.
    expect((await post(message('m-1'))).body.stored).toBe(0);
    await post(message('m-2', 'psid-1', 'Et le prix ?'));
    await service.idle();

    const rows = await prisma.facebookServiceRequest.findMany({ orderBy: { receivedAt: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(graph.sent).toHaveLength(1);
    expect(graph.sent[0]!.psid).toBe('psid-1');
    expect(graph.sent[0]!.text).toContain('/book?utm_source=facebook');
    expect(rows.map((r) => r.replyStatus).sort()).toEqual(['SENT', 'SKIPPED']);
    expect(rows.every((r) => r.channel === 'MESSENGER' && r.status === 'NEW')).toBe(true);
  });

  it('preserves an uncertain answer without losing the request or retrying a possibly accepted send', async () => {
    graph.failSend = true;
    await post(message('m-fail', 'psid-9'));
    await service.idle();
    const row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'm-fail' } });
    expect(row.replyStatus).toBe('UNKNOWN');
    expect(row.lastError).toContain('Facebook Graph error');
    graph.failSend = false;
    await post(message('m-after-unknown', 'psid-9'));
    await service.idle();
    expect(graph.sent).toHaveLength(0);
  });

  it('recovers committed requests in a new process after the original webhook was acknowledged', async () => {
    await service.store([...parseFacebookWebhook(message('m-crash'), PAGE), ...parseFacebookWebhook(lead('L-crash'), PAGE)]);
    const restarted = new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock);
    expect(await restarted.store(parseFacebookWebhook(message('m-crash'), PAGE))).toEqual([]);
    await restarted.recoverPending();
    expect(graph.sent).toHaveLength(1);
    expect((await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-crash' } })).detailStatus).toBe('READ');
    await restarted.recoverPending();
    expect(graph.sent).toHaveLength(1);
  });

  it('stores messages with an absent, zero or overflowing timestamp without authorizing an automatic reply', async () => {
    for (const [index, timestamp] of [undefined, 0, Number.MAX_VALUE].entries()) {
      const payload = message(`m-time-${index}`, `psid-time-${index}`);
      Object.assign(payload.entry[0]!.messaging[0]!, { timestamp });
      const events = parseFacebookWebhook(payload, PAGE);
      expect(events[0]!.receivedAt).toBeNull();
      service.followUp(await service.store(events));
    }
    await service.idle();
    await new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock).recoverPending();
    const rows = await prisma.facebookServiceRequest.findMany();
    expect(rows).toHaveLength(3);
    expect(rows.every(row => row.replyStatus === 'SKIPPED' && row.lastError?.includes('timestamp'))).toBe(true);
    expect(graph.sent).toHaveLength(0);
  });

  it('keeps the active recovery promise while its database scan is delayed', async () => {
    await service.store(parseFacebookWebhook(message('m-scan-delayed'), PAGE));
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let scans = 0;
    const delayed = prisma.$extends({ query: { facebookServiceRequest: {
      async findMany({ args, query }) {
        if (args.take === 100) { scans++; await gate; }
        return query(args);
      },
    } } });
    const recovering = new FacebookRequestService(delayed as unknown as PrismaClient, graph, 'https://r2nette.ca', () => clock);
    const first = recovering.recoverPending();
    const shutdownWait = recovering.recoverPending();
    expect(shutdownWait).toBe(first);
    release();
    await shutdownWait;
    expect(scans).toBe(1);
    expect(graph.sent).toHaveLength(1);
  });

  it('reserves one reply across two independent workers before either Graph call is acknowledged', async () => {
    const ids = await service.store([...parseFacebookWebhook(message('m-race-a'), PAGE), ...parseFacebookWebhook(message('m-race-b'), PAGE)]);
    const second = new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock);
    let release!: () => void;
    const response = new Promise<void>(resolve => { release = resolve; });
    graph.sendMessage = async (psid, text) => { graph.sent.push({ psid, text }); await response; };
    service.followUp([ids[0]!]); second.followUp([ids[1]!]);
    await new Promise(resolve => setTimeout(resolve, 150));
    release();
    await Promise.all([service.idle(), second.idle()]);
    expect(graph.sent).toHaveLength(1);
    expect((await prisma.facebookServiceRequest.findMany()).map(row => row.replyStatus).sort()).toEqual(['SENT', 'SKIPPED']);
  });

  it('does not resend after Graph accepted the message but persisting its receipt failed', async () => {
    const failReceipt = prisma.$extends({ query: { facebookServiceRequest: {
      update({ args, query }) {
        if (args.data.replyStatus === 'SENT') throw new Error('injected database outage after send');
        return query(args);
      },
    } } });
    const interrupted = new FacebookRequestService(failReceipt as unknown as PrismaClient, graph, 'https://r2nette.ca', () => clock);
    interrupted.followUp(await interrupted.store(parseFacebookWebhook(message('m-lost-receipt'), PAGE)));
    await interrupted.idle();
    const restarted = new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock);
    await restarted.recoverPending();
    await restarted.store(parseFacebookWebhook(message('m-after-lost-receipt'), PAGE));
    await restarted.recoverPending();
    expect(graph.sent).toHaveLength(1);
    expect((await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'm-lost-receipt' } })).replyStatus).toBe('UNKNOWN');
  });

  it('keeps a committed send reservation uncertain after a crash and does not send outside the original window', async () => {
    const ids = await service.store(parseFacebookWebhook(message('m-reserved'), PAGE));
    await prisma.facebookServiceRequest.update({ where: { id: ids[0] }, data: { replyStatus: 'SENDING', repliedAt: clock } });
    const delayed = message('m-too-old', 'psid-old');
    delayed.entry[0]!.messaging[0]!.timestamp = NOW.getTime() - 25 * 3600_000;
    await service.store([...parseFacebookWebhook(message('m-after-reserved'), PAGE), ...parseFacebookWebhook(delayed, PAGE)]);
    await new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock).recoverPending();
    expect(graph.sent).toHaveLength(0);
    expect((await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'm-too-old' } })).replyStatus).toBe('SKIPPED');
  });

  it('recovers work stored before a page token was available', async () => {
    const unconfigured = new FacebookRequestService(prisma, null, 'https://r2nette.ca', () => clock);
    await unconfigured.store([...parseFacebookWebhook(message('m-token-later'), PAGE), ...parseFacebookWebhook(lead('L-token-later'), PAGE)]);
    await service.recoverPending();
    expect(graph.sent).toHaveLength(1);
    expect((await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-token-later' } })).detailStatus).toBe('READ');
  });

  it('retries a failed read with durable backoff across restarts, then stops at three failed attempts', async () => {
    const read = vi.spyOn(graph, 'readLead').mockRejectedValue(new Error('temporary network failure'));
    await post(lead('L-retry'));
    await service.idle();
    let row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-retry' } });
    expect(row.detailStatus).toBe('PENDING'); expect(row.detailAttempts).toBe(1);
    await service.recoverPending(); expect(read).toHaveBeenCalledTimes(1);
    clock = new Date(NOW.getTime() + 31_000);
    await new FacebookRequestService(prisma, graph, 'https://r2nette.ca', () => clock).recoverPending();
    clock = new Date(clock.getTime() + 61_000);
    await service.recoverPending();
    await service.recoverPending();
    row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-retry' } });
    expect(row.detailStatus).toBe('FAILED'); expect(row.detailAttempts).toBe(3);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('fences a stale read worker after lease recovery so it cannot overwrite the newer result', async () => {
    let finishOld!: (value: LeadDetails) => void;
    let readStarted!: () => void;
    const started = new Promise<void>(resolve => { readStarted = resolve; });
    graph.readLead = () => { readStarted(); return new Promise<LeadDetails>(resolve => { finishOld = resolve; }); };
    const ids = await service.store(parseFacebookWebhook(lead('L-lease'), PAGE));
    service.followUp(ids); await started;
    clock = new Date(NOW.getTime() + 31_000);
    const newGraph = new FakeGraph();
    newGraph.lead = { ...newGraph.lead, contactName: 'New verified result' };
    await new FacebookRequestService(prisma, newGraph, 'https://r2nette.ca', () => clock).recoverPending();
    finishOld({ ...newGraph.lead, contactName: 'Stale result' });
    await service.idle();
    const row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-lease' } });
    expect(row.contactName).toBe('New verified result'); expect(row.detailStatus).toBe('READ');
  });

  it('reads a Lead Ads form into the request', async () => {
    expect((await post(lead('L-77'))).status).toBe(200);
    await service.idle();
    const row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'lead:L-77' } });
    expect(row).toMatchObject({ channel: 'LEAD_AD', contactName: 'Marie Tremblay', email: 'marie@example.test', phone: '+15145550100', detailStatus: 'READ', replyStatus: 'SKIPPED', leadFormId: 'form-1' });
    expect(graph.sent).toHaveLength(0);
  });

  it('shows the queue to staff without the sender id, and lets them move it on', async () => {
    const auth = new StaffAuthService(prisma);
    await prisma.staffUser.deleteMany({ where: { email: { in: [OWNER.email, DISPATCH.email] } } });
    await auth.createUser({ ...OWNER, displayName: 'Owner', role: 'OWNER', mustChangePassword: false });
    await auth.createUser({ ...DISPATCH, displayName: 'Dispatch', role: 'DISPATCHER', mustChangePassword: false });
    await post(message('m-staff', 'psid-staff'));
    await service.idle();

    expect((await request(app).get('/api/v1/admin/facebook-requests')).status).toBe(401);
    const dispatcher = await login(DISPATCH);
    const list = await request(app).get('/api/v1/admin/facebook-requests').set('Cookie', dispatcher);
    expect(list.status).toBe(200);
    expect(list.body.connected).toBe(true);
    expect(list.body.requests).toHaveLength(1);
    expect(JSON.stringify(list.body)).not.toContain('psid-staff');

    const id = list.body.requests[0].id as string;
    const patch = await request(app).patch(`/api/v1/admin/facebook-requests/${id}`).set('Cookie', dispatcher).send({ status: 'BOOKED' });
    expect(patch.status).toBe(200);
    expect((await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { id } })).status).toBe('BOOKED');
    expect((await request(app).patch(`/api/v1/admin/facebook-requests/${id}`).set('Cookie', dispatcher).send({ status: 'PAID' })).status).toBe(400);

    // Subscribing the Page is the owner's job.
    expect((await request(app).post('/api/v1/admin/facebook/subscribe').set('Cookie', dispatcher).send({})).status).toBe(403);
    const owner = await login(OWNER);
    expect((await request(app).post('/api/v1/admin/facebook/subscribe').set('Cookie', owner).send({})).status).toBe(200);
    expect(graph.subscribed).toBe(1);
  });

  it('answers 503 and stores nothing while Facebook is not connected', async () => {
    const off = createApi({ prisma, verification: new FakeVerificationProvider('123456'), facebook: { config: null, graph: null } });
    const raw = JSON.stringify(message('m-off'));
    expect((await request(off).post('/api/v1/facebook/webhook').set('Content-Type', 'application/json').set('X-Hub-Signature-256', sign(raw)).send(raw)).status).toBe(503);
    expect((await request(off).get('/api/v1/facebook/webhook')).status).toBe(503);
    expect(await prisma.facebookServiceRequest.count()).toBe(0);
  });
});
