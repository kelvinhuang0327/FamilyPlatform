# Family Platform

This repository is the new-system workspace for Family Platform. Its first bounded
capability reads the Accounting portion of a legacy Family Platform Backup v2
object and produces a deterministic, household-scoped migration preview.

The preview is deliberately side-effect free. It does not write business data,
open browser storage, call a network, create a database, or import records.

## Commands

```sh
npm test
npm run typecheck
npm run build
```

## Accounting preview

`previewAccountingBackup(input, householdId)` validates an in-memory Backup v2
object, accepts valid accounting records, reports invalid and duplicate records,
and flags every accepted transaction as needing a future currency mapping.

Idempotency keys use:

```text
family-platform:v2:<householdId>:<entityType>:<legacyId>
```

Only stable identifiers and scope appear in the key. Descriptions, account
numbers, and other source content are excluded.
