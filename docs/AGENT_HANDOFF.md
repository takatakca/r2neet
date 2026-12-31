# R2NETTE — Agent handoff

## 27 décembre 2026 — Taktak — promos semaine non cumulables + layout Matt

- Base `main bd69d05c`, PR #107 HOLD intouchée, branche `fix/promo-semaine-non-cumulable-20261227`. Détail signé : `docs/2026-12-27-promo-semaine-layout.md`.
- Lundi −20/mercredi −15/dimanche −5 (America/Toronto), meilleur rabais unique global vs fréquence + BIENVENUE12; `startAt` quote + revalidation booking 409 si jour différent. Basic 3 h taxes incluses : dim 148,90 / lun 129,92 / mer 136,25.
- Confirmation client BOOKING_CONFIRMED courriel+texto à la réservation; alerte proprio existante (env à prouver par TEST). 2 h (`svc_basic_2x2`, `svc_deep_2x2`) fermé au public.
- Layout mobile réordonné seulement, rien enlevé (5 sections avant/après, 0 ligne retirée) : menu, hero bleu + offre, Quel type de ménage, 3 étapes, reste. Bulle aide/cookie réduites mobile.
- Local : tsc + builds verts, 1070/1070 tests, invariants 34/34. Suite : CI exacte → fusion → déploiement unique → preuve live + TEST annulée. Rollback `bd69d05c`.

— Taktak

## 2026-12-26 — #74 — ChatGPT Astra / MATT

PR #107 includes opt-in IndexedDB storage of pending checklist changes. Chromium retained an edit through restart, isolated scopes and protected concurrent tab edits. See [usage and verification](parity-checklist.md). No UI binding, automatic replay or release.

## 25 décembre 2026 — Codex / TAKATAK — saut d’une visite récurrente

- La PR #106 reprend le contrôle sur `main 56f686b1`. Le saut valide une date civile et identifie la visite dans le fuseau du plan. L’annulation exige l’historique de création exact du plan et un statut encore annulable.
- Le worker et le saut relisent le plan sous le même verrou. Le saut compare encore l’instant et le statut avant d’écrire, avec l’historique dans la même transaction. La règle de délai du saut reste celle de ce parcours.
- Une réservation ancienne créée hors du worker n’a aucun lien fiable vers le plan. Le saut peut exclure sa date du calendrier du plan, mais cette réservation reste à gérer depuis le parcours de réservation existant.
- La recette utilise les migrations et les tests de récurrence et du compte sur PostgreSQL 16 isolé. La preuve GitHub et la livraison sont des étapes distinctes. La fusion déclenche la voie de livraison déjà en place.

— Codex / TAKATAK

## 25 décembre 2026 — Claude Sonnet 5.6, lane C3 — heures passées refusées

- Base `main b4ace106`. Défaut : `verifySlotStillOpen` ne vérifiait pas que le début est à venir. `POST /api/v1/account/bookings/:id/reschedule` acceptait une heure passée (200) et `holdSlot` réservait un créneau passé. Une heure illisible au report donnait 500.
- Correctif : contrôle dans `verifySlotStillOpen` (report, réservation, confirmation, récurrence) et validation de la date au report et à la réservation temporaire (400).
- Preuve locale, PostgreSQL 16 jetable : les 3 nouveaux tests échouent avant le correctif; après, 1053/1053 tests, `tsc --noEmit` et `npm run build` passent. CI, fusion et déploiement : voir la PR.
- Non couvert : le délai minimal de 120 minutes reste appliqué à la liste des créneaux seulement.
- Autre défaut vu à la lecture, NON corrigé et non prouvé par test : `RecurrenceService.skipOccurrence` cherche la visite sur 48 h UTC sans tri; il peut annuler la réservation du lendemain ou une réservation COMPLETED. Prochaine tâche proposée : test d'abord, puis bornes du jour local (`America/Toronto`) et visites à venir seulement.


## 20 décembre 2026 — Codex / TAKATAK — Relève #79

- `main 47f4939b` ne reprend pas la validation de découverte de #79. La branche intègre cette base et conserve les deux journaux d’origine ainsi que les contrôles d’émetteur et de même origine.
- La recette locale reproduit l’acceptation d’un issuer HTTP loopback sous `NODE_ENV=production` dans l’ancien code de #79. Le correctif refuse cette configuration avant toute requête au hub. HTTPS en production et HTTP loopback en développement réussissent avec des réponses simulées.
- À 17 h 43 UTC, la découverte publique Supabase de l’émetteur documenté répond 200 JSON, avec l’issuer exact et les trois endpoints HTTPS de même origine. Le JWKS Supabase et le JWKS MIMT public répondent 200. L’accès à la configuration du client R2NETTE, les URI de retour réellement enregistrées, les clés actives du runtime et le parcours connecté restent à vérifier séparément.
- Périmètre de cette passe limité à la branche #79. CI du nouveau commit à relever après envoi. Aucune modification de la configuration Auth, connexion, échange de jeton réel, courriel, SMS ou livraison en production.

## 2026-12-12 — Claude (Anthropic): PR #75, booking readiness, sync go/no-go

