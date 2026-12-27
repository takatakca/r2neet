import { describe, expect, it } from 'vitest';
import { createQuote, QuoteRequiredError, ValidationError } from '../src/engine/quote.js';
import {
  GUEST,
  recordRedemption,
  resolveDiscount,
  type CustomerEligibility,
} from '../src/engine/discounts.js';
import { calculateTax } from '../src/engine/tax.js';
import { buildRecurrenceDefinition, generateOccurrences } from '../src/engine/recurrence.js';
import { applyRate, dollars, divRoundHalfUp, percent } from '../src/domain/money.js';
import {
  CleaningFrequency,
  PaymentPolicyType,
  ProductSupplyType,
  QuoteLineType,
  TaxCompounding,
  WarningCode,
} from '../src/domain/types.js';
import { SERVICES, getService } from '../src/data/catalogue.js';
import { PROMOTIONS } from '../src/data/promotions.js';
import { BUSINESS_CONFIG, FREQUENCY_RULES, TAX_RULES, TRANSPORTATION_RULE } from '../src/data/config.js';

const BASIC_1x3 = 'svc_basic_1x3';
const DEEP_1x3 = 'svc_deep_1x3';

/** Pre-tax subtotal helper: everything except tax lines. */
const preTax = (q: ReturnType<typeof createQuote>) => q.subtotalBeforeTaxCents;
const line = (q: ReturnType<typeof createQuote>, type: string) =>
  q.lines.find((l) => l.type === type);

describe('TEST 1 — Basic one-time, client-supplied products', () => {
  it('is $105 service + $25 transport = $130 pre-tax', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 0 },
      eligibility: { customerId: 'c1', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(preTax(q)).toBe(13000);
  });
});

describe('TEST 2 — Basic weekly with R2NETTE products', () => {
  it('produces 10375 cents pre-tax (weekly 25% + $12 first-service products credit)', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      transport: { distanceKm: 10 },
    });
    expect(line(q, QuoteLineType.SERVICE)!.subtotalCents).toBe(10500);
    expect(line(q, QuoteLineType.FREQUENCY_DISCOUNT)!.subtotalCents).toBe(-2625);
    expect(q.firstVisit.discountedServiceCents).toBe(7875);
    expect(line(q, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1200);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(line(q, QuoteLineType.TRANSPORT)!.subtotalCents).toBe(2500);
    expect(preTax(q)).toBe(10375);
  });
});

describe('TEST 3 — Deep weekly with deep products', () => {
  it('produces 12925 cents pre-tax (weekly 25% + $12 credit toward $15 deep products)', () => {
    const q = createQuote({
      serviceOptionId: DEEP_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.R2NETTE_DEEP,
      transport: { distanceKm: 5 },
    });
    expect(q.firstVisit.discountedServiceCents).toBe(10125);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(preTax(q)).toBe(12925);
  });
});

describe('TEST 4 — Monthly discount is 10% and touches only the service', () => {
  it('discounts $10.50 and leaves products and transport whole', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.MONTHLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      transport: { distanceKm: 0 },
      eligibility: { customerId: 'c2', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(line(q, QuoteLineType.FREQUENCY_DISCOUNT)!.subtotalCents).toBe(-1050);
    expect(q.firstVisit.discountedServiceCents).toBe(9450);
    expect(line(q, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1200);
    expect(line(q, QuoteLineType.TRANSPORT)!.subtotalCents).toBe(2500);
  });
});

describe('TEST 5 — Biweekly discount is 15%', () => {
  it('discounts $15.75 leaving $89.25', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.BIWEEKLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c3', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(line(q, QuoteLineType.FREQUENCY_DISCOUNT)!.subtotalCents).toBe(-1575);
    expect(q.firstVisit.discountedServiceCents).toBe(8925);
  });
});

describe('TEST 6 — Client-supplied products', () => {
  it('is a $0 line that still records the decision', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
    });
    expect(line(q, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(0);
    expect(q.productSupplySelection).toBe(ProductSupplyType.CLIENT_SUPPLIED);
    expect(q.jobSheetProducts).toBe('CLIENT SUPPLYING');
    expect(q.snapshot.productOption).not.toBeNull();
  });
});

describe('TEST 7 — Product amounts', () => {
  it('charges $12 basic and $15 deep', () => {
    const basic = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
    });
    const deep = createQuote({
      serviceOptionId: DEEP_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_DEEP,
    });
    expect(line(basic, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1200);
    expect(line(deep, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1500);
    expect(basic.jobSheetProducts).toBe('R2NETTE BASIC KIT');
    expect(deep.jobSheetProducts).toBe('R2NETTE DEEP KIT');
  });
});

