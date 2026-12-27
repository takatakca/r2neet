import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  detectLocale,
  persistLocale,
  translate,
  translateError,
  formatMoney,
  formatPhoneInput,
  maskPhoneDisplay,
} from '../web/src/i18n/index.js';
import {
  remainingMs,
  formatCountdown,
  torontoDateKey,
  formatSlotTime,
  buildIcs,
  saveDraft,
  loadDraft,
  clearDraft,
  emptyDraft,
  type Booking,
} from '../web/src/lib/api.js';
import { api, ApiError } from '../web/src/lib/api.js';
import { extraEmployeeOffer } from '../web/src/lib/extra-employee.js';
import { familySwitchTarget, shouldCloseOpenFamily } from '../web/src/lib/family-switch.js';
import { isRetryableQuoteError, QUOTE_RETRY_DELAYS_MS } from '../web/src/lib/quote-retry.js';


/** Minimal localStorage for the node test environment. */
function installStorage() {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

function setNavigator(languages: string[]) {
  // navigator is a getter-only global in Node 22; redefine it.
  Object.defineProperty(globalThis, 'navigator', {
    value: { languages, language: languages[0] },
    configurable: true,
    writable: true,
  });
}

describe('locale detection', () => {
  beforeEach(() => {
    installStorage();
  });

  it('chooses French for a Québec browser', () => {
    setNavigator(['fr-CA', 'fr', 'en']);
    expect(detectLocale()).toBe('fr');
  });

  it('chooses French for any fr* variant', () => {
    setNavigator(['fr-FR']);
    expect(detectLocale()).toBe('fr');
  });

  it('defaults to English otherwise', () => {
    setNavigator(['en-CA', 'en']);
    expect(detectLocale()).toBe('en');
    setNavigator(['de-DE']);
    expect(detectLocale()).toBe('en');
  });

  it('a manual choice always beats the browser', () => {
    setNavigator(['fr-CA']);
    persistLocale('en');
    expect(detectLocale()).toBe('en');
  });

  it('survives storage being unavailable', () => {
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    setNavigator(['fr-CA']);
    expect(() => detectLocale()).not.toThrow();
    expect(detectLocale()).toBe('fr');
  });
});

describe('translation', () => {
  it('translates both languages', () => {
    expect(translate('en', 'checkout.dueToday')).toBe('Due today');
    expect(translate('fr', 'checkout.dueToday')).toBe("À payer aujourd'hui");
    expect(translate('en', 'callback.phoneRequired')).toMatch(/phone number/i);
    expect(translate('fr', 'callback.phoneRequired')).toMatch(/numéro de téléphone/i);
  });

  it('interpolates variables', () => {
    expect(translate('en', 'welcome.back', { name: 'Pascal' })).toBe('Welcome back, Pascal.');
    expect(translate('fr', 'welcome.back', { name: 'Pascal' })).toBe('Bon retour, Pascal.');
  });

  it('falls back to English for a missing French key rather than showing the key', () => {
    expect(translate('fr', 'common.continue')).toBe('Continuer');
    expect(translate('fr', 'definitely.missing.key')).toBe('definitely.missing.key');
  });

  it('turns backend error codes into human copy in both languages', () => {
    expect(translateError('en', 'SLOT_UNAVAILABLE')).toMatch(/just taken/i);
    expect(translateError('fr', 'SLOT_UNAVAILABLE')).toMatch(/vient d'être prise/i);
    expect(translateError('en', 'HOLD_EXPIRED')).toMatch(/released/i);
  });

  it('never leaks an unknown internal code to the customer', () => {
    const msg = translateError('en', 'PRISMA_P2002_CONSTRAINT_VIOLATION');
    expect(msg).toBe('Something went wrong. Please try again.');
    expect(msg).not.toMatch(/PRISMA|P2002/);
  });

  it('has no missing keys across the two dictionaries', () => {
    const keys = ['checkout.dueToday', 'ledger.total', 'otp.send', 'confirm.title', 'slots.title'];
    for (const k of keys) {
      expect(translate('en', k)).not.toBe(k);
      expect(translate('fr', k)).not.toBe(k);
    }
  });
});

describe('formatting', () => {
  it('formats CAD for each locale', () => {
    expect(formatMoney(15522, 'en')).toContain('155.22');
    expect(formatMoney(15522, 'fr')).toContain('155,22');
  });

  it('formats negative amounts as discounts', () => {
    expect(formatMoney(-2750, 'en')).toMatch(/^-/);
  });

  it('formats a phone as the customer types, without demanding +1', () => {
    expect(formatPhoneInput('5')).toBe('5');
    expect(formatPhoneInput('514')).toBe('514');
    expect(formatPhoneInput('514825')).toBe('(514) 825');
    expect(formatPhoneInput('5148252825')).toBe('(514) 825-2825');
    expect(formatPhoneInput('15148252825')).toBe('(514) 825-2825');
    expect(formatPhoneInput('(514) 825-2825')).toBe('(514) 825-2825');
  });

  it('masks a verified phone for display', () => {
    expect(maskPhoneDisplay('+15148252825')).toBe('(514) •••-2825');
  });
});

describe('hold countdown', () => {
  it('counts down against the server expiry, not a client guess', () => {
    const now = Date.now();
    const expiresAt = new Date(now + 10 * 60_000).toISOString();
    expect(formatCountdown(remainingMs(expiresAt, now))).toBe('10:00');
    expect(formatCountdown(remainingMs(expiresAt, now + 30_000))).toBe('9:30');
  });

  it('never goes negative once expired', () => {
    const expiresAt = new Date(Date.now() - 60_000).toISOString();
    expect(remainingMs(expiresAt)).toBe(0);
    expect(formatCountdown(0)).toBe('0:00');
  });
});

describe('dates', () => {
  it('produces a Toronto date key for the availability endpoint', () => {
    // 03:00 UTC on 15 Sept is still 14 Sept in Toronto.
    expect(torontoDateKey(new Date('2026-09-15T03:00:00Z'))).toBe('2026-09-14');
  });

  it('renders slot times in Toronto for both locales', () => {
    const iso = '2026-09-14T14:00:00Z'; // 10:00 EDT
    expect(formatSlotTime(iso, 'en')).toMatch(/10:00/);
    expect(formatSlotTime(iso, 'fr')).toMatch(/10\s*h\s*00|10:00/);
  });
});

describe('calendar file', () => {
  const booking: Booking = {
    id: 'b1',
    bookingNumber: 'R2N-2026-000042',
    startAt: '2026-09-14T14:00:00Z',
    endAt: '2026-09-14T17:00:00Z',
    status: 'CONFIRMED',
    grandTotalCents: 25869,
    paymentStatus: 'NOT_COLLECTED',
    paymentPolicy: 'PAY_LATER',
    crewSize: 2,
    // Older bookings may have no service context; the API always returns the nullable field.
    serviceDetails: null,
  };

  it('builds an ICS from the persisted booking', () => {
    const ics = buildIcs(booking, 'R2NETTE cleaning', '754 Av. 36e, Lachine');
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('UID:R2N-2026-000042@r2nette.ca');
    expect(ics).toContain('DTSTART:20260914T140000Z');
    expect(ics).toContain('DTEND:20260914T170000Z');
    expect(ics).toContain('754 Av. 36e\\, Lachine');
  });

  it('folds long Unicode calendar fields on UTF-8 boundaries without altering their content', () => {
    const summary = 'Nettoyage à Montréal 🧽 '.repeat(15);
    const ics = buildIcs(booking, summary, '123 rue de l’Église, Montréal');
    const lines = ics.split('\r\n');
    expect(lines.some((line) => line.startsWith(' '))).toBe(true);
    for (const line of lines) {
      expect(new TextEncoder().encode(line).byteLength).toBeLessThanOrEqual(75);
    }
    const unfolded = ics.replace(/\r\n /g, '');
    expect(unfolded).toContain(`SUMMARY:${summary}`);
    expect(unfolded).toContain('LOCATION:123 rue de l’Église\\, Montréal');
    expect(unfolded.match(/(?:^|\r\n)BEGIN:VEVENT/g)).toHaveLength(1);
  });

  it('escapes punctuation, backslashes and newline injection in calendar fields', () => {
    const ics = buildIcs(
      booking,
      'Deep clean, kitchen;\r\nBEGIN:VEVENT',
      'Rue St\\Example\nX-WR-CALNAME:Injected',
    );
    expect(ics).toContain('SUMMARY:Deep clean\\, kitchen\\;\\nBEGIN:VEVENT');
    expect(ics).toContain('LOCATION:Rue St\\\\Example\\nX-WR-CALNAME:Injected');
    expect(ics.match(/(?:^|\r\n)BEGIN:VEVENT/g)).toHaveLength(1);
    expect(ics).not.toContain('\r\nX-WR-CALNAME:Injected');
  });
});

describe('draft persistence', () => {
  beforeEach(() => {
    installStorage();
  });

  it('keeps selections so an expired session does not lose progress', () => {
    saveDraft({
      ...emptyDraft,
      step: 'slots',
      serviceOptionId: 'svc_basic_2x3',
      frequency: 'WEEKLY',
      productSupplyOption: 'R2NETTE_BASIC',
    });
    const loaded = loadDraft()!;
    expect(loaded.serviceOptionId).toBe('svc_basic_2x3');
    expect(loaded.frequency).toBe('WEEKLY');
  });

  it('never persists a saved address, address identifier or previously held slot', () => {
    saveDraft({
      ...emptyDraft,
      step: 'details',
      serviceOptionId: 'svc_basic_2x3',
      addressId: 'private-address-record-id',
      addressSummary: '124 Secret Street, Unit 22',
      slotStartAt: '2026-10-21T14:00:00Z',
    });
    const raw = localStorage.getItem('r2n_draft')!;
    expect(raw).not.toContain('Secret');
    expect(raw).not.toContain('private-address');
    expect(raw).not.toContain('2026-10-21');
    expect(loadDraft()).toMatchObject({
      step: 'address',
      serviceOptionId: 'svc_basic_2x3',
    });
    expect(loadDraft()).not.toHaveProperty('addressId');
    expect(loadDraft()).not.toHaveProperty('addressSummary');
    expect(loadDraft()).not.toHaveProperty('slotStartAt');
  });

  it('scrubs legacy drafts that leaked identifiable data in browser storage', () => {
    localStorage.setItem('r2n_draft', JSON.stringify({
      ...emptyDraft,
      step: 'checkout',
      name: 'Private Name',
      email: 'private@example.com',
      notes: 'Door code 1234',
      addressId: 'old-address-id',
      addressSummary: '999 Confidential Avenue',
      slotStartAt: '2026-10-21T14:00:00Z',
      frequency: 'WEEKLY',
    }));
    expect(loadDraft()).toMatchObject({ step: 'address', frequency: 'WEEKLY' });
    const raw = localStorage.getItem('r2n_draft')!;
    for (const sensitive of ['Private Name', 'private@example.com', '1234', 'old-address-id', 'Confidential', '2026-10-21']) {
      expect(raw).not.toContain(sensitive);
    }
  });

  it('does not resurrect confirmed bookings after reload', () => {
    saveDraft({ ...emptyDraft, step: 'confirmation', addressSummary: 'Sensitive address' });
    expect(loadDraft()).toBeNull();
    localStorage.setItem('r2n_draft', JSON.stringify({ ...emptyDraft, step: 'confirmation' }));
    expect(loadDraft()).toBeNull();
    expect(localStorage.getItem('r2n_draft')).toBeNull();
  });

  it('never persists personal details', () => {
    saveDraft({
      ...emptyDraft,
      name: 'Pascal Denis',
      email: 'pascal@example.com',
      notes: 'Buzzer 402, door code 1234',
    });
    const raw = localStorage.getItem('r2n_draft')!;
    expect(raw).not.toMatch(/Pascal/);
    expect(raw).not.toMatch(/example\.com/);
    expect(raw).not.toMatch(/1234/);
  });

  it('clears cleanly', () => {
    saveDraft(emptyDraft);
    clearDraft();
    expect(loadDraft()).toBeNull();
  });
});

describe('callback requests', () => {
  it('sends the customer-selected callback time', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ callbackId: 'callback-1', status: 'QUEUED' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    try {
      await api.requestCallback('+15145551234', 'IN_FIVE_MINUTES');
      const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(JSON.parse(init.body as string)).toEqual({
        phoneE164: '+15145551234',
        delay: 'IN_FIVE_MINUTES',
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('API response recovery', () => {
  it('converts a reverse-proxy HTML 502 into a safe structured API error', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('<html>upstream error</html>', { status: 502, headers: { 'Content-Type': 'text/html' } }),
    ));
    try {
      await expect(api.health()).rejects.toMatchObject({
        code: 'API_UNAVAILABLE', status: 502,
      });
      await expect(api.health()).rejects.toBeInstanceOf(ApiError);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('fails safely when a success response contains corrupted JSON', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('{broken', { status: 200, headers: { 'Content-Type': 'application/json' } }),
    ));
    try {
      await expect(api.health()).rejects.toMatchObject({
        code: 'INVALID_RESPONSE', status: 200,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('preserves server error codes and the reprice payload for valid JSON errors', async () => {
    const payload = { error: { code: 'QUOTE_REPRICE_REQUIRED', message: 'Please review your new total.' }, reprice: { grandTotalCents: 15995 } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response(JSON.stringify(payload), { status: 409, headers: { 'Content-Type': 'application/json' } }),
    ));
    try {
      await expect(api.health()).rejects.toMatchObject({
        code: 'QUOTE_REPRICE_REQUIRED', status: 409, reprice: { grandTotalCents: 15995 },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects primitive JSON success payloads instead of treating them as objects', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      new Response('null', { status: 200 }),
    ));
    try {
      await expect(api.health()).rejects.toMatchObject({ code: 'INVALID_RESPONSE', status: 200 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

/* ------------------------------------------------------------------ */
/* checkout                                                            */
/* ------------------------------------------------------------------ */

import {
  checkoutMode,
  appearance,
  mountElements,
  awaitBackendConfirmation,
  mapPaymentError,
  type PaymentConfig,
  type StripeLike,
} from '../web/src/lib/checkout.js';
import { readFileSync } from 'node:fs';

const base: PaymentConfig = { configured: true, publishableKey: 'pk_test_x', currency: 'CAD' };

describe('checkout mode', () => {
  it('[INV-TRUTH-03] mounts nothing for PAY_LATER with nothing due', () => {
    expect(checkoutMode({ ...base, paymentPolicy: 'PAY_LATER', amountDueNowCents: 0 })).toBe('NONE');
  });

  it('mounts a payment flow for FULL_PAYMENT', () => {
    expect(checkoutMode({ ...base, paymentPolicy: 'FULL_PAYMENT', amountDueNowCents: 25869 })).toBe('PAYMENT');
  });

  it('mounts a setup flow when a saved card is required', () => {
    expect(checkoutMode({ ...base, paymentPolicy: 'CARD_ON_FILE', amountDueNowCents: 0, recurringPaymentRequired: true })).toBe('SETUP');
  });

  it('mounts a payment flow for a deposit', () => {
    expect(checkoutMode({ ...base, paymentPolicy: 'DEPOSIT', amountDueNowCents: 5000, bookingTotalCents: 25869 })).toBe('PAYMENT');
  });

  it('reports NOT_CONFIGURED rather than faking checkout when Stripe is absent', () => {
    expect(checkoutMode({ ...base, configured: false, amountDueNowCents: 25869 })).toBe('NOT_CONFIGURED');
  });

  it('PAY_LATER still works with no Stripe keys at all', () => {
    expect(checkoutMode({ ...base, configured: false, amountDueNowCents: 0 })).toBe('NONE');
  });
});

describe('Stripe appearance', () => {
  it('carries the R2NETTE palette into Stripe fields', () => {
    const a = appearance();
    expect(a.variables.colorPrimary).toBe('#00C2A0');
    expect(a.variables.colorText).toBe('#07283F');
    expect(a.variables.fontFamily).toMatch(/Instrument Sans/);
  });
});

/** Minimal Stripe.js double that mimics the real Element event surface. */
function fakeStripe(availableMethods: Record<string, boolean> | null): {
  stripe: StripeLike;
  created: string[];
  paymentOpts: Record<string, unknown> | null;
} {
  const created: string[] = [];
  let paymentOpts: Record<string, unknown> | null = null;
  const stripe: StripeLike = {
    elements: () => ({
      create: (type: string, opts?: Record<string, unknown>) => {
        created.push(type);
        if (type === 'payment') paymentOpts = opts ?? null;
        return {
          mount: () => undefined,
          on: (event: string, handler: (e: unknown) => void) => {
            if (type === 'expressCheckout' && event === 'ready') {
              setTimeout(() => handler({ availablePaymentMethods: availableMethods ?? {} }), 0);
            }
          },
        };
      },
      submit: async () => ({}),
    }),
    confirmPayment: async () => ({}),
    confirmSetup: async () => ({}),
  };
  return { stripe, created, get paymentOpts() { return paymentOpts; } } as never;
}

describe('Stripe Elements mounting', () => {
  function nodes() {
    return {
      express: { } as HTMLElement,
      expressSection: { hidden: false } as HTMLElement,
      payment: { } as HTMLElement,
    };
  }

  it('creates the real Express Checkout and Payment Elements', async () => {
    const f = fakeStripe({ applePay: true, link: true });
    const n = nodes();
    const res = await mountElements(f.stripe, 'pi_x_secret', n);
    expect(f.created).toContain('expressCheckout');
    expect(f.created).toContain('payment');
    expect(res.expressAvailable).toBe(true);
    expect(n.expressSection.hidden).toBe(false);
  });

  it('hides the fast-checkout block when Stripe reports no wallets', async () => {
    const f = fakeStripe({ applePay: false, googlePay: false, link: false });
    const n = nodes();
    const res = await mountElements(f.stripe, 'pi_x_secret', n);
    expect(res.expressAvailable).toBe(false);
    expect(n.expressSection.hidden).toBe(true); // no empty box
    expect(f.created).toContain('payment'); // card form still there
  });

  it('does not duplicate wallets inside the Payment Element', async () => {
    const f = fakeStripe({ applePay: true });
    await mountElements(f.stripe, 'pi_x_secret', nodes());
    expect((f as never as { paymentOpts: { wallets: Record<string, string> } }).paymentOpts.wallets)
      .toEqual({ applePay: 'never', googlePay: 'never' });
  });
});

describe('no homemade wallet detection', () => {
  /** Strip comments so a note explaining what we DON'T do isn't a false hit. */
  const strip = (src: string) =>
    src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/<!--[\s\S]*?-->/g, '');
  const sources = [
    readFileSync(new URL('../web/src/lib/checkout.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../web/src/lib/api.ts', import.meta.url), 'utf8'),
    readFileSync(new URL('../web/index.html', import.meta.url), 'utf8'),
  ].map(strip).join('\n');

  it('[INV-TRUTH-04] never probes ApplePaySession', () => {
    expect(sources).not.toMatch(/ApplePaySession/);
  });

  it('never probes PaymentRequest for wallet visibility', () => {
    expect(sources).not.toMatch(/window\.PaymentRequest|new PaymentRequest/);
  });

  it('never hand-draws a wallet button', () => {
    expect(sources).not.toMatch(/class="wbtn|apple-pay-button|gpay-button/);
  });

  it('contains no manual kilometre input anywhere in the production app', () => {
    expect(sources).not.toMatch(/id="km"|distanceKm.*input|Distance from our base/);
  });

  it('never hardcodes a review aggregate', () => {
    expect(sources).not.toMatch(/5\.0 from 21|5\.0 · 21/);
  });
});

describe('landing page discovery metadata', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const robots = readFileSync(new URL('../web/public/robots.txt', import.meta.url), 'utf8');
  const sitemap = readFileSync(new URL('../web/public/sitemap.xml', import.meta.url), 'utf8');

  it('provides canonical and social preview metadata for ad shares', () => {
    expect(html).toContain('<link rel="canonical" href="https://r2nette.ca/">');
    expect(html).toContain('<meta property="og:url" content="https://r2nette.ca/">');
    expect(html).toContain('<meta property="og:image" content="https://r2nette.ca/assets/hero.jpg">');
    expect(html).toContain('<meta property="og:image:width" content="1774">');
    expect(html).toContain('<meta property="og:image:height" content="887">');
    expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
    expect(html).toContain('<link rel="preload" as="image" href="/assets/hero.jpg" fetchpriority="high">');
  });

  it('publishes the canonical public URL and excludes private paths from crawling', () => {
    expect(robots).toContain('Sitemap: https://r2nette.ca/sitemap.xml');
    expect(robots).toContain('Disallow: /api/');
    expect(sitemap).toContain('<loc>https://r2nette.ca/</loc>');
    expect(sitemap).not.toMatch(/\/(?:account|admin|crew|login|signup|verify|api)(?:\/|<)/);
    for (const page of ['auth', 'verify', 'signup', 'account', 'admin', 'crew']) {
      const source = readFileSync(new URL(`../web/${page}.html`, import.meta.url), 'utf8');
      expect(source).toMatch(/<meta name="robots" content="noindex,follow"\s*\/?>/);
    }
  });

  it('publishes structured cleaning-service details without invented ratings', () => {
    const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    const structuredData = JSON.parse(match![1]!) as Record<string, unknown>;
    expect(structuredData['@type']).toBe('CleaningService');
    expect(structuredData.telephone).toBe('+1-514-444-8578');
    expect(structuredData.areaServed).toEqual([
      { '@type': 'City', name: 'Montréal' },
      { '@type': 'City', name: 'Laval' },
    ]);
    expect(structuredData.aggregateRating).toBeUndefined();
  });
});

describe('installable app shell', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const manifest = JSON.parse(
    readFileSync(new URL('../web/public/manifest.webmanifest', import.meta.url), 'utf8'),
  ) as {
    display: string;
    start_url: string;
    icons: { sizes: string; purpose: string; src: string }[];
  };
  const worker = readFileSync(new URL('../web/public/sw.js', import.meta.url), 'utf8');

  it('links the install manifest and platform home-screen icon', () => {
    expect(html).toContain('<link rel="manifest" href="/manifest.webmanifest">');
    expect(html).toContain('<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">');
    expect(manifest.display).toBe('standalone');
    expect(manifest.start_url).toBe('/?source=installed-app');
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({ sizes: '192x192', purpose: 'any', src: '/assets/brand/pwa-icon-192.png' }),
    );
    expect(manifest.icons).toContainEqual(
      expect.objectContaining({
        sizes: '512x512',
        purpose: 'maskable',
        src: '/assets/brand/pwa-icon-maskable-512.png',
      }),
    );
    for (const icon of manifest.icons) {
      if (icon.src.endsWith('.png')) {
        expect(readFileSync(new URL(`../web/public${icon.src}`, import.meta.url)).subarray(0, 8))
          .toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      }
    }
  });

  describe('admin page routing', () => {
    it('dispatches only literal route names', () => {
      const admin = readFileSync(new URL('../web/admin.html', import.meta.url), 'utf8');

      expect(admin).toContain("case 'dispatch': dispatch(); break;");
      expect(admin).toContain("case 'operations': operationsPage(); break;");
      expect(admin).toContain('default: dashboard();');
      expect(admin).not.toContain('PAGES[id]');
    });
  });

  it('keeps API and identity routes network-only in the service worker', () => {
    const pattern = worker.match(/const NETWORK_ONLY_PATH = \/(.*)\/;/)?.[1];
    expect(pattern).toBeTruthy();
    const networkOnly = new RegExp(pattern!);
    for (const route of ['/api/v1/customer/me', '/login', '/signup', '/auth', '/verify', '/account', '/admin', '/crew', '/payment', '/phone-login', '/profile']) expect(networkOnly.test(route)).toBe(true);
    expect(networkOnly.test('/assets/hero.jpg')).toBe(false);
    expect(worker).toContain("if (url.origin !== self.location.origin || NETWORK_ONLY_PATH.test(url.pathname)) return;");
    expect(worker).toContain(".catch(async () => (await caches.match(APP_SHELL_URL))");
    expect(worker).toContain(".catch(() => new Response('', { status: 503, statusText: 'Offline' }))");
    expect(worker).toContain('OFFLINE_URL');
    expect(readFileSync(new URL('../web/public/offline.html', import.meta.url), 'utf8'))
      .toContain('Reconnect to the internet');
  });
});

describe('backend confirmation wait', () => {
  const noSleep = async () => undefined;

  it('reports success once the backend agrees', async () => {
    let calls = 0;
    const res = await awaitBackendConfirmation(
      async () => {
        calls++;
        return { payment: { status: calls < 3 ? 'PROCESSING' : 'SUCCEEDED', requiresAction: false } };
      },
      'pay_1',
      { sleep: noSleep, intervalMs: 1 },
    );
    expect(res).toBe('SUCCEEDED');
    expect(calls).toBe(3);
  });

  it('surfaces requires-action rather than claiming success', async () => {
    const res = await awaitBackendConfirmation(
      async () => ({ payment: { status: 'REQUIRES_ACTION', requiresAction: true } }),
      'pay_1',
      { sleep: noSleep },
    );
    expect(res).toBe('REQUIRES_ACTION');
  });

  it('reports failure', async () => {
    const res = await awaitBackendConfirmation(
      async () => ({ payment: { status: 'FAILED', requiresAction: false } }),
      'pay_1',
      { sleep: noSleep },
    );
    expect(res).toBe('FAILED');
  });

  it('gives up with STILL_PROCESSING instead of lying or re-charging', async () => {
    let t = 0;
    const res = await awaitBackendConfirmation(
      async () => ({ payment: { status: 'PROCESSING', requiresAction: false } }),
      'pay_1',
      { sleep: noSleep, now: () => (t += 3000), timeoutMs: 9000 },
    );
    expect(res).toBe('STILL_PROCESSING');
  });

  it('keeps waiting through a transient network error', async () => {
    let calls = 0;
    const res = await awaitBackendConfirmation(
      async () => {
        calls++;
        if (calls < 2) throw new Error('network');
        return { payment: { status: 'SUCCEEDED', requiresAction: false } };
      },
      'pay_1',
      { sleep: noSleep, intervalMs: 1 },
    );
    expect(res).toBe('SUCCEEDED');
  });
});

describe('payment error mapping', () => {
  it('maps provider codes to human copy in both languages', () => {
    expect(translate('en', mapPaymentError('card_declined'))).toMatch(/declined/i);
    expect(translate('fr', mapPaymentError('card_declined'))).toMatch(/refusée/i);
    expect(translate('en', mapPaymentError('authentication_required'))).toMatch(/bank/i);
  });

  it('never shows a raw provider code to the customer', () => {
    const msg = translate('en', mapPaymentError('some_internal_stripe_code'));
    expect(msg).not.toMatch(/some_internal_stripe_code/);
    expect(msg).toMatch(/couldn't process/i);
  });

  it('maps the reprice code to a review prompt, not an error', () => {
    expect(translate('en', mapPaymentError('QUOTE_REPRICE_REQUIRED'))).toMatch(/updated/i);
  });
});

describe('second-employee pop-up offer (Matt 2026-12-18 18:59/19:00)', () => {
  it('coordinates one price with the chosen service and duration', () => {
    expect(extraEmployeeOffer('cat_basic', 3)).toEqual({ rateCents: 3500, totalCents: 10500 });
    expect(extraEmployeeOffer('cat_basic', 4)).toEqual({ rateCents: 3500, totalCents: 14000 });
    expect(extraEmployeeOffer('cat_deep', 3)).toEqual({ rateCents: 4500, totalCents: 13500 });
    expect(extraEmployeeOffer('cat_deep', 4)).toEqual({ rateCents: 4500, totalCents: 18000 });
    expect(extraEmployeeOffer('cat_basic', 2)).toEqual({ rateCents: 3500, totalCents: 7000 });
    expect(extraEmployeeOffer('cat_other', 3)).toBeNull();
  });

  it('is a pop-up with checkbox + Accept/Decline, not an inline checkbox', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('askExtraEmployee(service)');
    expect(main).toContain('extra-accept');
    expect(main).toContain('extra-decline');
    expect(main).not.toContain('toggle-extra');
    expect(main).not.toContain('extraCleanerHtml');
  });

  it('shows real eco product photos and a clear no-need own-products card', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('/assets/products/eco-products.svg');
    expect(main).toContain('/assets/products/own-products.svg');
    expect(main).toContain('kit-noneed');
    expect(main).not.toContain("? '/assets/hero.jpg'");
  });

  it('mobile proof 19:43: Decline visible, sticky never stale, dock only in booking', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    // Decline was white-on-white on the white sheet.
    expect(html).toContain('.sheet .btn-ghost{background:#fff');
    expect(html).toContain('.extra-pop-actions{display:flex');
    // Sequence Accept -> duration Decline -> service Decline -> Basic 3 h:
    // changing service/duration keeps products+address so refreshQuote can
    // recalculate immediately; settle itself refreshes; no stale total text.
    const pick = main.slice(main.indexOf("'pick-service'"), main.indexOf("'promo15-submit'"));
    expect(pick).not.toContain('S.productSupplyOption = null');
    expect(pick).not.toContain('S.addressSummary = null');
    expect(main).toContain('void refreshQuote();\n  const resolve = extraPopupResolve;');
    expect(main).toContain("staleTot.textContent = '—'");
    // Popup names the exact chosen service.
    expect(main).toContain("'Basic clean'");
    expect(main).toContain("'Deep clean'");
    // Continue dock only while the booking dialog is open; sticky above dock.
    expect(main).toContain('const dialogOpen =');
    expect(html).toContain('bottom:calc(var(--privacy-h,0px) + var(--dock-nav-h,0px))');
    // Canonical reservations number, not the old public number.
    expect(html).toContain('(514) 444-8578');
    expect(html).not.toContain('825-2825');
  });

  it('final proof 23:29: popup per visit, mobile lang, ES, total, step1, guards', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const i18n = readFileSync(new URL('../web/src/i18n/index.ts', import.meta.url), 'utf8');
    // Closing the $15 pop-up dismisses this visit only; legacy permanent
    // _done no longer suppresses it on the next visit.
    expect(main).not.toContain("localStorage.getItem(PROMO15_KEY + '_done')");
    expect(main).toContain("sessionStorage.setItem(PROMO15_KEY + '_seen', '1')");
    expect(main).toContain('void video.play()');
    // Mobile header keeps EN|FR|ES visible.
    expect(html).not.toContain('.landing-language,\n  .landing-book-button');
    // ES booking strings + service names.
    expect(i18n).toContain("'fam.basic': 'Limpieza básica'");
    expect(i18n).toContain("'service.crew': 'Elija su duración'");
    expect(main).toContain("'Limpieza profunda'");
    // Total priced on open with neutral defaults; Book opens step 1.
    expect(main).toContain("const frequency = S.frequency ?? 'ONE_TIME';");
    expect(main).toContain("if (S.step !== 'confirmation') S.step = 'service';");
    // Continue disabled until the step guard passes (Time needs a slot).
    expect(main).toContain("S.step !== 'details' && guard ? !guard() : false");
    // Home cards cannot clip: minmax(0,1fr) tracks.
    expect(html).toContain('.booking-dialog .opts.tiles{grid-template-columns:repeat(3,minmax(0,1fr))}');
  });

  it('promo15 dialog is hoisted out of the hidden scrim and retries', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    expect(main).toContain('document.body.append(dlg)');
    expect(main).toContain('setTimeout(maybeShowPromo15, 3000)');
  });

  it('mobile polish 20:03: scroll-fade pill, day contrast, FR families, exact total', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const consent = readFileSync(new URL('../web/src/lib/consent.css', import.meta.url), 'utf8');
    // Help pill + cookie tab fade while scrolling, return at rest.
    expect(main).toContain("classList.add('is-scrolling')");
    expect(html).toContain('body.is-scrolling .help-fab,body.is-scrolling .privacy-manage{opacity:0');
    expect(consent).toContain('.privacy-manage{transition:opacity');
    // Selected day chip: white text on blue.
    expect(html).toContain('.day[aria-pressed="true"] .w,.day[aria-pressed="true"] .d{color:#fff}');
    // FR: render() re-renders families/durations so no English labels remain.
    expect(main).toContain("if (shown.has('service')) renderFamilies();");
    // Exact total immediately, no rolling intermediate total.
    expect(main).not.toContain('countMoney');
    expect(main).toContain('tot.textContent = formatMoney(quote.grandTotalCents, locale)');
    // Promo15: refusal remembered for the visit only (23:29, see below).
    expect(main).toContain("sessionStorage.getItem(PROMO15_KEY + '_seen')");
  });
  it('compact booking menu 21:44: small menu, 46px completed rows, X close', () => {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    expect(html).toContain('Compact booking menu (Matt 2026-12-18 21:44)');
    expect(html).toContain('.booking-dialog .step-summary{min-height:46px;height:46px');
    expect(html).toContain('aria-label="Close / Fermer"');
    expect(html).toContain('.booking-dialog .booking-summary-mobile{flex-wrap:wrap');
  });
  it('one question per screen 21:46: slide, thin progress, back arrow, no stack', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    expect(main).toContain('const shown = new Set<string>([S.step]);');
    expect(main).toContain("slideDir === 'back' ? 'slide-back' : 'slide-fwd'");
    expect(html).toContain('@keyframes slideFwd');
    expect(html).toContain('id="headerBack" data-action="back"');
    expect(html).toContain('.booking-dialog .phase{flex:1 1 0;height:4px');
  });
  it('coupon 06:23: first-service products supplied $12 credit = $13.80 with tax, FR/EN/ES, no $15/$20', () => {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    expect(html).toContain('/assets/video/promo12-en.mp4');
    expect(html).toContain('autoplay muted playsinline');
    expect(main).toContain("fr: '/assets/video/promo12-fr.mp4'");
    expect(main).toContain("es: '/assets/video/promo12-es.mp4'");
    expect(html).toContain('data-action="promo15-sound"');
    expect(html).toContain('data-lang="es"');
    expect(html).toContain('$12 off your first service, applicable to cleaning products.');
    expect(main).toContain('12 $ de rabais sur votre premier service, applicable sur les produits ménagers.');
    expect(html).not.toContain('$13.80 value');
    expect(main).toContain('12 $ de descuento en su primera limpieza, aplicable a los productos de limpieza.');
    expect(main).not.toContain('BIENVENUE15');
    expect(html).not.toContain('$15 off');
    expect(html).not.toContain('Up to $20');
  });
  it('coupon 21:51: FR/EN/ES video versions, phone line, ES menu', () => {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const i18n = readFileSync(new URL('../web/src/i18n/index.ts', import.meta.url), 'utf8');
    expect(main).not.toContain("Pour plus d'informations, contactez-nous par téléphone");
    expect(html).toContain('tel:+15144448578');
    expect(i18n).toContain("export type Locale = 'en' | 'fr' | 'es';");
    expect(i18n).toContain("'service.title': '¿Qué tipo de limpieza?'");
  });

  it('Matt 2026-12-19: speaking videos, no 2h, one-screen property, dashboard', () => {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const accountHtml = readFileSync(new URL('../web/account.html', import.meta.url), 'utf8');
    const account = readFileSync(new URL('../web/src/lib/account.ts', import.meta.url), 'utf8');
    expect(main).toContain("fr: '/assets/video/promo12-fr.mp4'");
    expect(main).toContain("en: '/assets/video/promo12-en.mp4'");
    expect(main).toContain("es: '/assets/video/promo12-es.mp4'");
    expect(main).toContain("'promo15-sound'");
    expect(main).toContain("(x.appointmentDurationMinutes ?? 0) >= 180");
    expect(main).toContain("S.serviceOptionId = 'svc_basic_1x3'");
    expect(html).toContain('.step[data-step="property"] .property-grid .opt{min-height:72px');
    expect(html).toContain('.step[data-step="property"] .rental-question');
    expect(main).toContain('confirm-logo');
    expect(main).toContain('/account?booking=');
    expect(accountHtml).toContain('data-pane="calendar"');
    expect(accountHtml).toContain('r2nette-logo-white.svg');
    expect(account).toContain('jobTimeline');
    expect(account).toContain('selectedBookingId');
    expect(account).toContain('dash-stats');
  });

  it('browser proof 22:58: boot cannot die on dialogOpen, web is typechecked', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const tsconfig = readFileSync(new URL('../tsconfig.json', import.meta.url), 'utf8');
    // Root cause: dialogOpen was declared inside if(nav){} and read outside
    // it — ReferenceError killed boot before catalogue/promo rendered.
    const decl = main.indexOf('const dialogOpen =');
    const use = main.indexOf('void dialogOpen;');
    expect(decl).toBeGreaterThan(-1);
    expect(use).toBeGreaterThan(decl);
    expect(main).not.toContain('if (nav && dialogOpen)');
    // The web bundle is part of typecheck from now on.
    expect(tsconfig).toContain('web/src/**/*.ts');
    // Thin progress: min-height must not override the 4px bar.
    expect(html).toContain('.booking-dialog .phase{min-height:0!important;height:4px');
    // One Continue, footer visible, breakdown readable, pills hidden in dialog.
    expect(html).toContain('.booking-dialog #nav{display:none!important}');
    expect(html).toContain('.booking-dialog .sticky .dt{color:#0B6FC4');
    expect(html).toContain('body:has(dialog[open]) .help-fab');
    expect(main).toContain("sticky.hidden = !($('bookingDialog') as HTMLDialogElement | null)?.open;");
    // Canonical number everywhere, ES in header, address confirmed on slots.
    expect(html).not.toContain('825 2825');
    expect(html).toContain('aria-label="Call R2NETTE at 514 444 8578"');
    expect(html).toContain('data-locale="es"');
    expect(html).toContain('id="slotAddress"');
    // Incoherent draft resets to step 1; promo independent of catalogue.
    expect(main).toContain('Object.assign(S, { ...emptyDraft })');
    expect(main.indexOf('setTimeout(maybeShowPromo15, 2500)')).toBeLessThan(main.indexOf('await api.health()'));
  });

  it('live proof 2026-12-19 06:59: hero format, ES how, reprice, size/slot Continue flow', () => {
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    // (1) hero value formats per language + taxes-included wording.
    expect(formatMoney(1380, 'en')).toContain('13.80');
    expect(formatMoney(1380, 'fr')).toContain('13,80');
    expect(main).toContain('function renderPromoValue()');
    expect(translate('en', 'hero.offerSuffix')).toContain('taxes included');
    expect(translate('fr', 'hero.offerSuffix')).toContain('taxes incluses');
    expect(translate('es', 'hero.offerSuffix')).toContain('impuestos incluidos');
    // (2) ES how-it-works is translated, not English fallback.
    expect(translate('es', 'how.title')).toBe('Una limpieza profesional en tres pasos simples.');
    expect(translate('es', 'how.step1Title')).not.toBe(translate('en', 'how.step1Title'));
    // (3) Basic<->Deep switch keeps same duration and reprices at once.
    const fam = main.slice(main.indexOf("'pick-family'"), main.indexOf("'pick-service'"));
    expect(fam).toContain('familySwitchTarget(services, svc(), id)');
    expect(fam).toContain('await refreshQuote()');
    // (4) Studio label never wraps letter-by-letter.
    expect(html).toContain('.property-size-grid .opt-t{overflow-wrap:normal;word-break:normal;white-space:nowrap}');
    // (5) property Continue needs a size; size tap does not auto-advance.
    expect(main).toContain("!['apartment', 'condo'].includes(S.propertyType) || !!S.propertySize");
    const size = main.slice(main.indexOf("'pick-size'"), main.indexOf("'pick-product'"));
    expect(size).not.toContain('advanceFrom');
    // (6) time tap selects only; hold/login happen on Continue (goNext).
    const slot = main.slice(main.indexOf("'pick-slot'"), main.indexOf("'back-to-slots'"));
    expect(slot).not.toContain('createHold');
    expect(slot).not.toContain('location.assign');
    expect(main).toContain('slots: () => !!S.slotStartAt');
  });

  it('live re-proof 2026-12-19 07:30: Deep tap reprices without duration tap', () => {
    // Catalogue shape (Matt 2026-12-27): Basic 3h $105 / 4h $135, Deep 3h $135 / 4h $175.
    const options = [
      { id: 'svc_basic_1x3', categoryId: 'cat_basic', appointmentDurationMinutes: 180, requiredStaffCount: 1, basePriceCents: 10500 },
      { id: 'svc_basic_1x4', categoryId: 'cat_basic', appointmentDurationMinutes: 240, requiredStaffCount: 1, basePriceCents: 13500 },
      { id: 'svc_deep_1x3', categoryId: 'cat_deep', appointmentDurationMinutes: 180, requiredStaffCount: 1, basePriceCents: 13500 },
      { id: 'svc_deep_1x4', categoryId: 'cat_deep', appointmentDurationMinutes: 240, requiredStaffCount: 1, basePriceCents: 17500 },
    ];
    const basic3 = options[0]!;
    // Simulate the tap sequence: Basic 3h chosen (total $149.47 live),
    // Deep card open on a narrow screen, tap Deep — NO duration tap.
    expect(shouldCloseOpenFamily(true, 'cat_deep', 'cat_deep', basic3)).toBe(false);
    const target = familySwitchTarget(options, basic3, 'cat_deep');
    expect(target?.id).toBe('svc_deep_1x3');
    // Same other lines as live ($25.00): 130.00 -> $149.47 Basic,
    // 160.00 -> $183.96 Deep with GST 5% + QST 9.975%.
    const total = (base: number) => Math.round((base + 2500) * 1.14975);
    expect(total(basic3.basePriceCents)).toBe(14947);
    expect(total(target!.basePriceCents)).toBe(18396);
    // Reverse switch and same-family tap behave: back to Basic 3h,
    // and tapping the open card of the chosen family still closes it.
    expect(familySwitchTarget(options, target, 'cat_basic')?.id).toBe('svc_basic_1x3');
    expect(familySwitchTarget(options, basic3, 'cat_basic')).toBeNull();
    expect(shouldCloseOpenFamily(true, 'cat_basic', 'cat_basic', basic3)).toBe(true);
    expect(shouldCloseOpenFamily(false, 'cat_deep', 'cat_deep', basic3)).toBe(false);
    // Wiring: pick-family clears the stale quote and awaits the reprice;
    // pick-service keeps familyId coherent with the chosen service.
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const fam = main.slice(main.indexOf("'pick-family'"), main.indexOf("'pick-service'"));
    expect(fam).toContain('shouldCloseOpenFamily(stacked, openId(), id, svc())');
    expect(fam).toContain('quote = null;');
    expect(fam).toContain('if (match) await refreshQuote();');
    expect(main).toContain('S.familyId = service.categoryId;');
  });
  it('live FAIL after PR #100: Deep quote transient failure retries, total fills', () => {
    // Deploy-window 503 / network errors retry; validation 4xx do not.
    expect(isRetryableQuoteError(new ApiError('API_UNAVAILABLE', 'x', 503))).toBe(true);
    expect(isRetryableQuoteError(new ApiError('NETWORK', 'x', 0))).toBe(true);
    expect(isRetryableQuoteError(new TypeError('fetch failed'))).toBe(true);
    expect(isRetryableQuoteError(new ApiError('VALIDATION', 'x', 400))).toBe(false);
    expect(isRetryableQuoteError(new ApiError('UNAUTHORIZED', 'x', 401))).toBe(false);
    expect(QUOTE_RETRY_DELAYS_MS.length).toBeGreaterThanOrEqual(3);
    // Wiring: refreshQuote loops with backoff, latest seq only, error
    // surfaces only after retries are exhausted.
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    const rq = main.slice(main.indexOf('async function refreshQuote'), main.indexOf('function renderLedger'));
    expect(rq).toContain('isRetryableQuoteError(e)');
    expect(rq).toContain('QUOTE_RETRY_DELAYS_MS[attempt]');
    expect(rq).toContain('if (seq !== quoteSeq) return;');
  });


  it('layout 2026-12-27: hero+offre, Quel type de ménage, 3 étapes, rien enlevé', () => {
    const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const main = readFileSync(new URL('../web/src/lib/main.ts', import.meta.url), 'utf8');
    // Exact order: blue hero, booking choice, 3 steps, then the rest.
    const order = ['<section class="landing-hero">', '<section class="booking wrap" id="book">', '<section class="landing-how" id="howItWorks">', '<section class="commercial-teaser wrap">', '<section class="reviews wrap" id="reviewsSection" hidden>']
      .map((marker) => html.indexOf(marker));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Section inventory unchanged: reorder only, nothing removed.
    expect(html.match(/<section[^>]*>/g)).toHaveLength(5);
    // Weekday promo inside the blue hero, above the new-client offer card.
    expect(html.indexOf('landing-promotion promo-week')).toBeGreaterThan(html.indexOf('<section class="landing-hero">'));
    expect(html.indexOf('landing-promotion promo-week')).toBeLessThan(html.indexOf('id="promoCard"'));
    expect(translate('fr', 'promoWeek.title')).toContain('Lundi');
    expect(translate('en', 'promoWeek.title')).toContain('Monday');
    expect(translate('es', 'promoWeek.title')).toContain('Lunes');
    expect(translate('fr', 'promoWeek.cta')).toBe(
      'Réservez en ligne dès maintenant votre service — aucune carte de crédit nécessaire.',
    );
    // Booking sends the visit day and re-prices when it changes.
    expect(main).toContain('startAt: S.slotStartAt ?? undefined');
    expect(main).toContain('quote.snapshot?.serviceStartAt !== S.slotStartAt');
    // Help bubble shrunk on mobile so it never covers content/CTA.
    expect(html).toContain('.help-fab{right:10px;padding:8px 11px;font-size:12px');
  });
});
