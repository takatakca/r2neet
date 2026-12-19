/**
 * R2NETTE booking application entry.
 *
 * Two structural fixes from the broken build:
 *
 * 1. NO inline `onclick` handlers and nothing attached to `window`. Every
 *    interaction is a delegated listener keyed on `data-action`. A bundle
 *    that fails to load can no longer produce "goNext is not defined" —
 *    there is no global to be missing.
 *
 * 2. An explicit boot sequence with a visible failure state. The HTML ships
 *    with real fallback copy, so a JS failure degrades to readable content
 *    plus a recovery screen, never a blank page with empty pills.
 */

import {
  detectLocale,
  persistLocale,
  translate,
  translateError,
  formatMoney,
  formatPhoneInput,
  maskPhoneDisplay,
  type Locale,
} from '../i18n/index.js';
import {
  api,
  ApiError,
  emptyDraft,
  saveDraft,
  loadDraft,
  clearDraft,
  torontoDateKey,
  formatSlotTime,
  formatSlotDate,
  remainingMs,
  formatCountdown,
  buildIcs,
  type ServiceOption,
  type AddOnOption,
  type ProductSupplyOption,
  type FrequencyRule,
  type Quote,
  type CustomerContext,
  type Hold,
  type Booking,
} from './api.js';
import { checkoutMode, mapPaymentError, type PaymentConfig } from './checkout.js';
import { extraEmployeeOffer } from './extra-employee.js';
import { familySwitchTarget, shouldCloseOpenFamily } from './family-switch.js';
import { isRetryableQuoteError, QUOTE_RETRY_DELAYS_MS } from './quote-retry.js';

type BootState = 'BOOTING' | 'READY' | 'API_UNAVAILABLE' | 'FRONTEND_ERROR';

let locale: Locale = detectLocale();
const t = (k: string, v: Record<string, string | number> = {}) => translate(locale, k, v);

const S = { ...emptyDraft, ...(loadDraft() ?? {}) } as typeof emptyDraft & { familyId?: string };
// Earlier prototypes treated Airbnb as a property type. Preserve that draft
// without keeping the wrong data model: it is an apartment/condo-style home
// with the separate short-term-rental flag enabled.
if (S.propertyType === 'airbnb') {
  S.propertyType = 'apartment';
  S.isShortTermRental = true;
}
// Matt 2026-12-19: Basic/Deep 2 hours is no longer offered. Old drafts and
// deep links move to the matching 3-hour service instead of resurrecting it.
if (S.serviceOptionId === 'svc_basic_2x2') S.serviceOptionId = 'svc_basic_1x3';
if (S.serviceOptionId === 'svc_deep_2x2') S.serviceOptionId = 'svc_deep_1x3';
let services: ServiceOption[] = [];
let addOns: AddOnOption[] = [];
let productSupplyOptions: ProductSupplyOption[] = [];
let frequencyRules: FrequencyRule[] = [];
let ctx: CustomerContext | null = null;
let quote: Quote | null = null;
let hold: Hold | null = null;
let holdTimer: ReturnType<typeof setInterval> | null = null;
let addrSession: string | null = null;
let suggestTimer: ReturnType<typeof setTimeout> | null = null;
let paymentCfg: PaymentConfig | null = null;
let verified = false;
let selectedDay: string | null = null;
let quoteSeq = 0;
let reviews: { averageRating: number | null; reviewCount: number } | null = null;
let bookingResult: Booking | null = null;
/** Completed sections the customer manually reopened with the chevron. */
const expandedSections = new Set<string>();
/** Payment preference chosen at checkout: card (Stripe) or Interac e-Transfer. */
let paymentChoice: 'card' | 'interac' = 'card';
const PROMO15_KEY = 'r2n_promo15';
function promo15Code(): string | null {
  try {
    const code = localStorage.getItem(PROMO15_KEY + '_code');
    // Retired $15 code (Matt 2026-12-19): never send it again.
    return code === 'BIENVENUE12' ? code : null;
  } catch { return null; }
}

const STEPS = [
  'service',
  'welcome',
  'property',
  'products',
  'frequency',
  'address',
  'slots',
  'details',
  'checkout',
  'confirmation',
] as const;

/** Furthest step reached (index in STEPS): later tabs stay locked until the customer gets there. */
let furthestStep = 0;
let prevStepIdx = 0;
let slideDir = 'fwd';

const $ = (id: string) => document.getElementById(id);

const reduceMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
};

let pendingInstallPrompt: InstallPromptEvent | null = null;

function isStandalone(): boolean {
  return (
    matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

function showInstallButtons(show: boolean): void {
  document.querySelectorAll<HTMLButtonElement>('[data-action="install-app"]').forEach((button) => {
    button.hidden = !show;
  });
}

function setupInstallExperience(): void {
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    void navigator.serviceWorker.register('/sw.js').catch((error: unknown) => {
      console.warn('[r2nette] app-shell caching is unavailable', error);
    });
  }

  if (isStandalone()) return;

  const isIos =
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  showInstallButtons(isIos);

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    pendingInstallPrompt = event as InstallPromptEvent;
    showInstallButtons(true);
  });

  window.addEventListener('appinstalled', () => {
    pendingInstallPrompt = null;
    showInstallButtons(false);
  });
}

async function installApp(): Promise<void> {
  if (pendingInstallPrompt) {
    const prompt = pendingInstallPrompt;
    pendingInstallPrompt = null;
    await prompt.prompt();
    const result = await prompt.userChoice;
    showInstallButtons(result.outcome !== 'accepted');
    return;
  }

  if (
    /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  ) {
    openSheet(`<h2>${esc(t('pwa.iosTitle'))}</h2><p class="s">${esc(t('pwa.iosInstructions'))}</p>`);
  }
}

/** One-shot class used to pulse an element when its value changes. */
function pulse(el: Element | null, cls = 'pulse', ms = 520): void {
  if (!el || reduceMotion()) return;
  el.classList.remove(cls);
  void (el as HTMLElement).offsetWidth; // restart the animation
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), ms);
}

let lastTotalCents = 0;
const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const TICK =
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"><path d="M20 6L9 17l-5-5"/></svg>';

/* ------------------------------------------------------------------ */
/* boot                                                                */
/* ------------------------------------------------------------------ */

function setBoot(state: BootState, detail?: string): void {
  document.body.dataset.boot = state;

  if (detail) {
    console.error('[r2nette boot]', detail);
  }
}

/** A late failure must not leave a half-rendered interface. */
function installErrorBoundary(): void {
  window.addEventListener('error', (e) => {
    if (document.body.dataset.boot !== 'READY') setBoot('FRONTEND_ERROR', e.message);
  });
  window.addEventListener('unhandledrejection', (e) => {
    if (document.body.dataset.boot !== 'READY') {
      setBoot('FRONTEND_ERROR', String((e as PromiseRejectionEvent).reason));
    }
  });
}

/* ------------------------------------------------------------------ */
/* i18n                                                                */
/* ------------------------------------------------------------------ */

function applyLocale(): void {
  document.documentElement.lang = locale === 'fr' ? 'fr-CA' : locale === 'es' ? 'es' : 'en-CA';
  document.querySelectorAll<HTMLElement>('[data-t]').forEach((el) => {
    const key = el.dataset.t!;
    const value = t(key);
    // Only replace when a translation exists, so fallback copy survives.
    if (value !== key) el.textContent = value;
  });
  document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('[data-t-placeholder]').forEach((el) => {
    const key = el.dataset.tPlaceholder!;
    const value = t(key);
    if (value !== key) el.placeholder = value;
  });
  document.querySelectorAll<HTMLElement>('[data-action="set-locale"]').forEach((b) => {
    b.setAttribute('aria-pressed', String((b as HTMLElement).dataset.locale === locale));
  });
  const addr = $('addrInput') as HTMLInputElement | null;
  if (addr) addr.placeholder = t('address.search');
  if (services.length) renderFamilies();
  renderPromoValue();
  render();
  renderLedger();
}

/* ------------------------------------------------------------------ */
/* toast                                                               */
/* ------------------------------------------------------------------ */

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function toast(msg: string, kind: 'info' | 'save' = 'info'): void {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.toggle('save', kind === 'save');
  el.classList.add('on');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), 4200);
}
const showError = (e: unknown) =>
  toast(translateError(locale, e instanceof ApiError ? e.code : undefined));

const svc = () => services.find((s) => s.id === S.serviceOptionId) ?? null;
/** Catalogue names ship en/fr; Spanish UI falls back to English names. */
const ES_NAMES: Record<string, string> = {
  'Move-In / Move-Out Cleaning — 2 Cleaners × 2 Hours': 'Limpieza de mudanza — 2 personas × 2 horas',
  'Carpet Cleaning': 'Limpieza de alfombras',
  'Window Cleaning — Quote Required': 'Limpieza de ventanas — cotización requerida',
  'Laundry wash & fold': 'Lavado y doblado de ropa', 'per load': 'por carga',
  'Garbage removal': 'Retiro de basura', flat: 'precio fijo',
  'Glass / patio door cleaning': 'Limpieza de puertas de vidrio', 'per door': 'por puerta',
};
const locName = (n: { en: string; fr: string }): string =>
  locale === 'fr' ? n.fr : locale === 'es' ? (ES_NAMES[n.en] ?? n.en) : n.en;

/* ------------------------------------------------------------------ */
/* services                                                            */
/* ------------------------------------------------------------------ */

const FAMILIES = [
  { id: 'cat_basic', key: 'fam.basic', sub: 'fam.basicSub', art: 'basic' },
  { id: 'cat_deep', key: 'fam.deep', sub: 'fam.deepSub', art: 'deep' },
  { id: 'cat_other', key: 'fam.other', sub: 'fam.otherSub', art: 'other' },
];

/*
 * Claude (Anthropic) · 2026-11-12 — accordion on narrow screens.
 * When the three cards are stacked (up to 860 px), the crew-and-time options
 * of a service open right under their own card, one family at a time; tapping
 * the open card closes it. Wider screens keep the cards in a row with the
 * options below them.
 */
const stackedQuery = window.matchMedia('(max-width: 860px)');
/** undefined: follow the family already chosen (draft, deep link); null: all closed. */
let openFamilyId: string | null | undefined;
const openId = (): string | null => (openFamilyId === undefined ? S.familyId ?? null : openFamilyId);

function renderFamilies(): void {
  const box = $('families');
  if (!box) return;

  const imageByFamily: Record<string, string> = {
    basic: '/assets/services/basic.jpg',
    deep: '/assets/services/deep.jpg',
    other: '/assets/services/specialty.jpg',
  };
  const stacked = stackedQuery.matches;
  const open = stacked ? openId() : S.familyId ?? null;

  box.innerHTML = FAMILIES.map((family) => {
    const image = imageByFamily[family.art] ?? '/assets/services/specialty.jpg';
    const isOpen = open === family.id;
    const panelId = `family-panel-${family.id}`;

    return `
      <div class="family-group${isOpen ? ' open' : ''}">
        <button
          type="button"
          class="landing-service-card"
          data-action="pick-family"
          data-family="${esc(family.id)}"
          aria-expanded="${isOpen}"
          aria-controls="${stacked ? esc(panelId) : 'serviceOpts'}"
          aria-pressed="${S.familyId === family.id}"
        >
          <span
            class="landing-service-photo"
            style="background-image:url('${image}')"
            aria-hidden="true"
          ></span>

          <span class="landing-service-content">
            <span class="landing-service-copy">
              <strong>${esc(t(family.key))}</strong>
              <span>${esc(t(family.sub))}</span>
            </span>

            <span class="landing-service-arrow" aria-hidden="true">
              →
            </span>
          </span>
        </button>
        ${stacked ? `<div class="family-panel" id="${esc(panelId)}" role="region" aria-label="${esc(t(family.key))}"${isOpen ? '' : ' hidden'}></div>` : ''}
      </div>
    `;
  }).join('');

  renderServiceOptions();
}


/**
 * Client-facing service label (Matt 2026-12-18 17:21): the customer never
 * chooses how many cleaners come — that is R2NETTE's dispatch decision.
 * Basic/Deep are shown by duration only, simply "Femme de ménage" /
 * "Cleaning", at the prices already in the catalogue.
 */
function serviceDisplayName(s: ServiceOption): string {
  const hrs = s.appointmentDurationMinutes ? s.appointmentDurationMinutes / 60 : null;
  if (s.categoryId === 'cat_basic' || s.categoryId === 'cat_deep') {
    const base =
      locale === 'fr'
        ? s.categoryId === 'cat_deep'
          ? 'Grand ménage'
          : 'Femme de ménage'
        : locale === 'es'
          ? s.categoryId === 'cat_deep'
            ? 'Limpieza profunda'
            : 'Limpieza básica'
          : s.categoryId === 'cat_deep'
            ? 'Deep clean'
            : 'Basic clean';
    return hrs ? `${base} — ${hrs} ${t('service.hours')}` : base;
  }
  return locName(s.name);
}

/**
 * One client option per duration. Where a duration existed at two crew
 * sizes (3 h: 1 cleaner $110 / 2 cleaners $200 Basic), the client sees the
 * duration once at the existing 1-cleaner price; dispatch decides crew.
 * Matt 2026-12-19 removed the 2-hour Basic/Deep choice: 3 h and 4 h only.
 */