describe('TEST 8 — One transport fee for a two-cleaner job', () => {
  it('charges $25 once, not $50', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      // Two-employee job under the 2026-12-18 model: base + checkbox.
      // (svc_basic_2x2 itself is closed to public booking since 2026-12-27.)
      extraCleaner: true,
    });
    expect(q.requiredStaffCount).toBe(2);
    expect(line(q, QuoteLineType.TRANSPORT)!.subtotalCents).toBe(2500);
    expect(line(q, QuoteLineType.TRANSPORT)!.quantity).toBe(1);
  });
});

describe('TEST 9 — Distance within the included allowance', () => {
  it('adds no surcharge at exactly 20 km', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 20 },
    });
    expect(line(q, QuoteLineType.DISTANCE)).toBeUndefined();
    expect(q.snapshot.transportation!.billableExtraKm).toBe(0);
  });
});

describe('TEST 10 — Distance beyond the allowance', () => {
  it('charges 10 km × $0.65 = $6.50 at 30 km', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 30 },
    });
    expect(line(q, QuoteLineType.DISTANCE)!.subtotalCents).toBe(650);
    expect(q.snapshot.transportation!.billableExtraKm).toBe(10);
  });
});

describe('TEST 11 — Add-on quantity', () => {
  it('charges $10 × 2 loads of laundry', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      addOns: [{ id: 'addon_laundry', quantity: 2 }],
    });
    expect(line(q, QuoteLineType.ADD_ON)!.subtotalCents).toBe(2000);
  });
});

describe('TEST 12 — First service products supplied (Matt 2026-12-19 06:23)', () => {
  it('no $15/15% service discount; $12 credit toward products = $13.80 with tax', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility: { customerId: 'new1', familyRedemptions: {}, hasCompletedBooking: false },
    });
    expect(q.firstVisit.appliedDiscount).toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(10500);
    expect(line(q, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1200);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(q.snapshot.promotionApplied).toEqual({
      id: 'promo_first_products_12', code: 'BIENVENUE12', amountCents: 1200,
    });
    // 105 + 12 - 12 + 25 transport = 130 pre-tax; total saving vs no credit
    // is $12 + GST/QST = $13.80.
    expect(preTax(q)).toBe(13000);
    expect(q.grandTotalCents).toBe(14947);
  });
  it('client-supplied products: no credit, nothing redeemed', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'new1b', familyRedemptions: {}, hasCompletedBooking: false },
    });
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')).toBeUndefined();
    expect(q.snapshot.promotionApplied).toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(10500);
  });
});

describe('TEST 13 — Deep first service products credit', () => {
  it('$12 credit toward $15 deep products, service untouched', () => {
    const q = createQuote({
      serviceOptionId: DEEP_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_DEEP,
      eligibility: { customerId: 'new2', familyRedemptions: {}, hasCompletedBooking: false },
    });
    expect(q.firstVisit.appliedDiscount).toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(13500);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
  });
});

describe('TEST 14 — Legacy VIP promotion', () => {
  it('is seeded disabled and never auto-applies', () => {
    const vip = PROMOTIONS.find((p) => p.code === 'LEGACY_VIP')!;
    expect(vip.active).toBe(false);
    expect(vip.ownerReviewRequired).toBe(true);
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'new3', familyRedemptions: {}, hasCompletedBooking: false },
    });
    expect(q.firstVisit.appliedDiscount).toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(10500);
  });
});

describe('TEST 15 — Legacy weekly plan', () => {
  it('is not present in the public catalogue', () => {
    const leaked = SERVICES.find((s) => s.legacySetmoreName.includes('HEBDOMADAIRE'));
    expect(leaked).toBeUndefined();
  });
});

describe('TEST 16 — Window Cleaning is quote-required', () => {
  it('throws instead of returning a $0 checkout', () => {
    expect(() =>
      createQuote({ serviceOptionId: 'svc_window', frequency: CleaningFrequency.ONE_TIME }),
    ).toThrow(QuoteRequiredError);
    const window = getService('svc_window');
    expect(window.basePriceCents).toBeNull();
    expect(window.appointmentDurationMinutes).toBeNull();
  });
});

