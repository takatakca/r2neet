# R2NETTE — Task queue

## 2026-12-26 — #74 — ChatGPT Astra / MATT

Check the latest #107 head and migration in isolation. Keep #74 open for UI approval and the remaining business modules. Confirm a non-VPS2 target, available rollback image and exclusive deployment slot before any rollout.

## 2026-12-05 — Codex coordination : reprise Facebook qualifiée

Correctif de la PR #69 sur `codex/facebook-durable-20261205` : reprise durable, réservation PostgreSQL avant réponse, accusés incertains conservés, lectures Lead Ads bornées et protégées contre les anciens workers, lots complets et dates vérifiées. Revue indépendante terminée; **959/959 tests sur PostgreSQL 17.11, zéro ignoré, 34/34 invariants**, seuils de couverture, typage, builds et concordance migrations/schéma réussis. [Preuves et limites](FACEBOOK-RELIABILITY-2026-12-05.md).

Suite : CI exacte, intégration de la correction à #69 puis candidat complet vers main; après publication, recevoir le vrai Roll et le SHA public. La connexion Meta, les clés Stripe live et les parcours réels restent à certifier. Aucun message ou paiement réel créé par cette revue.

## 2026-10-29 — Codex — assistant OpenAI : parcours premium (branche, non déployé)

PR **46** `feat/email-first-premium-20261029` : connexion courriel avec preuve distincte du téléphone, SMS après paiement positif serveur, dialogue de réservation, paiement scoped/confirmation webhook, commercial avec file opérateur, consentement facultatif, calendrier client et GPS. Audit et blocages : [rapport de reprise](experience/2026-10-29-premium-audit.md). Ne pas confondre la branche et la production ni déclarer photos/signatures/transfert/forfaits/IA tous livrés.

Validation initiale : CI 40843380976 sur 5bb6460, 764 tests passés, migration PostgreSQL et conteneur vérifiés. Audit Chromium simulé mobile/ordinateur, consentement/retrait et corrections de facture documentés dans le rapport ; vérifier la CI du suivi final avant release.

Dernière production revérifiée : `74434524f6b8f9348240be9e13d158d0060566c5`, Deploy 40450497185, job 122011814392, Roll exécuté, probes OK, SHA exact. Le log du 27 octobre signalait encore les fournisseurs non configurés. Nouvelle inscription à activer uniquement après preuve SMTP/Supabase et opt-in protégé ; CI complète et réel parcours requis avant release. PR43 CRM reste distincte. Dépôt non renommé (administration indisponible).


Reviewed: **2026-10-16**. Continue from `AGENTS.md`, `WORKLOG.md` and `docs/AGENT_HANDOFF.md`; no fake provider readiness.

| Priority | Work | State | Acceptance |
| --- | --- | --- | --- |
| P2 | Contabo disk full; restore safe image deployment | RESOLVED on the server (Deploy on main succeeds again since 2026-10-26; latest 43622017001 on 2026-11-14); Server admin `disk-report` / `disk-reclaim` on branch claude/hopeful-clarke-xvwac3 for the next time | Reclaim old R2NETTE SHA images only, preserve current/rollback, other apps and all volumes; verify actual roll |
| P1 | PostgreSQL dump PGDMP header/size guard | PR #38 OPEN, conflict reconciled and CI rerun pending, deployment blocked by #40 | Both manual and scheduled archive validation before off-host upload or retention |
| P0 | Real Stripe keys and signed webhook | BLOCKED: protected provider configuration | Server amount + tax, idempotent signed event, real state and refund end-to-end |
| P0 | Off-host S3 account, alerts and recovery | BLOCKED: provider choice/secure credentials | Actual PUT/HEAD/GET digest, object retention, scratch restore with FIELD_ENCRYPTION_KEY, alert receipt |
| P2 | Twilio/Supabase real phone authentication | DORMANT: phone sign-in is off by owner order (decision 21, `R2NETTE_PHONE_LOGIN` unset); if re-enabled, Phone provider + Twilio must be on in the shared TAKATAK Supabase project (takatak-v1 #141) | `/admin#integrations` live probe READY, then one real handset SMS login/sign-up recorded in #25; no production bypass |
| P1 | PR #75: booking readiness, sync preflight, OTP probe, disk tasks | PR #75 OPEN, CI green on db9c7c3; later commits re-run on push | `/admin#cutover` shows the exact booking blocker and the sync go/no-go; `npm run sync:takatak-preflight`; owner/TAKATAK merges |
| P0 | TAKATAK signed receiver and tenant-scoped sync (TAKATAK-owned switch) | Receiver PR #175 is merged and its route/HMAC verifier are present in live V1 SHA `9f5ead944c27470d872ff144fb4e08102922aaa3`, verified by run #47577798519. Runtime flag/client/secret and signed-event acceptance remain unverified. R2NETTE PR #71 adds verified-email proof and safe pending-event refresh; CI #47581086842 is green (961 tests, 34 invariants). Sender remains disabled. | Verify receiver runtime 503/401/200 behavior, valid signed acceptance, tenant isolation and idempotency; configure protected credentials, run backfill while off, require read-only legacy identity preflight to return zero rows, reconcile affected source profiles on V1, then enable only with evidence. |
| P1 | Google Maps + verified dispatch origin | BLOCKED: production key/coordinates | Real address and dispatch behaviors with failure handling |
| P1 | Customer, staff, recurrence, booking and payment smoke | TODO: controlled real-provider acceptance | FR/EN mobile/desktop, quote and slot, access scopes, cancel/reschedule, payments, workers |
| P1 | Verify operational alerting, worker history and recovery key custody | TODO: operator live test | Owner receives test incident and sees actual worker successes/failures |
| P2 | Review historical PR #17 | OPEN, unrelated 2026-10-08 rollout notes | Retain history without replacing newer evidence |
| P2 | Keep five agent docs and WORKLOG current | ONGOING | Correct latest SHA, non-skipped deployment proof and next action |

| P1 | Bound database dump upload memory for large PostgreSQL backups | IN PROGRESS: chatgpt/s3-stream-upload-20261016 | Signed two-pass streamed PUT, 5 GiB single-PUT limit and streaming regression tests; CI/roll pending |

## Completed and deployed

- PR #34 S3 streamed remote SHA-256 verification, CI #38853348818, Deploy #38853464615 (`02b0653c`).
- PR #35 safe local fallback retention after fresh dump even on off-host failure, CI #38853881854, Deploy #38853994829 (`46fa61d3`).
- PR #36 bounded alert webhook timeout, CI #38854383066, Deploy #38854525800 (`56cde1b6`).
- PR #33 pg_dump argv secret protection; #32 fail-closed backup and one-per-day failed attempts; #30 trusted-proxy client throttling; #29 Docker bounded retries; #28 structured HTTP errors; #27 private draft storage; #26 Unicode ICS.

**Never claim operational completion from green code CI alone; provider provisioning and real acceptance remain blocked until actual proof.**
