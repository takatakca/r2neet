import { dollars, percent } from '../domain/money.js';
import { PromotionFamily, PromotionType, type Promotion } from '../domain/types.js';

/**
 * First-service offer (Matt 2026-12-19 06:23, correcting his earlier note):
 * NO $15 and NO 15% signup discount. The only signup/first-service offer is
 * a $12 credit toward cleaning products — on the first service R2NETTE
 * supplies the products. $12 + GST/QST = $13.80 value, taxes included.
 * Once per customer, ever; never a discount on the cleaning itself.
 */
export const FIRST_PRODUCTS_CREDIT_CENTS = dollars(12);
/** $12.00 + 5% GST + 9.975% QST = $13.797 -> $13.80 taxes included. */
export const FIRST_PRODUCTS_CREDIT_VALUE_WITH_TAX_CENTS = 1380;
export const PROMOTIONS: Promotion[] = [
  {
    id: 'promo_first_products_12',
    code: 'BIENVENUE12',
    name: {
      en: 'First service — cleaning products supplied ($12 credit, $13.80 value taxes included)',
      fr: 'Premier service — produits de nettoyage fournis (crédit de 12 $, valeur de 13,80 $ taxes incluses)',
    },
    type: PromotionType.FIXED,
    amountCents: FIRST_PRODUCTS_CREDIT_CENTS,
    rate: null,
    family: PromotionFamily.NEW_CUSTOMER,
    lifetimeMaxUsagePerCustomer: 1,
    firstBookingOnly: true,
    eligibleCategoryIds: null,
    eligibleServiceIds: null,
    minimumSpendCents: null,
    stackable: false,
    appliesToProducts: true,
    active: true,
    ownerReviewRequired: false,
    description:
      'On the first service R2NETTE supplies the cleaning products: $12 credit toward the products line ($13.80 value with GST/QST). Once per customer. No discount on the cleaning service.',
  },
  {
    id: 'promo_lundi_20',
    code: 'LUNDI20',
    name: { en: 'Monday −20%', fr: 'Lundi −20 %' },
    type: PromotionType.PERCENT,
    amountCents: null,
    rate: percent(20),
    family: null,
    lifetimeMaxUsagePerCustomer: null,
    firstBookingOnly: false,
    eligibleCategoryIds: null,
    eligibleServiceIds: null,
    minimumSpendCents: null,
    stackable: false,
    eligibleWeekdays: [1],
    active: true,
    ownerReviewRequired: false,
    description:
      'Monday visits (America/Toronto): 20% off the cleaning line. Never stacks: the single best discount wins against the frequency discount and the first-service products credit.',
  },
  {
    id: 'promo_mercredi_15',
    code: 'MERCREDI15',
    name: { en: 'Wednesday −15%', fr: 'Mercredi −15 %' },
    type: PromotionType.PERCENT,
    amountCents: null,
    rate: percent(15),
    family: null,
    lifetimeMaxUsagePerCustomer: null,
    firstBookingOnly: false,
    eligibleCategoryIds: null,
    eligibleServiceIds: null,
    minimumSpendCents: null,
    stackable: false,
    eligibleWeekdays: [3],
    active: true,
    ownerReviewRequired: false,
    description:
      'Wednesday visits (America/Toronto): 15% off the cleaning line. Never stacks: the single best discount wins against the frequency discount and the first-service products credit.',
  },
  {
    id: 'promo_dimanche_5',
    code: 'DIMANCHE5',
    name: { en: 'Sunday −5%', fr: 'Dimanche −5 %' },
    type: PromotionType.PERCENT,
    amountCents: null,
    rate: percent(5),
    family: null,
    lifetimeMaxUsagePerCustomer: null,
    firstBookingOnly: false,
    eligibleCategoryIds: null,
    eligibleServiceIds: null,
    minimumSpendCents: null,
    stackable: false,
    eligibleWeekdays: [0],
    active: true,
    ownerReviewRequired: false,
    description:
      'Sunday visits (America/Toronto): 5% off the cleaning line. Never stacks: the single best discount wins against the frequency discount and the first-service products credit.',
  },
  {
    id: 'promo_legacy_vip',
    code: 'LEGACY_VIP',
    name: { en: 'Legacy VIP Promotion', fr: 'Promotion VIP héritée' },
    type: PromotionType.FIXED,
    amountCents: dollars(100),
    rate: null,
    family: null,
    lifetimeMaxUsagePerCustomer: 1,
    firstBookingOnly: false,
    eligibleCategoryIds: null,
    eligibleServiceIds: null,
    minimumSpendCents: null,
    stackable: false,
    // Disabled. The historical "$100 / four services / 60 days" wording is ambiguous.
    active: false,
    ownerReviewRequired: true,
    description:
      'Legacy Setmore promotion requires owner confirmation before activation. Never auto-applies.',
  },
];

/** Legacy weekly plan: preserved for grandfathered customers, never public. */
export const LEGACY_WEEKLY_PLAN = {
  id: 'legacy_weekly_hebdo',
  legacySetmoreName: 'PROMOTION 4HRS HEBDOMADAIRE',
  status: 'OWNER_REVIEW_REQUIRED' as const,
  active: false,
  publiclyBookable: false,
  minimumMinutes: 240,
  termLengthMonths: 12,
  sameCleanerPreference: true,
  conflictNote:
    'Booking policy says 3h=$125 / 4h=$150 products+tax included. Banner says $25/hr, 4h minimum, ' +
    '12-month term, same cleaner weekly. These conflict. Requires owner decision before any public use.',
  observedPrices: { threeHourCents: dollars(125), fourHourCents: dollars(150) },
};

export const MIGRATION_REVIEW_ITEMS = [
  {
    id: 'mri_deep_2x2',
    subject: 'svc_deep_2x2',
    note: 'Deep Cleaning — 2 Cleaners × 2 Hours currently costs $130. Preserve price pending owner confirmation.',
  },
  {
    id: 'mri_deep_2x4',
    subject: 'svc_deep_2x4',
    note: 'Deep Cleaning — 2 Cleaners × 4 Hours is priced at $260, identical to Basic 2 Cleaners × 4 Hours. Preserve legacy price pending owner review.',
  },
  {
    id: 'mri_legacy_weekly',
    subject: 'legacy_weekly_hebdo',
    note: 'Legacy weekly promotion has two contradictory price structures and is cheaper than the new frequency engine. Owner must decide whether weekly customers are repriced.',
  },
  {
    id: 'mri_legacy_vip',
    subject: 'promo_legacy_vip',
    note: 'Legacy VIP $100 / 4 services / 60 days wording is ambiguous. Seeded disabled.',
  },
];