describe('TEST 17 — Money rounding is deterministic half-up', () => {
  it('rounds .5 away from zero and never uses floats', () => {
    expect(divRoundHalfUp(5, 2)).toBe(3);
    expect(divRoundHalfUp(4, 2)).toBe(2);
    expect(divRoundHalfUp(-5, 2)).toBe(-3);
    // 12.5% of $110 = $13.75 exactly
    expect(applyRate(11000, percent(12.5))).toBe(1375);
    // 33.333% of $99.99 = 33.32966... -> 3333
    expect(applyRate(9999, percent(33.333))).toBe(3333);
  });
});

describe('TEST 18 — GST and QST are separate line items', () => {
  it('returns two named tax lines', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c4', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(q.taxLines).toHaveLength(2);
    expect(q.taxLines.map((t) => t.code)).toEqual(['GST', 'QST']);
  });
});

describe('TEST 19 — Discount does not touch the product line', () => {
  it('[INV-TAX-03] leaves $12 products intact under a 25% weekly discount', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
    });
    expect(line(q, QuoteLineType.PRODUCTS)!.subtotalCents).toBe(1200);
  });
});

describe('TEST 20 — Discount does not touch transportation', () => {
  it('[INV-TAX-04] leaves $25 transport intact under a 25% weekly discount', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
    });
    expect(line(q, QuoteLineType.TRANSPORT)!.subtotalCents).toBe(2500);
  });
});

describe('TEST 21 — Discount does not touch the distance surcharge', () => {
  it('leaves the 30 km surcharge at $6.50 under a weekly discount', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 30 },
    });
    expect(line(q, QuoteLineType.DISTANCE)!.subtotalCents).toBe(650);
  });
});

describe('TEST 22 — Quote snapshot immutability', () => {
  it('keeps $105 after the persisted service price is mutated to $120', () => {
    const service = getService(BASIC_1x3);
    const originalPrice = service.basePriceCents;

    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c5', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    const totalAtQuoteTime = q.grandTotalCents;

    // Mutate the live catalogue record, exactly as an admin price change would.
    (service as { basePriceCents: number }).basePriceCents = dollars(120);
    expect(getService(BASIC_1x3).basePriceCents).toBe(12000);

    // Re-read the previously issued quote. It must not re-price.
    expect(q.snapshot.serviceBasePriceCents).toBe(10500);
    expect(q.lines.find((l) => l.type === QuoteLineType.SERVICE)!.subtotalCents).toBe(10500);
    expect(q.grandTotalCents).toBe(totalAtQuoteTime);
    expect(q.snapshot.grandTotalCents).toBe(totalAtQuoteTime);

    // A NEW quote issued after the change reflects the new price.
    const q2 = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c5', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(q2.snapshot.serviceBasePriceCents).toBe(12000);
    expect(q2.grandTotalCents).toBeGreaterThan(totalAtQuoteTime);

    (service as { basePriceCents: number }).basePriceCents = originalPrice!;
  });
});

describe('TEST 23 — Hourly pricing (Matt 2026-12-27 10:53 EST)', () => {
  it('Basic $35/h, Deep $45/h, $5 off the 4-hour package, 2 cleaners = 2×', () => {
    expect(getService('svc_basic_1x3').basePriceCents).toBe(10500);
    expect(getService('svc_basic_1x4').basePriceCents).toBe(13500);
    expect(getService('svc_deep_1x3').basePriceCents).toBe(13500);
    expect(getService('svc_deep_1x4').basePriceCents).toBe(17500);
    expect(getService('svc_basic_2x3').basePriceCents).toBe(21000);
    expect(getService('svc_basic_2x4').basePriceCents).toBe(27000);
    expect(getService('svc_deep_2x3').basePriceCents).toBe(27000);
    expect(getService('svc_deep_2x4').basePriceCents).toBe(35000);
    expect(getService('svc_deep_2x2').basePriceCents).toBe(18000);
  });
});

