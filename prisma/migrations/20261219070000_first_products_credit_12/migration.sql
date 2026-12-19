-- Matt 2026-12-19 06:23 EST: remove the $15 / 15% signup discount.
-- Only offer: first service R2NETTE supplies the cleaning products,
-- $12 credit toward products = $13.80 value with GST/QST.
UPDATE "Promotion" SET "active" = false
WHERE "id" IN ('promo_new_basic', 'promo_new_deep', 'promo_email_signup_15');
INSERT INTO "Promotion" ("id", "code", "label", "type", "amountCents", "percentMicro", "family", "lifetimeMaxPerCustomer", "categoryId", "active", "ownerReviewRequired")
VALUES ('promo_first_products_12', 'BIENVENUE12', 'First service — cleaning products supplied ($12 credit, $13.80 value taxes included)', 'FIXED', 1200, NULL, 'NEW_CUSTOMER', 1, NULL, true, false)
ON CONFLICT ("id") DO UPDATE SET "code" = EXCLUDED."code", "label" = EXCLUDED."label", "type" = 'FIXED', "amountCents" = 1200, "percentMicro" = NULL, "family" = 'NEW_CUSTOMER', "lifetimeMaxPerCustomer" = 1, "categoryId" = NULL, "active" = true, "ownerReviewRequired" = false;
ALTER TABLE "EmailLead" ALTER COLUMN "promoCode" SET DEFAULT 'BIENVENUE12';
UPDATE "EmailLead" SET "promoCode" = 'BIENVENUE12' WHERE "promoCode" = 'BIENVENUE15';
ALTER TABLE "EmailLead" ALTER COLUMN "source" SET DEFAULT 'POPUP_PRODUCTS_12';
