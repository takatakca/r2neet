# R2NETTE — SPEC A–Z / Housecall Pro parity ledger

Updated: 2026-12-06 — Taktak

## Live read-only probe (2026-12-06, this session)

- `GET https://r2nette.ca/healthz`: HTTP 200, `status=alive`.
- `GET https://r2nette.ca/readyz`: HTTP 200, `status=ready`.
- `GET https://r2nette.ca/api/v1/payment-config`: HTTP 200, `configured=false`, `publishableKey=null`, `defaultPaymentPolicy=PAY_LATER`.
- `GET https://r2nette.ca/api/v1/facebook/webhook`: HTTP 503, `INTEGRATION_NOT_CONFIGURED`.
- `GET https://r2nette.ca/api/v1/availability?serviceOptionId=svc_basic_1x3&date=2026-12-07`: HTTP 200, `slots=[]`.

These are direct public HTTP reads, not an authenticated customer/staff booking. The current production served SHA was not exposed by these endpoints and is not newly certified by this probe. Do not call Stripe, Meta, email, staff or booking providers configured based on health/readiness alone.

This is an evidence ledger, not a claim of full parity or production acceptance. “Present in code” does not mean provider-connected or operational. Production claims require current live evidence.

## Production acceptance gates

| Area | Evidence at handoff | State / next proof |
|---|---|---|
| Release | Main SHA 6754a73b4c16798edacd918976735c7fa674b9b4; CI 47590633837; Deploy 47590771587 exact VPS Roll | Last documented successful release; re-read public probes and exact served SHA |
| Public quote | FR mobile + EN desktop; $120.00 subtotal + $6.00 GST + $11.97 QST = $137.97; flow reaches login | Verified in 2026-12-06 Drive note; does not prove booking |
| Address/route | Longitude correction merged in #72 | Real authenticated address/route selection still unproven |
| Capacity | #73: 14 dates returned slots:[] for svc_basic_1x3; Dec 7 still empty in 10:20 note | BLOCKED pending actual staff availability/skills/assignments and dispatch hours; never fabricate staff or slots |
| Customer auth | Email-code/password + TAKATAK consent/account previously accepted live; config:true/google:true | Google sign-in is not proven by config; fresh real sign-in acceptance remains |
| Stripe | payment-config configured:false; PAY_LATER | Owner must identify R2NETTE Stripe account and provide LIVE credentials/webhook securely; no existing key may be deleted, expired, rotated or renewed |
| Facebook | Signed webhook and durable queue implemented; 503 INTEGRATION_NOT_CONFIGURED in latest Drive note | Owner must connect Meta Page/app, protected credentials, permissions and Live review; do not send a real message without per-item approval |
| SMTP | MochaHost mail domain documented; production SMTP acceptance not proven | Verify configured SMTP transport, sender/domain authentication and receipt; no API email provider |
| Backups / alerts | Backup/restore and alert code exists; off-site destination and alert sink not configured per deploy note | Owner/provider setup plus real PUT/GET digest, restore drill, key custody and alert receipt |
| TAKATAK identity bridge | Outbox/HMAC sender and V1 receiver code exist; activation gates documented | Keep disabled until receiver runtime signature tests, tenant isolation, idempotency, backfill and zero-row legacy preflight pass |
| Twilio | code exists | Owner/provider credentials and verified live delivery required; no purchase/top-up |
| Maps / dispatch origin | route code corrected; protected parameter still flagged | Owner confirms correct real business origin and live key; then route acceptance |

## Direct competitor reviewed: Housecall Pro

Official sources checked 2026-12-06:
- https://help.housecallpro.com/en/articles/9528709-checklists-overview
- https://help.housecallpro.com/en/articles/8448657-using-the-customer-portal
- https://www.housecallpro.com/features/online-booking/
- https://help.housecallpro.com/en/articles/10040275-e-signatures-on-estimates

Verified competitor capabilities include configurable checklist templates and sections; required/optional items; text, pass/flag/fail, single/multi-select and photo fields; per-item notes/comments; attaching checklists to jobs/estimates and PDF sharing; customer portal for upcoming/past jobs, estimates, invoices, invoice payment, booking and appointment-change messages; online booking with real-time availability and reschedule/cancel; estimate e-signatures with signed PDF, signer name, IP and timestamp. These are competitor capabilities, not claims about R2NETTE.

## R2NETTE parity backlog — not yet delivered unless marked otherwise

### In progress / highest priority
- [ ] Persistent per-job checklist templates and snapshots; required vs optional items; server-side atomic completion gate; assigned-staff authorization; audit timestamps. Must not permit completion by editing client state.
- [ ] Checklist item notes, sections, text/select/pass-fail, private photo upload, and printable/exportable PDF.
- [ ] Customer self-service portal parity: appointment history, reschedule/cancel request with policy checks, estimates and approvals, invoice history/payment, secure appointment messages.
- [ ] Estimates → approval/e-signature → job conversion → invoice lifecycle with immutable signed artifact and audit trail.

### Operational product breadth from SPEC A–Z
- [ ] Editable service/material catalogue with server-authoritative prices, permissions, audit history and effective dates.
- [ ] Company profile and operational preferences.
- [ ] Full estimate/job/invoice/report/payroll pipeline.
- [ ] Mobile-first staff shell and calendar views.
- [ ] Safe offline work queue with conflict detection and explicit resolution; never silently overwrite server state.
- [ ] Help centre / Academy and contextual support.
- [ ] TAKATAK Review integration, accounting integration and push consent/preferences.
- [ ] Private job photos, customer signatures and retention/access controls.
- [ ] Recurrence, customer notifications, cancellation/rescheduling policies and operational reporting.

## Safety / release rules
- PostgreSQL only; no MongoDB.
- No purchase, subscription or paid trial.
- No external message, invitation, customer notification or payment without Matt's explicit approval for that specific item.
- SMTP only for email.
- No invented provider credentials, prices, staff, availability, legal terms or customer data.
- Preserve existing Stripe keys; never delete, expire, renew or rotate them.
- No production data mutation or destructive acceptance test.
- A successful unit/CI suite is not proof of a live provider or end-to-end booking.
