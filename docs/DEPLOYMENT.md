# R2NETTE — Verified production and deployment runbook

## 2026-12-26 — #74 — ChatGPT Astra / MATT

PR #107 adds 20261226185000_booking_tasks and 20261226190000_booking_task_version. Apply both before serving the new API. Avoid mixed writers. Each PATCH must carry the observed version. Keep the table on application rollback. Older code cannot enforce required tasks, so pause task edits and completion during a rollback and reconcile pending tasks before resuming. Verify the target, previous image and exclusive deployment slot before rollout. Verify the served SHA against main afterwards.

## 2026-12-05 — Codex coordination : reprise Facebook qualifiée

Correctif de la PR #69 sur `codex/facebook-durable-20261205` : reprise durable, réservation PostgreSQL avant réponse, accusés incertains conservés, lectures Lead Ads bornées et protégées contre les anciens workers, lots complets et dates vérifiées. Revue indépendante terminée; **959/959 tests sur PostgreSQL 17.11, zéro ignoré, 34/34 invariants**, seuils de couverture, typage, builds et concordance migrations/schéma réussis. [Preuves et limites](FACEBOOK-RELIABILITY-2026-12-05.md).

Suite : CI exacte, intégration de la correction à #69 puis candidat complet vers main; après publication, recevoir le vrai Roll et le SHA public. La connexion Meta, les clés Stripe live et les parcours réels restent à certifier. Aucun message ou paiement réel créé par cette revue.

## 2026-10-29 — Codex — assistant OpenAI : parcours premium (branche, non déployé)

PR **46** `feat/email-first-premium-20261029` : connexion courriel avec preuve distincte du téléphone, SMS après paiement positif serveur, dialogue de réservation, paiement scoped/confirmation webhook, commercial avec file opérateur, consentement facultatif, calendrier client et GPS. Audit et blocages : [rapport de reprise](experience/2026-10-29-premium-audit.md). Ne pas confondre la branche et la production ni déclarer photos/signatures/transfert/forfaits/IA tous livrés.

Validation initiale : CI 40843380976 sur 5bb6460, 764 tests passés, migration PostgreSQL et conteneur vérifiés. Audit Chromium simulé mobile/ordinateur, consentement/retrait et corrections de facture documentés dans le rapport ; vérifier la CI du suivi final avant release.

Dernière production revérifiée : `74434524f6b8f9348240be9e13d158d0060566c5`, Deploy 40450497185, job 122011814392, Roll exécuté, probes OK, SHA exact. Le log du 27 octobre signalait encore les fournisseurs non configurés. Nouvelle inscription à activer uniquement après preuve SMTP/Supabase et opt-in protégé ; CI complète et réel parcours requis avant release. PR43 CRM reste distincte. Dépôt non renommé (administration indisponible).


Snapshot: **2026-10-16**. Canonical instructions: [Contabo runbook](deployment/contabo-runbook.md) and [disaster recovery](reservation-system/disaster-recovery.md).

## P0 deploy failure / recovery path

Deploy #38950594071 for SHA `7d03a38522d82a45760aeb69e584d468128fad52` FAILED on Contabo ENOSPC (containerd overlayfs layer extraction). Repeated image pull did not resolve the issue. Do not delete PostgreSQL or Coolify volumes, and do not use global `docker system prune --volumes`. Hotfix PR #39 runs conservative R2NETTE-only old image cleanup BEFORE pull, keeping current and previous images, and other sites untouched. CI and successful actual rollout must be proven; if cleanup cannot free enough space, stop blind retries and request authorized operator storage inspection. Last verified SHA is `1a8de4abe8bf24dc0e5742070590d1fd974efe9b`, Deploy #38855160513.

