# ADR 0008: Accounting request adapter contract

- Status: accepted
- Date: 2026-07-23

## Context

ADRs 0003, 0005, 0006, and 0007 establish an authorized Accounting workflow
with subject-and-household-bound sessions and sanitized ledger and rollback
views. A future transport must accept untrusted request data without allowing
that data to select an actor, bypass the workflow, or expose raw Accounting
state.

## Decision

`handleAccountingRequest` is the transport-neutral request boundary. It receives
an injected Accounting workflow facade, a trusted context containing an existing
`AccountingActorContext` and optional non-empty request ID, and an untrusted
request value. The trusted actor always remains separate from the request.

The request is an exact `{ operation, payload }` plain-object envelope. It
supports only `start_preview`, `prepare_plan`, `commit_plan`, `read_ledger`, and
`rollback_migration`, each with an exact operation-specific payload. Unknown
keys, class instances, arrays, empty identifiers, invalid currency mappings, and
actor or request-context fields in payloads fail before any workflow call.

The adapter calls only the injected workflow facade. Ledger requests use
`readLedgerView`, and rollback requests use `rollbackMigrationView`; neither raw
operation is available through the injected dependency type. Existing sanitized
success values are returned unchanged inside `{ ok: true, data }`. Stable
workflow failures are collapsed to non-sensitive adapter error codes, rollback
`not_found` is indistinguishable from an unavailable session, and unexpected
exceptions become `internal_error` without messages or stacks. A valid trusted
request ID is echoed on both success and failure.

The adapter does not mutate context or request values. It has no HTTP,
framework, filesystem, network, environment, browser, child-process, database,
telemetry, or request-persistence behavior.

## Deferred

HTTP and UI frameworks, authentication and identity adapters, roles and
membership persistence, durable request or session storage, pagination,
telemetry, real Backup or financial data, deployment, and publication remain
deferred.
