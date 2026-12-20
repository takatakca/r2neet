# R2NETTE -> TAKATAK integration

Status (2026-12-05): R2NETTE `main` is `e377fd2e426f23ba28157dbd7dfc3508ba27da6b`; exact-SHA CI run [47575639239](https://github.com/takatakca/r2neet/actions/runs/47575639239) and Deploy run [47575815076](https://github.com/takatakca/r2neet/actions/runs/47575815076) succeeded, including the VPS roll step. The last documented live customer-auth acceptance is 2026-11-13: email-code/password registration and sign-in, TAKATAK consent and `/account` passed; live Google sign-in is still unverified and phone sign-in is intentionally disabled. TAKATAK receiver PR [#175](https://github.com/takatakca/takatak-v1/pull/175) merged 2026-10-16 at `1bbda2d`. The receiver route and HMAC verifier are present in the live V1 release `9f5ead944c27470d872ff144fb4e08102922aaa3`, independently verified by [live-readiness/browser run #47577798519](https://github.com/takatakca/takatak-v1/actions/runs/47577798519) before and after 32 public views. Current V1 main is newer (`07da0f1`) but its GitHub production workflow skipped; that does not invalidate the verified live Coolify release. The runtime `R2NETTE_SYNC_ENABLED`, client ID, webhook secret and positive/negative HMAC acceptance are not verified. The deployed route returns 503 when disabled/unconfigured and 401 for invalid signatures. Keep R2NETTE delivery disabled until runtime configuration and signed-event acceptance pass. R2NETTE identity-proof fix is [PR #71](https://github.com/takatakca/r2neet/pull/71), CI run [47581086842](https://github.com/takatakca/r2neet/actions/runs/47581086842) green (961 tests, 34 invariants); it is not yet merged. Keep R2NETTE delivery disabled until receiver and legacy-event checks pass.

## Customer identity (phone OTP) — same project for every TAKATAK company

**Dormant since 2026-11-12 (decision 21):** phone sign-in is off on r2nette.ca; customers sign in by email code, Google or password through the same TAKATAK hub (sections below). Everything in this section applies only if `R2NETTE_PHONE_LOGIN=true` is set again.

Customer login and sign-up on R2NETTE, RentAuto and takatak.ca all run against the **one shared TAKATAK Supabase Auth project**: the browser or server calls GoTrue `signInWithOtp` / `verifyOtp` with that project's public anon/publishable key, Supabase sends the code through the Twilio provider configured in its dashboard, and each company keeps its own customer record keyed by the verified E.164 phone. R2NETTE does this server-side in `src/identity/identity.ts` with `TAKATAK_SUPABASE_URL` and `TAKATAK_SUPABASE_ANON_KEY`; there is no Twilio credential in R2NETTE for OTP (the `TWILIO_*` variables are for the callback dialler and notifications only).

When a customer says the code never arrives, open `/admin#integrations`: the first card asks the TAKATAK project live whether phone sign-in is enabled, which SMS provider it reports and whether phone auto-confirm is on. `PHONE DISABLED` means Authentication → Providers → Phone (and Twilio) must be enabled on the TAKATAK project itself; `UNREACHABLE` means the URL or key is wrong. A refused send is also logged as `takatak_otp_send_failed` with the GoTrue `error_code`, never the phone number. `READY` is still not proof of delivery: only a real handset test is.

## Boundary

R2NETTE remains the operational source of truth for its own bookings, pricing, availability, payments and customer-service data. TAKATAK receives only the narrow master-identity/customer-relationship projection supported by its verified R2NETTE contract.

The bridge never sends passwords, OTPs, sessions, raw card data, Stripe client secrets, door/alarm codes, entry instructions or private booking notes.

## Events

R2NETTE queues the following signed events:

- `CUSTOMER_REGISTERED`
- `PROFILE_UPDATED`
- `ADDRESS_UPDATED`
- `PAYMENT_SUMMARY_UPDATED`

Profile events carry the approved identity/profile fields, verified-email proof only when `Customer.emailVerifiedAt` exists, verified-phone proof only when the primary phone has `verifiedAt`, consent records and saved service addresses. Payment events carry booking number, mapped payment status, integer minor units (CAD cents), refunded minor units and an optional Stripe customer reference.

## Delivery design

Business writes and outbox writes are committed in the same PostgreSQL transaction. HTTP delivery is performed later by the existing scheduler.

This means:

- a temporary TAKATAK outage never blocks registration, address updates or payment processing;
- retries reuse the persisted event id and payload;
- profile events have higher priority than payment summaries;
- multiple scheduler instances use a short database lease to avoid duplicate concurrent sends;
- remote 408/425/429/5xx responses are retried with bounded backoff;
- a payment 409 is retried because the master may still be waiting for the profile;
- non-retryable contract/identity conflicts are moved to `DEAD` for operator review.

TAKATAK itself also persists processed event ids, so delivery is idempotent on both sides.

## Signature

The sender uses the master contract:

`HMAC-SHA256(secret, timestamp + "." + eventId + "." + rawBody)`

Headers:

- `x-integration-id`
- `x-event-id`
- `x-timestamp`
- `x-signature: sha256=<hex>`

The raw JSON bytes signed are exactly the bytes sent.

## R2NETTE environment

Server-only variables:

```text
TAKATAK_R2NETTE_SYNC_ENABLED=false
TAKATAK_R2NETTE_SYNC_URL=
TAKATAK_R2NETTE_SYNC_CLIENT_ID=
TAKATAK_R2NETTE_SYNC_WEBHOOK_SECRET=
```

Production activation sequence:

1. Confirm the live V1 release header is `9f5ead944c27470d872ff144fb4e08102922aaa3` or a later SHA containing the merged PR #175 route. The exact `9f5ead` release was verified in production by run #47577798519; a newer main SHA is not required merely to expose this receiver.
2. Verify runtime behavior: missing/disabled configuration must return 503; missing, invalid, wrong-client, stale-timestamp and mismatched event-ID signatures must return 401; a controlled valid signed event must return 200. Then verify tenant isolation and duplicate-event idempotency with a non-sensitive test identity.
3. Configure TAKATAK receiver variables `R2NETTE_SYNC_ENABLED=true`, `R2NETTE_SYNC_CLIENT_ID` and `R2NETTE_SYNC_WEBHOOK_SECRET`.
4. Put the matching client id and secret in the R2NETTE GitHub production environment. Never paste secret values in issues, docs or chat.
5. Set the R2NETTE URL to the deployed receiver, currently designed as `https://takatak.ca/api/integrations/r2nette/events`.
6. Keep `TAKATAK_R2NETTE_SYNC_ENABLED=false` until both ends are configured and the receiver checks pass.
7. After the outbox migration is deployed, run `npm run sync:takatak-backfill` once while delivery is still disabled. The backfill queues current snapshots and refreshes only unattempted, unclaimed `PENDING` profile events in place while preserving their event IDs; `RETRY` and `DELIVERED` payloads are never rewritten. Then run the read-only legacy identity preflight below; it must return zero rows before activation. The whole gate (receiver URL, client id, secret strength, backfill coverage, legacy identity, dead events) is one read-only command, `npm run sync:takatak-preflight` (exit 0 = every blocking check passes), and the same result shows on `/admin#cutover` as « TAKATAK data sync: safe to enable ». Neither enables anything and neither prints a secret.
8. Enable the bridge through the protected production environment, run the R2NETTE server-setup/deploy workflow through the normal release gate, and verify the `takatak-sync` worker succeeds.
9. Verify a test registration/profile update reaches TAKATAK, then a test payment summary. Do not use destructive production payment tests.

### Read-only legacy identity preflight

The V1 receiver resolves an existing `SourceProfile` before attempting a new verified-email match. Therefore a previously attempted event without proof for the customer's current email cannot be assumed to merge correctly just because a later event carries that proof. Run this query on the R2NETTE production database after the backfill and before enabling delivery:

```sql
SELECT
  e.status,
  COUNT(*) AS affected_events,
  COUNT(DISTINCT e."externalUserId") AS affected_customers
FROM "TakatakSyncEvent" AS e
JOIN "Customer" AS c ON c.id = e."externalUserId"
WHERE e."eventType" IN (
  'CUSTOMER_REGISTERED',
  'PROFILE_UPDATED',
  'ADDRESS_UPDATED',
  'ACCOUNT_STATUS_UPDATED'
)
  AND c.email IS NOT NULL
  AND c."emailVerifiedAt" IS NOT NULL
  AND (
    e.status IN ('RETRY', 'DELIVERED', 'DEAD')
    OR (
      e.status = 'PENDING'
      AND (
        e.attempts > 0
        OR e."claimedBy" IS NOT NULL
        OR e."claimedUntil" IS NOT NULL
      )
    )
  )
  AND NOT (
    COALESCE(e.payload->'verifiedFields', '[]'::jsonb) ? 'email'
    AND LOWER(BTRIM(COALESCE(e.payload->'collectedFields'->>'email', ''))) =
        LOWER(BTRIM(c.email))
  )
GROUP BY e.status
ORDER BY e.status;
```

If this query returns any row, **do not enable sync**. Reconcile the affected source-profile/master-identity links through the V1 release process first. A zero-row result means no attempted profile event for a currently verified email was found without matching email proof.

## Failure handling

The queue is visible in PostgreSQL table `TakatakSyncEvent`.

Important states:

- `PENDING`: never attempted yet
- `RETRY`: temporary failure, scheduled again
- `DELIVERED`: accepted by TAKATAK
- `DEAD`: final/manual-review failure

The scheduler worker is called `takatak-sync`. Worker health becomes production-critical only when `TAKATAK_R2NETTE_SYNC_ENABLED=true`.

## TAKATAK-side dependency

The master contract already exists in `takatakca/takatak-v1/src/lib/integrations/r2nette`. R2NETTE must not bypass it or write master database tables directly.

The public Next.js route is handled separately in TAKATAK PR #175. R2NETTE production sync must remain disabled until that PR has passed CI, been approved/merged by the TAKATAK release coordinator, deployed under the existing TAKATAK production gate, and verified.

## "Continuer avec TAKATAK" sign-in (Claude, Anthropic — 2026-11-10)

TAKATAK is the master account for every Groupe TAKATAK site. R2NETTE signs customers in through TAKATAK and keeps its own copy of the customer.

1. `/login` and `/signup` show **Continuer avec TAKATAK** when `GET /api/v1/auth/takatak/config` says it is configured. The email-code form stays below it as the alternative; when email codes are off, only the TAKATAK path is shown.
2. `GET /api/v1/auth/takatak/start` creates the PKCE verifier and state, keeps them in an httpOnly cookie scoped to `/api/v1/auth/takatak` (10 minutes) and redirects to the TAKATAK Supabase OAuth server (`/auth/v1/oauth/authorize`, scope `openid email profile phone`).
3. The customer signs in, or creates the TAKATAK account, on takatak.ca and authorizes R2NETTE on `takatak.ca/oauth/consent`.
4. `GET /api/v1/auth/takatak/callback` checks the state, exchanges the code server-to-server as a public client (no secret) and reads `/auth/v1/oauth/userinfo`. The browser never sees a TAKATAK token, and R2NETTE stores no TAKATAK token.
5. Account matching, in order: the TAKATAK user id in `Customer.emailAuthSubject` (customers who used the email-code form already have it, because those codes come from the same TAKATAK project); a phone that both TAKATAK and R2NETTE already verified; otherwise a new customer, only with a TAKATAK-verified email and the terms accepted. *(Superseded on 2026-11-12, decision 21: a historic R2NETTE profile that carries the TAKATAK-verified email is now claimed at sign-in. The **Relier mon compte TAKATAK** card on `/account` is gone.)*
6. R2NETTE copies TAKATAK's verified email, name and verified phone into empty fields only, then queues the usual `CUSTOMER_REGISTERED` / `PROFILE_UPDATED` event in the outbox above, so TAKATAK receives the R2NETTE profile back once the sync is enabled.

Setup (done 2026-11-10 by Claude on the owner's instruction, except the deploy):

- Done: OAuth app **R2NETTE** registered in TAKATAK Supabase (public client, `none` auth, `authorization_code,refresh_token`, redirect `https://r2nette.ca/api/v1/auth/takatak/callback`). Client id `8e551e10-b1e1-4cf5-8af9-72fc791b9086` (public, not a secret). Probe: `/auth/v1/oauth/authorize` with this client answered 302 to `https://takatak.ca/oauth/consent`.
- Done: GitHub `production` environment variable `TAKATAK_OAUTH_CLIENT_ID` set to that id.
- Remaining: merge this branch, run **Server setup** (copies the id to the server), deploy, then a real sign-in.

Reference steps:

- In the TAKATAK Supabase project (`pcjfahhlozsseqqevimi`), Authentication › OAuth Apps: register **R2NETTE** as a public client, PKCE, grant types `authorization_code` and `refresh_token`, redirect URI `https://r2nette.ca/api/v1/auth/takatak/callback`.
- Put its client id in the GitHub `production` environment as `TAKATAK_OAUTH_CLIENT_ID` (variable or secret; it is not a secret), with `PUBLIC_URL=https://r2nette.ca`, then run **Server setup** and deploy.
- takatak-v1: the login page's "Create an account" link must keep `?next=` so a visitor without a TAKATAK account returns to the consent screen after sign-up (branch `claude/email-signup-transfer`).

## Sign in on r2nette.ca by email code or Google, TAKATAK as the hub (Claude, Anthropic — 2026-11-11)

Replaces the dark "Continuer avec TAKATAK" button above. The customer never leaves r2nette.ca; the account still lives in the TAKATAK hub (Supabase project `pcjfahhlozsseqqevimi`), so one TAKATAK account serves every Groupe TAKATAK site. The old `/api/v1/auth/takatak/start` + `/callback` pair stays as the OAuth client (the consent step below ends on that same `/callback`).

Flow (page `/login`, `web/email.html` + `web/src/lib/email-entry.ts`; API `src/api/takatak-signin.ts`; hub calls `src/identity/takatak-oauth.ts`):

1. **Choose**: email address + "Envoyer le code", or "Continuer avec Google"; terms box for new accounts. `GET /api/v1/auth/takatak/config` → `{configured, google}` decides what is shown.
2. **Email code**: `POST /api/v1/auth/takatak/email/send {email}` → hub `/auth/v1/otp` (`create_user: true`, so a new address creates the TAKATAK account); `POST …/email/verify {email, code, locale, terms, returnTo}` → hub `/auth/v1/verify` (type `email`). The hub session token is never sent to the browser.
3. **Google**: `GET /api/v1/auth/takatak/google/start` → hub `/auth/v1/authorize?provider=google` with PKCE (verifier in an httpOnly cookie scoped to `/api/v1/auth/takatak/google`, 10 minutes) → Google → hub → `GET …/google/callback?code` → hub `/auth/v1/token?grant_type=pkce` server-side → `/login?consent=1`. The hub keeps its own state for Google (probe of 2026-11-12: the URL sent to Google carries the hub's id, not ours) and returns only `code` or `error`, so R2NETTE sends no state: the fresh cookie plus PKCE bind the code to this browser. `error` → `/login?takatak=cancelled`.
4. **Consent on r2nette.ca**: with the hub session the server starts the OAuth authorization for the R2NETTE client (`/auth/v1/oauth/authorize`, 302 → `authorization_id`), reads `/auth/v1/oauth/authorizations/{id}` and shows TAKATAK's own "Autoriser l’accès" card (application, return address, account, access requested, FR/EN) on `/login`. The handoff lives in `r2n_takatak_consent`: httpOnly, 10 minutes, the whole handoff (authorization id, user id, hub token, time) encrypted once with AES-GCM and `FIELD_ENCRYPTION_KEY` (`src/api/takatak-consent-cookie.ts`). A handoff too large for a browser cookie (over 3,900 bytes) is refused with 503 and the hub session revoked, instead of being silently dropped by the browser.
5. **Autoriser / Refuser**: `POST /api/v1/auth/takatak/consent {decision}` → hub `…/consent {action}` → the hub answers with the redirect URL. R2NETTE accepts it only if it is our own `/api/v1/auth/takatak/callback` with the state of this flow, revokes the hub session (`/auth/v1/logout?scope=local`) and sends the browser there; the existing callback exchanges the code and opens the R2NETTE session exactly as before (same matching rules, same outbox event). Refuse → `/login?takatak=cancelled`. **The card is shown on every sign-in** (owner order 2026-11-12, decision 22), including when the hub already holds the customer's approval: the hub then answers at once with the finishing address, which R2NETTE validates the same way and keeps in the encrypted consent cookie (`approvedRedirect`); the card is filled from this site's own request (application R2NETTE, our callback address, the verified email, the four access lines) and Autoriser uses that address (no second hub call), Refuser ends the flow as a hub refusal does. After Autoriser the customer returns to the page they left (`returnTo`).
6. **Errors**: wrong code → 401 `EMAIL_CODE_INVALID` (stay on the code step); hub limits → 429; hub down → 503 `TAKATAK_AUTH_UNAVAILABLE`; stale handoff, or an authorization the hub no longer knows (404/410) → 410 `CONSENT_EXPIRED` (back to step 1); forged redirect → 502 `CONSENT_INVALID` (back to step 1).
7. **Limits**: every hub call leaves from the r2nette.ca server, so the hub's per-IP limits apply to all R2NETTE customers together, and code emails draw on the hub's project-wide email quota shared with takatak.ca. R2NETTE therefore caps each visitor: sends per email (5/hour, 30 s apart) and per IP (15/hour); code checks per email (5 per code) and per IP (30/hour); consent reads and decisions per IP (60/hour, `SIGNIN_IP_LIMIT`).
8. **Matching** (decisions 19 and 21): TAKATAK user id in `emailAuthSubject`; the same id in `googleAuthSubject` (customers who linked Google earlier on `/phone-login`; recorded in `emailAuthSubject`, no second account); a phone both sides verified; then, new on 2026-11-12, **a historic profile whose email equals the address TAKATAK verified is claimed**: `emailAuthSubject` and `emailVerifiedAt` are set, every older session of that profile is revoked, and the customer is signed in. Refused as `link-required` only when another TAKATAK identity already owns the profile (a different `emailAuthSubject`, or a different `googleAuthSubject`). Why this is safe now: phone sign-in is off, so no one can still open that profile by phone.
9. **Terms**: a first-time customer who has not ticked the terms box sees it on the consent card (`needsTerms` in `GET /auth/takatak/consent`); Autoriser without it answers 400 `TERMS_REQUIRED` and keeps the handoff; `POST /auth/takatak/consent {decision, terms}` records the acceptance in the flow cookie before the callback creates the account. Known customers (same TAKATAK id, or the same address) are never asked.
10. **Phone sign-in is off** (owner order 2026-11-12): pages `/phone-login`, `/verify`, `/profile` redirect to `/login`; `/api/v1/auth/phone/*`, `/auth/registration/*` and `/auth/google/*` answer 410 `PHONE_LOGIN_DISABLED`; `R2NETTE_PHONE_LOGIN=true` turns them back on. Optional SMS confirmations after payment (`/api/v1/account/phone/*`) are a notification feature, not a sign-in, and stay.

Owner steps in the TAKATAK Supabase dashboard (not done by the agent; the hub echoes any redirect so the agent cannot verify them):

1. **Authentication › Email Templates › Magic Link** — one email per site (owner order 2026-11-12: a code email must speak only about the site that asked, never about another brand). r2nette.ca now sends `redirect_to=https://r2nette.ca/api/v1/auth/takatak/google/callback` with every code request; the template reads it as `{{ .RedirectTo }}` and answers in R2NETTE's voice for that address, and in TAKATAK's voice for everything else (takatak.ca, invitations). The hub ignores a `redirect_to` that is not in the allow-list (step 4), and then falls back to the TAKATAK wording, so nothing breaks while it is not set. Paste:

   ```html
   {{ if eq .RedirectTo "https://r2nette.ca/api/v1/auth/takatak/google/callback" }}
   <div style="font-family:Arial,Helvetica,sans-serif;max-width:480px;margin:0 auto;color:#0a2547">
   <p style="font-size:20px;font-weight:bold;color:#0b4da2;margin:0 0 4px">R2NETTE</p>
   <p style="margin:0 0 20px;color:#6a8298;font-size:13px">Cleaning Services · r2nette.ca</p>
   <h2 style="margin:0 0 10px">Code de connexion / Sign-in code</h2>
   <p>Saisissez ce code sur r2nette.ca pour vous connecter :</p>
   <p style="font-size:30px;font-weight:bold;letter-spacing:6px;margin:8px 0 16px">{{ .Token }}</p>
   <p>Enter this code on r2nette.ca to sign in. Never share it.</p>
   <p>Si vous n’avez pas demandé ce code, ignorez ce courriel. / If you did not request this code, ignore this email.</p>
   <p style="color:#6a8298;font-size:12px">R2NETTE · (514) 825-2825</p>
   </div>
   {{ else }}
   ...the current TAKATAK template, unchanged (its invitation text, link and code)...
   {{ end }}
   ```

   Subject: try `{{ if eq .RedirectTo "https://r2nette.ca/api/v1/auth/takatak/google/callback" }}Votre code de connexion R2NETTE / Your R2NETTE sign-in code{{ else }}You've been invited{{ end }}`. If the dashboard does not accept a template in the subject, use the neutral `Votre code de connexion / Your sign-in code`.

   Adding a site later is one more `{{ else if eq .RedirectTo "https://<site>/api/v1/auth/takatak/google/callback" }}` branch with that site's wording, and that site sending the same `redirect_to` (and the address in the allow-list).

   **Limit, said plainly:** the sender line (`TAKATAK <noreply@mimt.ca>`) is one project-wide setting (Authentication › SMTP Settings), so the *content* can change per site but the *From name* cannot. To remove TAKATAK from the sender line of R2NETTE's codes too, the hub needs a Send Email Hook (an edge function that picks the sender and the wording per site) — a separate piece of work.

2. **Authentication › Email Templates › Confirm signup** (a brand-new address gets this one when "Confirm email" is on, and the hub data of 2026-11-12 shows unconfirmed email accounts, so it may be on): put the same `{{ if eq .RedirectTo … }} … {{ else }} current template {{ end }}` wrapper around it, with `{{ .Token }}` in the R2NETTE branch, so a new R2NETTE customer receives the R2NETTE-worded code. Then test once with an address that has never signed in.
3. **The link in the TAKATAK branch stays** (takatak.ca team invitations and account access open it; `emailRedirectTo` in takatak-v1). The R2NETTE branch has no link at all, so a mail scanner that opens links on delivery cannot use up the code. The live TAKATAK email of 2026-11-12 had a broken link (`https://takatak.ca&token_hash=…&type=magiclink`); a template that builds its own link must use `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=magiclink`, the address takatak.ca's callback reads.
4. **Authentication › URL Configuration › Redirect URLs**: add `https://r2nette.ca/api/v1/auth/takatak/google/callback` (Google button, and the marker that makes the code email speak for R2NETTE, step 1). Without it the hub sends the Google return to its Site URL (takatak.ca), not back to r2nette.ca, and the code email keeps the TAKATAK wording.
5. **Authentication › Rate Limits**: review the email-sent and token-verification limits with r2nette.ca as one server-side client (point 7 above). With custom SMTP the email limit is project-wide, so it is shared by every TAKATAK site.

Local check: `tests/takatak-signin.test.ts` (routes, forged redirect, expiry, limits), `tests/takatak-signin-provider.test.ts` (hub calls), `tests/takatak-consent-cookie.test.ts`; the Chromium run of 2026-11-11 used a local hub stub (phone + desktop, FR + EN, approve, refuse, Google, wrong code).

Not changed: `R2NETTE_EMAIL_AUTH_ENABLED` and `/api/v1/auth/email/*` remain in the code but the page no longer uses them (later cleanup).

## Password accounts on r2nette.ca (Claude, Anthropic — 2026-11-13, owner order)

`/login` has two tabs, **Se connecter / Sign in** and **S'inscrire / Sign up** (`?tab=signup`). The password lives in the TAKATAK hub (Supabase Auth) and nowhere in R2NETTE: no hash, no column, no log, no cookie after the step, never in the outbox.

| Road | Steps |
| --- | --- |
| Sign up by email | email → code → **choose password + confirm** → « Autoriser l'accès » → back to the page left |
| Sign up with Google | Google → **choose password + confirm** (`/login?step=password`) → card → back |
| Sign in | email + password → card → back (no email is sent), or Google → card → back |
| First sign-in of an older code-only account, or forgot password | « Première connexion ou mot de passe oublié ? » → code → new password → card → back |

Server (`src/api/takatak-signin.ts`, under `/api/v1/auth/takatak`):

- `POST /email/verify {…, intent}`: `signin` (default) goes to the card; `signup` and `reset` stop at the password step and answer `{ password: true, email }`. The hub session waits in the same encrypted handoff cookie, marked `stage: 'password'`, with no authorization yet. `GET`/`POST /consent` answer **409 `PASSWORD_REQUIRED`** while that stage is open.
- `GET /google/start?intent=signup|reset`: the intent rides in the Google flow cookie; the callback then goes to `/login?step=password` instead of the card.
- `GET /password/status` → `{ email, intent }` or 410.
- `POST /password/set { password, confirm }`: checks the rule (`src/shared/password-policy.ts`, the same file the page uses), `PUT /auth/v1/user { password }` at the hub with the held session, then opens the authorization (the card). The hub saying "same password" counts as done, so a retry after a hiccup carries on.
- `POST /password/login { email, password, locale, terms, returnTo? }`: hub password grant (`POST /auth/v1/token?grant_type=password`), then the card. **One answer, 401 `INVALID_CREDENTIALS`,** for a wrong password, an address with no account and a customer with no password yet.

Limits: 5 password attempts per address per 15 minutes (the sixth is 429 `PASSWORD_LOGIN_LIMIT` and never reaches the hub; an attempt is counted before the hub is asked, given back when the hub could not judge it, cleared by a good password); the existing 30 checks per visitor per hour; the password step lives 10 minutes. A person can lock an address out of password sign-in for 15 minutes by guessing; the code and Google roads stay open, so this is accepted.

**Hub password rule (observed 2026-11-12, a hub setting we do not control):** at least 12 characters and at least one lower-case letter, one upper-case letter, one digit and one symbol from ``!@#$%^&*()_+-=[]{};'\:"|<>?,./`~``; bcrypt reads 72 bytes at most, so longer is refused. The page shows the rules as a live checklist, has show/hide, a confirm field and a « Suggérer un mot de passe fort » button (`crypto.getRandomValues`). If the hub rule changes, change `src/shared/password-policy.ts`.

Every hub call leaves from this server's IP, so the hub's per-IP limits are shared by all r2nette customers; the limits above sit in front of them.

### Customer data to TAKATAK (what the owner asked for)

Nothing new is needed for sign-up: the callback that creates the customer already queues `CUSTOMER_REGISTERED` and `PROFILE_UPDATED`, and addresses and payment summaries queue `ADDRESS_UPDATED` / `PAYMENT_SUMMARY_UPDATED`, in the signed outbox described at the top of this file (profile fields, consent records, saved service addresses, payment status in cents). Proof, local, 2026-11-13: the browser runs created `CUSTOMER_REGISTERED` rows in `TakatakSyncEvent` for every sign-up, with `PENDING` status and no password in the payload. **Bookings are not part of this bridge** (owner scope: profile, addresses, payments); adding a bookings event needs a TAKATAK release too.

Delivery remains **disabled** even though the receiver route is present in the verified V1 production release `9f5ead944c27470d872ff144fb4e08102922aaa3`; runtime flag/credentials, HMAC negative/positive checks, tenant isolation and duplicate-event handling are not yet verified, and matching protected credentials must be installed on both sides. The current PR #71 carries `Customer.emailVerifiedAt` into `verifiedFields` only when the email exists and has been verified; phone proof remains independent. Passwords, OTPs and sessions are never included. The backfill refreshes only unattempted, unclaimed `PENDING` profile events in place and preserves each original event ID so header/body signatures remain consistent. It never rewrites `RETRY`, `DELIVERED` or claimed events because the receiver may already have seen them. The read-only preflight above must return zero rows; otherwise stop and reconcile the existing source-profile/master-identity relationship on the V1 side. Never paste the secret in chat or in the repository.

Local check: `tests/password-policy.test.ts`, `tests/takatak-signin-provider.test.ts` (hub calls, no password in any error), `tests/takatak-consent-cookie.test.ts` (stage, intent), `tests/takatak-signin.test.ts` (steps, stage guard, limits, no password in any cookie or body); real browser: `scripts/dev/signin-browser-check.cjs` against `scripts/dev/hub-stub.cjs` (69 checks, desktop English and phone French, see `RUN.md`).


## 2026-12-14 — email/Google policy, OAuth claim boundary and discovery hardening

**Authentication method policy:** the owner order recorded in decision 21 (2026-11-12) is email-code and Google only; phone-number/SMS sign-in remains disabled. The existing OIDC consent scope still includes the phone claim. That is a separate profile-data consent claim, not SMS login. Whether that claim is still required remains an owner-controlled scope decision; this continuation did not change the scope.

**Configuration status:** R2NETTE's TAKATAK Auth integration requires TAKATAK_SUPABASE_URL, TAKATAK_SUPABASE_ANON_KEY, TAKATAK_OAUTH_CLIENT_ID, and a FIELD_ENCRYPTION_KEY of at least 32 characters for the encrypted consent handoff. The admin integration status is configuration presence/shape only, not proof that the remote issuer is reachable or that a real sign-in succeeded.

**Provider discovery security:** PR #79, branch fix/auth-discovery-issuer-validation-20261214, validates the discovered issuer and each OIDC endpoint against the configured trusted HTTPS issuer, refuses redirects on provider fetches, and uses no-store. Exact-head CI at the pre-documentation head c60a28143b01c74ec1b4113e14028a5a25f9419b passed run 49263457095. This continuation adds configuration-status accuracy and documentation. Exact-head CI [49287726220](https://github.com/takatakca/r2neet/actions/runs/49287726220) passed all five jobs on source commit b2ebd413f06437fad2d582be4700ca8c8d9c5d73; this is source/CI evidence only and does not prove a production release. The PR remains unmerged and undeployed.

**Fresh public GET check — 2026-12-14 07:11 EST:** r2nette.ca, www.r2nette.ca, /healthz, /readyz, and /api/v1/health returned HTTP 503. TAKATAK V1 /api/health/live, /api/health/ready, /api/health/version, and /api/integrations/mimt/jwks also returned HTTP 503. The legacy backend returned {"status":"ok"} and {"status":"ready"}, but its version endpoint reported served SHA 8e3614626d847e720c0c62a0ae9291486c0f844c, 43 commits behind backend main 02bb7debd52a7983688f2b7b125d50827a2f2f83. These are GET-only observations; no authentication transaction was attempted. Production SSO is not certified.

**Next:** recover the R2NETTE and TAKATAK V1 public routes through authorized read-only Coolify inspection; reconcile backend served SHA; repair V1 PR #614's merged-JWKS import/type errors under its existing hold; then verify public issuer/JWKS and an authorized end-to-end browser sign-in. No production changes, account changes, email, SMS, merge or deployment were performed.