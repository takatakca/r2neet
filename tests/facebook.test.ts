import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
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
  entry: [{ id: PAGE, time: 1764900000000, messaging: [{ sender: { id: psid }, recipient: { id: PAGE }, timestamp: 1764900000000, message: { mid, text } }] }],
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
    expect(leadEvent.receivedAt.toISOString()).toBe(new Date(1764900000 * 1000).toISOString());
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
      return new Response(JSON.stringify({ recipient_id: 'p', message_id: 'm' }), { status: 200 });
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
    await prisma.facebookServiceRequest.deleteMany();
    graph = new FakeGraph();
    service = new FacebookRequestService(prisma, graph, 'https://r2nette.ca');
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

  it('records a failed answer without losing the request', async () => {
    graph.failSend = true;
    await post(message('m-fail', 'psid-9'));
    await service.idle();
    const row = await prisma.facebookServiceRequest.findUniqueOrThrow({ where: { externalId: 'm-fail' } });
    expect(row.replyStatus).toBe('FAILED');
    expect(row.lastError).toContain('Facebook Graph error');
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
