# ADR 0009: Accounting request-boundary headless demo

- Status: accepted
- Date: 2026-07-24

## Context

ADR 0008 established `handleAccountingRequest` as the transport-neutral
request boundary in front of the authorized Accounting session workflow. The
existing headless demo (ADR 0004) proves the composition root and the raw
session workflow, but nothing yet proves the request boundary itself end to
end: that an untrusted spoofed request is rejected before any workflow call,
and that a legitimate request sequence — preview, plan, commit, ledger read,
rollback, post-rollback ledger read — succeeds using only the request
adapter, with sanitized disclosure and deterministic, repeatable output.

## Decision

`runAccountingRequestDemo` is a pure, dependency-injected function that
proves the complete request boundary. It constructs a fresh in-memory
migration repository, in-memory session repository, the existing composition
root, and the existing session workflow on every call — no module-level
singleton is shared across invocations. Every business operation in the
scenario — including the intentionally invalid spoofed request — is issued
through `handleAccountingRequest` and an injected workflow facade limited to
`startPreview`, `preparePlan`, `commitPlan`, `readLedgerView`, and
`rollbackMigrationView`. The demo module itself never calls the preview,
planner, commit, or raw/sanitized ledger and rollback operations directly,
and never calls the migration repository, session repository, or
authorization port outside of one-time dependency construction.

The scenario submits one spoofed request containing an extra actor-scope
field (`householdId`) inside an otherwise valid `start_preview` payload,
confirms it is rejected as `invalid_request` with zero workflow calls, then
runs the full legitimate sequence to completion. The synthetic actor,
backup, currency mapping, fixed clock, deterministic session-ID generator,
and allow-only authorization decisions all live in the test fixture
(`test/fixtures/accounting-request-demo.ts`), which also supplies the
`npm run demo:accounting-request` script entry point; the production module
takes all of it as injected input and imports no test fixture.

The executable demo writes exactly one JSON line to stdout containing only
the seventeen approved summary fields: pass/fail status, spoof-rejection and
zero-side-effect flags, preview and ledger counts, plan/commit/rollback
status, the deterministic migration run identifier, rollback counts, post-
rollback audit visibility, and whether every response echoed the trusted
request ID. It contains no session identifiers, no subject or household
identifiers standing alone, no raw backup content, and no stack traces. Any
invariant failure exits non-zero and prints only a fixed, sanitized failure
code to stderr. Two isolated process invocations produce byte-identical
stdout.

The demo has no HTTP server, listening port, identity or cookie handling,
database, durable session persistence, filesystem, network, or environment
access, matching the existing request adapter's and composition root's
deferred scope.

## Deferred

HTTP and UI frameworks, authentication and identity adapters, roles and
membership persistence, durable request or session storage, database and
remote repositories, real Backup v2 or financial data, deployment, and
publication remain deferred.