**PR and CI.** [PR #75](https://github.com/takatakca/r2neet/pull/75) (`claude/hopeful-clarke-xvwac3`) is open against `main` `6754a73`. CI [48911226350](https://github.com/takatakca/r2neet/actions/runs/48911226350) on merge commit `db9c7c3` passed all five jobs (typecheck and build, tests, safety invariants, container, CI). Local full suite on the merged tree with PostgreSQL 16: 45 files, 972 tests, 0 skipped. The earlier « 370 skipped » was only a missing `TEST_DATABASE_URL`/`PRISMA_DATABASE_URL`; CI always sets them.

**Booking routing error (`ROUTES_NO_ROUTE`).** Root cause is in the start point, not the customer address: a positive `BUSINESS_ORIGIN_LNG` puts the origin in the wrong hemisphere and the Routes API finds no route to any address. #72 normalised the sign; this PR also untangles swapped latitude/longitude fields. Not verified live: production was not probed from this session.

**Empty availability.** The slot engine is correct; it returns nothing when no active cleaner has weekly hours (or fewer than the crew size). New admin cutover rows « Dispatch origin (travel distance) » and « Online booking: open times » run the same engine over the next 30 days and name the blocker (no cleaners, no weekly hours, crew too small, window full, origin missing or outside Greater Montréal). Code: `src/scheduling/booking-readiness.ts`, tests in `tests/booking-readiness.test.ts` and `tests/staff-auth.test.ts`. The fix itself is data: cleaners and their hours in `/admin#roster`.

**TAKATAK data sync, prepared not enabled.** `npm run sync:takatak-preflight` (and the cutover row « TAKATAK data sync: safe to enable ») checks receiver URL, client id, secret strength, backfill coverage, legacy email-proof rows and dead events. Read-only, prints no secret, exit 0 only when every blocking check passes. `TAKATAK_R2NETTE_SYNC_ENABLED` is still `false`. Tests: `tests/takatak-sync-preflight.test.ts`.

**TAKATAK-owned, not blocked on this session** (owner order of 2026-12-12): (1) the live Google sign-in test, (2) switching the data sync on after the preflight passes and the receiver checks of `docs/TAKATAK_INTEGRATION.md` are done, (3) the merge decision for #75. Nothing else waits on them.

**Next.** After merge and Deploy, open `/admin#cutover` in production and read the two booking rows; add cleaners with weekly hours if « open times » is not READY; set `BUSINESS_ORIGIN_LAT=45.5`-ish and `BUSINESS_ORIGIN_LNG=-73.6`-ish if the origin row is not READY.

## 2026-12-12 — Claude (cloud session jolly-pascal): live check after PR #69

Read-only on r2nette.ca (main `6754a73`, Deploy 47590771587 success): health and readiness OK; the Facebook webhook
answers **503 INTEGRATION_NOT_CONFIGURED** (route live, waiting for the four `FACEBOOK_*` secrets); Stripe
`configured:false` (no live keys); quotes show GST + QST before confirming; /privacy#facebook is live.
Remaining, owner only: Stripe live keys + webhook secret; Facebook secrets and Meta steps in `docs/FACEBOOK_PAGE.md`;
then a real Messenger message and a real paid booking to accept the flow end to end.

## 2026-12-13 — GPT-6 (ChatGPT): production 503 recovery runbook

Latest repository evidence is PR [#76](https://github.com/takatakca/r2neet/pull/76), updated 2026-12-14 03:06 UTC (2026-12-13 22:06 Toronto): read-only report says `r2nette.ca` and `www` return Coolify fallback HTTP 503 on `/`, `/healthz`, `/readyz` and API routes; `takatak.ca` also returned 503 on the same server while `mimt.ca` returned 200. The report records A `31.220.96.134`. This does not prove the root cause. Candidate causes include maintenance mode, stopped/unhealthy container, domain/port/health-check mismatch, proxy/network routing, or DNS divergence.

Added [`docs/PRODUCTION_503_RECOVERY.md`](PRODUCTION_503_RECOVERY.md) on branch `codex/r2nette-production-503-recovery-20261213`: read-only external classification; owner-only Coolify inspection; R2NETTE-only corrective branches; explicit no-global-prune/no-volume/no-other-tenant guardrails; two-pass recovery acceptance matrix; separate booking/payment/Meta/sync blockers. This is an operator runbook, not proof of recovery. No DNS, secrets, app settings, database, production resource, payment, booking, customer record or external message was changed. No merge or deployment performed.

Last recorded known-good production release remains `6754a73b4c16798edacd918976735c7fa674b9b4`, Deploy/Roll run `47590771587`; PR #75 is still open with booking-readiness and dormant TAKATAK sync preflight changes, and PR #76 is notes-only. Do not merge either PR as a speculative fix for the current proxy 503. The public page content was retrievable from the web index, but direct health endpoints could not be verified by the web reader; this is not a live health certification.

**Next owner action:** inspect the R2NETTE Coolify resource and classify maintenance/container/domain/port/proxy state using the runbook. Apply only a confirmed R2NETTE-scoped correction with explicit owner approval, then capture two independent successful external checks for `/`, `/healthz`, `/readyz`, and `/api/v1/health`, plus the exact served SHA. Continue booking-capacity work in issue #73 only after the site is healthy.

## 2026-12-16 — Claude (Opus 5.5) — Relance finalisation : SHA servi prouvé, #80 remise à jour, pop-up d'inscription (session « R2NETTE finalisation », relance 08:01 HNE)

**Verrou vérifié avant toute écriture : aucun.** Relus : WORKLOG de main et des PR ouvertes #75, #76, #78, #79, #80 ; notes Drive « Rapide 2 Nette » (dont la note Taktak du 14 déc. sur #81 et #73) ; passes KLEAN du 15 et du 16 déc. (surveillance de file seulement, aucune revendication R2NETTE). La PR #81 (Taktak) a été fusionnée le 15 déc. à 20:12 UTC et déployée (Deploy 49636956550).

**Production — vérifié le 16 déc. à 13:02 UTC** : `/` 200, `/healthz` alive, `/readyz` ready, `/api/v1/health` ok ; `www` et `http://` → 301 vers l'apex ; DNS inchangé (A `31.220.96.134`, TXT = SPF seulement) ; paiement `configured:false` / `PAY_LATER` et webhook Facebook 503 inchangés.

**SHA servi = main `f553bec8` (prouvé)**
- Image `ghcr.io/takatakca/r2neet:f553bec8…` : étiquette `org.opencontainers.image.revision` et `R2NETTE_GIT_SHA` = `f553bec8…`, créée 2026-12-15T20:14:55Z.
- Horodatages des fichiers `dist/` de l'image = en-têtes `Last-Modified` servis en direct (5/5 : `index.html`, `privacy.html` et 3 ressources, 20:14:47–48 GMT) ; `index.html` identique (md5 `f33e09d683f3`).
- `src/` de l'image = git `f553bec8` pour les 2 fichiers de #81 (différents de `6754a73`).
- Journal du Deploy 49636956550 : « Deploy verified for commit f553bec8… », `/healthz ok`, `/readyz ok`.
- Méthode reproductible : jeton anonyme GHCR → manifeste amd64 → couche « COPY /app/dist » → mtime des fichiers comparé aux en-têtes `Last-Modified`.

**PR #80** : redevenue fusionnable (main fusionnée dans sa branche, conflit WORKLOG résolu en gardant les deux lignes). Toujours non fusionnée ; le contact du responsable reste à choisir par Matt.

**PR #82 (cette branche)** — directive « pop-up d'inscription avec le rabais nouveau client » :
- `web/src/lib/welcome-offer.ts` : montants lus dans `GET /api/v1/promotions/public` (aujourd'hui 20 $ grand ménage, 15 $ ménage de base) ; accueil seulement, visiteur non connecté, après la réponse au bandeau de témoins, jamais par-dessus un autre dialogue ; fermer ou suivre le bouton = pause de 30 jours ; « Créer mon compte » → `/signup?returnTo=/#book`.
- Montant de la carte d'offre du héros au format de la langue (« 20 $ » en français).
- Tests `tests/welcome-offer.test.ts` (13) ; contrôle navigateur local (Chrome sans tête, API de production en lecture seule) : FR mobile, EN bureau, `/#book`, réservation déjà ouverte.

**Constat (existant, non modifié)** : sur `/#book`, la réservation s'ouvre en modal et rend le bandeau de témoins inaccessible tant qu'elle est ouverte.

**Restant**
1. Matt : fusionner #80 (choisir le contact du responsable) et #82 ; chaque fusion déclenche un Deploy.
2. Espagnol (ES) : en cours dans cette branche.
3. Propriétaire : #73 employés et heures réels dans /admin ; #74 clés Stripe live ; secrets Meta ; sauvegardes hors site et alertes ; Merchant Center ou Search Console (création de compte, puis TXT MochaHost).

## 2026-12-14 — Claude (Opus 5.5) — Delta-check à frais + Loi 25 (session « R2NETTE finalisation », relance 15:08 HNE)

**Verrou vérifié avant toute écriture : aucun.** Relus : WORKLOG de main et des têtes des PR #75, #76, #78, #79 ; notes Drive « MAIN › Rapide 2 Nette » (fiche maître, « 6. Site web, hébergement & serveur », « 3. Google ») ; fichier maître de coordination ; journal en direct ; fichier hébergement (dernière entrée : audit « SERVER HOSTING » 15:05 HNE, hors R2NETTE) ; inventaire BIZDEV 09:05 HNE (lecture seule, marques de restaurants). La PR #79 (ChatGPT, OIDC) n'est pas touchée.

**Production revenue — vérifié en 2 passes (14:02:23 UTC et 20:09:01 UTC)**
- `https://r2nette.ca/` 200 (87 372 o, « Book a cleaning — R2NETTE Montréal ») ; `/healthz` 200 `alive` ; `/readyz` 200 `ready` ; `/api/v1/health` 200 `{"ok":true}` ; `www` et `http://` → 301 vers `https://r2nette.ca/` ; `/privacy` 200.
- **Build servi = main `6754a73`** : `npm ci && vite build` local sur `6754a73` → `dist/index.html` identique octet pour octet à l'accueil servi (md5 `f33e09d683f3`, 87 372 o) et 7/7 ressources référencées identiques (`index-BlGeLa3Z.js`, `index-CALL5mDf.js`, `api-BQ1LDqKf.js`, `checkout-MmlOfh6R.js`, `consent-DDnM233J.js`, `consent-C91BZifS.css`, `modulepreload-polyfill-B5Qt9EMX.js`). `last-modified` 2026-12-06 01:00:58 GMT = Deploy 47590771587.
- Le service est revenu entre 13:50 et 13:58 UTC (relevé indépendant du fil BIZDEV). `uptimeSec` montre deux démarrages du processus, ≈ 13:55 UTC puis ≈ 15:29 UTC, même image. Qui a agi et pourquoi : non consigné dans les notes lues — à écrire par l'opérateur.
- DNS inchangé : A `31.220.96.134` (vps1), `www` CNAME apex, NS `mysecurecloudhost`, SOA `2026111201`. Certificat Let's Encrypt (YR2), échéance 2027-03-06.
- Inchangés : `/api/v1/payment-config` `configured:false` / `PAY_LATER` (Stripe live = propriétaire, #74) ; `/api/v1/facebook/webhook` 503 `INTEGRATION_NOT_CONFIGURED` (secrets Meta = propriétaire).
- Réservation (#73) : `GET /api/v1/availability` = 0 créneau sur 14 jours (14 au 27 déc.) pour `svc_basic_1x3` et `svc_deep_1x3` ; disponibilités du personnel à configurer dans /admin (propriétaire).

**CI** : main `6754a73` — CI 47590633837 réussie, Deploy 47590771587 réussi, Restore drill 47918495005 réussi (7 déc.). PR #79 tête `63f08fa9` : CI 49289115721 réussie. Aucun run en échec ; aucun run entre 14:00 et 20:10 UTC.

**TXT Merchant Center** : TXT de `r2nette.ca` = SPF seulement ; aucun `google-site-verification` ; aucune balise meta de vérification sur l'accueil. Aucune valeur TXT ni compte Merchant Center ou Search Console R2NETTE n'est consigné (dossier Drive « 3. Google » : rien) → rien qu'un agent puisse poser. Si Matt veut Merchant Center ou Search Console pour R2NETTE : création ou revendication du compte, puis TXT dans la zone MochaHost (gestes propriétaire).

**Corrigé dans cette branche (non servi avant fusion + Deploy)** : `web/public/privacy.html` nomme le responsable de la protection des renseignements personnels (Loi 25) : Pierre Lévesque, en français et en anglais, joignable par l'adresse confidentialité déjà publiée `r2nette.ca@gmail.com` ; date de mise à jour 2026-12-14.

**Restant exact**
1. Fusion de cette PR par Matt (la fusion déclenche le Deploy d'une image identique hormis la politique). Choisir l'adresse du responsable : `r2nette.ca@gmail.com` (mise) ou `support@takatak.ca` (utilisée par les gabarits de marques). Aucun téléphone ajouté : le numéro public est en vérification (#77).
2. Langue ES absente (directive FR/EN/ES) : chantier dédié — `web/src/i18n/index.ts` (≈ 390 clés), 28 branches `locale === 'fr'`, schémas serveur `z.enum(['en','fr'])` (`src/api/app.ts`, `email-first.ts`, `takatak-signin.ts`, `commercial.ts`), gabarits courriel/SMS `src/notifications/notification-service.ts`, pages statiques privacy/terms/commercial. Ajouter `es` côté client seul ferait échouer l'inscription (400).
3. Pop-up d'inscription avec rabais nouveau client : absente. L'offre existe en carte d'accueil (`promoCard`, montant tiré du moteur de promotions, jamais saisi) → décision UX de Matt.
4. Inchangés : #73 créneaux, #74 Stripe live, Meta, sauvegardes hors site et alertes, synchro TAKATAK (propriétaire ou fournisseurs).
5. PR #75, #76, #78 et #79 attendent Matt ; #76 et #78 décrivent une panne aujourd'hui résolue.

## 2026-12-14 — GPT-6 (ChatGPT) — TAKATAK Auth continuation

- **Current production verdict: NO-GO.** Fresh read-only public GETs at 07:11 EST: r2nette.ca, www.r2nette.ca, /healthz, /readyz, /api/v1/health returned HTTP 503. TAKATAK V1 public health/live/ready/version and MIMT JWKS endpoints returned HTTP 503. The legacy backend returned liveness ok, readiness ready, and served SHA 8e3614626d847e720c0c62a0ae9291486c0f844c, 43 commits behind backend main 02bb7debd52a7983688f2b7b125d50827a2f2f83.
- **PR #79 active branch:** fix/auth-discovery-issuer-validation-20261214. Prior exact-head CI on c60a28143b01c74ec1b4113e14028a5a25f9419b, run 49263457095, passed all five jobs: tests/coverage, safety invariants, container build/start, typecheck/build and aggregate CI. New continuation adds an accurate TAKATAK Auth integration-status contract and documentation. Exact-head CI [49287726220](https://github.com/takatakca/r2neet/actions/runs/49287726220) passed all five jobs on source commit b2ebd413f06437fad2d582be4700ca8c8d9c5d73; this is source/CI evidence only, not a production release.
- **Independent correction on the PR branch:** the R2NETTE integration panel no longer calls TAKATAK Auth Phone/Twilio + Google or reports CONNECTED with only the Supabase URL/anon key. It now reflects email-code + Google and requires Supabase URL, anon key, OAuth client ID, and a field-encryption key of at least 32 characters. Regression tests cover missing OAuth client ID and short encryption key.
- **Owner boundary:** decision 21 still means email-code + Google sign-in only; SMS/phone-number login remains disabled. The existing OIDC phone claim is a separate consent/data scope. It remains unchanged pending explicit owner decision. No phone/SMS login or Twilio SMS was enabled.
- **No production transaction or change:** no login/logout, email/SMS, password/reset, payment, secret read/change, DB mutation, Coolify change, merge or deploy. The new code commit is source-only.

**Next:** wait for exact-head CI; continue source-level security review. Production recovery still requires authorized read-only Coolify inspection and fresh public health/version/JWKS receipts. V1 PR #614 remains subject to its existing read-only hold until that hold is explicitly lifted. Do not certify SSO until the public routes recover and a permitted end-to-end acceptance is evidenced.

## 2026-12-05 — Codex (OpenAI) — Réservation et origine de départ

La PR #71 est fusionnée. La [CI de main](https://github.com/takatakca/r2neet/actions/runs/47582453998) et le [déploiement VPS](https://github.com/takatakca/r2neet/actions/runs/47582620024) ont réussi sur `010e406`. Les sondes publiques ont renvoyé `alive` et `ready`, et le catalogue contenait 11 services. Le journal du VPS confirme une longitude positive pour un départ montréalais. Le correctif utilise la longitude ouest lorsque la latitude et la valeur absolue de la longitude correspondent à la région desservie. Le journal de déploiement continue d’indiquer le paramètre à corriger dans la configuration protégée.

La recette publique se lance avec `node scripts/verify-public-booking.cjs` après installation de Chromium pour Playwright. Elle compare le total affiché au devis du serveur et s’arrête à la connexion. La sélection d’adresse après connexion, la réservation et les fournisseurs nécessitent une preuve distincte. Stripe indiquait `configured:false`, la politique par défaut était `PAY_LATER`; le journal signale aussi Twilio, les sauvegardes hors site et les alertes sans configuration.

## 2026-12-05 — GPT-6 (ChatGPT) — P0 TAKATAK verified-email identity sync

- **Main/deploy checkpoint:** R2NETTE main `e377fd2e426f23ba28157dbd7dfc3508ba27da6b`; exact-SHA CI [47575639239](https://github.com/takatakca/r2neet/actions/runs/47575639239) passed and Deploy [47575815076](https://github.com/takatakca/r2neet/actions/runs/47575815076) completed successfully with the VPS roll step. Public `/healthz` and `/readyz` were not independently re-read in this review.
- **Authentication acceptance:** the 2026-11-13 live browser handoff recorded email-code/password registration and sign-in, TAKATAK consent and customer account access passing. Live Google sign-in remains unverified; phone sign-in is intentionally disabled.
- **Root cause:** `Customer.emailVerifiedAt` is populated by the TAKATAK sign-in and email-first flows, but the R2NETTE profile-event builder previously emitted only phone verification in `verifiedFields`. TAKATAK could therefore receive a verified email without the proof needed to match the existing master identity.
- **Active branch:** `codex/takatak-email-proof-sync-20261205`. The code adds `emailVerifiedAt` to the profile snapshot and includes `email` in `verifiedFields` only when both the email and verification timestamp exist; phone proof remains independent.
- **Outbox safety:** the branch refreshes only unclaimed `PENDING` profile events with `attempts=0`, preserving the existing event ID in the payload so the HMAC header/body remain aligned. `RETRY`, `DELIVERED` and claimed events are never rewritten because the receiver may already have seen them. PostgreSQL integration tests cover pending refresh and attempted-event immutability.
- **CI proof:** PR #71 CI [47581086842](https://github.com/takatakca/r2neet/actions/runs/47581086842) is green: 45/45 test files, 961/961 tests, 34/34 business invariants, statements/lines 85.32%, branches 81.57%, functions 88.63%; typecheck, production build, container build/start and safety invariants passed. PR remains open pending final review/merge.
- **Important receiver behavior:** V1 `resolveIdentity` returns an existing `SourceProfile` identity before attempting a new verified-email match. If any attempted/delivered legacy event lacks proof for the customer's current email, a later corrected event must not be assumed to merge that source profile into the right master identity. The read-only SQL preflight in `docs/TAKATAK_INTEGRATION.md` must return zero rows; otherwise stop and reconcile on the V1 side before enabling sync.
- **Receiver status:** TAKATAK V1 PR [#175](https://github.com/takatakca/takatak-v1/pull/175) merged 2026-10-16 at `1bbda2d0860dc77ec4a775904ab44e7a442874ff`. The live V1 release `9f5ead944c27470d872ff144fb4e08102922aaa3` was independently verified by [production live-readiness/browser run #47577798519](https://github.com/takatakca/takatak-v1/actions/runs/47577798519): exact release SHA matched before and after 32 public views. The R2NETTE receiver route and HMAC verifier exist at that exact production SHA. Current V1 main is `07da0f117e8ad178b806c39ab629bf29223bbaa9`; its newer GitHub production workflow [47579937000](https://github.com/takatakca/takatak-v1/actions/runs/47579937000) was **skipped**, staging migration reconciliation [47579937011](https://github.com/takatakca/takatak-v1/actions/runs/47579937011) failed, and image build [47579135869](https://github.com/takatakca/takatak-v1/actions/runs/47579135869) is build-only. This does not invalidate the verified live `9f5ead` receiver release. Runtime `R2NETTE_SYNC_ENABLED`, client ID, webhook secret and valid/invalid signed-event acceptance remain unverified; the route returns 503 when disabled/unconfigured and 401 for invalid signatures.
- **Activation gate:** keep `TAKATAK_R2NETTE_SYNC_ENABLED=false`. First pass this branch CI and merge/deploy R2NETTE; then prove the exact V1 receiver release, invalid/missing signature rejection, valid signed acceptance, tenant isolation and duplicate-event idempotency. Install matching protected client ID/webhook secret on both sides, run backfill while delivery is off, inspect any attempted legacy events missing email proof, and only then enable. Never place secret values in code, docs, logs or chat.

## 2026-12-05 — Codex coordination TAKATAK : reprise durable du lot Facebook de #69

Branche `codex/facebook-durable-20261205`, basée sur la tête exacte `8d9f80c9` de #69. Reproduction indépendante : deux
services envoyaient deux réponses à la même personne; un lot de 101 messages n'en conservait que 100; aucun worker ne
reprenait une demande acquittée avant arrêt. Correctif : réservation PostgreSQL avant envoi, récupération au démarrage,
accusés incertains sans renvoi, lectures Lead Ads avec reprise bornée et jeton de réservation, lot complet conservé.
La migration est additive; la création initiale n'est pas modifiée. Les paramètres fournisseurs ne changent pas.

Revue indépendante terminée, dont horodatages absents, accusés Lead Ads incomplets et arrêt pendant une reprise.
**959/959 tests PostgreSQL 17.11, zéro ignoré, 34/34 invariants**, seuils de couverture, typage, deux builds et concordance
migrations/schéma réussis. [Reçu détaillé](FACEBOOK-RELIABILITY-2026-12-05.md). La CI exacte reste la porte avant fusion;
ensuite vérifier le vrai Roll et le SHA servi. Aucun message Meta ou paiement réel émis. Intégrer cette correction
à #69 avant sa fusion, puis constater les connexions fournisseurs réelles.

## 2026-12-05 — Claude (cloud session jolly-pascal): Facebook Page service requests + live audit

- Live r2nette.ca = `b879037` (Deploy of 2026-11-14), /healthz and /readyz ok.
- Booking: `/api/v1/quotes` returns fixed price + TPS 5 % + TVQ 9,975 %; the booking page shows them before « Confirmer ».
- Stripe: code complete, production `payment-config` says `configured:false` (no keys). Bookings are pay-after-service
  until the owner adds **live** keys (`sk_live_`/`pk_live_` + `STRIPE_WEBHOOK_SECRET`, endpoint
  `https://r2nette.ca/api/v1/stripe/webhook`). A `sk_test_` key now leaves card payment off in production.
- Facebook: new signed webhook `/api/v1/facebook/webhook`, queue in /admin › Facebook. Owner steps: `docs/FACEBOOK_PAGE.md`.
- Next: merge the PR → Deploy → check `/api/v1/facebook/webhook` answers 503 until the `FACEBOOK_*` secrets exist, then 200
  on the Meta handshake.

## 2026-11-13 (suite 2) — Claude (Anthropic) : courriel d’inscription r2nette.ca appliqué au centre TAKATAK et vérifié en direct

- **Ordre du propriétaire** : le courriel d’inscription doit avoir pour sujet « OTP for r2nette.ca Sign Up » et pour corps « Your one time password is below for r2nette.ca sign up. » suivi du code, au lieu du courriel « Confirm your email address » (lien sans code) du centre.
- **Fait par l’assistant** avec un jeton d’accès Supabase temporaire donné par le propriétaire (formulaire sécurisé), par l’API de gestion Supabase, projet `pcjfahhlozsseqqevimi` : (1) l’adresse de retour `https://r2nette.ca/api/v1/auth/takatak/google/callback` ajoutée à la liste autorisée — elle manquait (seule l’ancienne `…/api/v1/auth/google/callback` y était), donc le centre ignorait quel site demandait le code, et un retour Google ne pouvait pas revenir sur r2nette.ca ; (2) modèles **Confirm signup** et **Magic Link** remplacés par une condition « si le site est r2nette.ca » dont l’autre moitié est le texte exact que le centre avait avant (les courriels de takatak.ca ne changent pas). Texte exact : `docs/HUB_EMAIL_PASTE.md`. L’ancienne configuration complète a été sauvegardée hors dépôt (dossier de session).
- **Vérifié en direct (02:36–02:39 UTC)** : adresse neuve sur r2nette.ca → « OTP for r2nette.ca Sign Up » + code ; parcours complet (code → mot de passe → carte → retour à `/terms` → connexion par mot de passe → `/account`) réussi ; adresse déjà connue → « OTP for r2nette.ca » + code ; demandes de type takatak.ca (sans repère r2nette) → toujours « Confirm your email address » et « Join a TAKATAK workspace », inchangés. **Le centre garde les modèles en cache plusieurs minutes** : le premier courriel au nouveau texte est arrivé environ 7 minutes après le changement (journaux : la configuration est rechargée en quelques secondes, le texte suit).
- **Non vérifié** : Google (inscription et connexion) — l’adresse de retour manquante en était la cause probable ; à essayer une fois par le propriétaire. Le nom de l’expéditeur reste « TAKATAK <noreply@mimt.ca> » (réglage SMTP commun du projet).
- **À faire par le propriétaire** : révoquer le jeton Supabase temporaire (Supabase → Account → Access Tokens) et le retirer des secrets de l’environnement ; supprimer si voulu les adresses d’essai `takatak.ca+r2test1113{,b,c,d,e,f,g,h}@gmail.com` du centre.

## 2026-11-13 (suite) — Claude (Anthropic) : mots de passe fusionnés (PR #64, f47d593) et vérifiés en direct

- **Fusionnée** par le propriétaire (f47d593) ; CI et Deploy 43346837229 réussis ; la page en ligne contient les onglets et `password/login` répond `INVALID_CREDENTIALS` pour une adresse inconnue.
- **Essai réel sur r2nette.ca** (Chromium taille téléphone, français, 2026-11-13 01:49 UTC, une adresse d’essai étiquetée `takatak.ca+r2test1113@gmail.com` sur la boîte TAKATAK, code lu une fois et non conservé, mot de passe aléatoire non conservé) : onglet S’inscrire → code → **étape mot de passe avant la carte** (mot de passe faible refusé, l’étape reste ouverte) → carte « Autoriser l’accès » (R2NETTE) → retour sur `/terms`, connecté ; puis connexion par mot de passe (mauvais mot de passe refusé, bon mot de passe → carte → `/terms`) et `/account` avec le tableau de bord ; aucune erreur de page. **Compte d’essai laissé** dans le centre TAKATAK et dans R2NETTE (à supprimer si voulu).
- **À FAIRE PAR LE PROPRIÉTAIRE — constaté en direct** : une adresse **neuve** qui s’inscrit par courriel reçoit le modèle « Confirm signup » du centre, qui contient un lien vers takatak.ca **et aucun code** ; la page attend un code qui n’arrive pas. Les clients déjà connus du centre (modèle « Magic Link », qui contient le code) et l’inscription Google ne sont pas touchés. Correctif : coller le modèle **Confirm signup** (`docs/HUB_EMAIL_PASTE.md`, étape 3). En attendant, un nouveau client peut ouvrir le lien du courriel (il confirme l’adresse) puis redemander un code. Le faux centre des essais locaux accepte tout code, donc il ne pouvait pas montrer ce problème.
- **Non vérifié en direct** : Google (inscription et connexion), « mot de passe oublié » (même chemin que l’inscription côté serveur), livraison des données vers TAKATAK (désactivée).
- **Toujours côté propriétaire** : réservation en ligne bloquée (502 `ROUTES_NO_ROUTE`, aucune plage), texte du courriel du code (étapes 1–2 du même fichier), activation de la synchro TAKATAK.

## 2026-11-13 — Claude (Anthropic) : comptes avec mot de passe sur /login (branche `claude/password-accounts`, pas encore fusionnée)

Ordre du propriétaire : deux onglets sur `/login`, **Se connecter** et **S’inscrire**. Inscription = Google ou courriel + code, puis **mot de passe + confirmation**, puis la carte « Autoriser l’accès », puis retour à la page quittée. Connexion = courriel + mot de passe, ou Google. TAKATAK doit garder les données du client.

- **Où vit le mot de passe** (décision 23) : dans le centre TAKATAK (Supabase Auth), jamais dans R2NETTE (ni empreinte, ni colonne, ni journal, ni témoin après l’étape, jamais dans la boîte d’envoi vers TAKATAK). R2NETTE l’enregistre par `PUT /auth/v1/user` et le vérifie par la connexion par mot de passe du centre.
- **Règle du centre (observée le 2026-11-12, pas modifiable ici)** : 12 caractères ou plus avec minuscule, majuscule, chiffre et symbole ; 72 octets au plus. La page l’affiche en liste qui se coche, avec Afficher/Masquer, confirmation et « Suggérer un mot de passe fort ». Fichier unique partagé serveur/page : `src/shared/password-policy.ts`.
- **Routes** (`src/api/takatak-signin.ts`) : `email/verify` avec `intent` (`signup`/`reset` s’arrêtent à l’étape mot de passe), `google/start?intent=signup`, `password/status`, `password/set`, `password/login`. Tant que le mot de passe n’est pas choisi, la carte est inaccessible (409 `PASSWORD_REQUIRED`). Une seule réponse 401 pour mauvais mot de passe / adresse inconnue / compte sans mot de passe ; 5 essais par adresse par 15 minutes, puis 429 sans appeler le centre.
- **Anciens clients (code seulement)** : « Première connexion ou mot de passe oublié ? » → code → nouveau mot de passe. Aucun client ne perd son accès ; le code et Google restent possibles côté serveur.
- **Données vers TAKATAK** : l’inscription crée déjà `CUSTOMER_REGISTERED`/`PROFILE_UPDATED` (adresses et paiements ensuite) dans la boîte d’envoi signée existante ; vérifié en local (lignes `PENDING`, aucun mot de passe dans la charge). **La livraison reste désactivée** : il faut le récepteur TAKATAK (PR #175), l’identifiant et le secret des deux côtés, `npm run sync:takatak-backfill` une fois, puis `TAKATAK_R2NETTE_SYNC_ENABLED=true` (étapes dans `docs/TAKATAK_INTEGRATION.md`). Les **réservations** ne font pas partie de ce pont (portée choisie : profil, adresses, paiements).
- **Courriel du code** : le texte reste un réglage du centre (`docs/HUB_EMAIL_PASTE.md`) ; la connexion par mot de passe n’envoie aucun courriel, donc plus de mention TAKATAK dans ce cas.
- **Preuves locales** : tsc OK ; 931/931 tests (PostgreSQL inclus) ; build OK ; Chromium réel (copie locale + faux centre qui applique la vraie règle de mot de passe) : 69/69 vérifications sur ordinateur (anglais) et 69/69 sur téléphone (français) — onglets au clavier, inscription par courriel, inscription Google, connexion, mauvais mot de passe, adresse inconnue, mot de passe oublié, ancien client sans mot de passe, six essais, carte inaccessible avant le mot de passe, changement de langue, retour à la page quittée. Script : `scripts/dev/signin-browser-check.cjs` (voir `RUN.md`).
- **Reste** : PR, CI, fusion par le propriétaire, Deploy, essai réel en ligne avec une adresse étiquetée (boîte du propriétaire, code lu une fois, jamais recopié). Toujours côté propriétaire : réservation en ligne bloquée (502 `ROUTES_NO_ROUTE`, aucune plage), texte du courriel du code, activation de la synchro TAKATAK, option de la décision 21.

## 2026-11-12 (fin de journée) — Claude (Anthropic) : PR #62 fusionnée et vérifiée en direct

- **Fusionnée** par le propriétaire (03dfe0e), déployée (Deploy réussi), puis éprouvée sur r2nette.ca dans un navigateur réel avec un vrai code reçu par courriel : la carte « Autoriser l’accès » apparaît à chaque connexion (même quand TAKATAK a déjà approuvé R2NETTE) puis ramène à la page quittée ; le lien « Compte » ouvre `/account` ; `/auth` et `/login` (déjà connecté) mènent au compte ou à `returnTo` ; une adresse de retour piégée (`https://r2nette.ca//evil.example`, `/\evil.example`, `//evil.example`) reste sur le site ; « Se déconnecter » met fin à la session ; les quatre choix de l’aide ouvrent la réservation ; les étiquettes d’onglets tiennent de 320 à 820 px (FR et EN).
- **Toujours bloqué, côté propriétaire** : (1) réservation en ligne impossible à l’étape adresse (502 `ROUTES_NO_ROUTE`, voir plus bas) et aucune plage horaire dans les 30 prochains jours ; (2) texte du courriel du code : `docs/HUB_EMAIL_PASTE.md` ; (3) décision sur la règle de réclamation du profil (décision 21) ; (4) suppression douce des adresses (optionnelle).
- **Méthode** : parcours en direct avec Playwright (scripts de la session, non versionnés), code lu dans la boîte du propriétaire via l’outil Gmail et jamais enregistré ; aucune réservation créée en production.

## 2026-11-12 (soir) — Claude (Anthropic) : carte « Autoriser l’accès » à chaque connexion, lien Compte, courriel du code

- **Carte d’autorisation à chaque connexion** (décision 22) : après le code (ou Google), le client voit toujours la carte « Autoriser l’accès », puis revient à la page qu’il avait quittée. Avant, un client déjà connu du centre TAKATAK passait directement et ne la voyait jamais. Quand le centre détient déjà l’approbation, R2NETTE garde l’adresse de fin qu’il a émise dans le cookie chiffré (`approvedRedirect`) et affiche la carte (application R2NETTE, adresse de retour, courriel vérifié, quatre lignes d’accès) ; Autoriser utilise cette adresse, Refuser met fin à la connexion comme un refus du centre.
- **Lien « Compte » du menu** : il pointait vers `/auth` (la page de connexion), donc un client connecté devait se reconnecter. Il va maintenant à `/account` ; `/auth` redirige vers `/account` ; la page de connexion renvoie un client déjà connecté vers `returnTo` ou `/account` ; la page Compte envoie un visiteur non connecté vers `/login?returnTo=/account` (un drapeau `r2n.signInBounce` évite toute boucle).
- **Onglets** : l’onglet allumé prend la largeur de son contenu (étiquettes « Coordonnées », « Confirmer » coupées sur téléphone).
- **Courriel du code** : son texte est un réglage du centre (modèles de courriel Supabase), que ce dépôt ne peut pas changer ; le propriétaire a refusé de donner un jeton Supabase. Texte à coller : `docs/HUB_EMAIL_PASTE.md` (modèles Magic Link et Confirm signup + URL de redirection `https://r2nette.ca/api/v1/auth/takatak/google/callback`). Limite : le nom d’expéditeur « TAKATAK » est un réglage SMTP unique du projet.
- **Audit du site (navigateur réel, copie locale avec données de test)** : chaque bouton et lien de l’accueil, de Commercial, de la connexion, des conditions, de la confidentialité et du compte (ordinateur et téléphone). Trouvé et corrigé : aucun moyen de se déconnecter (nouveau bouton « Se déconnecter » dans Réglages, `POST /api/v1/auth/logout`) ; retirer une adresse liée à une réservation passée ou annulée plantait (500, contrainte `Booking_addressId_fkey`) : l’API répond maintenant 409 `ADDRESS_HAS_HISTORY` (et `ADDRESS_IN_USE` pour un plan récurrent actif) avec un message clair ; « Vous avez 2 ménage à venir » (pluriel, FR et EN) ; ligne « Numéro vérifié : — » vide pour un client sans téléphone ; `id="top"` en double ; quatre choix de l’aide (« Aidez-moi à choisir », « Obtenir un prix », « Trouver une heure », « Mon ménage habituel ») fermaient la feuille d’aide sans rien montrer, car la réservation est dans une fenêtre qui ne s’ouvrait qu’avec « Réserver » : ils ouvrent maintenant la réservation. Vérifié sans défaut : formulaire commercial (connexion requise, puis 201 et « Demande reçue »), « Appelez-moi » (201), fenêtre des témoins, liens et boutons de l’accueil, de la connexion, des conditions et de la confidentialité. Suite possible : suppression douce des adresses (colonne `deletedAt`) pour pouvoir retirer une adresse avec historique ; demande de décision du propriétaire.
- **ALERTE — la réservation en ligne est bloquée en production (constaté le 2026-11-12 10:32 UTC)** : à l’étape adresse, `POST /api/v1/address/select` répond 502 `ROUTES_NO_ROUTE` (« No route to that address. ») pour toute adresse de Montréal (1000 rue Sherbrooke O., 754 av. 36e Lachine, 4000 rue Saint-Denis). La recherche (Places) fonctionne ; c’est le calcul du trajet (Routes API) depuis le point de départ qui ne trouve aucun route. Cause la plus probable : `BUSINESS_ORIGIN_LAT` / `BUSINESS_ORIGIN_LNG` (secrets GitHub › Environments › production, que cet agent ne peut pas lire) mal saisis (signe moins oublié, valeurs inversées) ; sans ces deux valeurs, le code utilise 45.4419, -73.6764 (Lachine). Reste au propriétaire : vérifier ces deux secrets (Montréal ≈ 45.5, -73.6 ; la longitude est NÉGATIVE) ou les vider, puis « Server setup » et « Deploy ». Le code consigne maintenant l’origine utilisée et la réponse de Google (`[places] …`), le client voit un message clair avec le (514) 825-2825, et la validation du déploiement avertit d’une origine hors du Grand Montréal (`implausibleOrigin`, avertissement seulement).
- **Deuxième blocage en production — aucune plage horaire** : `GET /api/v1/availability` renvoie `slots: []` pour chacun des 30 prochains jours (2026-11-13 → 2026-12-12), pour `svc_basic_2x3` et `svc_basic_1x3`. Une copie locale avec deux employés ayant une disponibilité hebdomadaire en renvoie 13 par jour. Cause la plus probable : aucun employé (ou aucune disponibilité) dans la console admin de production. Même après correction de l’adresse, l’étape « Heure » serait donc vide. Reste au propriétaire : créer les employés avec leur horaire dans `/admin` (ou `npm run staff:create`), puis revérifier. Aussi non vérifié en direct : les étapes Coordonnées et Confirmer (inatteignables à cause de ces deux blocages) ; le paiement par carte (Stripe) n’a pas été éprouvé.
- **Sécurité — redirection ouverte corrigée (revue Cursor sur la PR #62, gravité moyenne)** : `https://r2nette.ca//evil.example` a l’origine du site mais le chemin `//evil.example`, que le navigateur lit comme un autre site. Quatre contrôles d’adresse de retour comparaient seulement l’origine : `safeReturn` (connexion en direct, après le code), `safeReturnTo` (ancienne liaison Google), `returnTo()` de la page de connexion et `safeReturnPath` de l’ancien script téléphone. Tous exigent maintenant un chemin commençant par une seule barre oblique (`/^\/[\/\\]/` refusé) ; assistant partagé côté page : `web/src/lib/safe-path.ts` ; tests : `tests/safe-path.test.ts` (33) et un cas de route. Le défaut existait déjà en direct pour la redirection après connexion : l’exploiter demandait à la victime de se connecter via un lien piégé.
- **Preuves** : 879/879 tests, invariants, typecheck ; parcours réel dans Chromium contre une copie locale et un faux centre (30 vérifications : première connexion, deuxième connexion déjà approuvée, Refuser, lien Compte connecté et déconnecté, téléphone et bureau). À refaire en direct après la fusion.

## 2026-11-12 — Claude (Anthropic) : connexion qui aboutit, téléphone retiré, accordéon de réservation

Ordre du propriétaire : après la connexion on revenait à l’écran de connexion ; pas de connexion par téléphone nulle part (r2nette.ca et takatak.ca), seulement courriel et Google ; sur téléphone, les options « équipe et durée » doivent s’ouvrir sous la carte choisie, une à la fois (accordéon). Branche `claude/email-google-only-login`.

- **Cause du retour à la connexion** : l’essai réel du 2026-11-12 (compte du propriétaire) a montré que le code, la carte « Autoriser l’accès » et Autoriser fonctionnaient, puis `link-required` : un ancien profil R2NETTE portait déjà ce courriel et la règle de la décision 19 refusait de le reprendre, sans session. Même impasse possible : case des conditions oubliée (`terms`).
- **Correctif** (décision 21) : le courriel que TAKATAK vient de vérifier réclame le profil existant (`emailAuthSubject`, `emailVerifiedAt`, sessions anciennes révoquées, connexion immédiate, retour à la page d’où l’on vient) sauf si une autre identité TAKATAK le possède. Les conditions se cochent sur la carte pour un nouveau client. Le bloc « Relier TAKATAK » du compte est retiré.
- **Téléphone** : pages `/phone-login`, `/verify`, `/profile` → `/login` ; routes `auth/phone`, `auth/registration`, `auth/google` (liée au téléphone) → 410 sauf `R2NETTE_PHONE_LOGIN=true` ; code mort du téléphone retiré de la page de réservation. Les confirmations SMS facultatives après paiement restent (notifications). Conséquence : un client qui n’avait qu’un téléphone sur son profil, sans courriel, devient un nouveau client à sa première connexion par courriel. takatak.ca : traité séparément (takatak-v1).
- **Accordéon** : jusqu’à 860 px, chaque carte (Ménage de base, Grand ménage, Déménagement…) ouvre ses options juste en dessous, une famille à la fois ; toucher la carte ouverte la ferme ; le défilement tient compte des barres collantes ; cartes ajustées pour 360 px (titre français « Déménagement, tapis et vitres »). Écran large inchangé.
- **Onglets de réservation** : la barre de 4 « phases » (Clean, Home, Time, Confirm) ne suivait pas les vraies étapes (compteur « 4 / 9 », onglet 1 resté allumé aux étapes Produits et Fréquence). Un onglet par étape réelle maintenant, générés depuis la même liste que le compteur (`visibleSteps`) : Ménage, Logement, Produits, Rythme, Adresse, Heure, Coordonnées, Confirmer, Terminé (+ Bienvenue pour un client connecté). L’onglet allumé est celui de l’étape, les précédents sont cochés, les suivants verrouillés tant qu’ils ne sont pas atteints ; toucher un onglet ouvre le contenu de cette étape ; en avant, on passe par les mêmes vérifications que « Continuer » (prix, adresse, créneau). 9 onglets tiennent sur 360 px (seul l’onglet actif a son libellé).
- **Onglet allumé trop étroit (correctif, PR « booking-tab-label-fit »)** : l’essai en direct du 2026-11-12 (navigateur réel, 8 largeurs) a montré que, jusqu’à 860 px, l’onglet allumé était une pastille fixe de 78 à 84 px : « Coordonnées », « Confirmer », « Logement » étaient coupés et le numéro débordait (37 étiquettes coupées en direct). Les étapes 7 à 9 sont derrière la connexion, donc la marche sans connexion ne les montrait pas. L’onglet allumé prend maintenant la largeur de son contenu (`flex:0 0 auto`), la barre défile et garde l’onglet allumé en vue. Mesuré : 0 étiquette coupée à 320, 360, 390, 430 et 820 px, FR et EN.
- **Courriel du code, au nom du site** : r2nette.ca envoie `redirect_to=https://r2nette.ca/api/v1/auth/takatak/google/callback` avec chaque demande de code (le centre répond 200 même si l’adresse n’est pas autorisée : sondé le 2026-11-12) ; le modèle Supabase lit `{{ .RedirectTo }}` et écrit « R2NETTE » pour r2nette.ca, « TAKATAK » ailleurs. Texte prêt à coller dans `docs/TAKATAK_INTEGRATION.md`. Limite : le nom de l’expéditeur (`TAKATAK <noreply@mimt.ca>`) est un réglage unique du projet ; le changer par site demande un « Send Email Hook ».
- **Preuves locales** : tsc OK ; vitest 833/833 sur PostgreSQL 16 UTC ; invariants 34/34 ; build OK ; Chromium (faux centre TAKATAK, vraie base) : ancien profil → `/account` avec session et contexte de réservation, nouveau client → carte des conditions → `/#book`, anciennes sessions révoquées, pages téléphone → `/login`, API téléphone 410 ; accordéon téléphone, tablette étroite, ordinateur.
- **Reste** : PR, CI, fusion, Deploy, essai réel en ligne avec le compte du propriétaire (code lu dans sa boîte, jamais recopié) ; réglages Supabase du propriétaire (modèles de courriel, adresse de retour Google).
- **Mis en ligne et vérifié (PR #60, fusionnée à 02:20 UTC, Deploy 43140924398)** : `/phone-login` → `/login`, API téléphone 410 ; essai réel avec le compte du propriétaire sur téléphone : code reçu, saisi, TAKATAK avait déjà l’autorisation donc retour direct, `/account` (« Bonjour, Matthieu »), cookie de session, contexte de réservation 200, aucune erreur de page. Les onglets par étape et le courriel au nom du site sont dans la PR suivante (branche `claude/booking-step-tabs-brand-email`).
## 2026-11-12 01:35 UTC — Claude (Anthropic) : connexion r2nette.ca en ligne, essai réel

- **En production** : PR #58 fusionnée par le propriétaire (f5b8674) ; CI 43134584807 verte ; Deploy 43134768377 « Deploy verified for commit f5b86740… », `/healthz` et `/readyz` OK. `/api/v1/auth/takatak/config` → `{"configured":true,"google":true}` ; `/login` montre le courriel et Google, plus de bouton TAKATAK sombre ; `google/start` → 303 vers le centre TAKATAK sans `state`.
- **Essai réel (téléphone Galaxy S9+, compte du propriétaire, accord du 2026-11-11)** : code demandé sur r2nette.ca, courriel reçu en 1 s, code saisi (jamais recopié ailleurs) → `email/verify` 200 → carte « Autoriser l’accès » (R2NETTE, `https://r2nette.ca/api/v1/auth/takatak/callback`, 4 accès) → Autoriser 200 → retour du centre sur notre `/callback` → **`/login?takatak=link-required`**, aucune session, aucune erreur de page. Cause attendue (décision 19) : un ancien profil R2NETTE porte déjà ce courriel sans être relié à ce compte TAKATAK ; il n’est jamais pris par simple correspondance de courriel. Le propriétaire se connecte comme d’habitude puis « Relier mon compte TAKATAK » sur `/account` (ce lien passe encore par takatak.ca).
- **Courriel de code en ligne** : sujet « You’ve been invited », en-tête « Join a TAKATAK workspace » puis une section « Code de connexion / Sign-in code » avec le code (fonctionne). Le lien du courriel est cassé : `https://takatak.ca&token_hash=…&type=magiclink` ; takatak.ca attend `{{ .SiteURL }}/auth/callback?token_hash={{ .TokenHash }}&type=magiclink` (takatak-v1 `src/app/auth/callback/route.ts`).
- **Reste** : propriétaire — modèles Magic Link (sujet, texte, lien corrigé) et Confirm signup (`{{ .Token }}`), adresse de retour Google, limites ; essai Google par le propriétaire ; essai avec une adresse neuve ; relier l’ancien profil. Ensuite phase 2 : bouton Google sur takatak.ca (takatak-v1, tableau des agents).

## 2026-11-12 — Claude (Anthropic) : corrections de la revue finale (connexion r2nette.ca)

PR #57 fusionnée par le propriétaire le 2026-11-11 à 19:07 UTC (afa49b0) ; CI 43084202963 verte. **Deploy 43084427769 en échec** pendant la construction de l’image : le téléchargement de la clé PostgreSQL sur postgresql.org a été coupé (`curl: (18)`), sans lien avec le code ; rien n’a été déployé, la production sert toujours l’ancienne page (`/healthz`, `/readyz` OK). Volontairement pas relancé : la revue finale a trouvé un défaut bloquant pour Google.

Branche `claude/takatak-signin-review-fixes` :

- **Google (critique)** : le centre TAKATAK ne renvoie jamais notre `state` (sonde du 2026-11-12 : l’URL envoyée à Google porte l’identifiant du centre) ; notre retour exigeait ce `state`, donc chaque connexion Google réelle finissait sur « expiré ». Désormais : aucun `state` envoyé, retour accepté avec le cookie frais de ce navigateur + PKCE, `error` → « annulé ».
- **Cookie de consentement** : tout le passage est chiffré une seule fois (AES-GCM, tous les champs authentifiés) ; un jeton de 2,4 Ko tient sous la limite de 4 Ko du navigateur ; au-delà de 3 900 octets, refus 503 et session TAKATAK révoquée au lieu d’une boucle « expiré ».
- **Limites** : tous les appels au centre partent du même serveur, donc ses limites par IP valent pour tous nos clients ; plafonds ajoutés par visiteur : vérifications de code 30/h par IP, lecture et décision du consentement 60/h par IP (`SIGNIN_IP_LIMIT`).
- **Clients Google anciens** : un client qui avait lié Google sur `/phone-login` (même identifiant TAKATAK dans `googleAuthSubject`) est reconnu au lieu d’obtenir un second compte.
- **Petits points** : autorisation inconnue du centre (404/410) → 410 `CONSENT_EXPIRED` ; la page revient au début après un refus du centre ; un code collé avec une espace est accepté.
- **Propriétaire, en plus du modèle « Magic Link » et de l’adresse de retour Google** : ajouter `{{ .Token }}` au modèle « Confirm signup » (les adresses neuves le reçoivent si « Confirm email » est actif) ; garder le lien dans les deux courriels (takatak.ca l’utilise ; risque des filtres qui ouvrent les liens noté) ; revoir Authentication › Rate Limits. Détails : `docs/TAKATAK_INTEGRATION.md`.
- **Preuves locales** : voir la PR (tsc, vitest complet sur PostgreSQL 16 UTC, invariants, build, contrôle Chromium contre un faux centre qui, comme le vrai, ne renvoie pas de `state`).

## 2026-11-11 — Claude (Anthropic) : connexion sur r2nette.ca par code courriel ou Google, TAKATAK comme centre

Ordre du propriétaire : se connecter ou créer son compte sur r2nette.ca sans passer par takatak.ca, le compte restant dans TAKATAK (centre de toutes les données), puis l’écran TAKATAK « Autoriser l’accès » affiché sur r2nette.ca. Le bouton sombre « Continuer avec TAKATAK » est retiré (choix du propriétaire). Branche `claude/takatak-embedded-signin` ; spec et plan dans `docs/superpowers/`.

- **Parcours** : `/login` → courriel + code (envoyé par TAKATAK, `create_user`) ou Google (via TAKATAK, PKCE côté serveur) → carte « Autoriser l’accès » avec le texte de TAKATAK (application R2NETTE, adresse de retour, compte, accès demandé, FR/EN) → Autoriser → le `/callback` OAuth existant ouvre la session R2NETTE (mêmes règles de rapprochement, même événement outbox). Refuser → `/login?takatak=cancelled`. Détails et codes d’erreur : `docs/TAKATAK_INTEGRATION.md`, section du 2026-11-11.
- **Sécurité** : le jeton TAKATAK ne va jamais au navigateur ; le passage vers la carte est un cookie httpOnly de 10 min chiffré AES-GCM (`FIELD_ENCRYPTION_KEY`, obligatoire en production) ; l’URL de retour donnée par le centre n’est acceptée que si elle vise notre `/callback` avec l’état du parcours ; la session TAKATAK est révoquée après la décision ; requêtes inter-sites refusées ; limites par courriel et par IP.
- **Preuves locales** : `tsc` OK ; vitest 819/819 sur PostgreSQL 16 en UTC (comme la CI) ; invariants 34/34 ; `vite build` OK ; Chromium contre un faux centre local : téléphone (Galaxy S9+) et 1280 px, FR et EN, Autoriser → session sur `/#book`, Refuser, Google → `/account`, mauvais code, aucune erreur ni débordement. La bannière cookies couvrait « Autoriser » sur téléphone : la page réserve désormais sa hauteur.
- **Reste au propriétaire (tableau Supabase TAKATAK)** : 1) modèle « Magic Link » (le courriel dit aujourd’hui « You’ve been invited — Join a TAKATAK workspace ») → texte fourni dans `docs/TAKATAK_INTEGRATION.md` ; 2) ajouter `https://r2nette.ca/api/v1/auth/takatak/google/callback` aux Redirect URLs pour Google.
- **Suite** : PR → CI → fusion → Deploy → `config` doit répondre `{"configured":true,"google":true}` → essai réel avec le compte du propriétaire (accord du 2026-11-11 ; le code n’est écrit nulle part). Phase 2 : bouton Google sur takatak.ca (takatak-v1, règle du tableau des agents).

## 2026-11-11 — Claude (Anthropic) : réservation mobile (adresse, prix, barre du bas)

Signalé par le propriétaire (captures téléphone) : recherche d’adresse en échec et barre Retour/Continuer flottante au milieu de l’écran.

- **Prix jamais affiché en production** : `POST /api/v1/quotes` → 500 `Quote_serviceOptionId_fkey`. La base de production n’a jamais reçu le catalogue (`ServiceOption` vide) ; `npm run db:seed` ne faisait rien sous vite-node (contrôle `argv[1]`). Correctif : `scripts/seed-catalogue.ts` (upserts seulement, aucune suppression) lancé par le service `migrate` après `prisma migrate deploy` à chaque déploiement ; `db:seed` pointe dessus. Reproduit localement (base migrée sans catalogue : 500/404/500/400 comme en ligne) puis 200 après synchro, deux fois de suite.
- **Barre du bas** : `#nav` était fixé à 82 px du bas (place réservée à la barre de prix, absente à l’étape adresse). Désormais, jusqu’à 999 px : Retour/Continuer collé au bord inférieur, total juste au-dessus (son propre Continuer masqué), « Need help? » au-dessus ; hauteurs mesurées par `syncDock()` (main.ts). Tablettes : barre de prix claire (le total était bleu marine sur fond bleu marine, donc invisible) et dialogue de réservation plein écran comme sur téléphone. Vérifié dans Chromium : 12 cas (iPhone SE, Galaxy S9+, iPad Mini × intégré/dialogue × avec/sans prix) : écart 0 px, aucun chevauchement ; bureau inchangé.
- **Adresse** : la recherche exige `GOOGLE_MAPS_API_KEY` (Places API (New) + Routes API) et `BUSINESS_ORIGIN_LAT/LNG` ; le prix dépend de la distance (20 km inclus, puis par km), donc pas de saisie manuelle sans clé. En attendant, message clair qui renvoie au (514) 825-2825 (FR/EN). Reste au propriétaire : créer la clé et la poser dans GitHub › Environments › production, puis Server setup et Deploy.

## 2026-11-10 16:30 UTC — Claude (Anthropic) : zéro PR ouverte, drill réparé

Sur ordre du propriétaire (« no pull request, no code issue ») :

- **Fusionnées** : #54 (3151da8, drill : binaires PostgreSQL 16 en tête du PATH, le runner Ubuntu 26 prenait pg_dump 18.6) ; #38 (0ca0861, contrôle PGDMP + taille minimale avant envoi/rétention ; les deux sauvegardes sont bien en `--format=custom`) ; #50 (1e70eb5, après fusion de main et correction du cast TS2352 dans `tests/pg-cli.test.ts` ; vitest 786/786 en local sur PostgreSQL 16 UTC).
- **Fermées sans fusion** : #43 CRM (le propriétaire préfère éviter la migration et l’import ; branche conservée, réouvrable), #45 et #17 (notes périmées ; tâches propriétaire de #45 reportées dans la note Drive du jour). **Issue #40 fermée** : disque 79 % (21 Go libres) au Deploy 42847318418.
- **Issues #25 et #48 fermées** sur ordre du propriétaire (« all resolved ») sans que le travail soit fait : les réglages de #25 (Stripe, Twilio, Google Maps + BUSINESS_ORIGIN_LAT/LNG, sauvegardes S3, webhook d’alerte, parcours réel, synchro TAKATAK désactivée) sont repris dans la note Drive du 2026-11-10 ; la mission #48 reste dans le Drive (SPEC A–Z Rapide 2 Nette, signée Taktak).
- **Preuves en production après #50** (Deploy 42854808932) : `/api/v1/integrations/status` public → 404 ; JSON invalide → 400 VALIDATION_ERROR ; `/.env` → 404 « Not found. » ; cookies de déconnexion `HttpOnly; Secure; SameSite=Lax` ; `/`, `/book`, `/login`, `/signup`, `/account`, `/admin`, `/healthz`, `/readyz` → 200 ; bouton TAKATAK visible, clic → takatak.ca/login ; les 24 actions admin et 4 actions crew sont sur `window`. Restore drill 42855338061 sur 1e70eb5 : 11/11 PASS.
- **Reste** : branches fusionnées à supprimer à la main (le proxy refuse la suppression) ; vrai parcours TAKATAK (compte neuf + existant) ; connexion courriel toujours désactivée.

## 2026-11-10 — Claude (Anthropic) : ménage du dépôt

Supprimés sur accord du propriétaire (branche `claude/remove-unused-files`) : `dist/` et `dist-single/` (anciennes sorties Vite, reconstruites par la CI et l’image Docker, désormais dans `.gitignore`), `qa.ts` (script ponctuel du 2026-09-12, remplacé par `tests/`), `booking.html` et `web/prototype-reference.html` (prototypes non construits ni servis), `.agent/CONTINUATION.md` (remplacé par ce fichier). Conservés à la demande du propriétaire : workflows « Install login phone format » et « DNS (MochaHost) ».

## 2026-11-10 — Claude (Anthropic) : bouton TAKATAK masqué en production — résolu

Résolu : PR #52 fusionnée (f3eb9a7), Server setup 42844540901 a copié `TAKATAK_OAUTH_CLIENT_ID`, Deploy 42844918942 ; `configured:true`, bouton visible, le clic mène à takatak.ca/login. Reste : vrai parcours avec un compte TAKATAK neuf et un compte existant.

PR #51 (b032c91) est en production, mais `/api/v1/auth/takatak/config` répond `{"configured":false}` : le bouton reste masqué et `/login` affiche « Sign-in is unavailable ». Cause : le téléversement web de #51 a perdu `.github/` et `.env.example` (16 fichiers au lieu de 18). `server-setup.yml` ne passait donc pas `TAKATAK_OAUTH_CLIENT_ID` à `ci-server-setup.sh`, et Server setup 42840801557 n’a copié que `TAKATAK_SUPABASE_URL TAKATAK_SUPABASE_ANON_KEY`. Correctif : branche `claude/server-setup-takatak-client-id` (accepte un secret ou une variable d’environnement). Reste : CI, fusion, Server setup (le journal doit lister `TAKATAK_OAUTH_CLIENT_ID`), Deploy, puis vérifier `configured:true` et un vrai parcours.

## 2026-11-10 — Claude (Anthropic) : « Continuer avec TAKATAK » (branche, non déployé)

Branche `claude/r2nette-takatak-sso` depuis `main` 73a17e2. TAKATAK devient le compte maître : `/login` et `/signup` envoient le client sur TAKATAK (OAuth 2.1 + PKCE, client public), puis R2NETTE crée ou retrouve sa copie du client et ouvre la session. Liaison d’un ancien compte depuis `/account`. Flux et règles : `docs/TAKATAK_INTEGRATION.md`, décision 19.

Preuves locales : `tsc` OK ; `vitest` 781/781 avec PostgreSQL 16 en UTC (dont `tests/takatak-oauth.test.ts` 15 et `tests/takatak-oauth-db.test.ts` 2) ; invariants 34/34 ; `vite build` OK ; contrôle Chromium 390 px et 1280 px sans erreur ni débordement. Aucune CI GitHub : la session n’avait pas le droit de pousser vers `takatakca/r2neet`.

Fait le 2026-11-10 sur ordre du propriétaire : client OAuth « R2NETTE » créé dans Supabase TAKATAK (id public `8e551e10-b1e1-4cf5-8af9-72fc791b9086`, réponse 302 vers takatak.ca/oauth/consent vérifiée) et variable `TAKATAK_OAUTH_CLIENT_ID` posée dans l’environnement GitHub `production`. Reste : 3) PR, CI, Server setup, Deploy ; 4) vrai parcours avec un compte TAKATAK neuf et un compte existant. Note : `R2NETTE_EMAIL_AUTH_ENABLED` n’est pas copié par Server setup (absent de la liste `settings`), donc le formulaire courriel reste désactivé en production tant qu’il n’est pas posé à la main. Paiement : clés Stripe R2NETTE et Google Maps toujours manquantes en production.

## 2026-10-29 — Codex — assistant OpenAI : parcours premium (branche, non déployé)

PR **46** `feat/email-first-premium-20261029` : connexion courriel avec preuve distincte du téléphone, SMS après paiement positif serveur, dialogue de réservation, paiement scoped/confirmation webhook, commercial avec file opérateur, consentement facultatif, calendrier client et GPS. Audit et blocages : [rapport de reprise](experience/2026-10-29-premium-audit.md). Ne pas confondre la branche et la production ni déclarer photos/signatures/transfert/forfaits/IA tous livrés.

Validation initiale : CI 40843380976 sur 5bb6460, 764 tests passés, migration PostgreSQL et conteneur vérifiés. Audit Chromium simulé mobile/ordinateur, consentement/retrait et corrections de facture documentés dans le rapport ; vérifier la CI du suivi final avant release.

Dernière production revérifiée : `74434524f6b8f9348240be9e13d158d0060566c5`, Deploy 40450497185, job 122011814392, Roll exécuté, probes OK, SHA exact. Le log du 27 octobre signalait encore les fournisseurs non configurés. Nouvelle inscription à activer uniquement après preuve SMTP/Supabase et opt-in protégé ; CI complète et réel parcours requis avant release. PR43 CRM reste distincte. Dépôt non renommé (administration indisponible).


Updated 2026-10-19. On restart read `AGENTS.md`, `WORKLOG.md`, `docs/TASK_QUEUE.md`, `docs/PROJECT_STATUS.md`, `docs/DEPLOYMENT.md`, and `docs/DECISIONS.md` and check GitHub open PRs before new work.

## Redeploy pending — 2026-10-26 (Claude)

- **Production** still runs `1a8de4abe8bf24dc0e5742070590d1fd974efe9b` (Deploy #38855160513), plus the 2026-10-19 login hotfix copied into the running container. `https://r2nette.ca/healthz` and `/readyz` answer OK.
- **Not deployed:** `7d03a38` (#37 streamed S3 upload), `deb7dd2` (#39 pre-pull cleanup), `32181c5` and `38fc9aa` (login phone format and file mode, pushed with `[skip ci]`).
- **Why:** Deploy #38950594071 and #38952711773 failed with ENOSPC; the VPS root disk was 96 GB / 100 % on 2026-10-16. On 2026-10-26 Coolify's docker-cleanup check reports vps1 under its 80 % threshold, and other builds on vps1 succeed, so there is room again.
- **Done:** CI dispatched on `main` `38fc9aa`: run #40351215484 green (typecheck/build, tests, container start, safety invariants). That satisfies the "Require a passing CI run" step of a manual Deploy.
- **Blocked:** the agent was not allowed to start a production deploy. Owner action: merge this PR (push to `main` → CI → Deploy), or Actions › Deploy › Run workflow on `main`.
- **Then verify:** Deploy log shows `Deploy verified for commit <sha>`, `/healthz` and `/readyz` OK, the PR #39 cleanup ran before the pull, and the login page still accepts a 10-digit number.

## Login OTP — 2026-10-19

The Google phone-link page rejected an 11-digit entry with `PHONE_INVALID_LENGTH` before TAKATAK/Twilio was called. A separate live check showed a 10-digit Canadian number is accepted by `POST /api/v1/auth/phone/send` and a wrong code is denied. Branch `fix/phone-otp-entry-20261019` ([PR #41](https://github.com/takatakca/r2neet/pull/41)) tells the customer that no code was sent and why, and keeps the Google-link button labeled “Send verification code” after the error. Do not send OTP codes to company servers. TAKATAK sync stays disabled until receiver PR takatakca/takatak-v1#175 is approved. Disk P0 below still blocks a production roll of this fix.

## CURRENT P0 — disk exhaustion unresolved; PR #38 prepared but NOT deployed

Last verified production: `1a8de4abe8bf24dc0e5742070590d1fd974efe9b`, non-skipped Deploy #38855160513 with `/healthz ok`, `/readyz ok` and exact SHA. PR #37 merged streamed S3 PUT at `7d03a38522d82a45760aeb69e584d468128fad52` and main CI #38950346352 passed, but Deploy #38950594071 FAILED extracting a containerd image layer with `No space left on device`. Do NOT assert PR #37 deployed. PR #38 PGDMP archive validation passed PR CI #38950701808 but should remain OPEN until recovery.

Current branch `chatgpt/contabo-disk-recovery-20261016` and PR #39 modifies `scripts/deploy/remote-deploy.sh`, adds `scripts/deploy/pre-pull-cleanup.sh` and `tests/pre-pull-cleanup.test.ts`. Cleanup runs before pull and after successful promotion; it only deletes old R2NETTE SHA image tags, protecting current/previous/target and other applications/volumes. Last functional branch commit before docs: `cfce52ac848d1bb8e69c61b8962526280a48a7fe`. Actual branch HEAD must be checked after docs commit; CI, merge and production recovery not yet verified. No local SSH, df, Docker prune or actual VPS modifications performed here — reviewed GitHub Actions job log of failed Deploy #38950594071 and source/runbooks. Next exact action: require green PR #39 CI, fix failures, merge; verify non-skipped main deploy and exact SHA/health. If still ENOSPC, no blind retries: authorized server operator must inspect disk and approve any broader selective cleanup. After recovery, merge CI-green PR #38, verify deployment and reconcile docs. Provider issue #25 and TAKATAK receiver gate remain unresolved.

Update on 2026-10-16: PR #39 code was merged as deb7dd2680e1e0f8ae8a59e6a99d7c2576936c52, main CI #38952475969 passed, but Deploy #38952711773 FAILED on ENOSPC. Scoped cleanup removed 0 old R2NETTE tags; `/dev/sda1` 96G/96G, ~550M free. [Issue #40](https://github.com/takatakca/r2neet/issues/40) holds verified incident evidence and read-only operator diagnostic commands. PR #38 now uses the latest main content in its tree and preserves every hotfix; its functional files are scripts/backup.ts, scripts/loop-backup.ts, scripts/backup-validation.ts, tests/backup-validation.test.ts and the disaster-recovery guide. PR #38 remains UNMERGED; do not trigger another doomed image pull before disk recovery. No SSH or privileged server cleanup executed directly by this agent. Next action: authorized disk audit, restore several GB of available disk safely, then verify new deployment of latest main; only then merge PR #38 and verify exact SHA and both probes.

### Historical sections below predate this current incident; prioritize P0 above

## Last completed and deployed task

PR #36 bounded alert webhook delivery to ten seconds; main CI #38854383066 passed and Deploy #38854525800 performed an actual Contabo roll with `/healthz` and `/readyz` OK. PR #34 streamed S3 remote GET SHA-256 verification, non-skipped Deploy #38853464615; PR #35 bounded local backup retention, Deploy #38853994829. All are deployed. Prior authentication, ICS and backup fixes remain intact.

The most recent **exactly verified production** release is `1a8de4abe8bf24dc0e5742070590d1fd974efe9b`. [CI #38855018334](https://github.com/takatakca/r2neet/actions/runs/38855018334) succeeded and the **non-skipped** [Deploy #38855160513](https://github.com/takatakca/r2neet/actions/runs/38855160513) shows `/healthz ok`, `/readyz ok`, `Deploy verified for commit 1a8de4abe8bf24dc0e5742070590d1fd974efe9b`. Don't infer deployment of later branch SHAs from CI alone.

## Current task and scope

Branch `chatgpt/s3-stream-upload-20261016` fixes the S3 upload path that previously used `readFileSync(filePath)` and buffered entire PostgreSQL dumps. `src/workers/object-storage.ts` now first hashes the dump in bounded chunks and then streams a signed PUT with explicit Node fetch `duplex: 'half'`. The unchanged HEAD + signed streamed GET verification must still match remote SHA-256. Files exceeding S3's 5 GiB limit for a single PUT fail with `UPLOAD_TOO_LARGE` (multipart upload is not yet implemented). Added `tests/object-storage-stream.test.ts` with digest equivalence, streamed payload verification, failure and oversized-file cases.

Last functional branch commit before docs update: `8c84a31d824ef3d2e52d4c68525200062fef6c19`. Resolve actual branch HEAD after the docs commit. This task has NOT yet passed CI or been deployed. Do not claim memory-safe uploads in production until a matching non-skipped rollout and health checks pass.

## Files modified in this session

`src/workers/object-storage.ts`, `tests/object-storage-stream.test.ts`, `WORKLOG.md`, `docs/AGENT_HANDOFF.md`, `docs/TASK_QUEUE.md`, `docs/PROJECT_STATUS.md`, `docs/DEPLOYMENT.md`, `docs/DECISIONS.md`, `docs/reservation-system/monitoring.md`.

## Checks actually executed

GitHub API: read all agent continuity documents, main ref, latest CI/deploy summaries and **job log** #38855160513, open PR titles and issue #25, important backup/storage source, test and workflow files. Used GitHub Git tree/commit/ref writes to a new branch. **No local `npm ci`, production database copy, live S3 operation, stripe charge or real SMS authentication was performed.** Next technical validation is GitHub PR CI (TypeScript/build/Prisma/Vitest/security/container), then main CI and non-skipped VPS rollout.

## Known problems, access and security

[Issue #25](https://github.com/takatakca/r2neet/issues/25) remains open: missing protected S3 destination and real restore, alert webhook/delivery, Stripe signed webhook/card policy, Twilio Voice/SMS and phone OTP, Maps/dispatch origin, end-to-end customer/staff acceptance. A real provider account/secure keys are necessary to validate operations; no new billable account or secret has been created. `takatakca/takatak-v1#175` receiver is still unproven; keep TAKATAK sync disabled and tenant boundaries intact. Historical docs PR #17 remains open and outdated. Provider secrets must never appear in GitHub comments/logs/docs.

## Exact next action

1. Open a PR for `chatgpt/s3-stream-upload-20261016`; watch CI, correct TypeScript/Vitest failures on the branch. If CI green and PR mergeable, squash merge to `main`.
2. Verify the resulting main SHA CI, non-skipped Contabo Deploy, and exact `Deploy verified for commit <sha>`, `/healthz`, `/readyz`. Do not mistake a skipped release for a deployment.
3. Update all five continuity files / WORKLOG with actual verified SHA, or move to an independent code task if the provider-dependent P0 acceptance remains blocked. Avoid documentation-only chains if they would cause unnecessary image rollouts.

### Preuve de déploiement de la PR #105 — 25 décembre 2026, 16 h 49 EST

PR #105 fusionnée (`56f686b1`). CI sur main 51852318405 verte; Deploy 51852524193 : « /healthz ok », « /readyz ok », « Deploy verified for commit 56f686b10fdb0cb8b9f4732f63782e95738cfd06 ». Lecture publique ensuite : healthz alive (uptime 82 s), readyz ready.

— Claude Sonnet 5.6, lane C3