describe('TEST 25 — Invalid frequency rejected', () => {
  it('throws on an unknown frequency value', () => {
    expect(() =>
      createQuote({
        serviceOptionId: BASIC_1x3,
        frequency: 'FORTNIGHTLY' as never,
        productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 26 — Negative distance rejected', () => {
  it('throws on a negative km value', () => {
    expect(() =>
      createQuote({
        serviceOptionId: BASIC_1x3,
        frequency: CleaningFrequency.ONE_TIME,
        productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
        transport: { distanceKm: -5 },
      }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 27 — Negative add-on quantity rejected', () => {
  it('throws on quantity below 1', () => {
    expect(() =>
      createQuote({
        serviceOptionId: BASIC_1x3,
        frequency: CleaningFrequency.ONE_TIME,
        productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
        addOns: [{ id: 'addon_laundry', quantity: -1 }],
      }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 28 — Exact Québec tax on $130', () => {
  it('[INV-TAX-01] returns GST $6.50, QST $12.97, total $149.47 without compounding', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 0 },
      eligibility: { customerId: 'c6', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    expect(q.taxableSubtotalCents).toBe(13000);

    const gst = q.taxLines.find((t) => t.code === 'GST')!;
    const qst = q.taxLines.find((t) => t.code === 'QST')!;
    expect(gst.amountCents).toBe(650);
    expect(qst.amountCents).toBe(1297);
    expect(q.taxTotalCents).toBe(1947);
    expect(q.grandTotalCents).toBe(14947);

    // Prove QST used the PRE-TAX base, not subtotal + GST.
    expect(qst.taxableBaseCents).toBe(13000);
    const compounded = applyRate(13000 + 650, percent(9.975));
    expect(qst.amountCents).not.toBe(compounded);
    expect(compounded).toBe(1362);
  });
});

describe('TEST 29 — Tax rounding half-up', () => {
  it('[INV-TAX-02] rounds $13.46625 up to $13.47', () => {
    expect(applyRate(13500, percent(9.975))).toBe(1347);
  });
});

describe('TEST 30 — Weekly frequency, no service promo (Matt 2026-12-19)', () => {
  it('applies 25% only; products credit is a separate line', () => {
    const eligibility: CustomerEligibility = {
      customerId: 'w1', familyRedemptions: {}, hasCompletedBooking: false,
    };
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility,
    });
    expect(q.firstVisit.appliedDiscount!.source).toBe('WEEKLY_FREQUENCY');
    expect(q.firstVisit.appliedDiscount!.amountCents).toBe(2625);
    expect(q.firstVisit.discountedServiceCents).toBe(7875);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(q.snapshot.promotionApplied?.amountCents).toBe(1200);
    expect(eligibility.familyRedemptions).toEqual({});
  });
});

describe('TEST 31 — Monthly 10% visibly applies (Matt 2026-12-19)', () => {
  it('Monthly is $10.50 cheaper than One time before tax', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.MONTHLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'm1', familyRedemptions: {}, hasCompletedBooking: false },
    });
    expect(q.firstVisit.appliedDiscount!.source).toBe('MONTHLY_FREQUENCY');
    expect(q.firstVisit.appliedDiscount!.amountCents).toBe(1050);
    expect(q.firstVisit.discountedServiceCents).toBe(9450);
  });
});

describe('TEST 32 — Products credit lifetime limit across Basic and Deep', () => {
  it('one $12 credit per customer, ever', () => {
    const promo = PROMOTIONS.find((p) => p.code === 'BIENVENUE12')!;
    let eligibility: CustomerEligibility = {
      customerId: 'life1', familyRedemptions: {}, hasCompletedBooking: false,
    };
    const first = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility,
    });
    expect(first.snapshot.promotionApplied?.code).toBe('BIENVENUE12');
    eligibility = recordRedemption(eligibility, promo);
    expect(eligibility.familyRedemptions['NEW_CUSTOMER']).toBe(1);
    const second = createQuote({
      serviceOptionId: DEEP_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_DEEP,
      eligibility,
    });
    expect(second.lines.find((l) => l.code === 'BIENVENUE12')).toBeUndefined();
    expect(second.snapshot.promotionApplied).toBeNull();
  });
});

describe('TEST 33 — Unused products credit is not consumed', () => {
  it('client-supplied quote leaves the credit available later', () => {
    const eligibility: CustomerEligibility = {
      customerId: 'u1', familyRedemptions: {}, hasCompletedBooking: false,
    };
    createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility,
    });
    expect(eligibility.familyRedemptions['NEW_CUSTOMER']).toBeUndefined();
    const later = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility,
    });
    expect(later.snapshot.promotionApplied?.code).toBe('BIENVENUE12');
  });
});

describe('TEST 34 — Quote generation never writes a redemption', () => {
  it('does not mutate eligibility even when the credit applies', () => {
    const eligibility = { customerId: 'nr1', familyRedemptions: {}, hasCompletedBooking: false };
    const before = JSON.stringify(eligibility);
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility,
    });
    expect(q.snapshot.promotionApplied?.code).toBe('BIENVENUE12');
    expect(JSON.stringify(eligibility)).toBe(before);
    for (let i = 0; i < 10; i++) {
      createQuote({
        serviceOptionId: BASIC_1x3,
        frequency: CleaningFrequency.ONE_TIME,
        productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
        eligibility,
      });
    }
    expect(JSON.stringify(eligibility)).toBe(before);
  });
});

