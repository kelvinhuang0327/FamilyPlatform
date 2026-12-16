# Inventory & shopping: demo-to-product boundary

This note records what `packages/inventory-shopping` already guarantees, what
is still demo-only, and what must change before it is treated as a formal
product surface. It describes the code as of Phase 20 (2026-12-11); when a
boundary below changes, update this note and
`packages/inventory-shopping/test/product-boundary.test.ts` in the same change.

## What exists today

Three related surfaces coexist, with separate domain types and separate
SQLite files. They do not share data:

| Surface | Code | Data |
| --- | --- | --- |
| `/inventory-shopping` | `packages/inventory-shopping` (service, SQLite repository, HTTP page) | `.runtime/inventory-shopping/inventory-shopping.sqlite` by default |
| `/inventory` | `packages/migration/src/household-inventory` | its own SQLite file |
| `/shopping-list` | `packages/migration/src/household-shopping-list` | its own SQLite file |

The Family Home shell (`packages/migration/src/family-home.ts`) links to all
three. Which surface is canonical is an open product decision; until it is
made, do not assume data entered on one surface appears on another, and do
not delete either implementation.

## Already product-grade

- The service layer (`src/service.ts`) validates input (name/unit length,
  finite non-negative quantities, restock target above the low-stock
  threshold) and scopes every read and write by `householdId`.
- Low-stock synchronisation, product selection, and purchase-restock run in a
  single repository transaction; a unique index allows at most one open
  shopping request per linked inventory product.
- The repository (`src/repository.ts`) uses schema version 2, migrates
  version 1 in place, rejects unknown schema versions without rewriting the
  file, and returns sanitized errors instead of raw SQLite messages.
- The HTTP layer caps form bodies at 16 KiB, rejects cross-site form posts
  (`sec-fetch-site` / `origin` checks), and sends `no-store`, `nosniff`,
  `no-referrer`, and a restrictive CSP on responses.
- Behaviour is covered by `packages/inventory-shopping/test/workflows.test.ts`
  (low-stock flow, household isolation, persistence across restart, schema
  v1 migration, cross-site rejection) plus the boundary pins in
  `test/product-boundary.test.ts`.

## Still demo-only (do not expose beyond the local machine)

- **No authentication or authorization.** Anyone who can reach the port can
  read and write. The server binds `127.0.0.1:4174` by default; the `host`
  option exists for embedding/tests, not for LAN or internet exposure.
- **One fixed household.** The HTTP surface takes a single `householdId` at
  construction (`local-household` standalone, a demo id inside Family Home)
  and ignores any household value in requests. There is no session, user, or
  role concept, and no audit trail of who changed what.
- **No CSRF token.** Write protection relies on the cross-site/origin checks
  above, which assume a same-origin browser form and plain `http`.
- **Local file durability, with an on-demand backup command.** Data lives
  in a git-ignored `.runtime/` SQLite file with JSON payloads.
  `npm run backup:inventory-shopping` takes a consistent online snapshot
  (SQLite `VACUUM INTO`, safe while the server runs), verifies it
  (integrity check + schema version) and keeps the newest 7 in
  `.runtime/inventory-shopping/backups/` (`--keep`, `--dir`, `--db` to
  change). `npm run restore --workspace @family-platform/inventory-shopping
  -- <snapshot> <new-path>` restores a verified snapshot to a new path and
  never overwrites. Covered by `test/backup.test.ts`, including
  fake-clock scheduler edges: snapshot naming and retention order
  survive cross-midnight, cross-year, and leap-day ticks, a duplicate
  or backwards-clock tick fails closed without pruning newer
  snapshots, and overlapping runs stage through private partial files
  and publish without overwriting (local, mirror, and restore). Not done: running
  the backup on a schedule, off-site copy, encryption at rest, and
  WAL/multi-process tuning. The older primitive drills (encryption, key
  rotation, scheduler decision) stay in `test/product-boundary.test.ts`
  as references for that later work, including the Phase 20
  retained-key expiry-state/startup-check drill: a `0600` sidecar
  metadata file (version, `retainedAt`, SHA-256 fingerprint of the
  retained key, never key material) is staged, renamed into place, and
  directory-fsynced; at startup a retained key with no metadata is of
  unknown age and is never disposed, corrupt or unknown-version
  metadata, loose permissions, and a fingerprint mismatch all fail
  closed untouched, before the deadline (including under a backwards
  clock) the key is kept, due but still needed by an inventoried
  snapshot it stays blocked, and due and unneeded it is disposed
  before the metadata is removed, so a crash in between leaves orphan
  metadata the next startup removes idempotently. That is still a
  test-fixture drill only — the retention duration is a fixture, the
  app itself stores plaintext, keeps no key or metadata file, and has
  no rotation, retention, disposal, or startup check. The synthetic
  rehearsal sequence for those primitives is
  [inventory-shopping-key-rotation-drill.md](inventory-shopping-key-rotation-drill.md).
- **Minimal configuration.** The standalone CLI accepts only `--port`; the
  database path and household are fixed defaults unless a host program
  embeds the surface with options.
- **Incomplete lifecycle.** Inventory items cannot be deleted, purchases
  cannot be undone, purchased items accumulate without pagination, and list
  search/filtering happens in memory over the full household list.

## Promotion checklist

Before calling this a formal product, in dependency order:

1. Decide the canonical surface among the three above and a data migration
   path from the others (or an explicit decision to keep them separate).
2. Add a trusted session that resolves the household (and actor) per
   request, replacing the fixed household; add authorization and an audit
   record for writes.
3. Put the surface behind TLS with a real CSRF defence before binding
   anything other than loopback.
4. Schedule the existing backup command (persisted last-run state,
   interval and retry policy), add an off-site copy, decide whether the
   export must be encrypted, and set a schema migration policy beyond the
   current v1→v2 step.
5. Fill lifecycle gaps the product needs (delete/undo, pagination) with
   tests at the service layer first.

## Verify locally

```sh
npm run test --workspace @family-platform/inventory-shopping
npm run typecheck --workspace @family-platform/inventory-shopping
npm run demo:inventory-shopping   # http://127.0.0.1:4174/inventory-shopping
```
