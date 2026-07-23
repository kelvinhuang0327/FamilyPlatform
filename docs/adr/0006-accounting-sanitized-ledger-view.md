# ADR 0006: Accounting sanitized ledger view

- Status: accepted
- Date: 2026-07-23

## Context

The trusted Accounting ledger contains source labels, descriptions, import-batch
metadata, fingerprints, household scope, and other migration internals. A future
transport adapter must not receive that raw object, but the approved public
disclosure contract must retain exact transaction, balance, and migration-run
values without inventing new money or ordering semantics.

## Decision

`AccountingLedgerView` is the transport-neutral public disclosure contract. Its
transaction rows contain only transaction and migration-run identifiers, date,
direction, source magnitude as `amount`, and currency. Its balance rows contain
only balance and migration-run identifiers, snapshot date, source currency, and
signed source value as `balance`. Its migration-run rows contain only the run
identifier, audit status, creation time, and committed record counts.

`projectAccountingLedgerView` is a pure field-whitelist projection. It allocates
new arrays and row objects, preserves source order and exact scalar values, and
does no rounding, sign conversion, aggregation, grouping, or external access.

The session workflow exposes `readLedgerView` by calling its existing
authorization-protected `readLedger` operation and projecting only a successful
result. Existing actor validation, authorization-first behavior, household
isolation, active-ledger filtering, rollback audit status, and sanitized errors
therefore remain unchanged. Trusted internal callers may continue using the raw
`readLedger` operation.

## Deferred

The request adapter, HTTP and UI frameworks, pagination, totals, account grouping,
role and membership policy, database and identity-provider integration, real
financial data, deployment, and publication remain deferred.
