import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Facebook Page → R2NETTE service requests.
 *
 * The R2NETTE Meta developer app is subscribed to the Page's webhooks. Facebook
 * POSTs Messenger messages and Lead Ads submissions to
 * /api/v1/facebook/webhook, signed with the app secret (X-Hub-Signature-256).
 * Each one becomes a request in the staff queue; a Messenger sender gets one
 * automatic answer with the booking link (fixed price, taxes shown before
 * confirming). Nothing is booked or charged from Facebook.
 *
 * Settings (protected environment only, never in this public repository):
 *   FACEBOOK_APP_SECRET         Meta app secret: verifies every delivery.
 *   FACEBOOK_VERIFY_TOKEN       Any long random string, typed again in the
 *                               Meta dashboard when the callback URL is saved.
 *   FACEBOOK_PAGE_ID            The R2NETTE Page id. Other pages are ignored.
 *   FACEBOOK_PAGE_ACCESS_TOKEN  Page token: answers in Messenger, reads leads.
 */

export const GRAPH_VERSION = 'v21.0';
const GRAPH = 'https://graph.facebook.com';
const MAX_MESSAGE = 2000;

export interface FacebookConfig {
  appSecret: string;
  verifyToken: string;
  pageId: string;
  /** Optional: without it, requests are still queued, no answer is sent. */
  pageAccessToken?: string;
}

export function facebookConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): FacebookConfig | null {
  const appSecret = env.FACEBOOK_APP_SECRET?.trim();
  const verifyToken = env.FACEBOOK_VERIFY_TOKEN?.trim();
  const pageId = env.FACEBOOK_PAGE_ID?.trim();
  if (!appSecret || !verifyToken || !pageId) return null;
  const pageAccessToken = env.FACEBOOK_PAGE_ACCESS_TOKEN?.trim() || undefined;
  return { appSecret, verifyToken, pageId, pageAccessToken };
}

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checks X-Hub-Signature-256 ("sha256=<hex>") over the exact raw body. */
export function verifyFacebookSignature(
  raw: Buffer,
  header: string | undefined,
  appSecret: string,
): boolean {
  if (!header || !header.startsWith('sha256=')) return false;
  const expected = 'sha256=' + createHmac('sha256', appSecret).update(raw).digest('hex');
  return safeEqual(header.trim().toLowerCase(), expected);
}

/** The subscribe handshake. Returns the challenge to echo, or null to refuse. */
export function verifySubscription(
  query: Record<string, unknown>,
  verifyToken: string,
): string | null {
  const mode = query['hub.mode'];
  const token = query['hub.verify_token'];
  const challenge = query['hub.challenge'];
  if (mode !== 'subscribe' || typeof token !== 'string' || typeof challenge !== 'string') return null;
  if (!safeEqual(token, verifyToken)) return null;
  // Facebook sends a number; anything else is not echoed back.
  return /^[A-Za-z0-9_-]{1,128}$/.test(challenge) ? challenge : null;
}

export type FacebookEvent =
  | {
      kind: 'MESSAGE';
      pageId: string;
      psid: string;
      externalId: string;
      text: string;
      /** Null means the signed event did not supply a usable messaging-window timestamp. */
      receivedAt: Date | null;
    }
  | {
      kind: 'LEAD';
      pageId: string;
      leadgenId: string;
      formId: string | null;
      receivedAt: Date;
    };

function clip(text: string): string {
  const t = text.replace(/\u0000/g, '').trim();
  return t.length > MAX_MESSAGE ? t.slice(0, MAX_MESSAGE - 1) + '…' : t;
}

function when(ms: unknown): Date | null {
  const n = typeof ms === 'number' ? ms : typeof ms === 'string' && ms.trim() ? Number(ms) : NaN;
  // Lead Ads send seconds, Messenger milliseconds.
  if (!Number.isFinite(n) || n <= 0) return null;
  const date = new Date(n < 1e12 ? n * 1000 : n);
  return Number.isFinite(date.getTime()) ? date : null;
}

