# Family Platform

This repository is the new-system workspace for Family Platform. Its first bounded
capability reads the Accounting portion of a legacy Family Platform Backup v2
object and produces a deterministic, household-scoped migration preview.

The preview is deliberately side-effect free. It does not write business data,
open browser storage, call a network, create a database, or import records.

## Commands

Requires Node 24 (see `.nvmrc`; `engines` in `package.json` is `>=24 <25`).

```sh
npm ci
npm test
npm run typecheck
npm run build
```

CI runs the same typecheck, test, and build commands on pushes to `main` and
on pull requests (`.github/workflows/ci.yml`).

See the [documentation index](docs/README.md) for package roles, architecture
decisions (ADR), and runbooks.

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

## Inventory and shopping list

Run the local inventory and shopping workflow with:

```sh
npm run demo:inventory-shopping
```

Open `http://127.0.0.1:4174/inventory-shopping`. Inventory at or below its
low-stock threshold is added to the shopping list automatically. Purchasing
that entry raises stock to its restock target. Items can carry a storage
location and an expiry date; the top of the page lists what has expired or
expires within 5 days, and one press takes used stock off. Manual shopping
items can be created, searched, edited, purchased, and removed. A purchase or a
use can be undone for 10 minutes, and a deleted item can be brought back for 30
days. The list shows the last 30 days of purchases, 20 to a page. The local demo
stores data in an ignored SQLite file under `.runtime/inventory-shopping/`.

To let family members sign in from their phones, see
[the family login runbook](docs/runbooks/inventory-shopping-family-login.md).
