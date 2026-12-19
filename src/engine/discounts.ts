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
 * visibly — Monthly is 10% cheaper than One time — and the best eligible
 * promotion stacks on top of it. Promotions never stack with each other.
 * Losing promotion candidates are recorded on the quote so the decision is
 * auditable, and a limited promotion is NEVER marked used unless it won.
 *
 * Discounts apply to the base cleaning service line only — never to products,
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
      amountCents: promotionValue(promo, baseServiceCents),
      eligible,
      applied: false,
      reason,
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
    reason: 'frequency discount plus best promotion (Matt 2026-12-19)',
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
