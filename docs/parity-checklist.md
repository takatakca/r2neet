# Job checklists — issue #74, PR #107

26 December 2026 — ChatGPT Astra / MATT

## API scope

Dispatch can add one item with POST `/api/v1/admin/bookings/:id/checklist`.
Supply a trimmed, nonempty label of at most 200 characters and an optional boolean
`required` flag. It defaults to true. Each new item starts unchecked.

Both dispatch and the assigned cleaner can list items with GET on their own route
and mark or unmark an item with PATCH on the same route plus `/:taskId`.

- Dispatch uses `/api/v1/admin/bookings/:id/checklist`.
- Assigned staff use `/api/v1/crew/jobs/:id/checklist`. Identity comes from the session.
- PATCH requires a boolean `completed` and the nonnegative integer `expectedVersion` seen when editing.

## Synchronization

Each task starts at version zero. An actual change advances the version once.
Retrying the last change after a lost response preserves its timestamp and
version. A delayed change cannot overwrite a more recent edit, including a
check followed by an uncheck. The server returns HTTP 409 and
`TASK_VERSION_CONFLICT` for a stale write. A missing version returns HTTP 400.

The client helper `syncChecklistTask` reads the latest list once on a version
conflict and returns it for review. It never automatically resubmits a stale
edit. Keep the original version with the user's intent until they review the
new state. A locked job stays locked. No automatic offline queue is enabled.

Items belong to a single booking. No items are created automatically. Optional
tasks and empty lists do not prevent completion. An outstanding required task
returns HTTP 409 with `CHECKLIST_INCOMPLETE` and leaves both status and history
unchanged. Edits lock the booking row, so completion and unchecking cannot both
succeed. Completed checklists remain readable and locked.

## Offline pending edits

The opt-in module in `web/src/lib/checklist-offline.ts` stores one pending
completion choice per account, role, booking and task. It does not download or
cache a checklist. Reopen a known task to recover its pending edit. This module
has no UI, background worker, automatic replay or session side effects.

Use a stable opaque account key from the authenticated staff context. Never
supply a cookie, email, display name or shared fallback. Confirm the active
account, role and assignment again before offering an edit for synchronization.
The SHA-256 lookup key separates scopes within the browser. It is neither
encryption nor a substitute for server authorization. Only a random edit ID,
the original version and a boolean are stored as the value.

1. Await `savePending(account, role, task, completed)`. Report success only after
   commit. When updating an existing intent, pass its edit ID as the fifth
   argument. A stale tab must reread the pending edit before attempting a change.
2. On reconnection call `recoverPending(account, role, task)`. Use the returned
   `observed` and `completed` in an explicit `syncChecklistTask` call. A refreshed
   task may have a later version, which must never replace the offline version.
3. Remove the matching edit with `removePending(account, role, task, editId)`
   after confirmed success or explicit discard. A false result means that the
   entry is missing or newer. Leave it alone. Network errors and conflicts keep
   the pending intent. After reviewing a conflict, discard the previous intent
   explicitly before recording a new decision on the fresh version.

IndexedDB requires a supported browser and a secure context for the Web Crypto
calls. Storage can be blocked, cleared or evicted. No fallback stores customer
data elsewhere. Unacknowledged edits persist until removed or evicted. Resolve
shared-device retention and identity binding before enabling the controls.

Run `node scripts/verify-checklist-offline.mjs` with Playwright Chromium or set
`CHROMIUM_PATH` to an installed Chromium executable. The script uses a temporary
profile and synthetic data. It checks a full restart, disconnected reads and
writes, stored fields, account boundaries, competing tabs and delayed receipts.

## Verification and remaining work

Run the PostgreSQL tests matching `job completion` in tests/postgres.test.ts on
an isolated migrated test database. They cover both roles, retries, failed
history writes, assignment removal, stale updates and concurrent completion.
The interface, templates, full offline page access and production acceptance remain outside
this API change. Keep #74 open.
