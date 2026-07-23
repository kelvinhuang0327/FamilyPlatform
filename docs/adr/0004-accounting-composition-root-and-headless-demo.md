# ADR 0004: Accounting composition root and synthetic headless demo

- Status: accepted
- Date: 2026-07-23

## Context

ADRs 0001 through 0003 established a side-effect-free Backup v2 preview, an
in-memory Accounting migration application core, and a fail-closed authorized
service facade. Adapters need one explicit construction boundary, and the
vertical slice needs a synthetic executable proof that does not select future
HTTP, persistence, identity, or UI contracts.

## Decision

`createAccountingMigrationApplication` is the Accounting composition root. It
requires an authorization port, migration repository, and clock and returns the
existing authorized service facade. It creates no singleton or default
authorization policy and performs no top-level work. Deterministic migration-run
and record identifiers remain the responsibility of the approved preview and
planning functions, where they are derived from household scope and source
fingerprint; no additional ID source is needed.

The headless demo runner accepts its actor, household, synthetic Backup v2 value,
explicit transaction-currency mapping, and composition dependencies. Every
operation—preview, plan, commit, ledger read, rollback, and post-rollback audit
read—uses the authorized service. The executable adapter supplies an allow-only
authorization port for the five exact Accounting capabilities, an in-memory
repository, a fixed clock, deterministic synthetic input, and sanitized JSON
stdout.

The production composition root contains no fixtures. The demo performs no file,
network, database, environment, or wall-clock access. Any invariant failure
produces a non-zero process status without printing a stack trace or source data.

## Deferred

Database and remote repository adapters, HTTP and UI adapters, authentication,
identity, roles, membership persistence, real Backup v2 input, production money
representation, deployment, and publication remain deferred.
