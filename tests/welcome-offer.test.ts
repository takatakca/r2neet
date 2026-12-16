import { describe, it, expect, beforeEach } from 'vitest';
import {
  formatOfferAmount,
  welcomeOfferLines,
  welcomeSeenRecently,
  rememberWelcomeSeen,
  shouldOfferWelcome,
  WELCOME_STORAGE_KEY,
  WELCOME_SNOOZE_DAYS,
  WELCOME_SIGNUP_HREF,
  type PublicPromotions,
} from '../web/src/lib/welcome-offer.js';
import { translate } from '../web/src/i18n/index.js';
import { PROMOTIONS } from '../src/data/promotions.js';
import { PromotionFamily } from '../src/domain/types.js';

/** Same payload shape as GET /api/v1/promotions/public in production. */
const live: PublicPromotions = {
  newCustomer: [
    { code: 'NEW_CUSTOMER_DEEP', amountCents: 2000, categoryId: 'cat_deep' },
    { code: 'NEW_CUSTOMER_BASIC', amountCents: 1500, categoryId: 'cat_basic' },
  ],
  maxAmountCents: 2000,
};

const DAY = 24 * 60 * 60 * 1000;
// Intl puts a no-break (or narrow no-break) space before "$" in French.
const spaces = (s: string) => s.replace(/[  ]/g, ' ');

function installStorage(opts: { broken?: boolean } = {}) {
  const store = new Map<string, string>();
  (globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => {
      if (opts.broken) throw new Error('denied');
      return store.get(k) ?? null;
    },
    setItem: (k: string, v: string) => {
      if (opts.broken) throw new Error('denied');
      store.set(k, v);
    },
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
  };
  return store;
}

const gate = {
  path: '/',
  hash: '',
  signedIn: false,
  offerCount: 2,
  seenRecently: false,
};

describe('sign-up pop-up: offer lines', () => {
  it('lists the live offers, biggest first, in English and French', () => {
    expect(welcomeOfferLines(live, 'en')).toEqual(['Deep Cleaning: $20 off', 'Basic Cleaning: $15 off']);
    expect(welcomeOfferLines(live, 'fr').map(spaces)).toEqual([
      'Grand ménage : 20 $ de rabais',
      'Ménage de base : 15 $ de rabais',
    ]);
  });

  it('never invents an amount: no live offer, no line', () => {
    expect(welcomeOfferLines({ newCustomer: [], maxAmountCents: null }, 'en')).toEqual([]);
    expect(
      welcomeOfferLines({ newCustomer: [{ code: 'X', amountCents: 0, categoryId: 'cat_basic' }], maxAmountCents: 0 }, 'fr'),
    ).toEqual([]);
  });

  it('uses the generic line, not a guessed service, for an unknown category', () => {
    const other = { newCustomer: [{ code: 'X', amountCents: 1250, categoryId: 'cat_other' }], maxAmountCents: 1250 };
    expect(welcomeOfferLines(other, 'en')).toEqual(['$12.50 off your first clean']);
    const none = { newCustomer: [{ code: 'Y', amountCents: 1000, categoryId: null }], maxAmountCents: 1000 };
    expect(welcomeOfferLines(none, 'fr').map(spaces)).toEqual(['10 $ de rabais sur votre premier ménage']);
  });

  it('matches the new-client offers the promotion engine is seeded with', () => {
    const seeded: PublicPromotions = {
      newCustomer: PROMOTIONS.filter((p) => p.family === PromotionFamily.NEW_CUSTOMER && p.active).map((p) => ({
        code: p.code,
        amountCents: p.amountCents ?? 0,
        categoryId: p.eligibleCategoryIds?.[0] ?? null,
      })),
      maxAmountCents: null,
    };
    expect(welcomeOfferLines(seeded, 'en')).toEqual(welcomeOfferLines(live, 'en'));
  });

  it('formats whole and fractional amounts per language', () => {
    expect(formatOfferAmount(2000, 'en')).toBe('$20');
    expect(spaces(formatOfferAmount(2000, 'fr'))).toBe('20 $');
    expect(formatOfferAmount(1250, 'en')).toBe('$12.50');
    expect(spaces(formatOfferAmount(1250, 'fr'))).toBe('12,50 $');
  });
});

describe('sign-up pop-up: when it may open', () => {
  it('opens on the home page for a visitor who is not signed in', () => {
    expect(shouldOfferWelcome(gate)).toBe(true);
    expect(shouldOfferWelcome({ ...gate, hash: '#' })).toBe(true);
  });

  it('stays closed everywhere else', () => {
    expect(shouldOfferWelcome({ ...gate, path: '/account' })).toBe(false);
    expect(shouldOfferWelcome({ ...gate, hash: '#book' })).toBe(false);
    expect(shouldOfferWelcome({ ...gate, signedIn: true })).toBe(false);
    expect(shouldOfferWelcome({ ...gate, offerCount: 0 })).toBe(false);
    expect(shouldOfferWelcome({ ...gate, seenRecently: true })).toBe(false);
  });

  it('sends the visitor to sign-up, then back to booking', () => {
    const url = new URL(WELCOME_SIGNUP_HREF, 'https://r2nette.ca');
    expect(url.pathname).toBe('/signup');
    expect(url.searchParams.get('returnTo')).toBe('/#book');
  });
});

describe('sign-up pop-up: snooze', () => {
  beforeEach(() => {
    installStorage();
  });

  it('is not seen until it has been closed or followed', () => {
    expect(welcomeSeenRecently()).toBe(false);
  });

  it(`stays away for ${WELCOME_SNOOZE_DAYS} days, then may return`, () => {
    const now = Date.parse('2026-12-16T13:00:00Z');
    rememberWelcomeSeen(now);
    expect(localStorage.getItem(WELCOME_STORAGE_KEY)).toBe('2026-12-16T13:00:00.000Z');
    expect(welcomeSeenRecently(now + DAY)).toBe(true);
    expect(welcomeSeenRecently(now + (WELCOME_SNOOZE_DAYS - 1) * DAY)).toBe(true);
    expect(welcomeSeenRecently(now + (WELCOME_SNOOZE_DAYS + 1) * DAY)).toBe(false);
  });

  it('ignores a damaged value', () => {
    localStorage.setItem(WELCOME_STORAGE_KEY, 'not a date');
    expect(welcomeSeenRecently()).toBe(false);
  });

  it('does not nag when storage is blocked', () => {
    installStorage({ broken: true });
    expect(welcomeSeenRecently()).toBe(true);
    expect(() => rememberWelcomeSeen()).not.toThrow();
  });
});

describe('sign-up pop-up: copy', () => {
  const keys = [
    'hero.offerLabel',
    'welcomeOffer.title',
    'welcomeOffer.body',
    'welcomeOffer.line',
    'welcomeOffer.lineAny',
    'welcomeOffer.cat_basic',
    'welcomeOffer.cat_deep',
    'welcomeOffer.fine',
    'welcomeOffer.cta',
    'welcomeOffer.later',
    'welcomeOffer.close',
  ];

  it('exists in every language, with no amount typed into the copy', () => {
    for (const locale of ['en', 'fr'] as const) {
      for (const key of keys) {
        const text = translate(locale, key);
        expect(text, `${locale} ${key}`).not.toBe(key);
        expect(text, `${locale} ${key}`).not.toMatch(/\d/);
      }
    }
  });
});
