# R2NETTE — Project status

## 2026-12-26 — #74 — ChatGPT Astra / MATT

PR #107 includes version checks, guarded completion, a client helper and offline storage for pending task edits. The module is not connected to the UI. Full offline checklist access and live acceptance are outstanding.

## 2026-12-05 — Codex coordination : reprise Facebook qualifiée

Les PR #70 (correctif de fiabilité) et #69 (intégration Facebook) sont fusionnées. R2NETTE `main` est maintenant `e377fd2e426f23ba28157dbd7dfc3508ba27da6b`; [CI #47575639239](https://github.com/takatakca/r2neet/actions/runs/47575639239) et [Deploy #47575815076](https://github.com/takatakca/r2neet/actions/runs/47575815076) ont réussi, y compris l'étape Roll VPS. Les sondes HTTP publiques n'ont pas été relues indépendamment dans cette reprise. [Preuves Facebook et limites](FACEBOOK-RELIABILITY-2026-12-05.md). La connexion Meta, les clés Stripe live et les parcours fournisseurs réels restent à certifier; aucun message ni paiement réel n'a été créé par cette revue.

## 2026-10-29 — Codex — assistant OpenAI : parcours premium (branche, non déployé)

PR **46** `feat/email-first-premium-20261029` : connexion courriel avec preuve distincte du téléphone, SMS après paiement positif serveur, dialogue de réservation, paiement scoped/confirmation webhook, commercial avec file opérateur, consentement facultatif, calendrier client et GPS. Audit et blocages : [rapport de reprise](experience/2026-10-29-premium-audit.md). Ne pas confondre la branche et la production ni déclarer photos/signatures/transfert/forfaits/IA tous livrés.

Validation initiale : CI 40843380976 sur 5bb6460, 764 tests passés, migration PostgreSQL et conteneur vérifiés. Audit Chromium simulé mobile/ordinateur, consentement/retrait et corrections de facture documentés dans le rapport ; vérifier la CI du suivi final avant release.

Dernière production revérifiée : `74434524f6b8f9348240be9e13d158d0060566c5`, Deploy 40450497185, job 122011814392, Roll exécuté, probes OK, SHA exact. Le log du 27 octobre signalait encore les fournisseurs non configurés. Nouvelle inscription à activer uniquement après preuve SMTP/Supabase et opt-in protégé ; CI complète et réel parcours requis avant release. PR43 CRM reste distincte. Dépôt non renommé (administration indisponible).


**Verified 2026-10-16** — `takatakca/r2neet`, release branch `main`. The application is running, **but the project is not 100% production-accepted**.

## P0 incident — Contabo disk full

PR #37 (`7d03a38522d82a45760aeb69e584d468128fad52`) passed main CI #38950346352, but Deploy #38950594071 FAILED: no space left on device while extracting a containerd image layer. The most recent verified deployed image remains `1a8de4abe8bf24dc0e5742070590d1fd974efe9b` (CI #38855018334, Deploy #38855160513, probes OK). PR #39 contains targeted pre-pull recovery: remove only obsolete R2NETTE immutable image tags while protecting current, rollback and target, other tenants and volumes. PR #38 PGDMP validation passed PR CI but remains open until disk recovery. Do not report the unverified SHA as live.

Disk cleanup hotfix PR #39 merged at `deb7dd2680e1e0f8ae8a59e6a99d7c2576936c52` with main CI #38952475969 passed, but [Deploy #38952711773](https://github.com/takatakca/r2neet/actions/runs/38952711773) also FAILED: `Removed 0 unused old R2NETTE image tags`, `/dev/sda1` 96G used/96G with only 550M available. [Incident #40](https://github.com/takatakca/r2neet/issues/40) records safe operator disk-inspection steps. No additional automated image pulls should be triggered until storage is available. PR #38 was reconciled to the current main on this branch and must stay OPEN pending disk recovery.

## Last verified production