const str = (v: unknown): string | null =>
  typeof v === 'string' && v.length > 0 && v.length <= 256 ? v : typeof v === 'number' ? String(v) : null;

/**
 * Reads a Page webhook body into the events R2NETTE acts on. Echoes of the
 * Page's own messages, delivery and read receipts, and other pages are dropped.
 */
export function parseFacebookWebhook(body: unknown, pageId: string): FacebookEvent[] {
  const events: FacebookEvent[] = [];
  if (!body || typeof body !== 'object') return events;
  const b = body as { object?: unknown; entry?: unknown };
  if (b.object !== 'page' || !Array.isArray(b.entry)) return events;
  for (const entry of b.entry) {
    if (!entry || typeof entry !== 'object') continue;
    const e = entry as { id?: unknown; messaging?: unknown; changes?: unknown };
    if (str(e.id) !== pageId) continue;

    if (Array.isArray(e.messaging)) {
      for (const m of e.messaging) {
        const msg = m as {
          sender?: { id?: unknown };
          timestamp?: unknown;
          message?: { mid?: unknown; text?: unknown; is_echo?: unknown; attachments?: unknown; quick_reply?: { payload?: unknown } };
          postback?: { mid?: unknown; title?: unknown; payload?: unknown };
        };
        const psid = str(msg?.sender?.id);
        if (!psid || psid === pageId) continue;
        if (msg.message && msg.message.is_echo !== true) {
          const mid = str(msg.message.mid);
          if (!mid) continue;
          const text =
            typeof msg.message.text === 'string' && msg.message.text.trim()
              ? msg.message.text
              : Array.isArray(msg.message.attachments)
                ? '[pièce jointe / attachment]'
                : '';
          if (!text) continue;
          events.push({ kind: 'MESSAGE', pageId, psid, externalId: mid, text: clip(text), receivedAt: when(msg.timestamp) });
        } else if (msg.postback) {
          const title = typeof msg.postback.title === 'string' ? msg.postback.title : 'Postback';
          const mid = str(msg.postback.mid) ?? `postback:${psid}:${String(msg.timestamp ?? '')}`;
          events.push({ kind: 'MESSAGE', pageId, psid, externalId: mid, text: clip(`[${title}]`), receivedAt: when(msg.timestamp) });
        }
      }
    }

    if (Array.isArray(e.changes)) {
      for (const c of e.changes) {
        const change = c as { field?: unknown; value?: { leadgen_id?: unknown; form_id?: unknown; page_id?: unknown; created_time?: unknown } };
        if (change?.field !== 'leadgen' || !change.value) continue;
        const leadgenId = str(change.value.leadgen_id);
        if (!leadgenId) continue;
        const valuePage = str(change.value.page_id);
        if (valuePage && valuePage !== pageId) continue;
        events.push({
          kind: 'LEAD',
          pageId,
          leadgenId,
          formId: str(change.value.form_id),
          receivedAt: when(change.value.created_time) ?? new Date(),
        });
      }
    }
  }
  return events;
}

export interface LeadDetails {
  contactName: string | null;
  email: string | null;
  phone: string | null;
  /** Every other answer of the form, "question: answer" per line. */
  message: string;
}

