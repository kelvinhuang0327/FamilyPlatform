# ADR 0007: Accounting sanitized rollback result

- Status: accepted
- Date: 2026-07-23

## Context

The trusted Accounting rollback result includes its migration run, household
scope, source fingerprint, source format, audit timestamps, and committed
record counts. A future transport adapter must not receive that raw object or
raw rollback failures, but it must be able to distinguish a newly completed
rollback from an authorized idempotent retry and retain the exact removed-row
counts.

## Decision

`AccountingRollbackView` is the transport-neutral public disclosure contract.
A newly completed or existing rollback contains exactly its status, migration
run identifier, removed transaction count, and removed balance count. An
unknown run is represented only by `status: 'not_found'`.

`projectAccountingRollbackView` is a pure field-whitelist projection for the
raw `rolled_back` and `existing` success variants. It allocates a new object,
preserves the exact identifier and counts, and returns no raw run or migration
metadata.

The session workflow exposes `rollbackMigrationView` by calling its existing
authorization-protected `rollbackMigration` operation. It projects only raw
successes, reduces `not_found` to its status tag, preserves authorization and
scope failures unchanged, and maps a defensive raw rollback failure to the
existing sanitized `accounting_operation_failed` error. Authorization-first
behavior, household isolation, non-enumeration, migration-run-scoped rollback,
and exact-retry idempotency therefore remain unchanged.

The projector and workflow add no filesystem, network, environment, browser,
child-process, or database access. Trusted internal callers may continue using
the raw `rollbackMigration` operation.

## Deferred

The request adapter, HTTP and UI frameworks, database and remote repositories,
authentication, identity, roles, membership persistence, real Backup v2 data,
deployment, and publication remain deferred.
