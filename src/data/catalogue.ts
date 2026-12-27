import { dollars } from '../domain/money.js';
import {
  CleaningFrequency,
  ProductSupplyMode,
  ProductSupplyType,
  ServiceDurationMode,
  ServicePricingMode,
  type AddOn,
  type ProductSupplyOption,
  type ServiceCategory,
  type ServiceOption,
} from '../domain/types.js';
import { PRODUCT_PRICES } from './config.js';

const ALL_FREQUENCIES: CleaningFrequency[] = [
  CleaningFrequency.ONE_TIME,
  CleaningFrequency.MONTHLY,
  CleaningFrequency.BIWEEKLY,
  CleaningFrequency.WEEKLY,
];
const ONE_TIME_ONLY: CleaningFrequency[] = [CleaningFrequency.ONE_TIME];

export const CATEGORIES: ServiceCategory[] = [
  { id: 'cat_basic', slug: 'basic', name: { en: 'Basic Cleaning', fr: 'Ménage de base' }, sortOrder: 1 },
  { id: 'cat_deep', slug: 'deep', name: { en: 'Deep Cleaning', fr: 'Grand ménage' }, sortOrder: 2 },
  { id: 'cat_other', slug: 'other', name: { en: 'Other Services', fr: 'Autres services' }, sortOrder: 3 },
];

export const PRODUCT_OPTIONS: Record<ProductSupplyType, ProductSupplyOption> = {
  [ProductSupplyType.CLIENT_SUPPLIED]: {
    type: ProductSupplyType.CLIENT_SUPPLIED,
    name: {
      en: 'I will provide the cleaning products',
      fr: 'Je fournis les produits de nettoyage',
    },
    amountCents: 0,
    jobSheetLabel: 'CLIENT SUPPLYING',
    taxable: true,
    discountEligible: false,
  },
  [ProductSupplyType.R2NETTE_BASIC]: {
    type: ProductSupplyType.R2NETTE_BASIC,
    name: {
      en: 'R2NETTE provides BASIC cleaning products',
      fr: 'R2NETTE fournit les produits de base',
    },
    amountCents: PRODUCT_PRICES.basic,
    jobSheetLabel: 'R2NETTE BASIC KIT',
    taxable: true,
    discountEligible: false,
  },
  [ProductSupplyType.R2NETTE_DEEP]: {
    type: ProductSupplyType.R2NETTE_DEEP,
    name: {
      en: 'R2NETTE provides DEEP cleaning products',
      fr: 'R2NETTE fournit les produits grand ménage',
    },
    amountCents: PRODUCT_PRICES.deep,
    jobSheetLabel: 'R2NETTE DEEP KIT',
    taxable: true,
    discountEligible: false,
  },
};

const BASIC_PRODUCTS = [ProductSupplyType.CLIENT_SUPPLIED, ProductSupplyType.R2NETTE_BASIC];
const DEEP_PRODUCTS = [ProductSupplyType.CLIENT_SUPPLIED, ProductSupplyType.R2NETTE_DEEP];

/**
 * Catalogue migrated 1:1 from the live Setmore page.
 * Prices are preserved exactly. Names are normalized so a 2-cleaner × 2-hour
 * job is never displayed as a "4 hour" appointment.
 */
