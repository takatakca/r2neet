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

## Verification and remaining work

Run the PostgreSQL tests matching `job completion` in tests/postgres.test.ts on
an isolated migrated test database. They cover both roles, retries, failed
history writes, assignment removal, stale updates and concurrent completion.
The interface, templates, offline storage and production acceptance remain outside
this API change. Keep #74 open.
