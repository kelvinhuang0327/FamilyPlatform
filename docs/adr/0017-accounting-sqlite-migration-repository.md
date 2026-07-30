# ADR 0017: Accounting SQLite migration repository

- Status: accepted
- Date: 2026-07-30

## Context

The Accounting migration repository port currently has an in-memory adapter.
Its synchronous transaction callback uses copy-on-write atomicity, scopes every
lookup and active-row read by household, treats a household/source fingerprint
as the commit idempotency key, and retains a migration-run row as rollback audit
after committed rows are removed.

The domain contract represents identifiers, currencies and source dates as
strings. Amounts, balances, timestamps and counts are JavaScript numbers.
Optional import-batch metadata contains only optional strings and a number.
Preview and plan sessions remain owned by the separate session repository and
are outside this persistence boundary.

## Decision

Add `SqliteAccountingMigrationRepository`, constructed with an explicit
file-backed database path and closed explicitly by its owner. It uses only
Node 24's built-in synchronous `node:sqlite` `DatabaseSync` API. It does not
look up an environment variable or choose a default database path.

SQLite `PRAGMA user_version` stores schema version `1`. Initialization is
transactional and idempotent. Version 1 has three `STRICT` tables:

- `migration_runs` stores ordered run/audit rows plus indexed household,
  migration-run, fingerprint and status columns.
- `committed_transactions` stores ordered transaction rows plus indexed
  household and migration-run columns.
- `committed_balances` stores ordered balance rows plus indexed household and
  migration-run columns.

Each table keeps a lossless versioned payload. Number tags preserve every
JavaScript number supported by the existing in-memory contract, including
negative zero and non-finite values; string dates, currencies and identifiers
remain exact. Indexed scope fields are checked against decoded payloads on
read. Stored values are shape-validated before they cross the repository
boundary.

The existing household/fingerprint duplicate check remains an explicit
repository operation rather than a new domain constraint. All multi-row commit
and rollback work uses `BEGIN IMMEDIATE`, `COMMIT` and `ROLLBACK`. Active-row
queries require a committed run in the same household. Rollback deletes only
matching active rows and updates the retained run payload/status, which is the
existing rollback audit contract.

Raw SQLite errors and stacks are replaced with stable repository failures.
Malformed payloads, mismatched indexed fields, unsupported schema versions and
incompatible version-1 table shapes fail closed.

## Consequences

Committed runs, transactions, balances and rollback audit survive closing and
reopening the same file. Separate files are independent. The adapter adds no
dependency, configuration, startup wiring, migration CLI, authentication
change, production path or Accounting session persistence.
