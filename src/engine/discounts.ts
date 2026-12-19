import { applyRate, type Cents } from '../domain/money.js';
import {
  PromotionType,
  type CleaningFrequency,
  type DiscountCandidate,
  type FrequencyRule,
  type Promotion,
  type ServiceOption,
} from '../domain/types.js';

/**
 * Discount resolution.
 *
 * Policy (Matt 2026-12-19): the recurring-frequency discount ALWAYS applies
 * visibly — Monthly is 10% cheaper than One time. There is NO $15 / 15%
 * signup discount on the cleaning. The only first-service offer is a $12
 * credit toward cleaning products ($13.80 with GST/QST), resolved
 * separately by resolveProductsCredit() against the products line.
 *
 * Service discounts apply to the base cleaning line only — never to
 * transportation, mileage, add-ons or tax.
 */

export interface CustomerEligibility {
  customerId: string | null;
  /** Redemptions already consumed, keyed by promotion family. */
  familyRedemptions: Record<string, number>;
  hasCompletedBooking: boolean;
}

export const GUEST: CustomerEligibility = {
  customerId: null,
  familyRedemptions: {},
  hasCompletedBooking: false,
};

export interface DiscountResolution {
  candidates: DiscountCandidate[];
  winner: DiscountCandidate | null;
  discountCents: Cents;
  /** True when the winner is a promotion whose eligibility could not be verified. */
  provisional: boolean;
  appliedPromotion: Promotion | null;
  appliedCandidates: DiscountCandidate[];
  promotionDiscountCents: Cents;
}

function promotionEligible(
  promo: Promotion,
  service: ServiceOption,
  eligibility: CustomerEligibility,
  couponCode?: string | null,
): { eligible: boolean; reason: string } {
  if (!promo.active) return { eligible: false, reason: 'promotion is inactive' };
  if (promo.requiresCode && couponCode?.trim().toUpperCase() !== promo.code) {
    return { eligible: false, reason: 'promotion code not presented' };
  }
  if (promo.ownerReviewRequired) return { eligible: false, reason: 'awaiting owner review' };

  if (promo.eligibleCategoryIds && !promo.eligibleCategoryIds.includes(service.categoryId)) {
    return { eligible: false, reason: 'service category not eligible' };
  }
  if (promo.eligibleServiceIds && !promo.eligibleServiceIds.includes(service.id)) {
    return { eligible: false, reason: 'service not eligible' };
  }

  if (promo.family && promo.lifetimeMaxUsagePerCustomer !== null) {
    const used = eligibility.familyRedemptions[promo.family] ?? 0;
    if (used >= promo.lifetimeMaxUsagePerCustomer) {
      return {
        eligible: false,
        reason: `${promo.family} lifetime limit already redeemed (${used}/${promo.lifetimeMaxUsagePerCustomer})`,
      };
    }
  }

  if (promo.firstBookingOnly && eligibility.hasCompletedBooking) {
    return { eligible: false, reason: 'customer already has a completed booking' };
  }

  return {
    eligible: true,
    reason: eligibility.customerId === null ? 'provisionally eligible (identity unverified)' : 'eligible',
  };
}

function promotionValue(promo: Promotion, baseCents: Cents): Cents {
  if (promo.type === PromotionType.FIXED) {
    // Never discount below zero.
    return Math.min(promo.amountCents ?? 0, baseCents);
  }
  return applyRate(baseCents, promo.rate ?? 0);
}

/**
 * @param isFirstVisit false when pricing the subsequent-visit preview of a
 *        recurring plan, where a first-booking promotion is no longer expected.
 */
