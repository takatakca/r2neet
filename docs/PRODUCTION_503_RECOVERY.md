# R2NETTE production HTTP 503 recovery runbook

**Status:** operator procedure; not evidence of recovery  
**Prepared:** 2026-12-13 America/Toronto  
**Scope:** restore the existing R2NETTE production resource on the existing Coolify server.  
**Safety:** no DNS changes, secret changes, database changes, purchases, customer actions, or changes to other applications are authorized by this runbook.

## Incident evidence and working hypothesis

The latest repository evidence is the read-only production report recorded in [PR #76](https://github.com/takatakca/r2neet/pull/76), updated 2026-12-14 03:06 UTC (2026-12-13 22:06 America/Toronto). It reports Coolify fallback HTTP 503 for `r2nette.ca` and `www.r2nette.ca` on `/`, `/healthz`, `/readyz` and API routes. It also reports `takatak.ca` returning 503 on the same server while `mimt.ca` returned 200. The report records DNS A as `31.220.96.134`. These are reported observations, not a new live probe by this runbook author.

The fallback page text recorded in the report says the domain is not configured on a Coolify resource, or DNS points to another server. Coolify documentation explains that its proxy fallback can occur when a route is unavailable, including stopped, deploying, or unhealthy resources; maintenance mode can also intentionally return 503. Therefore the cause is **not yet proven**. Candidate causes include maintenance mode, stopped/unhealthy container, missing/incorrect domain route, port/health-check mismatch, proxy/network state, or DNS divergence.

## Guardrails

1. Keep this an R2NETTE-only recovery. Do not edit, restart, redeploy, stop, or clean up other tenant resources.
2. Do not change DNS, MX, nameservers, TLS settings, application secrets, database credentials, or environment variables during initial diagnosis.
3. Do not run `docker system prune`, `docker volume prune`, global image cleanup, `docker compose down`, or any command that removes volumes or other applications' images/containers.
4. Do not merge PR #75 or #76 as an outage fix. PR #75 is an open application change; PR #76 is a notes-only report. Neither proves the cause of the current 503.
5. Do not redeploy a new code SHA as the first response. The last recorded known-good production SHA is `6754a73b4c16798edacd918976735c7fa674b9b4`, with successful Roll VPS run `47590771587`. Verify the current resource/image before acting.
6. Stop if Coolify access, server identity, resource ownership, current image, database health, or rollback image cannot be established.

## Phase 1 — independent external classification (read-only)

From a machine outside the VPS, record timestamp, HTTP status, final URL, response title/body classification, and TLS result for:

| Request | Expected acceptance after recovery |
|---|---|
| `https://r2nette.ca/` | 200; R2NETTE application, not Coolify fallback |
| `https://www.r2nette.ca/` | 301 to canonical apex, then 200 |
| `https://r2nette.ca/healthz` | 200 with the application's documented alive response |
| `https://r2nette.ca/readyz` | 200 with the application's documented ready response |
| `https://r2nette.ca/api/v1/health` | 200 with application health response |
| `http://r2nette.ca/` | 301 to HTTPS |

Record results; do not treat a search-engine cached page or a previous report as a current test. A 503 response whose body is the Coolify fallback is a proxy/routing symptom, not an application-level health result. A different 503 body may be emitted by the application and must be diagnosed from application logs.

## Phase 2 — Coolify resource inspection (read-only first)

1. Sign in to the existing Coolify instance using the owner's authorized account. Confirm the selected server is the server that owns R2NETTE production; do not assume a server from a domain label.
2. Open the R2NETTE application resource. Record resource name, server name, configured domains, current deployment/release identifier, current image tag/digest if shown, status, last deployment result, and last health-check result. Do not copy secrets into the report.
3. Check the resource's **Maintenance Mode** setting. If it is On, confirm with the owner whether maintenance was intentional before disabling it. Do not disable a deliberate maintenance window.
4. Check whether the resource is Running/Healthy, stopped, deploying, or unhealthy. Inspect the latest failed deployment and container health-check output. Preserve relevant timestamps and non-secret error messages.
5. Verify the R2NETTE domain list contains exactly the intended hostnames `r2nette.ca` and `www.r2nette.ca` on the correct R2NETTE resource. Look for duplicate ownership or stale routes on another resource, but do not edit other resources.
6. Verify the configured internal application port and protocol match the port on which the application actually listens inside its container. Verify the health-check path and expected response match the application's documented `/healthz` behavior.
7. Inspect the selected server's proxy status and recent proxy logs. Check whether the R2NETTE router/service is present and whether the proxy can reach the R2NETTE container on its Docker network. Do not restart the shared proxy during diagnosis.

## Phase 3 — choose the smallest corrective action

### A. Maintenance mode is On

- Confirm with the owner that the maintenance window is over.
- Disable maintenance only on the R2NETTE resource.
- Re-run the Phase 1 request matrix.
- If the fallback 503 remains, continue to B–D; do not call this fixed.

### B. R2NETTE container is stopped or unhealthy

- Read the container's health-check output and application/deployment logs first.
- Confirm the expected image and release SHA, and verify database connectivity/readiness from the application's existing health checks.
- If the known-good R2NETTE image is present and the owner approves, start/redeploy **only the R2NETTE resource** using the existing known-good release. Do not change code, secrets, database schema, or unrelated services.
- If the known-good image is unavailable, the database is unhealthy, or the failure points to disk/storage exhaustion, stop and escalate. Do not attempt global cleanup. Use the existing R2NETTE-only disk-report procedure before any cleanup proposal; review every candidate and protect current, rollback, target, other-tenant images, Coolify containers and all volumes.
- After the resource starts, wait for its health check to pass, then run Phase 1 again.

### C. Container is healthy but Coolify fallback 503 remains

- Re-check the domain mapping on the R2NETTE resource, duplicate host ownership, internal port/protocol, generated route/service labels, and proxy-to-container network attachment.
- Correct only the R2NETTE resource's verified domain/port setting. Save and redeploy only that resource if Coolify requires it to regenerate the route.
- If the proxy lacks the R2NETTE network, capture current proxy configuration and logs first. A proxy restart can affect every application on that server; obtain explicit owner approval and plan a maintenance window before any shared-proxy action. Never switch proxy type as a troubleshooting experiment.
- Re-run Phase 1. If still failing, preserve logs and escalate rather than trying unrelated settings.

### D. DNS differs from the known configuration

- The latest repository report records A `r2nette.ca → 31.220.96.134`. Independently inspect authoritative A, AAAA and www records.
- If they still match the intended production endpoint, make no DNS change.
- If they differ, capture the current zone and identify the authoritative DNS provider and intended record values from owner-controlled records before proposing a correction. Do not edit MX, mail routing, nameservers, or unrelated records. Require owner approval before changing DNS.
- Re-run Phase 1 after propagation; record resolver, timestamp and observed values.

## Phase 4 — recovery acceptance

Do not mark the incident resolved until all are true:

- [ ] R2NETTE resource is Running and Healthy in Coolify.
- [ ] Maintenance mode is Off, unless an explicitly approved maintenance window remains active.
- [ ] `r2nette.ca` serves the R2NETTE application over HTTPS (200).
- [ ] `www.r2nette.ca` redirects to the canonical apex and then serves the application.
- [ ] `/healthz`, `/readyz`, and `/api/v1/health` return the documented healthy responses.
- [ ] The deployed image/release SHA is recorded and matches the intended release.
- [ ] No unrelated application or shared service was changed.
- [ ] Logs show no continuing route, health-check, or startup failure.
- [ ] A second external check after a short observation interval still passes.

Attach the timestamped request matrix, Coolify resource status, deployment identifier/SHA, and non-secret health/proxy evidence to the incident record.

## Phase 5 — separate post-recovery blockers

Restoring the website does **not** certify booking or business readiness. Track these separately:

- **Booking capacity:** issue [#73](https://github.com/takatakca/r2neet/issues/73) remains open. Historical checks found empty slots for `svc_basic_1x3`; verify actual availability only after production is healthy and the owner has configured staff/hours.
- **Payment:** issue [#74](https://github.com/takatakca/r2neet/issues/74) records `configured:false` and `PAY_LATER`. Do not enable or test a live charge without owner-provided live credentials and explicit authorization.
- **Facebook/Meta:** PR [#76](https://github.com/takatakca/r2neet/pull/76) records `503 INTEGRATION_NOT_CONFIGURED`. This is a separate integration configuration, not the root website 503.
- **TAKATAK sync:** keep the sender disabled until the documented signature, tenant, idempotency, backfill and legacy identity preflight passes.
- **Promotions/catalogue:** preserve the existing Basic $15 and Deep $20 first-booking offers and the disabled legacy offers until owner review; do not alter prices during outage recovery.

## Owner execution checklist

1. [ ] Confirm authorized Coolify access and identify the R2NETTE resource/server.
2. [ ] Perform Phase 1 external checks and save timestamped results.
3. [ ] Inspect maintenance mode, container health, deployment/image, domain/port and proxy logs.
4. [ ] Select the matching corrective branch A, B, C or D; make only the smallest R2NETTE-scoped change.
5. [ ] Re-run the full acceptance matrix twice.
6. [ ] Record the exact deployed SHA, successful health results, and any remaining booking/payment/integration blockers.
7. [ ] Only after recovery, resume the separate booking-capacity acceptance in issue #73.

**Current status:** blocked pending an authorized operator's read-only Coolify inspection. No production setting or resource was changed by preparing this runbook.