- Exact deployed SHA: `56cde1b6ddd98be1cb146c9d33fff3d91ca6d51d`.
- [Main CI #38854383066](https://github.com/takatakca/r2neet/actions/runs/38854383066): passed (typecheck/build, tests, safety and container).
- [Non-skipped Contabo Deploy #38854525800](https://github.com/takatakca/r2neet/actions/runs/38854525800): actual VPS roll, `/healthz ok`, `/readyz ok`, `Deploy verified for commit 56cde1b6ddd98be1cb146c9d33fff3d91ca6d51d`. This is the last verified live image until a newer matching release proves otherwise.
- Runtime: Docker Compose at `/opt/r2nette` on Contabo, reverse-proxied by existing Coolify infrastructure; MochaHost retains DNS and email. No fresh functional customer browser smoke was run this session.

## Verified code changes this session

- [PR #34](https://github.com/takatakca/r2neet/pull/34): signed streamed S3 GET verifies actual SHA-256/size against the dump, rejecting equal-length corruption, truncated objects and failed GET. Initial CI failed on a historical HEAD-only test fixture; corrected, PR CI #38853224241 and main CI #38853348818 passed. **[Deploy #38853464615](https://github.com/takatakca/r2neet/actions/runs/38853464615)** verified merge SHA `02b0653cfc33b6472879f7ac38268b3aa4efedb2`.
- [PR #35](https://github.com/takatakca/r2neet/pull/35): local backup retention after successful fresh pg_dump but before S3 failures, with validated 1–365-day setting, no symlink or unrelated-file deletion. PR CI #38853550724, main CI #38853881854 passed; **[Deploy #38853994829](https://github.com/takatakca/r2neet/actions/runs/38853994829)** verified `46fa61d32d1ff8b973d2910f597c5cacd992948a`.
- [PR #36](https://github.com/takatakca/r2neet/pull/36): alert webhooks have a bounded 10-second deadline; hung receivers cannot block failure reporting indefinitely. PR CI #38854212430 and main CI #38854383066 passed; **Deploy #38854525800** verified `56cde1b6`.
- Earlier: PR #26 Unicode-safe ICS; #27 private draft storage; #28 HTTP error hardening; #29 Docker npm recovery; #30 rate-limiter trusted proxy; #32 backup fail-closed and once/day attempts; #33 pg_dump argv password protection. Preserve all prior work.

## Current branch (NOT deployed)

`chatgpt/s3-stream-upload-20261016` replaces the in-memory `readFileSync` backup upload with SHA-256 hashing in a bounded read stream followed by a signed stream PUT; files above the S3 5 GiB single-operation limit fail safely. New `tests/object-storage-stream.test.ts` covers request signature equivalence, streamed bytes, upload errors, and oversized file rejection. This is pending PR CI, merge, and release verification. No real off-host destination has been configured by the change.

The last verified main release is **`e377fd2e426f23ba28157dbd7dfc3508ba27da6b`** (CI #47575639239; Deploy #47575815076; successful VPS roll step). Public health probes were not independently re-read during this review.

## Operational blockers — no false successes

[Issue #25](https://github.com/takatakca/r2neet/issues/25) remains open. Latest deployment still warns that Stripe live keys and signed webhook, Twilio Voice/SMS, Google Maps, dispatch origin, S3 off-host storage, and signed alert webhook are NOT configured. Email-code/password sign-in, TAKATAK consent and customer account access passed live browser acceptance on 2026-11-13; live Google sign-in remains unverified and phone sign-in is intentionally disabled. Real card payments, off-host restore with matching encryption key, worker receipt monitoring, alert delivery and full customer/staff booking acceptance remain unproven. Integrations present in code are not evidence of activation.

The TAKATAK central identity receiver [PR #175](https://github.com/takatakca/takatak-v1/pull/175) merged on 2026-10-16. Its route and HMAC verifier are present in the live V1 production SHA `9f5ead944c27470d872ff144fb4e08102922aaa3`, independently verified by [run #47577798519](https://github.com/takatakca/takatak-v1/actions/runs/47577798519). Runtime `R2NETTE_SYNC_ENABLED`, client ID, webhook secret and valid/invalid signed-event acceptance remain unverified; keep `TAKATAK_R2NETTE_SYNC_ENABLED=false` until runtime 503/401/200 behavior, tenant isolation and idempotency pass. R2NETTE [PR #71](https://github.com/takatakca/r2neet/pull/71) corrects verified-email proof and safely refreshes never-attempted pending profile events; CI #47581086842 passed 961 tests and 34 invariants. The read-only legacy identity preflight must return zero rows before activation; any attempted stale event requires V1-side reconciliation. R2NETTE keeps independent UI and tenant boundaries.

**OTP diagnostics and disk admin tasks (branch `claude/hopeful-clarke-xvwac3`, on main 6754a73, PR open 2026-12-11):** phone sign-in is off on r2nette.ca (decision 21), so the branch no longer touches the login page; it keeps a live probe of the shared TAKATAK Supabase project on `/admin#integrations` (phone sign-in, SMS provider, auto-confirm), GoTrue error-code logging on refused OTP sends, and the Server admin `disk-report` / `disk-reclaim` tasks for the shared Coolify disk. The October ENOSPC incident is closed: Deploy on main succeeds again (latest 43622017001, 2026-11-14).

## Canonical next step

Provision provider credentials **only through protected production environment** (no secrets in GitHub source, issues or chat), verify an actual off-host backup and restored PostgreSQL/MFA data in a scratch environment, confirm alert receipt, then Stripe signed webhook and genuine customer/crew/payment flows. See `docs/TASK_QUEUE.md`, `docs/AGENT_HANDOFF.md`, `docs/DEPLOYMENT.md` and `docs/DECISIONS.md`.