describe('TEST 35 — Monthly recurrence is a calendar rule, not 30 days', () => {
  it('clamps Jan 31 to Feb and returns to 31 in March', () => {
    const rule = FREQUENCY_RULES[CleaningFrequency.MONTHLY];
    expect(rule.intervalDays).toBeNull();
    expect(rule.recurrenceKind).toBe('CALENDAR_MONTH');

    const start = new Date(Date.UTC(2027, 0, 31, 15, 0));
    const def = buildRecurrenceDefinition(rule, start);
    expect(def.preferredDayOfMonth).toBe(31);

    const dates = generateOccurrences(def, start, 5).map((d) => d.toISOString().slice(0, 10));
    expect(dates).toEqual(['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);

    // Leap year clamps to the 29th.
    const leap = new Date(Date.UTC(2028, 0, 31, 15, 0));
    const leapDates = generateOccurrences(
      buildRecurrenceDefinition(rule, leap), leap, 2,
    ).map((d) => d.toISOString().slice(0, 10));
    expect(leapDates[1]).toBe('2028-02-29');

    // Weekly is every 7 days and yields five visits in a 31-day month.
    const weekly = FREQUENCY_RULES[CleaningFrequency.WEEKLY];
    expect(weekly.intervalDays).toBe(7);
    const wStart = new Date(Date.UTC(2026, 6, 1, 14, 0));
    const wDates = generateOccurrences(buildRecurrenceDefinition(weekly, wStart), wStart, 5);
    expect(wDates.map((d) => d.toISOString().slice(0, 10))).toEqual([
      '2026-07-01', '2026-07-08', '2026-07-15', '2026-07-22', '2026-07-29',
    ]);
  });
});

describe('TEST 36 — Carpet cleaning cannot be weekly', () => {
  it('rejects a recurring frequency', () => {
    expect(() =>
      createQuote({ serviceOptionId: 'svc_carpet', frequency: CleaningFrequency.WEEKLY }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 37 — Move-In/Out cannot be biweekly', () => {
  it('rejects a recurring frequency', () => {
    expect(() =>
      createQuote({
        serviceOptionId: 'svc_move',
        frequency: CleaningFrequency.BIWEEKLY,
        productSupplyOption: ProductSupplyType.R2NETTE_DEEP,
      }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 38 — Carpet cleaning rejects product charges', () => {
  it('refuses a basic product kit on a NOT_APPLICABLE service', () => {
    expect(() =>
      createQuote({
        serviceOptionId: 'svc_carpet',
        frequency: CleaningFrequency.ONE_TIME,
        productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      }),
    ).toThrow(ValidationError);

    // But prices fine with no product selection at all.
    const ok = createQuote({ serviceOptionId: 'svc_carpet', frequency: CleaningFrequency.ONE_TIME });
    expect(ok.lines.find((l) => l.type === QuoteLineType.PRODUCTS)).toBeUndefined();
    expect(ok.jobSheetProducts).toBe('NOT APPLICABLE');
  });
});

describe('TEST 39 — Missing required product selection rejected', () => {
  it('will not price a Basic cleaning without a products answer', () => {
    expect(() =>
      createQuote({ serviceOptionId: BASIC_1x3, frequency: CleaningFrequency.ONE_TIME }),
    ).toThrow(ValidationError);
  });
});

describe('TEST 40 — Default payment policy is PAY_LATER', () => {
  it('matches current Setmore behaviour of collecting $0 online', () => {
    expect(BUSINESS_CONFIG.defaultPaymentPolicy).toBe(PaymentPolicyType.PAY_LATER);
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
    });
    expect(q.paymentPolicy).toBe(PaymentPolicyType.PAY_LATER);
    expect(q.amountDueNowCents).toBe(0);
  });
});

describe('TEST 41 — Transportation is taxable', () => {
  it('includes the $25 fee in the taxable subtotal', () => {
    expect(TRANSPORTATION_RULE.taxable).toBe(true);
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c7', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
    });
    const gst = q.taxLines.find((t) => t.code === 'GST')!;
    expect(gst.taxableBaseCents).toBe(13000);
    expect(q.taxableSubtotalCents).toBe(13000);
  });
});

describe('TEST 42 — Server ignores a client-supplied total', () => {
  it('[INV-TAX-05] returns its own authoritative amount', () => {
    const hostile = {
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { customerId: 'c8', familyRedemptions: { NEW_CUSTOMER: 1 }, hasCompletedBooking: true },
      total: 1.0,
      grandTotalCents: 100,
      amountDueNowCents: 100,
    } as never;
    const q = createQuote(hostile);
    expect(q.grandTotalCents).toBe(14947);
    expect(q.grandTotalCents).not.toBe(100);
  });
});

describe('TEST 43 — Monthly first visit vs subsequent visit', () => {
  it('service $94.50 both; first visit also gets the $12 products credit', () => {
    const eligibility = { ...GUEST };
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.MONTHLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      eligibility,
    });
    expect(q.firstVisit.appliedDiscount!.source).toBe('MONTHLY_FREQUENCY');
    expect(q.firstVisit.appliedDiscount!.amountCents).toBe(1050);
    expect(q.firstVisit.discountedServiceCents).toBe(9450);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(q.subsequentVisitPricingPreview).not.toBeNull();
    expect(q.subsequentVisitPricingPreview!.discountedServiceCents).toBe(9450);
    expect(q.warningCodes).toContain(WarningCode.NEW_CUSTOMER_ELIGIBILITY_UNVERIFIED);
    expect(q.firstVisit.eligibilityStatus).toBe('PROVISIONAL');
    expect(eligibility.familyRedemptions).toEqual({});
  });
});

describe('TEST 44 — Recurring quote shape is unconditional', () => {
  it('emits both sections for weekly; 25% only, no service promo', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.WEEKLY,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      eligibility: { ...GUEST },
    });
    expect(q.firstVisit).toBeDefined();
    expect(q.subsequentVisitPricingPreview).not.toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(7875);
    expect(q.subsequentVisitPricingPreview!.discountedServiceCents).toBe(7875);
    expect(q.firstVisit.appliedDiscount!.source).toBe('WEEKLY_FREQUENCY');
    const once = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
    });
    expect(once.subsequentVisitPricingPreview).toBeNull();
  });
});

