/**
 * Sign-up pop-up for the new-client offer.
 *
 * Owner directive (every TAKATAK site): a sign-up pop-up shows the new-client
 * discount taken from the project, never a typed-in amount. The amounts here
 * come from GET /api/v1/promotions/public, the same promotion engine that
 * prices the booking, so a changed or disabled offer changes or hides the
 * pop-up by itself.
 *
 * Shown once, on the home page, to visitors who are not signed in, after the
 * cookie banner has been answered and never over another dialog. Closing it,
 * or following its button, keeps it away for WELCOME_SNOOZE_DAYS.
 */
import { translate, type Locale } from '../i18n/index.js';

export interface PublicPromotions {
  newCustomer: { code: string; amountCents: number; categoryId: string | null }[];
  maxAmountCents: number | null;
}

export const WELCOME_STORAGE_KEY = 'r2n_welcome_offer_seen';
export const WELCOME_SNOOZE_DAYS = 30;
export const WELCOME_DELAY_MS = 5000;
export const WELCOME_SIGNUP_HREF = '/signup?returnTo=%2F%23book';

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole dollars when the offer has no cents: "$20" in English, "20 $" in French. */
export function formatOfferAmount(cents: number, locale: Locale): string {
  const whole = cents % 100 === 0;
  return new Intl.NumberFormat(locale === 'fr' ? 'fr-CA' : 'en-CA', {
    style: 'currency',
    currency: 'CAD',
    currencyDisplay: 'narrowSymbol',
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(cents / 100);
}

/**
 * One line per live offer, biggest first. A category the copy does not know
 * gets the generic line rather than a guessed service name.
 */
export function welcomeOfferLines(promos: PublicPromotions, locale: Locale): string[] {
  const seen = new Set<string>();
  return [...promos.newCustomer]
    .filter((p) => Number.isInteger(p.amountCents) && p.amountCents > 0)
    .sort((a, b) => b.amountCents - a.amountCents)
    .map((p) => {
      const amount = formatOfferAmount(p.amountCents, locale);
      const serviceKey = `welcomeOffer.${p.categoryId ?? ''}`;
      const service = translate(locale, serviceKey);
      return p.categoryId && service !== serviceKey
        ? translate(locale, 'welcomeOffer.line', { service, amount })
        : translate(locale, 'welcomeOffer.lineAny', { amount });
    })
    .filter((line) => (seen.has(line) ? false : (seen.add(line), true)));
}

export function welcomeSeenRecently(now = Date.now()): boolean {
  try {
    const raw = localStorage.getItem(WELCOME_STORAGE_KEY);
    if (!raw) return false;
    const at = Date.parse(raw);
    return Number.isFinite(at) && now - at < WELCOME_SNOOZE_DAYS * DAY_MS;
  } catch {
    // Storage unavailable: treat as seen rather than show it on every page.
    return true;
  }
}

export function rememberWelcomeSeen(now = Date.now()): void {
  try {
    localStorage.setItem(WELCOME_STORAGE_KEY, new Date(now).toISOString());
  } catch {
    /* private browsing: nothing to keep */
  }
}

export interface WelcomeGate {
  path: string;
  hash: string;
  signedIn: boolean;
  offerCount: number;
  seenRecently: boolean;
}

export function shouldOfferWelcome(g: WelcomeGate): boolean {
  return (
    g.path === '/' &&
    (g.hash === '' || g.hash === '#') &&
    !g.signedIn &&
    g.offerCount > 0 &&
    !g.seenRecently
  );
}

/* ------------------------------------------------------------------ */
/* DOM (browser only)                                                  */
/* ------------------------------------------------------------------ */

let current: { promos: PublicPromotions; locale: Locale } | null = null;

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function render(dialog: HTMLDialogElement, promos: PublicPromotions, locale: Locale): void {
  const t = (k: string) => escapeHtml(translate(locale, k));
  const lines = welcomeOfferLines(promos, locale)
    .map((line) => `<li>${escapeHtml(line)}</li>`)
    .join('');
  dialog.innerHTML = `<form method="dialog" class="welcome-offer-card">
    <button class="welcome-offer-close" value="close" aria-label="${t('welcomeOffer.close')}">×</button>
    <p class="welcome-offer-eyebrow">${t('hero.offerLabel')}</p>
    <h2 id="welcomeOfferTitle">${t('welcomeOffer.title')}</h2>
    <p id="welcomeOfferBody" class="welcome-offer-body">${t('welcomeOffer.body')}</p>
    <ul class="welcome-offer-lines">${lines}</ul>
    <p class="welcome-offer-fine">${t('welcomeOffer.fine')}</p>
    <div class="welcome-offer-actions">
      <a class="btn btn-primary" href="${WELCOME_SIGNUP_HREF}" data-welcome-cta autofocus>${t('welcomeOffer.cta')}</a>
      <button class="btn btn-ghost" value="later">${t('welcomeOffer.later')}</button>
    </div>
  </form>`;
}

/** Re-render in place when the visitor switches language while it is open. */
export function refreshWelcomeOffer(locale: Locale): void {
  const dialog = document.getElementById('welcomeOffer') as HTMLDialogElement | null;
  if (!dialog || !current) return;
  current.locale = locale;
  render(dialog, current.promos, locale);
}

function openWhenFree(promos: PublicPromotions, getLocale: () => Locale): void {
  // Never on top of the booking flow, the cookie preferences or any dialog.
  if (document.querySelector('dialog[open]') || document.visibilityState !== 'visible') return;
  if (typeof HTMLDialogElement === 'undefined') return;
  let dialog = document.getElementById('welcomeOffer') as HTMLDialogElement | null;
  if (!dialog) {
    dialog = document.createElement('dialog');
    dialog.id = 'welcomeOffer';
    dialog.className = 'welcome-offer';
    dialog.setAttribute('aria-labelledby', 'welcomeOfferTitle');
    dialog.setAttribute('aria-describedby', 'welcomeOfferBody');
    document.body.append(dialog);
    dialog.addEventListener('close', () => rememberWelcomeSeen());
    dialog.addEventListener('click', (e) => {
      // A click on the backdrop lands on the dialog element itself.
      if (e.target === dialog) dialog!.close('backdrop');
      if ((e.target as HTMLElement).closest('[data-welcome-cta]')) rememberWelcomeSeen();
    });
  }
  current = { promos, locale: getLocale() };
  render(dialog, promos, current.locale);
  dialog.showModal();
}

/**
 * Called once per page load with the live promotions. Waits for the cookie
 * banner to be answered, then WELCOME_DELAY_MS, then opens if still allowed.
 */
export function scheduleWelcomeOffer(opts: {
  promos: PublicPromotions;
  signedIn: boolean;
  getLocale: () => Locale;
  delayMs?: number;
}): void {
  const gate = (): boolean =>
    shouldOfferWelcome({
      path: location.pathname,
      hash: location.hash,
      signedIn: opts.signedIn,
      offerCount: welcomeOfferLines(opts.promos, opts.getLocale()).length,
      seenRecently: welcomeSeenRecently(),
    });
  if (!gate()) return;
  const delay = opts.delayMs ?? WELCOME_DELAY_MS;
  const start = () =>
    window.setTimeout(() => {
      if (gate()) openWhenFree(opts.promos, opts.getLocale);
    }, delay);
  const banner = document.getElementById('privacyBanner');
  if (!banner || banner.hidden) {
    start();
    return;
  }
  const observer = new MutationObserver(() => {
    if (banner.hidden) {
      observer.disconnect();
      start();
    }
  });
  observer.observe(banner, { attributes: true, attributeFilter: ['hidden'] });
}
