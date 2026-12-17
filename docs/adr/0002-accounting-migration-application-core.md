# ADR 0002: Accounting migration application core

- Status: accepted
- Date: 2026-07-23

## Context

ADR 0001 established a side-effect-free Accounting Backup v2 preview. The next
bounded capability must resolve its intentionally unmapped transaction currency,
commit synthetic application records atomically, expose a household ledger, and
support migration-run rollback without selecting production infrastructure or a
production money representation.

## Decision

The application core accepts only a successful `AccountingMigrationPreview`.
Every accepted transaction legacy ID must have an explicit, non-empty currency
mapping. Missing mappings return structured issues and no committable plan; no
default currency exists.

The resolved plan preserves transaction direction separately from its positive
finite source magnitude, exact source dates, source bank/member/category labels,
descriptions, and optional import-batch metadata. It preserves balance source
currency and signed finite value. It creates no Account, Member, Category, or
financial-account aggregate.

Commit and rollback use a repository transaction port. The in-memory adapter
uses copy-on-write state so a failed transaction publishes no partial business
state. A source fingerprint identifies one migration run within a household,
while the same fingerprint can identify a separate run in another household.
Repeated commit returns the existing run and creates no duplicate records.

All repository reads and mutations require a household ID. The read-only ledger
returns active imported transactions and balances for that household plus its
migration-run audit metadata. Rollback removes only records owned by the selected
household and migration run, marks the run `rolled_back`, and is idempotent.
Committing the same fingerprint after rollback returns that existing rolled-back
run and performs no writes; automatic re-import after rollback is deferred.

Time enters through an injected clock. The application core performs no
filesystem, network, database, browser-storage, process-environment, or direct
wall-clock access.

## Deferred

Production database and transaction adapters, API and UI surfaces,
authentication and authorization, canonical Account/Member/Category mappings,
currency precision, decimal rounding, minor-unit conversion, and production
money representation were deferred here and are decided by ADR 0020. A future infrastructure adapter may
implement the repository port without changing these application invariants.