describe('Guard — tax rules are non-compounding by configuration', () => {
  it('refuses to calculate if a compounded rule is ever introduced', () => {
    const bad = TAX_RULES.map((r) =>
      r.code === 'QST' ? { ...r, compounding: TaxCompounding.COMPOUNDED } : r,
    );
    expect(() => calculateTax([], bad)).toThrow(/compounded/i);
  });
});

describe('Guard — discount resolution is pure', () => {
  it('never mutates the eligibility object it is given', () => {
    const eligibility = { customerId: 'p1', familyRedemptions: {}, hasCompletedBooking: false };
    resolveDiscount({
      service: getService(BASIC_1x3),
      baseServiceCents: 11000,
      frequency: CleaningFrequency.ONE_TIME,
      frequencyRule: FREQUENCY_RULES[CleaningFrequency.ONE_TIME],
      promotions: PROMOTIONS,
      eligibility,
      isFirstVisit: true,
    });
    expect(eligibility.familyRedemptions).toEqual({});
  });
});

describe('Email signup products credit (BIENVENUE12, Matt 2026-12-19 06:23)', () => {
  const base = {
    serviceOptionId: BASIC_1x3,
    frequency: CleaningFrequency.ONE_TIME,
    productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
    transport: { distanceKm: 0 },
  };
  it('retired BIENVENUE15 code does nothing to the service price', () => {
    const q = createQuote({ ...base, promotionCode: 'BIENVENUE15' });
    expect(q.firstVisit.appliedDiscount).toBeNull();
    expect(q.firstVisit.discountedServiceCents).toBe(10500);
  });
  it('$12 credit toward products, $13.80 value with tax, service untouched', () => {
    const q = createQuote({ ...base, promotionCode: 'BIENVENUE12' });
    expect(q.firstVisit.discountedServiceCents).toBe(10500);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(q.snapshot.promotionApplied?.amountCents).toBe(1200);
  });
  it('weekly frequency discount and products credit are separate lines', () => {
    const q = createQuote({ ...base, frequency: CleaningFrequency.WEEKLY, promotionCode: 'BIENVENUE12' });
    expect(q.firstVisit.appliedDiscount?.amountCents).toBe(2625);
    expect(q.firstVisit.discountedServiceCents).toBe(7875);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
  });
});