function clientServiceOptions(familyId: string): ServiceOption[] {
  const list = services.filter((x) => x.categoryId === familyId && (x.appointmentDurationMinutes ?? 0) >= 180);
  if (familyId !== 'cat_basic' && familyId !== 'cat_deep') return list;
  const byDuration = new Map<number, ServiceOption>();
  for (const opt of list) {
    const dur = opt.appointmentDurationMinutes ?? 0;
    const kept = byDuration.get(dur);
    if (!kept || opt.requiredStaffCount < kept.requiredStaffCount) byDuration.set(dur, opt);
  }
  return [...byDuration.values()].sort(
    (a, b) => (a.appointmentDurationMinutes ?? 0) - (b.appointmentDurationMinutes ?? 0),
  );
}

/**
 * Second-employee POP-UP (Matt 2026-12-18 18:59 + 19:00): when the client
 * clicks a duration, a pop-up coordinated with THAT choice appears — one
 * price only, never both Basic and Deep. Basic +$35/h, Deep +$45/h,
 * total for the chosen duration, maximum 2 employees. Checkbox, then
 * Accept / Decline. Closing without a choice = no extra, flow continues.
 */
let extraPopupResolve: ((accepted: boolean) => void) | null = null;

function askExtraEmployee(service: ServiceOption): Promise<boolean> {
  const hrs = service.appointmentDurationMinutes ? service.appointmentDurationMinutes / 60 : 0;
  const offer = extraEmployeeOffer(service.categoryId, hrs);
  if (!offer || !hrs) return Promise.resolve(false);
  return new Promise((resolve) => {
    extraPopupResolve = resolve;
    openSheet(`
      <div class="extra-pop">
        <p class="extra-pop-for">${esc(t('extra.for', { service: serviceDisplayName(service) }))}</p>
        <h2>${esc(t('extra.question'))}</h2>
        <label class="extra-pop-check">
          <input type="checkbox" id="extraPopCheck" ${S.extraCleaner ? 'checked' : ''}>
          <span>${esc(t('extra.rate', { rate: formatMoney(offer.rateCents, locale) }))} · ${esc(t('extra.total', { amount: formatMoney(offer.totalCents, locale), h: hrs }))}</span>
        </label>
        <p class="extra-pop-max">${esc(t('extra.max'))}</p>
        <div class="extra-pop-actions">
          <button type="button" class="btn btn-ghost" data-action="extra-decline">${esc(t('extra.decline'))}</button>
          <button type="button" class="btn btn-primary" data-action="extra-accept">${esc(t('extra.accept'))}</button>
        </div>
      </div>`);
  });
}

function settleExtraPopup(accepted: boolean): void {
  const check = document.getElementById('extraPopCheck') as HTMLInputElement | null;
  S.extraCleaner = accepted && check?.checked === true;
  S.slotStartAt = null;
  saveDraft(S);
  closeSheet();
  render();
  void refreshQuote();
  const resolve = extraPopupResolve;
  extraPopupResolve = null;
  resolve?.(S.extraCleaner === true);
}

function serviceOptionsHtml(familyId: string): string {
  const list = clientServiceOptions(familyId);
  return (
    `<div class="eyebrow">${esc(t('service.crew'))}</div><div class="opts">` +
    list
      .map((s) => {
        const hrs = s.appointmentDurationMinutes ? s.appointmentDurationMinutes / 60 : null;
        const price =
          s.pricingMode === 'QUOTE_REQUIRED'
            ? `<span class="amt sm">${esc(t('service.quote'))}</span>`
            : `<span class="amt">${formatMoney(s.basePriceCents ?? 0, locale)}</span><span class="per">${esc(t('service.perVisit'))}</span>`;
        return `<button type="button" class="opt" data-action="pick-service" data-service="${s.id}"
          aria-pressed="${S.serviceOptionId === s.id}">
          <span class="chk">${TICK}</span>
          <span class="opt-b"><span class="opt-t">${esc(serviceDisplayName(s))}</span></span>
          <span class="opt-p">${price}</span></button>`;
      })
      .join('') +
    '</div>'
  );
}

/**
 * Scroll so `target` sits just under the bars that stick to the top of the
 * booking (the dialog header and the phase bar), whose height changes with
 * the language and the screen. Measured, not assumed.
 */
function scrollBelowStickyBars(target: Element): void {
  const dialog = $('bookingDialog') as HTMLDialogElement | null;
  const inDialog = Boolean(dialog?.open && dialog.contains(target));
  let stuck = 0;
  for (const bar of document.querySelectorAll<HTMLElement>('.booking-dialog-header, .phases')) {
    const style = getComputedStyle(bar);
    if (style.position !== 'sticky' || bar.offsetParent === null) continue;
    stuck = Math.max(stuck, (parseFloat(style.top) || 0) + bar.offsetHeight);
  }
  const viewportTop = inDialog ? dialog!.getBoundingClientRect().top : 0;
  const top = target.getBoundingClientRect().top - (viewportTop + stuck + 16);
  const behavior: ScrollBehavior = matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth';
  if (inDialog) dialog!.scrollBy({ top, behavior });
  else window.scrollBy({ top, behavior });
}

function renderServiceOptions(): void {
  const box = $('serviceOpts');
  if (!box) return;
  if (stackedQuery.matches) {
    // Narrow: the options live inside the open card's own panel.
    box.hidden = true;
    box.innerHTML = '';
    const open = openId();
    const panel = open ? document.getElementById(`family-panel-${open}`) : null;
    if (panel && open) panel.innerHTML = serviceOptionsHtml(open);
    return;
  }
  box.hidden = !S.familyId;
  box.innerHTML = S.familyId ? serviceOptionsHtml(S.familyId) : '';
}
stackedQuery.addEventListener('change', () => renderFamilies());

/* ------------------------------------------------------------------ */
/* OTP                                                                 */
/* ------------------------------------------------------------------ */

function openSheet(html: string): void {
  const body = $('sheetBody');
  const sheet = $('sheet');
  if (!body || !sheet) return;
  const bookingDialog = $('bookingDialog') as HTMLDialogElement | null;
  (bookingDialog?.open ? bookingDialog : document.body).append(sheet);
  body.innerHTML = html;
  sheet.classList.add('on');
}
const closeSheet = () => $('sheet')?.classList.remove('on');

// Phone-code sign-in sheets were removed on 2026-11-12 (owner order: email code and Google only).

function renderWelcome(): void {
  const box = $('welcomeBody');
  if (!box) return;
  const c = ctx?.customer;
  if (!c) {
    box.innerHTML = '';
    return;
  }
  const u = ctx?.usualClean;
  if (u) {
    box.innerHTML = `<div class="eyebrow">${esc(t('welcome.eyebrow'))}</div>
      <h2 class="big">${esc(t('welcome.back', { name: c.firstName ?? '' }))}</h2>
      <div class="usual">
        <div class="eyebrow light">${esc(t('usual.title'))}</div>
        <div class="usual-svc">${esc(u.serviceName)}</div>
        <div class="usual-meta">${esc(t('frequency.' + u.frequency))}</div>
        <div class="usual-addr">${esc(u.addressSummary ?? '')}</div>
        <button class="btn btn-primary full" data-action="use-usual">${esc(t('usual.cta'))}</button>
        <button class="link light" data-action="goto" data-step="property">${esc(t('usual.change'))}</button>
      </div>`;
  } else {
    box.innerHTML = `<h2 class="big">${esc(t('welcome.new'))}</h2>
      <p class="sub">${esc(t('welcome.newSub'))}</p>
      <button class="btn btn-primary" data-action="goto" data-step="property">${esc(t('common.continue'))}</button>`;
  }
}

/* ------------------------------------------------------------------ */
/* property / products / frequency                                     */
/* ------------------------------------------------------------------ */

