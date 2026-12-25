# Inventory & shopping: demo-to-product boundary

This note records what `packages/inventory-shopping` already guarantees, what
is still demo-only, and what must change before it is treated as a formal
product surface. It describes the code as of FP-I1 (2026-12-25); when a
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
three and marks `/inventory-shopping` as the main inventory page. That is the
default choice of main surface (FP-I1) and can still be changed: no data has
been moved, so do not assume data entered on one surface appears on another,
and do not delete the other two.

## Already product-grade

- The service layer (`src/service.ts`) validates input (name/unit length,
  finite non-negative quantities, restock target above the low-stock
  threshold, real calendar dates) and scopes every read and write by
  `householdId`.
- Inventory items carry an optional `location` and `expiresOn`
  (YYYY-MM-DD). The page lists in-stock items that have expired or expire
  within `HOUSEHOLD_INVENTORY_DEFAULT_DUE_SOON_DAYS` (5) and filters by
  location. Days are counted on the server's local calendar; `/inventory`
  applies the same rule on the UTC calendar.
- Using stock up (`POST /inventory-shopping/inventory/<id>/consume`) takes
  one or any other amount off the on-hand quantity, refuses to go below
  zero, and is audited as `inventory.consume`.
- Using stock up, low-stock synchronisation, product selection, and
  purchase-restock each run in a single repository transaction; a unique
  index allows at most one open shopping request per linked inventory
  product.
- The repository (`src/repository.ts`) uses schema version 3, upgrades
  versions 1 and 2 in place in one transaction (a failed upgrade leaves the
  old store as it was), rejects unknown schema versions without rewriting
  the file, and returns sanitized errors instead of raw SQLite messages.
  The upgrade is one-way: a build that only knows version 2 refuses a
  version 3 store, so take a backup before the first start after upgrading.
  Backups can be taken from, and restored to, any of versions 1 to 3.
- The HTTP layer caps form bodies at 16 KiB, rejects cross-site form posts
  (`sec-fetch-site` / `origin` checks), requires a double-submit CSRF token
  (form field + `SameSite=Strict` cookie) on every POST (F4), and sends
  `no-store`, `nosniff`, `no-referrer`, and a restrictive CSP on responses.
- Trusted session (F3): the household and actor for each request come from
  a host-injected `resolveTrustedSession` (`src/trusted-session.ts`), never
  from client values. Sessions are exact-shape validated (subject,
  household, `viewer`/`editor` role, active, not revoked) and fail closed
  with 401. Asking for another household (query/form) or writing as a
  viewer is denied with 403; write outcomes and denials go to the host
  `auditLog` sink. Covered by `test/trusted-session-backup-export.test.ts`
  (cross-household read/write, viewer, malformed sessions, audit trail).
- Encrypted backups (F8, ADR 0021): `backup-encrypted` writes dual-wrapped
  `.fpenc` envelopes (random per-backup DEK, AES-256-GCM payload, DEK wrapped
  by a macOS Keychain key and by a scrypt-derived FamilyPlatform passphrase
  key; either alone restores). Wrong key/passphrase or tampering fails
  closed with no partial plaintext; `inspect` reports encrypted vs plaintext
  explicitly; `retire-plaintext` converts old plaintext snapshots/exports,
  verifies each envelope decrypts to the exact bytes, then removes the
  plaintext; `drill-encrypted --passphrase` proves the off-site recovery
  path. Covered by `test/encrypted-backup.test.ts`. The plaintext `backup`/
  `export` commands remain for local use but their output must not leave the
  machine.
- Portable backup export + restore drill (F6): `export` writes a versioned
  JSON envelope (`inventory-shopping-export` v2, SHA-256 checksum, `0600`,
  never overwrites), `restore-export` reads v1 and v2 and validates them
  exactly (v1 has no `location`/`expiresOn`; unknown
  schema/version, checksum mismatch, duplicate or orphan records all fail
  closed) into a new store, and `drill` exports, restores, and proves the
  records identical. CLI: `npm run export|restore-export|drill --workspace
  @family-platform/inventory-shopping -- ...`.
- Behaviour is covered by `packages/inventory-shopping/test/workflows.test.ts`
  (low-stock flow, household isolation, persistence across restart, schema
  v1 migration, cross-site rejection), `test/one-page-inventory.test.ts`
  (schema upgrades, using stock up, expiry, location filter, older backups),
  plus the boundary pins in `test/product-boundary.test.ts`.

## Still demo-only (do not expose beyond the local machine)

- **No credential verification of its own.** The surface trusts the host's
  session resolver; it does not check passwords/cookies itself. With no
  resolver injected it falls back to a loopback demo session (subject
  `local-operator`, editor of `local-household` or the configured
  `householdId`), so anyone who can reach the port can read and write —
  exactly the old fixed-household behaviour. The server binds
  `127.0.0.1:4174` by default; the `host` option exists for
  embedding/tests, not for LAN or internet exposure. A host exposing the
  surface beyond loopback must inject a real resolver (and TLS, below).
  The audit sink is host-provided; with none configured, records are
  dropped.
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
  and publish without overwriting (local, mirror, and restore). Encrypted
  snapshots (F8, above) share the retention/mirror rules and are the only
  form that may go off-site. Not done: running
  the backup on a schedule, choosing the off-site mirror, encryption of the
  live store at rest, and WAL/multi-process tuning. The older primitive drills (encryption, key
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
  cannot be undone, an item has one expiry date (restocking keeps the old
  one until someone edits it), purchased items accumulate without
  pagination, and list search/filtering happens in memory over the full household list.

## Promotion checklist

Before calling this a formal product, in dependency order:

1. ~~Decide the canonical surface...~~ Defaults to `/inventory-shopping`
   (FP-I1); remaining: a separately approved run that moves the real data
   ([canonical-inventory-migration.md](canonical-inventory-migration.md)).
2. ~~Add a trusted session...~~ Done in F3 (above); remaining: a real
   credential-checking resolver in the hosting app and a persisted audit
   sink.
3. Put the surface behind TLS before binding anything other than loopback
   (CSRF token defence landed in F4).
4. Schedule the encrypted backup command (persisted last-run state,
   interval and retry policy), choose the off-site mirror location
   (encryption landed in F8/ADR 0021), and set
   a schema migration policy beyond the current v1→v2→v3 steps.
5. Fill lifecycle gaps the product needs (delete/undo, pagination) with
   tests at the service layer first.

## Verify locally

```sh
npm run test --workspace @family-platform/inventory-shopping
npm run typecheck --workspace @family-platform/inventory-shopping
npm run demo:inventory-shopping   # http://127.0.0.1:4174/inventory-shopping
```