describe('Second employee checkbox (Matt 2026-12-18 18:02/18:03)', () => {
  const basic = (serviceOptionId: string, extraCleaner?: boolean) =>
    createQuote({
      serviceOptionId,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 0 },
      extraCleaner,
    });
  it('base consumes 1 employee, no extra line when unchecked', () => {
    const q = basic('svc_basic_2x4');
    expect(q.requiredStaffCount).toBe(1);
    expect(q.lines.find((l) => l.code === 'extra-cleaner')).toBeUndefined();
    expect(q.snapshot.extraCleaner).toBeNull();
  });
  it('Basic second employee: +$35/h (3 h +$105, 4 h +$140), crew 2 max', () => {
    const q3 = basic(BASIC_1x3, true);
    expect(q3.requiredStaffCount).toBe(2);
    expect(q3.lines.find((l) => l.code === 'extra-cleaner')?.subtotalCents).toBe(10500);
    const q4 = basic('svc_basic_2x4', true);
    expect(q4.lines.find((l) => l.code === 'extra-cleaner')?.subtotalCents).toBe(14000);
    expect(q4.snapshot.extraCleaner).toEqual({ hours: 4, rateCentsPerHour: 3500, amountCents: 14000 });
  });
  it('Deep second employee: +$45/h (3 h +$135, 4 h +$180)', () => {
    expect(basic(DEEP_1x3, true).lines.find((l) => l.code === 'extra-cleaner')?.subtotalCents).toBe(13500);
    expect(basic('svc_deep_2x4', true).lines.find((l) => l.code === 'extra-cleaner')?.subtotalCents).toBe(18000);
  });
  it('base prices unchanged; products credit never touches service or extra employee', () => {
    const q = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
      transport: { distanceKm: 0 },
      extraCleaner: true,
      promotionCode: 'BIENVENUE12',
    });
    expect(q.firstVisit.baseServiceCents).toBe(10500);
    expect(q.firstVisit.appliedDiscount).toBeNull();
    expect(q.lines.find((l) => l.code === 'extra-cleaner')?.subtotalCents).toBe(10500);
    expect(q.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
  });
  it('rejected outside Basic/Deep', () => {
    expect(() =>
      createQuote({
        serviceOptionId: 'svc_carpet',
        frequency: CleaningFrequency.ONE_TIME,
        transport: { distanceKm: 0 },
        extraCleaner: true,
      }),
    ).toThrow();
  });
});

