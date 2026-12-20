-- Matt 2026-12-18 21:46 EST: offer is $15 off the first service.
-- No $20 offer was ever approved; BIENVENUE15 is fixed $15, not 15%.
UPDATE "Promotion" SET "label" = 'New customer — $15 off Deep', "amountCents" = 1500
WHERE "id" = 'promo_new_deep';
UPDATE "Promotion" SET "label" = 'Email signup — $15 off first service',
  "type" = 'FIXED', "amountCents" = 1500, "percentMicro" = NULL
WHERE "id" = 'promo_email_signup_15';