const propSvg = (paths: string) =>
  `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const PROPS = [
  { id: 'apartment', ic: propSvg('<rect x="5" y="3" width="14" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2"/>'), k: 'property.apartment' },
  { id: 'condo', ic: propSvg('<path d="M4 21V8l6-5v18M10 21V11l7-4v14M2 21h20"/><path d="M14 11h1M14 15h1"/>'), k: 'property.condo' },
  { id: 'house', ic: propSvg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-6h4v6"/>'), k: 'property.house' },
  { id: 'chalet', ic: propSvg('<path d="M12 3l5 7h-3l4 6H6l4-6H7z"/><path d="M12 16v5"/>'), k: 'property.chalet' },
  { id: 'commercial', ic: propSvg('<path d="M4 21V5a1 1 0 0 1 1-1h14a1 1 0 0 1 1 1v16"/><path d="M2 21h20M8 8h8M8 12h8M10 21v-4h4v4"/>'), k: 'property.commercial' },
  { id: 'other', ic: propSvg('<circle cx="12" cy="12" r="9"/><path d="M12 8v.01M12 11v5"/>'), k: 'property.other' },
];

function renderProperty(): void {
  const box = $('propTypes');
  if (!box) return;
  box.classList.add('property-grid');
  box.innerHTML = PROPS.map(
    (p) => `<button type="button" class="opt tile" data-action="pick-prop" data-prop="${p.id}"
      aria-pressed="${S.propertyType === p.id}"><span class="ic">${p.ic}</span>
      <span class="opt-t">${esc(t(p.k))}</span></button>`,
  ).join('');

  const d = $('propDetail');
  if (!d) return;
  if (!S.propertyType) {
    d.innerHTML = '';
    return;
  }

  const residential = S.propertyType !== 'commercial';
  let details = '';

  if (['apartment', 'condo'].includes(S.propertyType)) {
    const sizes = ['Studio', '1½', '2½', '3½', '4½', '5½', '6½', '7½+'];
    details =
      `<div class="eyebrow">${esc(t('property.size'))}</div><div class="opts tiles property-size-grid">` +
      sizes
        .map(
          (z) => `<button type="button" class="opt tile" data-action="pick-size" data-size="${z}"
        aria-pressed="${S.propertySize === z}"><span class="opt-t">${z}</span></button>`,
        )
        .join('') +
      '</div>';
  } else if (S.propertyType === 'commercial') {
    details = `<div class="step-section-note"><span class="mark">i</span><span>${esc(t('property.commercialScope'))}</span></div>`;
  } else {
    details = `<div class="f2 property-numbers">
      <div class="booking-field"><label class="fl">${esc(t('property.bedrooms'))}</label>
        <input class="inp" type="number" min="0" max="20" value="${S.bedrooms}" data-field="bedrooms" inputmode="numeric"></div>
      <div class="booking-field"><label class="fl">${esc(t('property.bathrooms'))}</label>
        <input class="inp" type="number" min="0" max="20" value="${S.bathrooms}" data-field="bathrooms" inputmode="numeric"></div></div>`;
  }

  const rental = residential
    ? `<div class="rental-question">
        <div><strong>${esc(t('property.shortTermTitle'))}</strong>
          <span>${esc(t('property.shortTermSub'))}</span></div>
        <div class="rental-options" role="group" aria-label="${esc(t('property.shortTermTitle'))}">
          <button type="button" data-action="pick-rental" data-rental="false" aria-pressed="${!S.isShortTermRental}">
            ${esc(t('common.no'))}
          </button>
          <button type="button" data-action="pick-rental" data-rental="true" aria-pressed="${S.isShortTermRental}">
            ${esc(t('common.yes'))}
          </button>
        </div>
      </div>`
    : '';

  d.innerHTML = details + rental;
}

function productOption(type: string): ProductSupplyOption | undefined {
  return productSupplyOptions.find((option) => option.type === type);
}

function renderProducts(): void {
  const box = $('products');
  const s = svc();
  if (!box) return;
  if (!s || s.productSupplyMode === 'NOT_APPLICABLE') {
    box.innerHTML = `<div class="note">${esc(t('products.na'))}</div>`;
    return;
  }

  const allowed = (s.allowedProductOptions ?? [])
    .map((type) => productOption(type))
    .filter((option): option is ProductSupplyOption => Boolean(option));

  // Fail visibly instead of inventing a product/price if the catalogue is incomplete.
  if (!allowed.length) {
    box.innerHTML = `<div class="note">${esc(t('products.unavailable'))}</div>`;
    return;
  }

  // A stale draft from another service must never submit an option the
  // currently selected service does not allow.
  if (S.productSupplyOption && !allowed.some((option) => option.type === S.productSupplyOption)) {
    S.productSupplyOption = null;
    saveDraft(S);
  }

  box.innerHTML = allowed.map((option) => {
    const clientSupplied = option.type === 'CLIENT_SUPPLIED';
    const title = clientSupplied
      ? t('products.client')
      : t('products.r2nette');
    const detail = clientSupplied
      ? t('products.clientSub')
      : (option.type === 'R2NETTE_DEEP' ? t('products.deepSub') : t('products.r2netteSub'));
    const price = option.amountCents === 0
      ? t('products.free')
      : `+${formatMoney(option.amountCents, locale)} <small>${esc(t('products.plusTax'))}</small>`;
    // Real product photos (Matt 2026-12-18 18:59): green eco/biodegradable
    // products when R2NETTE brings them; the client's own products at home
    // with a clear "no need" badge when they supply their own.
    const img = clientSupplied
      ? '/assets/products/own-products.svg'
      : '/assets/products/eco-products.svg';
    const alt = clientSupplied ? t('products.clientAlt') : t('products.ecoAlt');
    return `<button type="button" class="kit" data-action="pick-product" data-product="${esc(option.type)}"
      aria-pressed="${S.productSupplyOption === option.type}">
      <span class="kit-media"><img class="kit-img${clientSupplied ? ' own' : ''}" src="${img}" alt="${esc(alt)}" loading="lazy" decoding="async">${clientSupplied ? `<span class="kit-noneed" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M5.5 5.5l13 13"/></svg>${esc(t('products.noNeed'))}</span>` : ''}</span>
      <span class="kit-b"><span class="kit-t">${esc(title)}</span>
      <span class="kit-d">${esc(detail)}</span>
      <span class="kit-p${clientSupplied ? '' : ' save'}">${price}</span>${clientSupplied ? '' : `<span class="kit-d">${esc(t('products.firstCredit'))}</span>`}</span></button>`;
  }).join('');
}

function renderFrequency(): void {
  const box = $('freq');
  if (!box) return;
  const s = svc();
  const allowed = s ? s.allowedFrequencies : [];
  const rules = frequencyRules.length
    ? frequencyRules
    : allowed.map((frequency) => ({
        frequency,
        label: { en: t('frequency.' + frequency), fr: t('frequency.' + frequency) },
        discountPercent: 0,
      }));
  const maxDiscount = Math.max(0, ...rules.map((rule) => rule.discountPercent));
  box.innerHTML = rules
    .map((rule) => {
      const f = rule.frequency;
      const ok = allowed.includes(f);
      const hero = ok && rule.discountPercent > 0 && rule.discountPercent === maxDiscount;
      const save = rule.discountPercent > 0
        ? `<span class="freq-save">${esc(t('frequency.save', { p: rule.discountPercent }))}</span>`
        : '';
      // The badge lives INSIDE the card: a <button> clips overflow, so
      // anything hanging off its edge gets cut.
      return `<button type="button" class="freq${hero ? ' hero' : ''}" ${ok ? '' : 'disabled'}
        data-action="pick-freq" data-freq="${f}" aria-pressed="${S.frequency === f}">
        ${hero ? `<span class="badge">${esc(t('frequency.bestValue'))}</span>` : ''}
        <span class="freq-main"><span class="freq-t">${esc(t('frequency.' + f))}</span>${save}</span>
        </button>`;
    })
    .join('');
}

function selectedAddOns(): { id: string; quantity: number }[] {
  return Object.entries(S.addOns ?? {})
    .filter(([, quantity]) => Number(quantity) > 0)
    .map(([id, quantity]) => ({ id, quantity: Number(quantity) }));
}

function renderAddOns(): void {
  const box = $('addons');
  const count = $('addonsCount');
  if (!box || !count) return;

  const selected = selectedAddOns();
  const totalUnits = selected.reduce((sum, item) => sum + item.quantity, 0);
  count.textContent = totalUnits > 0
    ? t('addons.selected', { n: totalUnits })
    : t('addons.optional');

  if (!addOns.length) {
    box.innerHTML = `<div class="note">${esc(t('addons.none'))}</div>`;
    return;
  }

  box.innerHTML = addOns.map((addOn) => {
    const quantity = Math.max(0, Number(S.addOns?.[addOn.id] ?? 0));
    const active = quantity > 0;
    const unit = locName(addOn.unitLabel);
    const name = locName(addOn.name);
    const price = formatMoney(addOn.unitAmountCents, locale);

    if (!addOn.quantityEnabled) {
      return `<button type="button" class="addon-card" data-action="toggle-addon" data-addon="${esc(addOn.id)}"
        aria-pressed="${active}">
        <span class="addon-check">${active ? TICK : '+'}</span>
        <span class="addon-copy"><strong>${esc(name)}</strong><span>${esc(unit)}</span></span>
        <span class="addon-price">+${esc(price)}</span>
      </button>`;
    }

    return `<div class="addon-card${active ? ' selected' : ''}">
      <button type="button" class="addon-main" data-action="toggle-addon" data-addon="${esc(addOn.id)}"
        aria-pressed="${active}">
        <span class="addon-check">${active ? TICK : '+'}</span>
        <span class="addon-copy"><strong>${esc(name)}</strong><span>${esc(unit)}</span></span>
        <span class="addon-price">+${esc(price)}</span>
      </button>
      <div class="addon-qty" ${active ? '' : 'hidden'}>
        <button type="button" data-action="addon-minus" data-addon="${esc(addOn.id)}" aria-label="${esc(t('addons.less'))}">−</button>
        <span>${quantity}</span>
        <button type="button" data-action="addon-plus" data-addon="${esc(addOn.id)}" data-max="${addOn.maxQuantity}" aria-label="${esc(t('addons.more'))}">+</button>
      </div>
    </div>`;
  }).join('');
}

/* ------------------------------------------------------------------ */
/* address                                                             */
/* ------------------------------------------------------------------ */

function renderAddress(): void {
  const saved = ctx?.addresses ?? [];
  const box = $('savedAddrs');
  const search = $('addrSearch');
  const picked = $('addrPicked');
  if (!box || !search || !picked) return;

  if (saved.length && !S.addressId && !S.addressPlaceId) {
    box.innerHTML =
      `<div class="eyebrow">${esc(t('address.saved'))}</div><div class="opts mb">` +
      saved
        .map(
          (a) => `<button type="button" class="opt" data-action="use-saved" data-addr="${a.id}">
          <span class="chk">${TICK}</span><span class="opt-b">
          <span class="opt-t">${esc(a.label ?? 'Home')}</span>
          <span class="opt-d">${esc(a.formattedAddress)}</span></span></button>`,
        )
        .join('') +
      `</div><div class="eyebrow">${esc(t('address.elsewhere'))}</div>`;
  } else box.innerHTML = '';

  if ((S.addressId || S.addressPlaceId) && S.addressSummary) {
    search.hidden = true;
    picked.hidden = false;
    picked.innerHTML = `<div class="found"><span class="ok">✓</span>
      <div><div class="found-t">${esc(t('address.found'))}</div>
      <div class="found-a">${esc(S.addressSummary)}</div></div>
      <button class="link" data-action="clear-address">${esc(t('address.change'))}</button></div>`;
  } else {
    search.hidden = false;
    picked.hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/* quote & ledger                                                      */
/* ------------------------------------------------------------------ */

async function refreshQuote(): Promise<void> {
  const s = svc();
  if (!s || s.pricingMode === 'QUOTE_REQUIRED') return;
  // Price preview from the first screen (proof 23:29: footer showed
  // "— Total" until frequency+products were picked). Until the client
  // chooses, price the neutral defaults — one-time, own products (free) —
  // and re-price the moment a real choice is made. No price changes.
  const frequency = S.frequency ?? 'ONE_TIME';
  const productSupplyOption =
    S.productSupplyOption ??
    (s.productSupplyMode === 'REQUIRED_SELECTION' ? 'CLIENT_SUPPLIED' : undefined);
  const seq = ++quoteSeq;
  // Transient quote failures (deploy-window 503, network blip) retry
  // with backoff: after a Basic↔Deep switch the stale quote is already
  // cleared, so one failed request left the total at "—" forever
  // (live FAIL 2026-12-19 after PR #100). Only the latest refresh
  // retries/renders; a superseded one stops silently.
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await api.quote({
        serviceOptionId: S.serviceOptionId!,
        frequency,
        productSupplyOption,
        addressId: S.addressId ?? undefined,
        placeId: S.addressId ? undefined : (S.addressPlaceId ?? undefined),
        addOns: selectedAddOns(),
        extraCleaner: S.extraCleaner === true,
        promotionCode: promo15Code() ?? undefined,
      });
      if (seq !== quoteSeq) return;
      quote = res.quote;
      paymentCfg = null;
      renderLedger();
      return;
    } catch (e) {
      if (seq !== quoteSeq) return;
      const delay = QUOTE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || !isRetryableQuoteError(e)) {
        showError(e);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, delay));
      if (seq !== quoteSeq) return;
    }
  }
}

function renderLedger(): void {
  const box = $('ledgerBody');
  const sticky = $('sticky');
  if (!box || !sticky) return;
  if (!quote) {
    box.innerHTML = `<div class="empty">${esc(t('ledger.empty'))}</div>`;
    // Total + Continue stay visible on every screen of the pop-up, even
    // before the first quote (total shows — until priced).
    sticky.hidden = !($('bookingDialog') as HTMLDialogElement | null)?.open;
    const staleTot = $('stickyTot');
    if (staleTot) staleTot.textContent = '—';
    const staleSave = $('stickySave');
    if (staleSave) staleSave.hidden = true;
    lastTotalCents = 0;
    return;
  }
  let h = '<div class="lines">';
  let row = 0;
  for (const l of quote.lines) {
    const save = l.subtotalCents < 0;
    // Lines cascade in rather than appearing as a block.
    h += `<div class="ln${save ? ' save' : ''}${l.subtotalCents === 0 ? ' mut' : ''}"
      style="animation-delay:${row++ * 45}ms">
      <span class="l">${esc(l.type === 'SERVICE' && svc() ? serviceDisplayName(svc()!) : l.code === 'extra-cleaner' ? t('extra.line', { h: l.quantity ?? '' }) : l.description)}</span>
      <span class="v">${formatMoney(l.subtotalCents, locale)}</span></div>`;
  }
  h += `<div class="ln rule mut"><span class="l">${esc(t('ledger.subtotal'))}</span>
    <span class="v">${formatMoney(quote.subtotalBeforeTaxCents, locale)}</span></div>`;
  for (const tx of quote.taxLines) {
    h += `<div class="ln mut"><span class="l">${esc(tx.name)}</span>
      <span class="v">${formatMoney(tx.amountCents, locale)}</span></div>`;
  }
  h += `<div class="ln tot"><span class="l">${esc(t('ledger.total'))}</span>
    <span class="v" id="ledgerTotal">${formatMoney(lastTotalCents, locale)}</span></div></div><div class="lf">`;
  h += `<div class="due"><span>${esc(t('checkout.dueToday'))}</span>
    <span class="mono">${paymentCfg?.paymentPolicy ? formatMoney(paymentCfg.amountDueNowCents ?? 0, locale) : '—'}</span></div>`;
  const savingsCents = -quote.lines.filter((l) => l.subtotalCents < 0).reduce((sum, l) => sum + l.subtotalCents, 0);
  const disc = savingsCents > 0 ? { amountCents: savingsCents } : null;
  if (disc) h += `<div class="savepill">★ ${formatMoney(disc.amountCents, locale)}</div>`;
  if (quote.subsequentVisitPricingPreview) {
    h += `<div class="nextv"><b>${esc(t('ledger.laterVisits'))}:</b>
      ${formatMoney(quote.subsequentVisitPricingPreview.discountedServiceCents, locale)}
      — ${esc(t('ledger.laterNote'))}</div>`;
  }
  box.innerHTML = h + '</div>';

  const changed = quote.grandTotalCents !== lastTotalCents;
  const ledgerTotal = $('ledgerTotal');
  // Exact total immediately: a rolling count shows false intermediate
  // totals (137.90 $ on the way to 137.97 $) behind the pop-up.
  if (ledgerTotal) ledgerTotal.textContent = formatMoney(quote.grandTotalCents, locale);

  sticky.hidden = !($('bookingDialog') as HTMLDialogElement | null)?.open;
  const tot = $('stickyTot');
  if (tot) tot.textContent = formatMoney(quote.grandTotalCents, locale);
  if (changed) {
    pulse(document.querySelector('.ledger'));
    pulse(sticky);
  }
  lastTotalCents = quote.grandTotalCents;
  const ss = $('stickySave');
  if (ss) {
    if (disc) {
      ss.hidden = false;
      ss.textContent = `${t('ledger.youSave')} ${formatMoney(disc.amountCents, locale)}`;
    } else ss.hidden = true;
  }
}

/* ------------------------------------------------------------------ */
/* availability & hold                                                 */
/* ------------------------------------------------------------------ */

function renderDays(): void {
  const addrBox = $('slotAddress');
  if (addrBox) {
    addrBox.hidden = !S.addressSummary;
    addrBox.innerHTML = S.addressSummary
      ? `<span class="ok">✓</span><span>${esc(S.addressSummary)}</span><button type="button" class="link" data-action="goto" data-step="address">${esc(t('address.change'))}</button>`
      : '';
  }
  const box = $('days');
  if (!box) return;
  const days: { key: string; date: Date }[] = [];
  for (let i = 0; i < 14; i++) {
    const dt = new Date(Date.now() + i * 86400000);
    days.push({ key: torontoDateKey(dt), date: dt });
  }
  if (!selectedDay) selectedDay = days[1]!.key;
  const fmt = (d: Date, o: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale === 'fr' ? 'fr-CA' : locale === 'es' ? 'es-CA' : 'en-CA', {
      timeZone: 'America/Toronto',
      ...o,
    }).format(d);
  box.innerHTML = days
    .map((d, i) => {
      const w = i === 0 ? t('slots.today') : i === 1 ? t('slots.tomorrow') : fmt(d.date, { weekday: 'short' });
      return `<button type="button" class="day" data-action="pick-day" data-day="${d.key}"
        aria-pressed="${selectedDay === d.key}"><span class="w">${esc(w)}</span>
        <span class="d">${esc(fmt(d.date, { day: 'numeric' }))}</span></button>`;
    })
    .join('');
}

async function loadSlots(): Promise<void> {
  const area = $('slotArea');
  if (!area || !S.serviceOptionId || !selectedDay) return;
  // Skeleton keeps the layout stable so nothing jumps when times arrive.
  area.innerHTML = `<div class="sk sk-line" style="width:52%"></div>
    <div class="sk-slots" style="margin-top:14px">${'<div class="sk sk-slot"></div>'.repeat(8)}</div>`;
  try {
    const res = await api.availability(S.serviceOptionId, selectedDay, S.extraCleaner === true);
    if (!res.slots.length) {
      area.innerHTML = `<div class="empty-state">
        <div class="empty-ic" aria-hidden="true">—</div>
        <div class="empty-t">${esc(t('slots.none'))}</div>
        <button class="btn btn-ghost" data-action="open-help">${esc(t('concierge.callMe'))}</button></div>`;
      return;
    }
    area.innerHTML =
      `<div class="next-av"><span class="eyebrow light">${esc(t('slots.nextAvailable'))}</span>
        <span class="next-t">${esc(formatSlotTime(res.slots[0]!.startAt, locale))}</span></div>
      <div class="slots">` +
      res.slots
        .map(
          (s, i) => `<button type="button" class="slot" style="animation-delay:${i * 22}ms"
        data-action="pick-slot" data-slot="${s.startAt}"
        aria-pressed="${S.slotStartAt === s.startAt}">${esc(formatSlotTime(s.startAt, locale))}</button>`,
        )
        .join('') +
      '</div>';
  } catch (e) {
    area.innerHTML = `<div class="note">${esc(translateError(locale, e instanceof ApiError ? e.code : undefined))}</div>`;
  }
}

function startHoldTimer(): void {
  if (holdTimer) clearInterval(holdTimer);
  holdTimer = setInterval(renderHold, 1000);
  renderHold();
}

function renderHold(): void {
  if (!hold) return;
  const ms = remainingMs(hold.expiresAt);
  const warn = ms < 120000;
  const gone = ms <= 0;
  const html = gone
    ? `<div class="holdbar gone"><span>⚠</span> ${esc(t('hold.expired'))}
       <button class="link" data-action="back-to-slots">${esc(t('hold.findAnother'))}</button></div>`
    : `<div class="holdbar${warn ? ' warn' : ''}"><span class="ok">✓</span>
       <span>${esc(warn ? t('hold.soon') : t('hold.reserved'))}</span>
       <span class="time">${formatCountdown(ms)}</span></div>`;
  for (const id of ['holdBar', 'holdBar2']) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }
  if (gone) {
    if (holdTimer) clearInterval(holdTimer);
    const b = $('confirmBtn') as HTMLButtonElement | null;
    if (b) b.disabled = true;
  }
}

/* ------------------------------------------------------------------ */
/* details / checkout / confirmation                                   */
/* ------------------------------------------------------------------ */

function renderDetails(): void {
  const c = ctx?.customer;
  const vp = $('verifiedPhone');
  if (vp) {
    vp.textContent = c?.verifiedPhone ? `${t('details.verified')}: ${maskPhoneDisplay(c.verifiedPhone)}` : (locale === 'fr' ? 'Compte connecté par courriel. Téléphone facultatif après paiement.' : 'Signed in by email. Optional phone verification after payment.');
  }
  const nm = $('nm') as HTMLInputElement | null;
  const em = $('em') as HTMLInputElement | null;
  if (nm && !nm.value) {
    const profileName = [c?.firstName, c?.lastName].filter(Boolean).join(' ');
    nm.value = S.name || profileName;
  }
  if (em && ctx?.customer.email) em.readOnly = true;
  if (em && !em.value) em.value = S.email || c?.email || '';
  const notes = $('notes') as HTMLTextAreaElement | null;
  if (notes && !notes.value && S.notes) notes.value = S.notes;
}

function readBookingContact(): {
  fullName: string;
  firstName: string;
  lastName: string;
  email: string;
  serviceNotes: string;
} {
  const fullName = (($('nm') as HTMLInputElement | null)?.value ?? '').trim();
  const email = (($('em') as HTMLInputElement | null)?.value ?? '').trim();
  const serviceNotes = (($('notes') as HTMLTextAreaElement | null)?.value ?? '').trim();
  const parts = fullName.split(/\s+/).filter(Boolean);
  return {
    fullName,
    firstName: parts[0] ?? '',
    lastName: parts.slice(1).join(' '),
    email,
    serviceNotes,
  };
}

async function persistBookingContact(): Promise<void> {
  const contact = readBookingContact();
  S.name = contact.fullName;
  S.email = contact.email;
  S.notes = contact.serviceNotes;
  await api.updateProfile({
    firstName: contact.firstName,
    lastName: contact.lastName || undefined,
    email: contact.email,
  });
}

function bookingServiceDetails() {
  const contact = readBookingContact();
  return {
    propertyType: S.propertyType!,
    propertySize: S.propertySize ?? null,
    isShortTermRental: Boolean(S.isShortTermRental),
    bedrooms: ['house', 'chalet', 'other'].includes(S.propertyType ?? '')
      ? Number(S.bedrooms ?? 0)
      : 0,
    bathrooms: ['house', 'chalet', 'other'].includes(S.propertyType ?? '')
      ? Number(S.bathrooms ?? 0)
      : 0,
    ...(contact.serviceNotes ? { serviceNotes: contact.serviceNotes } : {}),
  };
}

function setConfirmDisabled(disabled: boolean): void {
  for (const button of document.querySelectorAll<HTMLButtonElement>('#confirmBtn, #sticky [data-action="confirm"]')) button.disabled = disabled;
}


/** Card (Stripe) vs Interac e-Transfer, presented before confirming. */
function paymentOptionsHtml(): string {
  const opt = (id: 'card' | 'interac', title: string, note: string) => `
    <button type="button" class="pay-opt" data-action="pick-payment" data-payment="${id}"
      aria-pressed="${paymentChoice === id}">
      <span class="chk">${TICK}</span>
      <span class="opt-b"><span class="opt-t">${esc(title)}</span>
      <span class="opt-d">${esc(note)}</span></span>
    </button>`;
  return `<div class="pay-opts"><div class="eyebrow">${esc(t('pay.title'))}</div>
    ${opt('card', t('pay.card'), t('pay.cardNote'))}
    ${opt('interac', t('pay.interac'), t('pay.interacNote'))}
  </div>`;
}

async function renderCheckout(): Promise<void> {
  const area = $('payArea');
  const btn = $('confirmBtn') as HTMLButtonElement | null;
  if (!area || !btn) return;
  btn.textContent = t('checkout.confirm');
  setConfirmDisabled(true);

  try {
    paymentCfg = await api.paymentConfig(undefined, quote?.id);
  } catch {
    paymentCfg = null;
  }
  if (!paymentCfg?.paymentPolicy) {
    area.textContent = locale === 'fr' ? 'Impossible de vérifier les conditions de paiement. Réessayez avant de confirmer.' : 'Could not verify payment terms. Please retry before confirming.';
    setConfirmDisabled(true);
    return;
  }
  renderLedger();
  const mode = checkoutMode(paymentCfg);

  if (mode === 'NONE') {
    setConfirmDisabled(false);
    area.innerHTML = paymentOptionsHtml() + `<div class="checkout-total"><span>${esc(locale === 'fr' ? 'Total, taxes incluses' : 'Total, including tax')}</span><b>${formatMoney(paymentCfg.bookingTotalCents ?? quote?.grandTotalCents ?? 0, locale)}</b></div><div class="due-hero"><div class="due-amt">${formatMoney(0, locale)}</div>
      <div class="due-lbl">${esc(t('checkout.dueToday'))}</div>
      <p>${esc(t('checkout.payLaterNote'))}</p></div>`;
    return;
  }
  if (mode === 'NOT_CONFIGURED') {
    // Card payment is not configured yet: say so plainly, but an Interac
    // e-Transfer booking can still be confirmed as awaiting transfer.
    area.innerHTML = paymentOptionsHtml() + `<div class="note">${esc(t('checkout.notConfigured'))}
      <button class="link" data-action="open-help">${esc(t('concierge.callMe'))}</button></div>`;
    setConfirmDisabled(paymentChoice !== 'interac');
    return;
  }
  setConfirmDisabled(false);
  area.innerHTML = paymentOptionsHtml() + `<p class="sub">` + esc(locale === 'fr' ? 'Après validation de cette réservation, vous accéderez au paiement sécurisé. Montant exigé : ' + formatMoney(paymentCfg?.amountDueNowCents ?? 0, locale) : 'After confirming this booking, continue to secure payment. Due now: ' + formatMoney(paymentCfg?.amountDueNowCents ?? 0, locale)) + `</p>`;
}

async function submitBooking(): Promise<void> {
  if (bookingResult) { location.assign('/payment?booking=' + encodeURIComponent(bookingResult.id)); return; }
  const btn = $('confirmBtn') as HTMLButtonElement;
  if (btn.disabled) return;
  const err = $('payErr');
  if (err) err.hidden = true;
  if (!hold || remainingMs(hold.expiresAt) <= 0) {
    if (err) {
      err.textContent = t('hold.expired');
      err.hidden = false;
    }
    return;
  }
  setConfirmDisabled(true);
  btn.innerHTML = `<span class="spin"></span> ${esc(t('checkout.confirming'))}`;
  try {
    const res = await api.createBooking(
      {
        holdId: hold.id,
        quoteId: quote!.id,
        addressId: S.addressId!,
        serviceDetails: bookingServiceDetails(),
        paymentChoice,
      },
      `booking:${hold.id}`,
    );
    if (holdTimer) clearInterval(holdTimer);
    clearDraft();
    bookingResult = res.booking;
    const cfg = await api.paymentConfig(res.booking.id) as PaymentConfig;
    if (paymentChoice !== 'interac' && checkoutMode(cfg) !== 'NONE') { location.assign('/payment?booking=' + encodeURIComponent(res.booking.id)); return; }
    renderConfirmation(res.booking);
    goTo('confirmation');
    burst();
  } catch (e) {
    if (err) {
      err.textContent = translateError(locale, e instanceof ApiError ? e.code : undefined);
      err.hidden = false;
    }
    setConfirmDisabled(false);
    btn.textContent = t('checkout.confirm');
    if (e instanceof ApiError && (e.code === 'HOLD_EXPIRED' || e.code === 'SLOT_UNAVAILABLE')) {
      backToSlots();
    }
  }
}

function renderConfirmation(b: Booking): void {
  const box = $('confirmBody');
  if (!box) return;
  const paid = b.paymentStatus === 'SUCCEEDED';
  const detail = b.serviceDetails;
  const propertyLabel = detail?.propertyType
    ? [
        t(`property.${detail.propertyType}`),
        detail.propertySize ?? null,
        detail.isShortTermRental ? t('property.shortTermBadge') : null,
      ].filter(Boolean).join(' · ')
    : '';
  const rows: [string, string][] = [
    [t('confirm.date'), formatSlotDate(b.startAt, locale)],
    [t('confirm.time'), `${formatSlotTime(b.startAt, locale)} – ${formatSlotTime(b.endAt, locale)}`],
    [t('confirm.address'), S.addressSummary ?? ''],
    ...(propertyLabel ? [[t('confirm.property'), propertyLabel] as [string, string]] : []),
    [t('confirm.total'), formatMoney(b.grandTotalCents, locale)],
    [t('confirm.payment'), paid ? t('confirm.paid') : t('confirm.payLater')],
  ];
  const dashboardCopy = locale === 'fr'
    ? { saved: 'Votre réservation est enregistrée dans votre tableau de bord R2NETTE.', manage: 'Gérer ma réservation', dashboard: 'Ouvrir mon tableau de bord', next: 'Prochaine étape : suivez votre équipe, déplacez ou annulez la visite, payez et retrouvez vos adresses au même endroit.' }
    : locale === 'es'
      ? { saved: 'Su reserva está guardada en su panel R2NETTE.', manage: 'Gestionar mi reserva', dashboard: 'Abrir mi panel', next: 'Siguiente paso: siga su equipo, cambie o cancele la visita, pague y encuentre sus direcciones en un solo lugar.' }
      : { saved: 'Your booking is saved in your R2NETTE dashboard.', manage: 'Manage my booking', dashboard: 'Open my dashboard', next: 'Next: track your crew, reschedule or cancel, pay, and find your addresses in one place.' };
  box.innerHTML = `<div class="confirm">
      <div class="ctop">
        <img class="confirm-logo" src="/assets/brand/r2nette-logo-white.svg" alt="R2NETTE">
        <div class="ctick">✓</div>
        <h2>${esc(t('confirm.title'))}</h2>
        <p>${esc(dashboardCopy.saved)}</p>
        <div class="cnum">${esc(b.bookingNumber)}</div></div>
      ${rows.map(([k, v]) => `<div class="crow"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span></div>`).join('')}
      ${paymentChoice === 'interac' && !paid ? `<div class="note" style="margin-top:14px"><strong>${esc(t('pay.interac'))} — ${formatMoney(b.grandTotalCents, locale)}</strong><br>${esc(t('pay.interacAfter'))} <b>${esc(b.bookingNumber)}</b></div>` : ''}
    </div>
    <div class="confirm-next"><strong>${esc(dashboardCopy.dashboard)}</strong><span>${esc(dashboardCopy.next)}</span></div>
    <div class="conf-actions">
      <a class="btn btn-primary confirm-manage" href="/account?booking=${encodeURIComponent(b.id)}">${esc(dashboardCopy.manage)}</a>
      <button class="btn btn-ghost" data-action="download-ics">${esc(t('confirm.calendar'))}</button>
      <a class="btn btn-ghost" href="tel:+15144448578">${esc(t('confirm.call'))}</a>
      <button class="btn btn-ghost" data-action="book-another">${esc(t('confirm.another'))}</button>
    </div>`;
  // Once booked, the live price panel and sticky bar have no job left.
  const sticky = $('sticky');
  if (sticky) sticky.hidden = true;
  const aside = document.querySelector('aside');
  if (aside) (aside as HTMLElement).hidden = true;
  const fab = document.querySelector('.help-fab');
  if (fab) (fab as HTMLElement).hidden = true;
}

function burst(): void {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const colors = ['#00C2A0', '#FF9E1B', '#0B3A5C', '#EDF3F7'];
  for (let i = 0; i < 26; i++) {
    const d = document.createElement('div');
    d.style.cssText = `position:fixed;left:50%;top:30%;width:9px;height:9px;background:${colors[i % 4]};border-radius:2px;z-index:99;pointer-events:none`;
    document.body.appendChild(d);
    const a = Math.random() * Math.PI * 2;
    const dist = 90 + Math.random() * 220;
    d.animate(
      [
        { transform: 'translate(0,0)', opacity: 1 },
        {
          transform: `translate(${Math.cos(a) * dist}px,${Math.sin(a) * dist + 180}px) rotate(${Math.random() * 720}deg)`,
          opacity: 0,
        },
      ],
      { duration: 1100 + Math.random() * 700, easing: 'cubic-bezier(.2,.6,.3,1)' },
    ).onfinish = () => d.remove();
  }
}

/* ------------------------------------------------------------------ */
/* concierge & callback                                                */
/* ------------------------------------------------------------------ */

function openHelp(): void {
  const actions = [
    ['choose', 'concierge.chooseService'],
    ['price', 'concierge.getPrice'],
    ['times', 'concierge.findTime'],
    ['usual', 'concierge.bookUsual'],
    ['callme', 'concierge.callMe'],
    ['human', 'concierge.talkToSomeone'],
  ] as const;
  openSheet(`<h2>${esc(t('concierge.title'))}</h2><p class="s">${esc(t('concierge.sub'))}</p>
    <div class="quick">${actions
      .map(
        ([id, key]) =>
          `<button class="quick-a" data-action="help-action" data-help="${id}">${esc(t(key))}</button>`,
      )
      .join('')}</div>
    <a class="quick-a" href="/commercial">${esc(locale === 'fr' ? 'Discuter d’un contrat commercial' : 'Discuss a commercial contract')}</a>
    <div class="note sm">${esc(t('concierge.noAi'))}</div>`);
}

function openCallback(): void {
  const phone = ctx?.customer.verifiedPhone;
  openSheet(`<h2>${esc(t('callback.title'))}</h2>
    <p class="s">${esc(t('callback.sub'))}</p>
    ${phone ? `<div class="note">${esc(t('callback.using'))} <b>${esc(maskPhoneDisplay(phone))}</b></div>`
            : `<label class="fl" for="cbPhone">${esc(t('otp.phone'))}</label>
               <input class="inp" id="cbPhone" type="tel" inputmode="tel" placeholder="(514) 444-8578">`}
    <div class="quick">
      <button class="quick-a" data-action="callback-now">${esc(t('callback.now'))}</button>
      <button class="quick-a" data-action="callback-5">${esc(t('callback.soon'))}</button>
    </div>
    <div class="err" id="cbErr" hidden></div>`);
  const p = $('cbPhone') as HTMLInputElement | null;
  p?.addEventListener('input', () => (p.value = formatPhoneInput(p.value)));
}

async function requestCallback(delay: 'NOW' | 'IN_FIVE_MINUTES'): Promise<void> {
  const input = $('cbPhone') as HTMLInputElement | null;
  const phone = ctx?.customer.verifiedPhone ?? input?.value ?? '';
  if (!phone.trim()) {
    const err = $('cbErr');
    if (err) {
      err.textContent = t('callback.phoneRequired');
      err.hidden = false;
    }
    input?.focus();
    return;
  }
  const err = $('cbErr');
  if (err) err.hidden = true;
  try {
    await api.requestCallback(phone, delay);
    openSheet(`<div class="ctr pad"><div class="ctick sm">✓</div>
      <h2>${esc(t('callback.received'))}</h2>
      <p class="s">${esc(t('callback.target'))}</p>
      <button class="btn btn-primary full" data-action="close-sheet">${esc(t('common.continue'))}</button></div>`);
  } catch (e) {
    const err = $('cbErr');
    if (err) {
      err.textContent = translateError(locale, e instanceof ApiError ? e.code : undefined);
      err.hidden = false;
    }
  }
}

/* ------------------------------------------------------------------ */
/* reviews                                                             */
/* ------------------------------------------------------------------ */

/**
 * Welcome-offer card. The amount comes from the promotion engine, so if the
 * offers change or are disabled the hero follows automatically. Nothing here
 * is typed in from the brand board.
 */
let promoValueCents: number | null = null;
/** Hero offer value in the CURRENT language ($13.80 EN / 13,80 $ FR-ES).
 *  Re-rendered on every locale switch — it used to keep the format of the
 *  language the page loaded in (live proof 2026-12-19 06:59). */
function renderPromoValue(): void {
  const value = $('promoValue');
  if (!value || promoValueCents === null) return;
  value.textContent = formatMoney(promoValueCents, locale);
}

async function loadPromotions(): Promise<void> {
  try {
    const p = await api.publicPromotions();
    if (p.maxValueWithTaxCents === null || p.maxValueWithTaxCents <= 0) return;
    const card = $('promoCard');
    const value = $('promoValue');
    if (!card || !value) return;
    card.hidden = false;
    // Hero shows the tax-included value: $12 + GST/QST = $13.80.
    promoValueCents = p.maxValueWithTaxCents;
    renderPromoValue();
  } catch {
    /* no offer shown rather than a fabricated one */
  }
}

async function loadReviews(): Promise<void> {
  try {
    const [summary, list] = await Promise.all([api.reviewSummary(), api.reviews(6)]);
    reviews = summary;
    const chip = $('ratingChip');
    // Only ever shown when real published reviews exist.
    if (chip && summary.averageRating !== null && summary.reviewCount > 0) {
      chip.innerHTML = `<span class="stars">${'★'.repeat(Math.round(summary.averageRating))}</span>
        ${summary.averageRating} · ${summary.reviewCount} ${esc(t('reviews.count'))}`;
      chip.hidden = false;
    }
    const rail = $('rail');
    const sect = $('reviewsSection');
    if (rail && list.reviews.length) {
      rail.innerHTML = list.reviews
        .map((r) => {
          const label =
            r.source === 'GOOGLE'
              ? t('reviews.google')
              : r.source === 'R2NETTE_VERIFIED'
                ? t('reviews.verified')
                : t('reviews.legacy');
          return `<article class="rev"><div class="stars">${'★'.repeat(r.rating)}</div>
            <p>${esc(r.reviewText ?? '')}</p>
            <div class="rev-f"><b>${esc(r.customerDisplayName)}</b>
            <span class="src ${esc(r.source)}">${esc(label)}</span></div></article>`;
        })
        .join('');
      if (sect) sect.hidden = false;
    }
  } catch {
    /* reviews are never allowed to block booking */
  }
}


/* ------------------------------------------------------------------ */
/* email signup popup: first-service products supplied, $12 credit    */
/* ------------------------------------------------------------------ */

// Opening pop-up (Matt 2026-12-18): shown on every new visit until the
// client signs up (code stored) or is a known customer. Closing it only
// dismisses it for THIS visit (sessionStorage) — the old permanent _done
// flag meant anyone who closed it once (incl. Matt, incl. proof profiles)
// never saw it again (proof 23:29). Legacy _done is ignored on purpose.

type PromoLang = 'fr' | 'en' | 'es';
let promoLang: PromoLang = 'en';
let promoSoundOn = false;
const PROMO15_VIDEO: Record<PromoLang, string> = {
  fr: '/assets/video/promo12-fr.mp4',
  en: '/assets/video/promo12-en.mp4',
  es: '/assets/video/promo12-es.mp4',
};
const PROMO15_TEXT: Record<PromoLang, Record<string, string>> = {
  fr: { badge: 'Valeur de 13,80 $', title: 'Premier service : nous fournissons les produits de nettoyage', sub: 'Inscrivez-vous par courriel et nous appliquons un crédit de 12 $ sur les produits de nettoyage à votre premier service — une valeur de 13,80 $ taxes incluses. Une fois par client.', email: 'Votre courriel', consent: 'Oui, envoyez-moi les offres R2NETTE par courriel. Désinscription en tout temps.', cta: 'Appliquer mon crédit produits de 12 $', no: 'Non merci', error: 'Entrez un courriel valide et cochez la case de consentement.', applied: 'Crédit produits de 12 $ appliqué — valeur de 13,80 $, taxes incluses', caption: 'Premier service : produits fournis.', sound: 'Écouter', mute: 'Couper le son', phone: "Pour plus d'informations, contactez-nous par téléphone :" },
  en: { badge: '$13.80 value', title: 'First service: we supply the cleaning products', sub: 'Join by email and we apply a $12 credit toward cleaning products on your first service — a $13.80 value with GST/QST included. Once per customer.', email: 'Your email', consent: 'Yes, email me offers from R2NETTE. I can unsubscribe anytime.', cta: 'Apply my $12 products credit', no: 'No thanks', error: 'Please enter a valid email and check the consent box.', applied: '$12 products credit applied — $13.80 value, taxes included', caption: 'First service: products supplied.', sound: 'Listen', mute: 'Mute', phone: 'For more information, contact us by phone:' },
  es: { badge: 'Valor de 13,80 $', title: 'Primera limpieza: suministramos los productos de limpieza', sub: 'Regístrese por correo electrónico y aplicamos un crédito de 12 $ en productos de limpieza en su primera limpieza — un valor de 13,80 $ impuestos incluidos. Una vez por cliente.', email: 'Su correo electrónico', consent: 'Sí, envíenme ofertas de R2NETTE por correo electrónico. Puedo cancelar en cualquier momento.', cta: 'Aplicar mi crédito de productos de 12 $', no: 'No, gracias', error: 'Ingrese un correo válido y marque la casilla de consentimiento.', applied: 'Crédito de productos de 12 $ aplicado — valor de 13,80 $, impuestos incluidos', caption: 'Primera limpieza: productos suministrados.', sound: 'Escuchar', mute: 'Silenciar', phone: 'Para más información, contáctenos por teléfono:' },
};
function applyPromoLang(lang: PromoLang): void {
  promoLang = lang;
  const tx = PROMO15_TEXT[lang];
  const set = (id: string, v: string) => { const el = $(id); if (el) el.textContent = v; };
  set('promo15Badge', tx.badge!); set('promo15Title', tx.title!); set('promo15Sub', tx.sub!);
  set('promo15EmailLabel', tx.email!); set('promo15ConsentText', tx.consent!);
  set('promo15Cta', tx.cta!); set('promo15No', tx.no!);
  set('promo15Caption', tx.caption!); set('promo15PhoneText', tx.phone!);
  document.querySelectorAll<HTMLElement>('[data-action="promo15-lang"]').forEach((b) =>
    b.setAttribute('aria-pressed', String(b.dataset.lang === lang)));
  // Three different speaking videos (Matt 2026-12-19): switching language
  // swaps the actual file and spoken voice, not only captions/text.
  const video = $('promo15Video') as HTMLVideoElement | null;
  const sound = $('promo15Sound') as HTMLButtonElement | null;
  if (sound) {
    sound.textContent = promoSoundOn ? `🔊 ${tx.mute}` : `🔊 ${tx.sound}`;
    sound.setAttribute('aria-pressed', String(promoSoundOn));
  }
  if (video) {
    const nextSrc = PROMO15_VIDEO[lang];
    const dlg = $('promo15') as HTMLDialogElement | null;
    if (!video.src.endsWith(nextSrc)) {
      video.src = nextSrc;
      video.load();
    }
    video.muted = !promoSoundOn;
    if (dlg?.open) void video.play().catch(() => { /* poster remains */ });
  }
}

function maybeShowPromo15(): void {
  try {
    if (sessionStorage.getItem(PROMO15_KEY + '_seen')) return;
  } catch { /* storage unavailable: still show */ }
  if (ctx?.customer) return; // known customer: no popup
  if (promo15Code()) return;
  const dlg = $('promo15') as HTMLDialogElement | null;
  if (!dlg || dlg.open) return;
  const bookingDialog = $('bookingDialog') as HTMLDialogElement | null;
  if (bookingDialog?.open) {
    // Never interrupt an open booking — but do not lose the one showing:
    // retry until the booking closes (first-visit guarantee).
    setTimeout(maybeShowPromo15, 3000);
    return;
  }
  // The dialog ships nested in the hidden sheet scrim; a modal inside a
  // display:none ancestor never paints. Hoist it to <body> first.
  if (dlg.parentElement !== document.body) document.body.append(dlg);
  applyPromoLang(locale);
  dlg.showModal();
  const video = dlg.querySelector<HTMLVideoElement>('video');
  if (video) {
    // Browsers block audible autoplay: start muted, one obvious tap on
    // Listen restarts the same language video with its voice.
    video.muted = !promoSoundOn;
    void video.play().catch(() => { /* poster remains */ });
  }
}

function closePromo15(done: boolean): void {
  const dlg = $('promo15') as HTMLDialogElement | null;
  dlg?.querySelector<HTMLVideoElement>('video')?.pause();
  if (dlg?.open) dlg.close();
  if (done) {
    try { sessionStorage.setItem(PROMO15_KEY + '_seen', '1'); } catch { /* ignore */ }
  }
}

async function submitPromo15(): Promise<void> {
  const input = $('promo15Email') as HTMLInputElement | null;
  const consent = $('promo15Consent') as HTMLInputElement | null;
  const err = $('promo15Err');
  const email = input?.value.trim() ?? '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !consent?.checked) {
    if (err) { err.textContent = PROMO15_TEXT[promoLang].error!; err.hidden = false; }
    return;
  }
  try {
    const res = await api.emailSignup(email, promoLang);
    try {
      localStorage.setItem(PROMO15_KEY + '_code', res.promoCode);
      localStorage.setItem(PROMO15_KEY + '_done', '1');
    } catch { /* ignore */ }
    if (!S.email) S.email = email;
    closePromo15(true);
    toast(PROMO15_TEXT[promoLang].applied!, 'save');
    await refreshQuote();
    render();
  } catch (e) {
    if (err) {
      err.textContent = translateError(locale, e instanceof ApiError ? e.code : undefined);
      err.hidden = false;
    }
  }
}

/* ------------------------------------------------------------------ */
/* navigation                                                          */
/* ------------------------------------------------------------------ */

function visibleSteps(): string[] {
  const s = svc();
  const skip = new Set<string>();
  if (!ctx) skip.add('welcome');
  if (s && s.productSupplyMode === 'NOT_APPLICABLE') skip.add('products');
  return STEPS.filter((x) => !skip.has(x));
}

function goTo(step: string): void {
  if (step === 'confirmation' && !bookingResult) return;
  const order = visibleSteps();
  const idx = order.indexOf(step);
  slideDir = idx >= prevStepIdx ? 'fwd' : 'back';
  prevStepIdx = Math.max(idx, 0);
  S.step = step as typeof S.step;
  saveDraft(S);
  render();
  // One question per screen (Matt 2026-12-18 21:46): the next screen
  // slides in, poof — never stacked completed cards.
  const dialog = $('bookingDialog') as HTMLDialogElement | null;
  if (dialog?.open) { dialog.scrollTop = 0; return; }
  const book = $('book');
  if (book) window.scrollTo({ top: book.offsetTop - 60, behavior: 'smooth' });
}

/** Auto-unroll: completing the frontier section opens the next one. */
function advanceFrom(step: string): void {
  if (S.step === step) void goNext();
}

let navigationBusy = false;
/** What must be true to leave each step; shared by Continue and the step tabs. */
const STEP_GUARDS: Record<string, () => boolean> = {
  service: () => !!S.serviceOptionId,
  property: () =>
    !!S.propertyType &&
    (!['apartment', 'condo'].includes(S.propertyType) || !!S.propertySize),
  products: () => {
    const s = svc();
    return !s || s.productSupplyMode === 'NOT_APPLICABLE' || !!S.productSupplyOption;
  },
  frequency: () => !!S.frequency,
  address: () => !!(S.addressId || S.addressPlaceId),
  slots: () => !!S.slotStartAt,
  details: () =>
    !!($('nm') as HTMLInputElement)?.value.trim() &&
    /\S+@\S+\.\S{2,}/.test(($('em') as HTMLInputElement)?.value ?? ''),
};

/** Continue. Resolves true when the booking moved on to the next step. */
async function goNext(): Promise<boolean> {
  if (S.step === 'checkout') { await submitBooking(); return false; }
  if (navigationBusy) return false;
  navigationBusy = true;
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-action="next"]'));
  buttons.forEach(button => { button.disabled = true; });
  try {
  const order = visibleSteps();
  const i = order.indexOf(S.step);
  const g = STEP_GUARDS[S.step];
  if (g && !g()) {
    toast(t('guard.' + S.step));
    return false;
  }
  if (S.step === 'frequency' || S.step === 'address') await refreshQuote();
  if (S.step === 'slots') {
    // Tapping a time only selects it (Matt flow 2026-12-19): reserving —
    // or the guest sign-in — happens here, on Continue, never on the tap.
    if (!verified) {
      toast(t('error.UNAUTHORIZED'));
      saveDraft(S);
      location.assign('/login?returnTo=%2F%23book');
      return false;
    }
    if (!quote) await refreshQuote();
    if (!quote || !S.slotStartAt) return false;
    toast(t('hold.reserving'));
    try {
      const result = await api.createHold(
        quote.id,
        S.slotStartAt,
        `hold:${quote.id}:${S.slotStartAt}`,
      );
      hold = result.hold;
      startHoldTimer();
    } catch (error) {
      showError(error);
      if (error instanceof ApiError && error.code === 'SLOT_UNAVAILABLE') {
        S.slotStartAt = null;
        saveDraft(S);
        void loadSlots();
      }
      return false;
    }
  }
  if (S.step === 'details') {
    try {
      await persistBookingContact();
    } catch (error) {
      showError(error);
      return false;
    }
  }
  goTo(order[Math.min(i + 1, order.length - 1)]!);
  return true;
  } finally {
    navigationBusy = false;
    render(); // re-apply Continue guard state for the (new) step
  }
}

/**
 * A tab was tapped. Earlier steps open at once. A later step opens only by
 * walking the steps in between with the same checks and side effects as
 * Continue, so the price, the address and the held time are never skipped.
 */
async function goToStepTab(target: string): Promise<void> {
  const order = visibleSteps();
  const to = order.indexOf(target);
  const from = order.indexOf(S.step);
  if (to < 0 || to === from) return;
  if (target === 'confirmation') {
    if (bookingResult) goTo('confirmation');
    return;
  }
  if (S.step === 'confirmation') return;
  if (to < from) { goTo(target); return; }
  while (order.indexOf(S.step) < to && S.step !== 'checkout') {
    if (!(await goNext())) return;
  }
}

function goBack(): void {
  const order = visibleSteps();
  const i = order.indexOf(S.step);
  goTo(order[Math.max(i - 1, 0)]!);
}

function backToSlots(): void {
  hold = null;
  S.slotStartAt = null;
  if (holdTimer) clearInterval(holdTimer);
  goTo('slots');
  void loadSlots();
}

function renderLiveBookingSummary(): void {
  const desktop = $('bookingSummary');
  const mobile = $('bookingSummaryMobile');
  if (!desktop || !mobile) return;

  const service = svc();
  const rows: Array<{ icon: string; title: string; detail?: string; step: string }> = [];

  if (service) {
    rows.push({
      icon: '01',
      title: serviceDisplayName(service),
      step: 'service',
    });
  }

  if (S.propertyType) {
    const propertyDetail = [
      S.propertySize,
      S.isShortTermRental ? t('property.shortTermBadge') : null,
    ].filter(Boolean).join(' · ');
    rows.push({
      icon: '02',
      title: t(`property.${S.propertyType}`),
      detail: propertyDetail || undefined,
      step: 'property',
    });
  }

  if (S.frequency) {
    rows.push({
      icon: '03',
      title: t(`frequency.${S.frequency}`),
      detail: S.productSupplyOption
        ? (productOption(S.productSupplyOption) ? locName(productOption(S.productSupplyOption)!.name) : undefined)
        : undefined,
      step: service?.productSupplyMode === 'NOT_APPLICABLE' ? 'frequency' : 'products',
    });
  }

  const extras = selectedAddOns();
  if (extras.length) {
    const unitCount = extras.reduce((sum, item) => sum + item.quantity, 0);
    rows.push({
      icon: '+',
      title: t('addons.summary', { n: unitCount }),
      detail: extras
        .map((item) => { const o = addOns.find((option) => option.id === item.id); return o ? locName(o.name) : ''; })
        .filter(Boolean)
        .join(' · '),
      step: 'frequency',
    });
  }

  if (S.addressSummary) {
    rows.push({
      icon: '04',
      title: S.addressSummary,
      step: 'address',
    });
  }

  if (S.slotStartAt) {
    rows.push({
      icon: '05',
      title: formatSlotDate(S.slotStartAt, locale),
      detail: formatSlotTime(S.slotStartAt, locale),
      step: 'slots',
    });
  }

  if (!rows.length) {
    desktop.hidden = true;
    mobile.hidden = true;
    desktop.innerHTML = '';
    mobile.innerHTML = '';
    return;
  }

  desktop.hidden = false;
  mobile.hidden = false;
  desktop.innerHTML =
    `<div class="booking-summary-title">${esc(locale === 'fr' ? 'Votre réservation' : 'Your booking')}</div>` +
    rows.map((row) => `<div class="booking-summary-row">
      <div class="booking-summary-icon">${esc(row.icon)}</div>
      <div class="booking-summary-copy">
        <strong>${esc(row.title)}</strong>
        ${row.detail ? `<span>${esc(row.detail)}</span>` : ''}
        <button type="button" class="booking-summary-edit" data-action="goto" data-step="${esc(row.step)}">
          ${esc(locale === 'fr' ? 'Modifier' : 'Edit')}
        </button>
      </div>
    </div>`).join('');

  mobile.innerHTML = rows.map((row) =>
    `<button type="button" class="booking-pill" data-action="goto" data-step="${esc(row.step)}">${esc(row.title)}${row.detail ? ` · ${esc(row.detail)}` : ''}</button>`,
  ).join('');
}

/**
 * The tab bar mirrors the real steps (the same list as the "4 / 9" counter):
 * one tab each, the current one lit, earlier ones ticked, steps not reached
 * yet locked. Tapping a reachable tab opens that step's own content.
 */
function renderStepTabs(): void {
  const bar = $('phases');
  if (!bar) return;
  const order = visibleSteps();
  const current = order.indexOf(S.step);
  furthestStep = Math.max(furthestStep, STEPS.indexOf(S.step as (typeof STEPS)[number]));
  bar.innerHTML = order
    .map((step, i) => {
      const state = i === current ? ' on' : i < current ? ' done' : '';
      const reachable =
        step === 'confirmation' ? !!bookingResult : STEPS.indexOf(step as (typeof STEPS)[number]) <= furthestStep;
      const label = esc(t(`phase.${step}`));
      return `<button type="button" class="phase${state}" data-action="go-step" data-step="${esc(step)}" data-number="${i + 1}" aria-label="${i + 1}. ${label}"${i === current ? ' aria-current="step"' : ''}${reachable ? '' : ' disabled'}><span class="phase-label">${label}</span></button>`;
    })
    .join('');
  // Narrow screens scroll the bar; keep the current tab in view.
  const active = bar.querySelector<HTMLElement>('.phase.on');
  if (active && bar.scrollWidth > bar.clientWidth) {
    bar.scrollLeft = Math.max(0, active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2);
  }
}

function renderBookingJourney(): void {
  const order = visibleSteps();
  const current = Math.max(0, order.indexOf(S.step));
  const count = $('bookingStepCount');
  if (count) count.textContent = `${Math.min(current + 1, order.length)} / ${order.length}`;

  const label = $('bookingStageLabel');
  const context = $('bookingStageContext');
  const copy: Record<string, { en: [string, string]; fr: [string, string] }> = {
    service: {
      en: ['Choose your cleaning', 'Start with the service that best matches your home.'],
      fr: ['Choisissez votre ménage', 'Commencez par le service qui correspond le mieux à votre domicile.'],
    },
    welcome: {
      en: ['Welcome back', 'We found your R2NETTE profile so you can move faster.'],
      fr: ['Bon retour', 'Nous avons retrouvé votre profil R2NETTE pour accélérer la réservation.'],
    },
    property: {
      en: ['Tell us about the space', 'A few details help us plan the right crew and duration.'],
      fr: ['Parlez-nous du logement', 'Quelques détails nous aident à prévoir la bonne équipe et la bonne durée.'],
    },
    products: {
      en: ['Choose your product setup', 'Bring your own or let R2NETTE arrive fully equipped.'],
      fr: ['Choisissez vos produits', 'Utilisez les vôtres ou laissez R2NETTE arriver entièrement équipé.'],
    },
    frequency: {
      en: ['Choose your rhythm', 'Recurring cleaning can lower the price on every visit.'],
      fr: ['Choisissez votre rythme', 'Un ménage récurrent peut réduire le prix de chaque visite.'],
    },
    address: {
      en: ['Where should we come?', 'Your address is used for service availability and accurate pricing.'],
      fr: ['Où devons-nous aller?', 'Votre adresse sert à confirmer la disponibilité et le prix exact.'],
    },
    slots: {
      en: ['Pick a real opening', 'These times come from current R2NETTE availability.'],
      fr: ['Choisissez une vraie disponibilité', 'Ces heures proviennent des disponibilités R2NETTE actuelles.'],
    },
    details: {
      en: ['Finish your details', 'We only need what is required to complete and service the booking.'],
      fr: ['Finalisez vos coordonnées', 'Nous demandons seulement ce qui est nécessaire pour compléter le ménage.'],
    },
    checkout: {
      en: ['Review before confirming', 'Check the service, price and payment details before you book.'],
      fr: ['Vérifiez avant de confirmer', 'Validez le service, le prix et le paiement avant de réserver.'],
    },
    confirmation: {
      en: ['Booking confirmed', 'Everything you need for this cleaning is now in one place.'],
      fr: ['Réservation confirmée', 'Tout ce qu’il faut pour ce ménage est maintenant regroupé au même endroit.'],
    },
  };
  const selected = copy[S.step];
  if (selected) {
    const [title, body] = selected[locale === 'fr' ? 'fr' : 'en'];
    if (label) label.textContent = title;
    if (context) context.textContent = body;
  }
}


/** One-line summary of what was chosen in a section (collapsed header). */
function sectionSummary(step: string): string {
  const s = svc();
  switch (step) {
    case 'service':
      return s
        ? serviceDisplayName(s) + (S.extraCleaner ? ` · + ${t('extra.summary')}` : '')
        : '';
    case 'property':
      return [S.propertyType ? t('property.' + S.propertyType) : '', S.propertySize ?? '']
        .filter(Boolean)
        .join(' · ');
    case 'products':
      return S.productSupplyOption
        ? t(S.productSupplyOption === 'CLIENT_SUPPLIED' ? 'products.client' : 'products.r2nette')
        : '';
    case 'frequency': {
      const extras = selectedAddOns().reduce((n, a) => n + a.quantity, 0);
      return [S.frequency ? t('frequency.' + S.frequency) : '', extras ? `+${extras}` : '']
        .filter(Boolean)
        .join(' · ');
    }
    case 'address':
      return S.addressSummary ?? '';
    case 'slots':
      return S.slotStartAt ? `${formatSlotDate(S.slotStartAt, locale)} · ${formatSlotTime(S.slotStartAt, locale)}` : '';
    case 'details':
      return [S.name, S.email].filter(Boolean).join(' · ');
    default:
      return '';
  }
}

/**
 * Compact flow (Matt 2026-12-18): a completed section shrinks to one
 * summary line with a check and a small chevron to reopen it. The current
 * section stays open; reopening never loses a selection.
 */
function renderSectionSummaries(order: string[], currentIdx: number): void {
  document.querySelectorAll<HTMLElement>('.step').forEach((el) => {
    const step = el.dataset.step ?? '';
    const idx = order.indexOf(step);
    const done = idx >= 0 && idx < currentIdx;
    const collapsed = done && !expandedSections.has(step);
    el.classList.toggle('collapsed', collapsed);
    let bar = el.querySelector<HTMLElement>(':scope > .step-summary');
    if (!done) {
      bar?.remove();
      return;
    }
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'step-summary';
      el.prepend(bar);
    }
    const title = t('phase.' + step);
    const summary = sectionSummary(step);
    bar.innerHTML = `<span class="step-summary-check" aria-hidden="true">✓</span>
      <span class="step-summary-text"><strong>${esc(title)}</strong>${summary ? ` <span>${esc(summary)}</span>` : ''}</span>
      <button type="button" class="step-chevron" data-action="toggle-section" data-step="${esc(step)}"
        aria-expanded="${!collapsed}" aria-label="${esc(collapsed ? t('section.edit') : t('section.collapse'))} — ${esc(title)}">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 9l6 6 6-6"/></svg>
      </button>`;
  });
}

function render(): void {
  renderBookingJourney();
  renderLiveBookingSummary();
  renderStepTabs();
  // Continuous flow: every unlocked section stays stacked on this one
  // page — completed ones visible and editable, the current one lit,
  // later ones not yet unrolled. Editing an earlier section never
  // hides or loses the sections after it.
  const order = visibleSteps();
  const currentIdx = Math.max(0, order.indexOf(S.step));
  const furthestIdx = order.reduce(
    (max, step, i) => (STEPS.indexOf(step as (typeof STEPS)[number]) <= furthestStep ? i : max),
    currentIdx,
  );
  void furthestIdx;
  const shown = new Set<string>([S.step]);
  document.querySelectorAll<HTMLElement>('.step').forEach((el) => {
    const step = el.dataset.step ?? '';
    el.classList.toggle('on', shown.has(step));
    el.classList.toggle('current', step === S.step);
    el.classList.toggle('done', shown.has(step) && order.indexOf(step) < currentIdx);
  });
  document.querySelectorAll('.step-summary').forEach((b) => b.remove());
  const cur = document.querySelector<HTMLElement>(`.step[data-step="${S.step}"]`);
  if (cur) { cur.classList.remove('slide-fwd', 'slide-back'); void cur.offsetWidth; cur.classList.add(slideDir === 'back' ? 'slide-back' : 'slide-fwd'); }
  const hb = $('headerBack') as HTMLButtonElement | null;
  if (hb) hb.hidden = currentIdx === 0 || S.step === 'confirmation';

  const stickyNext = document.querySelector<HTMLButtonElement>('#sticky .btn-primary');
  if (stickyNext) {
    stickyNext.dataset.action = S.step === 'checkout' ? 'confirm' : 'next';
    stickyNext.textContent = t(S.step === 'checkout' ? 'checkout.confirm' : 'common.continue');
    const guard = STEP_GUARDS[S.step];
    stickyNext.disabled =
      S.step === 'checkout' || (S.step !== 'details' && guard ? !guard() : false);
    stickyNext.hidden = S.step === 'confirmation';
  }
  const nav = $('nav');
  const dialogOpen = ($('bookingDialog') as HTMLDialogElement | null)?.open === true;
  // One Continue only: the sticky footer inside the dialog. The legacy
  // #nav dock never shows alongside it (double Continue, proof 22:58).
  if (nav) nav.style.display = 'none';
  const back = $('backBtn');
  if (back) back.style.display = 'none';
  void dialogOpen;

  if (shown.has('service')) renderFamilies();
  if (shown.has('property')) renderProperty();
  if (shown.has('products')) renderProducts();
  if (shown.has('frequency')) {
    renderFrequency();
    renderAddOns();
  }
  if (shown.has('address')) renderAddress();
  if (S.step === 'slots') {
    renderDays();
    void loadSlots();
  }
  if (shown.has('details')) renderDetails();
  if (S.step === 'checkout') void renderCheckout();
}

/* ------------------------------------------------------------------ */
/* event delegation — the reason goNext can never be "not defined"     */
/* ------------------------------------------------------------------ */

const ACTIONS: Record<string, (el: HTMLElement) => void | Promise<void>> = {
  'install-app': () => installApp(),

  'set-locale': (el) => {
    locale = el.dataset.locale as Locale;
    persistLocale(locale);
    applyLocale();
  },

  'toggle-mobile-menu': () => {
    const menu = $('mobileNavigation');
    const button = $('mobileMenuButton');

    if (!menu || !button) return;

    const willOpen = menu.hidden;

    menu.hidden = !willOpen;
    button.setAttribute('aria-expanded', String(willOpen));
  },

  'book-again': async () => {
    const usual = ctx?.usualClean;

    if (usual) {
      S.familyId = services.find(
        (service) => service.id === usual.serviceOptionId,
      )?.categoryId;

      S.serviceOptionId = usual.serviceOptionId;

      renderFamilies();
      renderWelcome();
      goTo('welcome');

      return;
    }

    goTo('service');
  },

  'scroll-book': () => { openBooking(); },
  'close-booking': () => {
    ($('bookingDialog') as HTMLDialogElement)?.close();
    document.querySelector<HTMLElement>('.help-fab')?.style.removeProperty('display');
    const sticky = $('sticky');
    if (sticky) sticky.hidden = true;
    const nav = $('nav');
    if (nav) nav.style.display = 'none';
    syncDock();
  },

  'pick-family': async (el) => {
    const id = el.dataset.family;
    if (!id) return;
    const stacked = stackedQuery.matches;

    // Narrow screens: tapping the open card closes it (the choice is
    // kept) — unless the chosen service is from another family: then
    // this tap is a Basic↔Deep switch and must reprice (live re-proof
    // 2026-12-19 07:30: Deep tap swallowed, Basic total stayed).
    if (shouldCloseOpenFamily(stacked, openId(), id, svc())) {
      openFamilyId = null;
      renderFamilies();
      return;
    }

    openFamilyId = id;
    S.familyId = id;

    const match = familySwitchTarget(services, svc(), id);
    if (svc() && svc()!.categoryId !== id) {
      // Switching Basic↔Deep reprices immediately at the same duration,
      // with no duration tap. Clear the old quote first so the footer
      // never shows the previous family's total while repricing.
      S.serviceOptionId = match?.id ?? null;
      S.slotStartAt = null;
      hold = null;
      selectedDay = null;
      quote = null;
      saveDraft(S);
      renderLedger();
    }

    renderFamilies();
    render();
    if (match) await refreshQuote();

    if (stacked) {
      // Bring the card and its options into view, whatever card was tapped.
      requestAnimationFrame(() => {
        const card = document.querySelector(`[data-action="pick-family"][data-family="${CSS.escape(id)}"]`);
        if (card) scrollBelowStickyBars(card);
      });
    }
  },

  'pick-service': async (el) => {
  const nextServiceId = el.dataset.service!;

  if (S.serviceOptionId !== nextServiceId) {
    quote = null;
    S.serviceOptionId = nextServiceId;
    // Keep products/address already chosen: reopening Clean to change
    // duration/service must never lose selections, and the quote must
    // recalculate immediately after Accept/Decline (proof 2026-12-18).
    S.slotStartAt = null;
    hold = null;
    selectedDay = null;
  }

  const service = svc();
  if (!service) return;
  S.familyId = service.categoryId;
  openFamilyId = service.categoryId;

  /*
   * A newly selected service starts as a one-time cleaning when that
   * frequency is supported. This allows an immediately priceable service
   * to display its quote without forcing the customer to visit the
   * frequency screen first.
   */
  if (
    !S.frequency ||
    !service.allowedFrequencies.includes(S.frequency)
  ) {
    S.frequency = service.allowedFrequencies.includes('ONE_TIME')
      ? 'ONE_TIME'
      : service.allowedFrequencies[0] ?? null;
  }

  renderServiceOptions();
  renderLedger();
  saveDraft(S);

  if (service.pricingMode === 'QUOTE_REQUIRED') {
    toast(t('service.quoteNote'));
    return;
  }

  /*
   * Specialty services that do not require a product choice can now be
   * quoted immediately. Basic and Deep wait until the customer chooses
   * who supplies the products.
   */
  await refreshQuote();

  openBooking();
  // Coordinated pop-up for the exact service + duration just clicked.
  if (service.categoryId === 'cat_basic' || service.categoryId === 'cat_deep') {
    await askExtraEmployee(service);
    await refreshQuote();
    if (selectedDay) void loadSlots();
  }
  goTo('property');
},

  'promo15-submit': () => { void submitPromo15(); },
  'promo15-close': () => { closePromo15(true); },
  'promo15-lang': (el) => { const l = el.dataset.lang as PromoLang; applyPromoLang(l); locale = l; persistLocale(locale); applyLocale(); },
  'promo15-sound': () => {
    promoSoundOn = !promoSoundOn;
    const video = $('promo15Video') as HTMLVideoElement | null;
    if (video) {
      video.muted = !promoSoundOn;
      if (promoSoundOn) video.currentTime = 0;
      void video.play().catch(() => { /* poster remains */ });
    }
    applyPromoLang(promoLang);
  },

  'pick-payment': (el) => {
    paymentChoice = el.dataset.payment === 'interac' ? 'interac' : 'card';
    if (S.step === 'checkout') void renderCheckout();
  },

  'toggle-section': (el) => {
    const step = el.dataset.step!;
    if (expandedSections.has(step)) expandedSections.delete(step);
    else expandedSections.add(step);
    render();
  },

  'extra-accept': () => { settleExtraPopup(true); },
  'extra-decline': () => { settleExtraPopup(false); },

  'close-sheet': () => {
    if (extraPopupResolve) settleExtraPopup(false);
    else closeSheet();
  },

  goto: (el) => {
    goTo(el.dataset.step!);
  },

  'go-step': (el) => {
    void goToStepTab(el.dataset.step!);
  },

  next: () => {
    void goNext();
  },

  back: () => {
    goBack();
  },

  'use-usual': async () => {
    const usual = ctx!.usualClean!;

    S.serviceOptionId = usual.serviceOptionId;
    S.frequency = usual.frequency;
    S.addressId = usual.addressId;
    S.addressPlaceId = null;
    S.addressSummary = usual.addressSummary;
    S.productSupplyOption =
      S.productSupplyOption ?? 'CLIENT_SUPPLIED';

    if (usual.property) {
      S.propertyType = usual.property.propertyType;
      S.propertySize = usual.property.propertySize;
      S.isShortTermRental = usual.property.isShortTermRental;
      S.bedrooms = usual.property.bedrooms;
      S.bathrooms = usual.property.bathrooms;
    }

    saveDraft(S);

    // The shortcut stays fast, but never jumps over information that was not
    // safely reusable from the previous visit.
    if (!S.propertyType) {
      goTo('property');
      return;
    }
    if (!S.addressId) {
      goTo('address');
      return;
    }

    await refreshQuote();
    goTo('slots');
  },

  'pick-prop': (el) => {
    const next = el.dataset.prop!;
    if (S.propertyType !== next) {
      S.propertyType = next;
      S.propertySize = null;
      if (['apartment', 'condo', 'commercial'].includes(next)) {
        S.bedrooms = 0;
        S.bathrooms = 0;
      }
      if (next === 'commercial') S.isShortTermRental = false;
    }
    saveDraft(S);
    render();
  },

  'pick-rental': (el) => {
    S.isShortTermRental = el.dataset.rental === 'true';
    saveDraft(S);
    render();
  },

  'pick-size': (el) => {
    S.propertySize = el.dataset.size!;

    saveDraft(S);
    // No auto-advance (Matt flow): total + Continue stay visible, the
    // client taps Continue when ready.
    render();
  },

  'pick-product': (el) => {
    S.productSupplyOption = el.dataset.product!;

    renderProducts();
    saveDraft(S);

    void refreshQuote();
    advanceFrom('products');
  },

  'pick-freq': async (el) => {
    S.frequency = el.dataset.freq!;

    renderFrequency();
    renderAddOns();
    saveDraft(S);

    await refreshQuote();

    const discount = quote?.firstVisit?.appliedDiscount;

    if (discount) {
      toast(
        t('frequency.savings', {
          amount: formatMoney(discount.amountCents, locale),
        }),
        'save',
      );
    }
  },

  'toggle-addon': async (el) => {
    const id = el.dataset.addon!;
    const current = Number(S.addOns?.[id] ?? 0);
    S.addOns = { ...(S.addOns ?? {}), [id]: current > 0 ? 0 : 1 };
    saveDraft(S);
    renderAddOns();
    await refreshQuote();
  },

  'addon-minus': async (el) => {
    const id = el.dataset.addon!;
    const current = Number(S.addOns?.[id] ?? 0);
    S.addOns = { ...(S.addOns ?? {}), [id]: Math.max(0, current - 1) };
    saveDraft(S);
    renderAddOns();
    await refreshQuote();
  },

  'addon-plus': async (el) => {
    const id = el.dataset.addon!;
    const max = Math.max(1, Number(el.dataset.max ?? 1));
    const current = Number(S.addOns?.[id] ?? 0);
    S.addOns = { ...(S.addOns ?? {}), [id]: Math.min(max, current + 1) };
    saveDraft(S);
    renderAddOns();
    await refreshQuote();
  },

  'use-saved': async (el) => {
    const address = ctx!.addresses.find(
      (item) => item.id === el.dataset.addr,
    )!;

    S.addressId = address.id;
    S.addressPlaceId = null;
    S.addressSummary = address.formattedAddress;

    saveDraft(S);
    renderAddress();

    await refreshQuote();
    advanceFrom('address');
  },

  'clear-address': () => {
    S.addressId = null;
    S.addressPlaceId = null;
    S.addressSummary = null;

    saveDraft(S);
    renderAddress();
  },

  'select-place': async (el) => {
    const suggestions = $('suggestions');

    if (suggestions) {
      suggestions.hidden = true;
    }

    toast(t('address.confirming'));

    try {
      const result = await api.selectAddress(
        el.dataset.place!,
        addrSession!,
      );

      addrSession = null;
      S.addressId = result.address.id;
      S.addressPlaceId = result.address.id ? null : (result.address.placeId ?? el.dataset.place!);
      S.addressSummary = result.address.formattedAddress;

      saveDraft(S);
      renderAddress();

      await refreshQuote();
      advanceFrom('address');
    } catch (error) {
      showError(error);
    }
  },

  'pick-day': (el) => {
    selectedDay = el.dataset.day!;

    renderDays();

    void loadSlots();
  },

  'pick-slot': (el) => {
    // Select only: enable Continue; reserving/sign-in happens on Continue.
    S.slotStartAt = el.dataset.slot!;
    saveDraft(S);
    document.querySelectorAll<HTMLElement>('[data-action="pick-slot"]').forEach((b) =>
      b.setAttribute('aria-pressed', String(b.dataset.slot === S.slotStartAt)));
    render();
  },

  'back-to-slots': () => {
    backToSlots();
  },

  confirm: () => {
    void submitBooking();
  },

  'download-ics': () => {
    if (!bookingResult) return;

    const blob = new Blob(
      [
        buildIcs(
          bookingResult,
          'R2NETTE',
          S.addressSummary ?? '',
        ),
      ],
      {
        type: 'text/calendar',
      },
    );

    const downloadLink = document.createElement('a');

    downloadLink.href = URL.createObjectURL(blob);
    downloadLink.download = `${bookingResult.bookingNumber}.ics`;

    downloadLink.click();

    URL.revokeObjectURL(downloadLink.href);
  },

  'book-another': () => {
    location.reload();
  },

  'open-help': () => {
    openHelp();
  },

  'help-action': (el) => {
    const helpAction = el.dataset.help;

    if (
      helpAction === 'callme' ||
      helpAction === 'human'
    ) {
      openCallback();
      return;
    }

    closeSheet();
    // The booking lives in a pop-up that only « Book now » used to open: without this, these
    // choices changed a step nobody could see and looked like they did nothing.
    openBooking();

    if (helpAction === 'choose') {
      goTo('service');
      return;
    }

    if (helpAction === 'price') {
      if (quote) {
        document.querySelector('.ledger')?.scrollIntoView({
          behavior: 'smooth',
          block: 'center',
        });
      } else {
        void goToStepTab('property');
      }
      return;
    }

    if (helpAction === 'times') {
      void goToStepTab('slots');
      return;
    }

    if (helpAction === 'usual') {
      if (ctx?.usualClean) {
        void ACTIONS['book-again']!(el);
      } else {
        goTo('service');
      }
      return;
    }

    goTo('service');
  },

  'callback-now': () => {
    void requestCallback('NOW');
  },

  'callback-5': () => {
    void requestCallback('IN_FIVE_MINUTES');
  },

  'retry-boot': () => {
    location.reload();
  },

  'show-ledger': () => {
    document.querySelector('.ledger')?.scrollIntoView({
      behavior: 'smooth',
      block: 'center',
    });
  },
};

function installDelegation(): void {
  document.addEventListener('click', (e) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
    if (!el) return;
    const fn = ACTIONS[el.dataset.action!];
    if (!fn) return;
    e.preventDefault();
    try {
      void fn(el);
    } catch (err) {
      console.error('[action]', el.dataset.action, err);
      toast(t('error.GENERIC'));
    }
  });

  document.addEventListener('change', (e) => {
    const el = e.target as HTMLInputElement;
  });

  document.addEventListener('input', (e) => {
    const el = e.target as HTMLInputElement;
    if (el.dataset.field === 'bedrooms') {
      S.bedrooms = Math.max(0, Math.min(20, Number(el.value) || 0));
      saveDraft(S);
    }
    if (el.dataset.field === 'bathrooms') {
      S.bathrooms = Math.max(0, Math.min(20, Number(el.value) || 0));
      saveDraft(S);
    }
    if (el.id === 'addrInput') void onAddressType(el.value);
  });
}

async function onAddressType(value: string): Promise<void> {
  if (suggestTimer) clearTimeout(suggestTimer);
  const q = value.trim();
  const box = $('suggestions');
  if (!box) return;
  if (q.length < 3) {
    box.hidden = true;
    return;
  }
  suggestTimer = setTimeout(async () => {
    try {
      const res = await api.autocomplete(q, addrSession ?? undefined);
      addrSession = res.sessionId;
      if (!res.suggestions.length) {
        box.hidden = true;
        return;
      }
      box.innerHTML = res.suggestions
        .map(
          (s) => `<button type="button" data-action="select-place" data-place="${esc(s.placeId)}">
          <span class="p">${esc(s.primaryText)}</span>
          <span class="s2">${esc(s.secondaryText)}</span></button>`,
        )
        .join('');
      box.hidden = false;
    } catch (e) {
      const err = $('addrErr');
      if (err) {
        const code = e instanceof ApiError ? e.code : undefined;
        // Without a Google Maps key the server cannot look up addresses or
        // price the travel; point the customer to the phone line instead of
        // a generic "not available".
        err.textContent = code === 'INTEGRATION_NOT_CONFIGURED'
          ? t('address.lookupOff')
          : translateError(locale, code);
        err.hidden = false;
      }
    }
  }, 280);
}

/* ------------------------------------------------------------------ */
/* start                                                               */
/* ------------------------------------------------------------------ */

export async function boot(): Promise<void> {
  installErrorBoundary();
  // Floating help pill + cookie tab fade out while scrolling so they never
  // sit on a heading or CTA; they return when scrolling rests.
  let scrollRest: ReturnType<typeof setTimeout> | null = null;
  addEventListener('scroll', () => {
    document.body.classList.add('is-scrolling');
    if (scrollRest) clearTimeout(scrollRest);
    scrollRest = setTimeout(() => document.body.classList.remove('is-scrolling'), 650);
  }, { passive: true });
  installDelegation();
  setupInstallExperience();
  setBoot('BOOTING');
  applyLocale();
  // The first-service products pop-up must not depend on the catalogue loading.
  setTimeout(maybeShowPromo15, 2500);

  try {
    await api.health();
  } catch {
    setBoot('API_UNAVAILABLE');
    return;
  }

  try {
    const catalogue = await api.services();
    services = catalogue.services;
    addOns = catalogue.addOns;
    productSupplyOptions = catalogue.productSupplyOptions;
    frequencyRules = catalogue.frequencyRules;
  } catch (e) {
    setBoot('API_UNAVAILABLE', String(e));
    return;
  }

  try { ctx = await api.context(); verified = true; } catch { ctx = null; verified = false; }
  // Incoherent draft (advanced step or selections but no valid service,
  // e.g. left by an older build): a new visitor starts at step 1 Service,
  // never mid-flow at Address with stale chips (proof 22:58).
  if (!S.serviceOptionId || !services.some((x) => x.id === S.serviceOptionId)) {
    if (S.step !== 'service' || S.propertyType || S.frequency) {
      Object.assign(S, { ...emptyDraft });
      S.familyId = undefined;
      saveDraft(S);
    }
    S.serviceOptionId = null;
  } else if (!S.familyId) {
    S.familyId = svc()?.categoryId;
  }
  renderFamilies();

  const deep = new URLSearchParams(location.search).get('service');
  if (deep) {
    const s = services.find((x) => x.id === deep || x.slug === deep);
    if (s) {
      S.familyId = s.categoryId;
      S.serviceOptionId = s.id;
      renderFamilies();
    }
  }

  render();
  void refreshQuote();
  setBoot('READY');
  // Non-essential: never blocks first paint.
  void loadPromotions();
  void loadReviews();
  void loadPublicProfiles();
  if (location.hash === '#book') openBooking();
}

// Codex — assistant OpenAI · 2026-10-29
function openBooking(): void {
  const dialog = $('bookingDialog') as HTMLDialogElement | null;
  if (!dialog) return;
  const book = $('book');
  if (book) $('bookingMount')?.append(book);
  const sticky = $('sticky');
  if (sticky) dialog.append(sticky);
  // Every Book tap opens at step 1 Service (Matt 2026-12-18; proof 23:29
  // resumed at step 5 Address blank after reload). Selections are kept,
  // the address is never persisted, and the total is priced on open.
  if (S.step !== 'confirmation') S.step = 'service';
  if (!dialog.open) dialog.showModal();
  render();
  void refreshQuote();
  renderLedger();
  document.querySelector<HTMLElement>('.help-fab')?.style.setProperty('display', 'none');
  renderLedger();
  if (!verified && ['details','checkout','confirmation'].includes(S.step)) {
    S.step = 'address'; render();
  }
}
async function loadPublicProfiles(): Promise<void> {
  try {
    const response = await fetch('/api/v1/public/experience');
    if (!response.ok) return;
    const config = await response.json();
    const box = $('socialProfiles');
    if (!box || !Array.isArray(config.profiles)) return;
    box.replaceChildren();
    for (const profile of config.profiles) {
      const url = new URL(profile.url);
      if (url.protocol !== 'https:') continue;
      const link = document.createElement('a');link.href = url.href;link.target = '_blank';link.rel = 'noopener noreferrer';link.textContent = String(profile.platform);box.append(link);
    }
  } catch { /* Existing content stays available when optional profiles fail. */ }
}

/*
 * Claude (Anthropic) · 2026-11-11 — booking dock (CSS in index.html).
 * On phones and tablets #nav is fixed to the bottom edge and the price bar
 * sits on top of it. Measure both instead of assuming a height: the price
 * bar keeps its height while hidden (it only slides away), and the nav
 * grows with the safe area, larger text or a longer label.
 */
function syncDock(): void {
  const nav = $('nav');
  const sticky = $('sticky');
  const navOn = !!nav && nav.style.display !== 'none' && getComputedStyle(nav).position === 'fixed';
  const totalOn = !!sticky && !sticky.hidden;
  document.body.classList.toggle('dock-nav', navOn);
  const navHeight = navOn && nav ? nav.offsetHeight : 0;
  const stickyHeight = totalOn && sticky ? sticky.offsetHeight : 0;
  document.documentElement.style.setProperty('--dock-nav-h', `${navHeight}px`);
  document.documentElement.style.setProperty('--dock-h', `${navHeight + stickyHeight}px`);
}
{
  const watch = (): void => syncDock();
  const attributes = new MutationObserver(watch);
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(watch) : null;
  for (const id of ['nav', 'sticky']) {
    const el = $(id);
    if (!el) continue;
    attributes.observe(el, { attributes: true, attributeFilter: ['hidden', 'style'] });
    sizes?.observe(el);
  }
  window.addEventListener('resize', watch);
  syncDock();
}