export const SERVICES: ServiceOption[] = [
  /* ---------------- BASIC ---------------- */
  {
    id: 'svc_basic_1x3',
    slug: 'basic-1-cleaner-3-hours',
    categoryId: 'cat_basic',
    legacySetmoreName: 'Residential (BASIC) Cleaning 3HRS',
    name: { en: 'Basic Cleaning — 1 Cleaner × 3 Hours', fr: 'Ménage de base — 1 personne × 3 heures' },
    shortDescription: {
      en: 'Kitchen, bathrooms, floors, dusting and surfaces.',
      fr: 'Cuisine, salles de bain, planchers, époussetage et surfaces.',
    },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(110),
    appointmentDurationMinutes: 180,
    requiredStaffCount: 1,
    labourMinutes: 180,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: BASIC_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 1,
  },
  {
    id: 'svc_basic_2x3',
    slug: 'basic-2-cleaners-3-hours',
    categoryId: 'cat_basic',
    legacySetmoreName: '2 Employee (BASIC) Cleaning 3HRS',
    name: { en: 'Basic Cleaning — 2 Cleaners × 3 Hours', fr: 'Ménage de base — 2 personnes × 3 heures' },
    shortDescription: { en: '6 total labour-hours.', fr: '6 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(200),
    appointmentDurationMinutes: 180,
    requiredStaffCount: 2,
    labourMinutes: 360,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: BASIC_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 2,
  },
  {
    id: 'svc_basic_2x2',
    slug: 'basic-2-cleaners-2-hours',
    categoryId: 'cat_basic',
    legacySetmoreName: 'Residential (BASIC) Cleaning 4HRS {2 STAFF}',
    name: { en: 'Basic Cleaning — 2 Cleaners × 2 Hours', fr: 'Ménage de base — 2 personnes × 2 heures' },
    shortDescription: { en: '4 total labour-hours.', fr: '4 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(140),
    appointmentDurationMinutes: 120,
    requiredStaffCount: 2,
    labourMinutes: 240,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: BASIC_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    // Matt 2026-12-27: 2 h appointments are closed to public booking.
    publiclyBookable: false,
    sortOrder: 3,
  },
  {
    id: 'svc_basic_2x4',
    slug: 'basic-2-cleaners-4-hours',
    categoryId: 'cat_basic',
    legacySetmoreName: '2 Employee (BASIC) Cleaning 4HRS',
    name: { en: 'Basic Cleaning — 2 Cleaners × 4 Hours', fr: 'Ménage de base — 2 personnes × 4 heures' },
    shortDescription: { en: '8 total labour-hours.', fr: '8 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(260),
    appointmentDurationMinutes: 240,
    requiredStaffCount: 2,
    labourMinutes: 480,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: BASIC_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 4,
  },

  /* ---------------- DEEP ---------------- */
  {
    id: 'svc_deep_1x3',
    slug: 'deep-1-cleaner-3-hours',
    categoryId: 'cat_deep',
    legacySetmoreName: 'Residential (DEEP) Cleaning 3HRS',
    name: { en: 'Deep Cleaning — 1 Cleaner × 3 Hours', fr: 'Grand ménage — 1 personne × 3 heures' },
    shortDescription: {
      en: 'Detailed cleaning including build-up, edges and fixtures.',
      fr: 'Nettoyage en profondeur incluant accumulation, rebords et accessoires.',
    },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(115),
    appointmentDurationMinutes: 180,
    requiredStaffCount: 1,
    labourMinutes: 180,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: DEEP_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 5,
  },
  {
    id: 'svc_deep_2x3',
    slug: 'deep-2-cleaners-3-hours',
    categoryId: 'cat_deep',
    legacySetmoreName: '2 Employee (DEEP) Cleaning 3HRS',
    name: { en: 'Deep Cleaning — 2 Cleaners × 3 Hours', fr: 'Grand ménage — 2 personnes × 3 heures' },
    shortDescription: { en: '6 total labour-hours.', fr: '6 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(230),
    appointmentDurationMinutes: 180,
    requiredStaffCount: 2,
    labourMinutes: 360,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: DEEP_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 6,
  },
  {
    id: 'svc_deep_2x2',
    slug: 'deep-2-cleaners-2-hours',
    categoryId: 'cat_deep',
    legacySetmoreName: 'Residential (DEEP) Cleaning 4HRS {2 STAFF}',
    name: { en: 'Deep Cleaning — 2 Cleaners × 2 Hours', fr: 'Grand ménage — 2 personnes × 2 heures' },
    shortDescription: { en: '4 total labour-hours.', fr: '4 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(130),
    appointmentDurationMinutes: 120,
    requiredStaffCount: 2,
    labourMinutes: 240,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: DEEP_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    // Matt 2026-12-27: 2 h appointments are closed to public booking.
    publiclyBookable: false,
    sortOrder: 7,
    migrationReviewNote:
      'Deep Cleaning — 2 Cleaners × 2 Hours currently costs $130. Preserve price pending owner confirmation.',
  },
  {
    id: 'svc_deep_2x4',
    slug: 'deep-2-cleaners-4-hours',
    categoryId: 'cat_deep',
    legacySetmoreName: '2 Employee (DEEP) Cleaning 4HRS',
    name: { en: 'Deep Cleaning — 2 Cleaners × 4 Hours', fr: 'Grand ménage — 2 personnes × 4 heures' },
    shortDescription: { en: '8 total labour-hours.', fr: '8 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(260),
    appointmentDurationMinutes: 240,
    requiredStaffCount: 2,
    labourMinutes: 480,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: DEEP_PRODUCTS,
    allowedFrequencies: ALL_FREQUENCIES,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 8,
    migrationReviewNote:
      'Deep Cleaning — 2 Cleaners × 4 Hours is priced at $260, identical to Basic 2 Cleaners × 4 Hours. Preserve legacy price pending owner review.',
  },

  /* ---------------- OTHER ---------------- */
  {
    id: 'svc_move',
    slug: 'move-in-move-out',
    categoryId: 'cat_other',
    legacySetmoreName: 'Move IN / OUT 4 Hours {2 STAFF}',
    name: {
      en: 'Move-In / Move-Out Cleaning — 2 Cleaners × 2 Hours',
      fr: 'Ménage déménagement — 2 personnes × 2 heures',
    },
    shortDescription: { en: '4 total labour-hours. Empty or furnished.', fr: '4 heures-personne au total.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(140),
    appointmentDurationMinutes: 120,
    requiredStaffCount: 2,
    labourMinutes: 240,
    productSupplyMode: ProductSupplyMode.REQUIRED_SELECTION,
    allowedProductOptions: DEEP_PRODUCTS,
    allowedFrequencies: ONE_TIME_ONLY,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 9,
  },
  {
    id: 'svc_carpet',
    slug: 'carpet-cleaning',
    categoryId: 'cat_other',
    legacySetmoreName: 'Carpet cleaning',
    name: { en: 'Carpet Cleaning', fr: 'Nettoyage de tapis' },
    shortDescription: { en: 'Extraction cleaning for carpets and rugs.', fr: 'Nettoyage par extraction.' },
    pricingMode: ServicePricingMode.FIXED,
    durationMode: ServiceDurationMode.FIXED,
    basePriceCents: dollars(199),
    appointmentDurationMinutes: 120,
    requiredStaffCount: 1,
    labourMinutes: 120,
    productSupplyMode: ProductSupplyMode.NOT_APPLICABLE,
    allowedProductOptions: [],
    allowedFrequencies: ONE_TIME_ONLY,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 10,
  },
  {
    id: 'svc_window',
    slug: 'window-cleaning',
    categoryId: 'cat_other',
    legacySetmoreName: 'Window Cleaning',
    name: { en: 'Window Cleaning — Quote Required', fr: 'Lavage de vitres — soumission requise' },
    shortDescription: {
      en: 'Price depends on window count, floors and access. Request a quote.',
      fr: 'Le prix dépend du nombre de fenêtres, des étages et de l’accès.',
    },
    pricingMode: ServicePricingMode.QUOTE_REQUIRED,
    durationMode: ServiceDurationMode.QUOTE_REQUIRED,
    basePriceCents: null,
    // Duration is unknown until a quote is accepted. Never invent 2 hours.
    appointmentDurationMinutes: null,
    requiredStaffCount: 1,
    labourMinutes: null,
    productSupplyMode: ProductSupplyMode.NOT_APPLICABLE,
    allowedProductOptions: [],
    allowedFrequencies: ONE_TIME_ONLY,
    taxable: true,
    active: true,
    publiclyBookable: true,
    sortOrder: 11,
  },
];

export const ADD_ONS: AddOn[] = [
  {
    id: 'addon_laundry',
    slug: 'laundry-wash-fold',
    name: { en: 'Laundry wash & fold', fr: 'Lessive lavée et pliée' },
    unitAmountCents: dollars(10),
    unitLabel: { en: 'per load', fr: 'par brassée' },
    quantityEnabled: true,
    maxQuantity: 10,
    taxable: true,
    discountEligible: false,
    active: true,
  },
  {
    id: 'addon_garbage',
    slug: 'garbage-removal',
    name: { en: 'Garbage removal', fr: 'Retrait des ordures' },
    unitAmountCents: dollars(15),
    unitLabel: { en: 'flat', fr: 'forfait' },
    quantityEnabled: false,
    maxQuantity: 1,
    taxable: true,
    discountEligible: false,
    active: true,
  },
  {
    id: 'addon_glass',
    slug: 'glass-patio-door',
    name: { en: 'Glass / patio door cleaning', fr: 'Nettoyage de portes vitrées' },
    unitAmountCents: dollars(5),
    unitLabel: { en: 'per door', fr: 'par porte' },
    quantityEnabled: true,
    maxQuantity: 20,
    taxable: true,
    discountEligible: false,
    active: true,
  },
];

export const PROPERTY_TYPES = [
  'Studio / Bachelor', 'Apartment 1½', 'Apartment 2½', 'Apartment 3½', 'Apartment 4½',
  'Apartment 5½', 'Apartment 6½', 'Apartment 7½+', 'Condo', 'Loft', 'Townhouse',
  'House / Bungalow', 'Duplex', 'Triplex / Multiplex Unit', 'Cottage', 'Chalet / Cabin',
  'Spa / Wellness Property', 'Office', 'Retail / Store', 'Restaurant / Commercial Space', 'Other',
] as const;

export function getService(id: string): ServiceOption {
  const found = SERVICES.find((s) => s.id === id);
  if (!found) throw new Error(`unknown service option: ${id}`);
  return found;
}

export function getAddOn(id: string): AddOn {
  const found = ADD_ONS.find((a) => a.id === id);
  if (!found) throw new Error(`unknown add-on: ${id}`);
  return found;
}