export function resolveDiscount(params: {
  service: ServiceOption;
  baseServiceCents: Cents;
  frequency: CleaningFrequency;
  frequencyRule: FrequencyRule;
  promotions: Promotion[];
  eligibility: CustomerEligibility;
  isFirstVisit: boolean;
  couponCode?: string | null;
}): DiscountResolution {
  const { service, baseServiceCents, frequencyRule, promotions, eligibility, isFirstVisit } = params;
  const candidates: DiscountCandidate[] = [];

  // 1. Frequency discount.
  if (frequencyRule.discountRate > 0) {
    candidates.push({
      source: `${frequencyRule.frequency}_FREQUENCY`,
      label: frequencyRule.label.en,
      type: PromotionType.PERCENT,
      rate: frequencyRule.discountRate,
      amountCents: applyRate(baseServiceCents, frequencyRule.discountRate),
      eligible: true,
      applied: false,
      reason: 'recurring frequency discount',
    });
  }

  // 2. Promotions.
  for (const promo of promotions) {
    if (promo.firstBookingOnly && !isFirstVisit) {
      candidates.push({
        source: promo.code,
        label: promo.name.en,
        type: promo.type,
        rate: promo.rate,
        amountCents: promotionValue(promo, baseServiceCents),
        eligible: false,
        applied: false,
        reason: 'first-booking promotion does not apply to subsequent visits',
      });
      continue;
    }
    const { eligible, reason } = promotionEligible(promo, service, eligibility, params.couponCode);
    candidates.push({
      source: promo.code,
      label: promo.name.en,
      type: promo.type,
      rate: promo.rate,
      amountCents: promo.appliesToProducts ? 0 : promotionValue(promo, baseServiceCents),
      eligible: promo.appliesToProducts ? false : eligible,
      applied: false,
      reason: promo.appliesToProducts
        ? 'cleaning-products credit — applies to the products line, never the service'
        : reason,
    });
  }

  // 3. Frequency discount always applies; best promotion stacks on top.
  const frequencyCandidate = candidates.find((c) => c.source.endsWith('_FREQUENCY') && c.eligible && c.amountCents > 0) ?? null;
  let promotionWinner: DiscountCandidate | null = null;
  for (const candidate of candidates) {
    if (candidate.source.endsWith('_FREQUENCY') || !candidate.eligible || candidate.amountCents <= 0) continue;
    if (!promotionWinner || candidate.amountCents > promotionWinner.amountCents) promotionWinner = candidate;
  }
  const applied = [frequencyCandidate, promotionWinner].filter((c): c is DiscountCandidate => c !== null);
  for (const candidate of applied) candidate.applied = true;
  const discountCents = Math.min(baseServiceCents, applied.reduce((sum, c) => sum + c.amountCents, 0));
  const winner: DiscountCandidate | null = applied.length === 0 ? null : applied.length === 1 ? applied[0]! : {
    source: applied.map((c) => c.source).join('+'),
    label: applied.map((c) => c.label).join(' + '),
    type: PromotionType.PERCENT,
    rate: frequencyCandidate?.rate ?? null,
    amountCents: discountCents,
    eligible: true,
    applied: true,
    reason: 'frequency discount plus best service promotion',
  };
  const appliedPromotion =
    promotionWinner === null ? null : (promotions.find((p) => p.code === promotionWinner!.source) ?? null);

  return {
    candidates,
    winner,
    discountCents,
    provisional: appliedPromotion !== null && eligibility.customerId === null,
    appliedPromotion,
    appliedCandidates: applied,
    promotionDiscountCents: promotionWinner?.amountCents ?? 0,
  };
}


export interface ProductsCreditResolution {
  promotion: Promotion | null;
  /** Credit against the products line, pre-tax cents. */
  amountCents: Cents;
  provisional: boolean;
}

/**
 * First-service cleaning-products credit (Matt 2026-12-19 06:23): $12 toward
 * the products line when R2NETTE supplies the products on the first service.
 * $12 + GST/QST is a $13.80 value in the total. No credit (and no
 * redemption) when the client supplies their own products.
 */
export function resolveProductsCredit(params: {
  service: ServiceOption;
  promotions: Promotion[];
  eligibility: CustomerEligibility;
  productChargeCents: Cents;
  couponCode?: string | null;
}): ProductsCreditResolution {
  const none: ProductsCreditResolution = { promotion: null, amountCents: 0, provisional: false };
  if (params.productChargeCents <= 0) return none;
  for (const promo of params.promotions) {
    if (!promo.appliesToProducts) continue;
    const { eligible } = promotionEligible(promo, params.service, params.eligibility, params.couponCode);
    if (!eligible) continue;
    return {
      promotion: promo,
      amountCents: Math.min(promo.amountCents ?? 0, params.productChargeCents),
      provisional: params.eligibility.customerId === null,
    };
  }
  return none;
}

/**
 * Redemption is a SEPARATE operation from pricing.
 *
 * Quote generation never calls this. It is called once, inside the booking
 * confirmation transaction, after payment succeeds. Otherwise an abandoned
 * quote would burn a customer's single lifetime new-customer offer.
 */
export function recordRedemption(
  eligibility: CustomerEligibility,
  promo: Promotion,
): CustomerEligibility {
  if (!promo.family) return eligibility;
  return {
    ...eligibility,
    familyRedemptions: {
      ...eligibility.familyRedemptions,
      [promo.family]: (eligibility.familyRedemptions[promo.family] ?? 0) + 1,
    },
  };
}