[Deploy #38952711773](https://github.com/takatakca/r2neet/actions/runs/38952711773) also FAILED after PR #39 target-only cleanup found zero obsolete R2NETTE image tags. Disk `/dev/sda1` showed 96G full with ~550M free. Follow [incident #40](https://github.com/takatakca/r2neet/issues/40) for read-only operator diagnostics; do not delete volumes or other tenants' images. PR #38 is conflict-reconciled but deliberately NOT merged while this P0 blocker remains.

## Last verified Contabo release

- Actual deployed immutable image SHA: `e377fd2e426f23ba28157dbd7dfc3508ba27da6b`.
- [Main CI #47575639239](https://github.com/takatakca/r2neet/actions/runs/47575639239): completed SUCCESS on the exact SHA.
- [Deploy #47575815076](https://github.com/takatakca/r2neet/actions/runs/47575815076): completed SUCCESS; the job's `Roll the VPS to that image` step succeeded for the exact main SHA. Public `/healthz` and `/readyz` were not independently re-read during this review.
- This supersedes the historical October release references below; retain those run records as history, not as the current deployed SHA.

## Real environment and release rules

GitHub `main` triggers CI and then SHA-tagged Docker Compose Deploy on the Contabo VPS under `/opt/r2nette`, with an existing Coolify reverse proxy. MochaHost handles DNS and email, not the application. No Docker image `:latest` and no server-side Node builds on MochaHost. The deploy guard checks the current main SHA to skip obsolete queued rolls.

1. Read `AGENTS.md`, `WORKLOG.md`, five continuity files, open PRs/issues, and actual main SHA before changes.
2. Make a reviewable branch and run GitHub CI: migrations from scratch, TypeScript, Vitest/invariants, container build/start and security safeguards.
3. Merge only green PR. Confirm matching main CI and exact-SHA Deploy log, **including** an executed `Roll the VPS to that image` step, `/healthz ok`, `/readyz ok`, and `Deploy verified for commit <sha>`. A green skipped deployment is not a release.
4. Verify public TLS, actual operation/worker evidence and customer smoke before declaring business acceptance. Track previous known-good SHA for rollback; read the runbook before destructive or recovery commands.

## Latest verified handoff closure

The December 5 main release `e377fd2e426f23ba28157dbd7dfc3508ba27da6b` passed [CI #47575639239](https://github.com/takatakca/r2neet/actions/runs/47575639239) and [Deploy #47575815076](https://github.com/takatakca/r2neet/actions/runs/47575815076), including a successful VPS roll step. The public health probes were not independently re-read during this review.

Pending branch `chatgpt/s3-stream-upload-20261016`: two-pass streaming SHA-256 + signed S3 PUT removes full dump allocation and guards >5 GiB single PUT requests. PR CI, merge and non-skipped VPS roll are still required; never call provider backups operational based only on unit tests.

## Known missing production configuration

The newest deploy still warns: Stripe cards and signed webhook, Twilio Voice/SMS, Maps, dispatch origin, off-host S3 backup and alert webhook have no protected production configuration. Source code defaults to safe degraded behavior. Real S3 restore and alert receipt NOT verified. Real Stripe payment, OTP delivery and full customer/crew booking workflows remain unverified; email-code/password authentication, TAKATAK consent and customer account access passed live browser acceptance on 2026-11-13, while live Google sign-in remains unverified and phone sign-in is intentionally disabled. Issue [#25](https://github.com/takatakca/r2neet/issues/25) owns the remaining acceptance. TAKATAK receiver PR #175 is merged and its route/HMAC verifier are present in the live V1 production SHA `9f5ead944c27470d872ff144fb4e08102922aaa3`, verified by [run #47577798519](https://github.com/takatakca/takatak-v1/actions/runs/47577798519). Runtime `R2NETTE_SYNC_ENABLED`, client ID, webhook secret and positive/negative/tenant/idempotency acceptance remain unverified. Keep TAKATAK event synchronization **disabled** until those checks pass. Protected secrets must not enter source, logs, or chat.

## Disaster recovery

A local PostgreSQL dump is not off-host disaster recovery. Schedule off-host upload, check remote size and streamed SHA-256, then restore to scratch DB and validate booking data, operator MFA and matching `FIELD_ENCRYPTION_KEY`. Preserve retired keys during rotation. Run controlled alert delivery and inspect worker-run records. Do not claim the synthetic CI restore drill proves a production off-host restore. Rollback scripts are described in `docs/deployment/contabo-runbook.md` and `scripts/deploy/`.