describe('Weekday promotions Mon/Wed/Sun non-cumulable (Matt 2026-12-27)', () => {
  // 15:00Z = 10:00 America/Toronto (EST). Sun 2027-01-03, Mon 01-04,
  // Tue 01-05, Wed 01-06.
  const at = (day: string) => `2027-01-${day}T15:00:00.000Z`;
  const basic3 = (startAt: string, extra: Record<string, unknown> = {}) =>
    createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
      transport: { distanceKm: 0 },
      startAt,
      ...extra,
    } as never);

  it('Basic 3h taxes included: Sunday 143.43, Monday 125.32, Wednesday 131.36', () => {
    // Sunday: 105 -5% = 99.75 + 25.00 = 124.75; GST 6.24 + QST 12.44.
    expect(basic3(at('03')).grandTotalCents).toBe(14343);
    expect(basic3(at('03')).snapshot.promotionApplied?.code).toBe('DIMANCHE5');
    // Monday: 105 -20% = 84.00 + 25.00 = 109.00; GST 5.45 + QST 10.87
    // = 125.32 taxes included.
    expect(basic3(at('04')).grandTotalCents).toBe(12532);
    expect(basic3(at('04')).snapshot.promotionApplied?.code).toBe('LUNDI20');
    // Wednesday: 105 -15% = 89.25 + 25.00 = 114.25; GST 5.71 + QST 11.40.
    expect(basic3(at('06')).grandTotalCents).toBe(13136);
    expect(basic3(at('06')).snapshot.promotionApplied?.code).toBe('MERCREDI15');
  });

  it('no weekday promotion on other days, nor without a visit day', () => {
    expect(basic3(at('05')).grandTotalCents).toBe(14947);
    expect(basic3(at('05')).snapshot.promotionApplied).toBeNull();
    const noDay = createQuote({
      serviceOptionId: BASIC_1x3,
      frequency: CleaningFrequency.ONE_TIME,
      productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
    });
    expect(noDay.grandTotalCents).toBe(14947);
    expect(noDay.snapshot.serviceWeekday).toBeNull();
  });

  it('weekday is the America/Toronto day, not the UTC day', () => {
    // Monday 02:00Z is still Sunday evening in Toronto: Sunday -5% applies.
    const q = basic3('2027-01-04T02:00:00.000Z');
    expect(q.snapshot.serviceWeekday).toBe(0);
    expect(q.snapshot.promotionApplied?.code).toBe('DIMANCHE5');
    expect(q.grandTotalCents).toBe(14343);
  });

  it('never stacks with frequency: best single discount wins', () => {
    // Weekly -25% beats Monday -20%: frequency only.
    const weeklyMon = basic3(at('04'), { frequency: CleaningFrequency.WEEKLY });
    expect(weeklyMon.firstVisit.appliedDiscount?.source).toBe('WEEKLY_FREQUENCY');
    expect(weeklyMon.lines.find((l) => l.code === 'LUNDI20')).toBeUndefined();
    expect(weeklyMon.grandTotalCents).toBe(11929);
    // Monthly -10% loses to Monday -20%: weekday only, no frequency line.
    const monthlyMon = basic3(at('04'), { frequency: CleaningFrequency.MONTHLY });
    expect(monthlyMon.firstVisit.appliedDiscount?.source).toBe('LUNDI20');
    expect(monthlyMon.lines.find((l) => l.code === 'MONTHLY_FREQUENCY')).toBeUndefined();
    expect(monthlyMon.grandTotalCents).toBe(12532);
    // Biweekly -15% ties Wednesday -15%: existing frequency outcome kept.
    const biweeklyWed = basic3(at('06'), { frequency: CleaningFrequency.BIWEEKLY });
    expect(biweeklyWed.firstVisit.appliedDiscount?.source).toBe('BIWEEKLY_FREQUENCY');
    expect(biweeklyWed.lines.find((l) => l.code === 'MERCREDI15')).toBeUndefined();
    expect(biweeklyWed.grandTotalCents).toBe(13136);
  });

  it('never stacks with BIENVENUE12: best single outcome wins', () => {
    // Sunday -5% ($5.25) loses to the $12 products credit: credit kept,
    // customer never pays more because a weekday promotion exists.
    const sun = basic3(at('03'), { productSupplyOption: ProductSupplyType.R2NETTE_BASIC });
    expect(sun.lines.find((l) => l.code === 'BIENVENUE12')!.subtotalCents).toBe(-1200);
    expect(sun.lines.find((l) => l.code === 'DIMANCHE5')).toBeUndefined();
    expect(sun.grandTotalCents).toBe(14947);
    // Monday -20% ($21) beats the $12 credit: weekday only, products charged.
    const mon = basic3(at('04'), { productSupplyOption: ProductSupplyType.R2NETTE_BASIC });
    expect(mon.lines.find((l) => l.code === 'LUNDI20')!.subtotalCents).toBe(-2100);
    expect(mon.lines.find((l) => l.code === 'BIENVENUE12')).toBeUndefined();
    expect(mon.snapshot.promotionApplied?.code).toBe('LUNDI20');
    expect(mon.grandTotalCents).toBe(13912);
    // Monthly -10% + $12 credit ($22.50) beats Monday -20% ($21): both kept.
    const monthlyMon = basic3(at('04'), {
      frequency: CleaningFrequency.MONTHLY,
      productSupplyOption: ProductSupplyType.R2NETTE_BASIC,
    });
    expect(monthlyMon.lines.find((l) => l.code === 'MONTHLY_FREQUENCY')).toBeDefined();
    expect(monthlyMon.lines.find((l) => l.code === 'BIENVENUE12')).toBeDefined();
    expect(monthlyMon.lines.find((l) => l.code === 'LUNDI20')).toBeUndefined();
    expect(monthlyMon.grandTotalCents).toBe(13740);
  });

  it('2h services are closed to public booking (Matt 2026-12-27)', () => {
    for (const id of ['svc_basic_2x2', 'svc_deep_2x2']) {
      expect(getService(id).publiclyBookable).toBe(false);
      expect(() =>
        createQuote({
          serviceOptionId: id,
          frequency: CleaningFrequency.ONE_TIME,
          productSupplyOption: ProductSupplyType.CLIENT_SUPPLIED,
        }),
      ).toThrow(ValidationError);
    }
    expect(SERVICES.filter((s) => s.active && s.publiclyBookable).map((s) => s.id))
      .not.toContain('svc_basic_2x2');
  });
});