/** Turns Lead Ads field_data into contact fields and a readable message. */
export function leadDetails(fieldData: unknown): LeadDetails {
  let first = '';
  let last = '';
  let full = '';
  let email: string | null = null;
  let phone: string | null = null;
  const other: string[] = [];
  if (Array.isArray(fieldData)) {
    for (const f of fieldData.slice(0, 50)) {
      const name = typeof f?.name === 'string' ? f.name : '';
      const values = Array.isArray(f?.values) ? f.values.filter((v: unknown) => typeof v === 'string') : [];
      const value = values.join(', ').trim().slice(0, 500);
      if (!name || !value) continue;
      const key = name.toLowerCase();
      if (key === 'full_name') full = value;
      else if (key === 'first_name') first = value;
      else if (key === 'last_name') last = value;
      else if (key === 'email') email = value.slice(0, 254);
      else if (key === 'phone_number' || key === 'phone') phone = value.slice(0, 40);
      else other.push(`${name.replace(/_/g, ' ')}: ${value}`);
    }
  }
  const contactName = (full || [first, last].filter(Boolean).join(' ')).slice(0, 120) || null;
  return {
    contactName,
    email,
    phone,
    message: clip(other.length ? other.join('\n') : 'Formulaire Facebook / Facebook lead form'),
  };
}

export function bookingReply(publicUrl: string): string {
  const base = publicUrl.replace(/\/+$/, '');
  const link = `${base}/book?utm_source=facebook&utm_medium=messenger`;
  return [
    'Merci d’avoir écrit à R2NETTE ! Réservez en ligne en 2 minutes : prix fixe, taxes affichées avant de confirmer.',
    link,
    'Ou répondez ici : un membre de l’équipe vous revient rapidement.',
    '',
    'Thanks for writing to R2NETTE! Book online in 2 minutes: fixed price, taxes shown before you confirm.',
    link,
    'Or reply here and a team member will get back to you shortly.',
  ].join('\n');
}

export interface FacebookGraph {
  sendMessage(psid: string, text: string): Promise<void>;
  readLead(leadgenId: string): Promise<LeadDetails>;
  subscribePage(): Promise<void>;
}

/** Calls the Graph API with the Page token. Errors never carry the token. */
export class LiveFacebookGraph implements FacebookGraph {
  constructor(
    private readonly cfg: FacebookConfig & { pageAccessToken: string },
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly timeoutMs = 10_000,
  ) {}

  private async call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<unknown> {
    const url = new URL(`${GRAPH}/${GRAPH_VERSION}/${path}`);
    // appsecret_proof ties each call to this app even if the token leaked.
    const proof = createHmac('sha256', this.cfg.appSecret).update(this.cfg.pageAccessToken).digest('hex');
    url.searchParams.set('appsecret_proof', proof);
    const res = await this.fetchImpl(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.cfg.pageAccessToken}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const json = (await res.json().catch(() => ({}))) as { error?: { code?: unknown; message?: unknown } };
    if (!res.ok || json.error) {
      const code = json.error?.code ?? res.status;
      throw new Error(`Facebook Graph error ${String(code)}`);
    }
    return json;
  }

  async sendMessage(psid: string, text: string): Promise<void> {
    const receipt = await this.call('POST', `${encodeURIComponent(this.cfg.pageId)}/messages`, {
      recipient: { id: psid },
      messaging_type: 'RESPONSE',
      message: { text },
    }) as { recipient_id?: unknown; message_id?: unknown };
    if (receipt?.recipient_id !== psid || typeof receipt?.message_id !== 'string' || !receipt.message_id) {
      throw new Error('Facebook send acknowledgement is missing.');
    }
  }

  async readLead(leadgenId: string): Promise<LeadDetails> {
    const json = (await this.call('GET', `${encodeURIComponent(leadgenId)}?fields=field_data,form_id,created_time`)) as {
      field_data?: unknown;
    };
    if (!Array.isArray(json?.field_data)) throw new Error('Facebook lead acknowledgement is incomplete.');
    return leadDetails(json.field_data);
  }

  async subscribePage(): Promise<void> {
    await this.call(
      'POST',
      `${encodeURIComponent(this.cfg.pageId)}/subscribed_apps?subscribed_fields=messages,messaging_postbacks,leadgen`,
    );
  }
}

export function liveFacebookGraph(cfg: FacebookConfig | null): FacebookGraph | null {
  if (!cfg?.pageAccessToken) return null;
  return new LiveFacebookGraph({ ...cfg, pageAccessToken: cfg.pageAccessToken });
}
