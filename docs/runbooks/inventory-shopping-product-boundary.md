# Inventory & shopping: demo-to-product boundary

This note records what `packages/inventory-shopping` already guarantees, what
is still demo-only, and what must change before it is treated as a formal
product surface. It describes the code as of FP-I3 (2026-12-26); when a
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
default choice of main surface (FP-I1) and can still be changed. Data entered
on one surface does not appear on another until the owner moves it with
`npm run import:legacy-inventory` (FP-I4), so do not delete the other two.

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
- Undo (`POST /inventory-shopping/undo/<id>`, audited as `workspace.undo`):
  a purchase or a use can be taken back for `UNDO_WINDOW_MS` (10 minutes),
  once, by any editor of the household. The rows as they were before and after
  the press are stored in `undo_records`; undoing puts the shopping list and
  the stock back in one transaction, and is refused with the current quantity
  when the stock no longer matches (edited, used, or deleted since). Records
  are dropped after a day.
- Deleting an inventory item (`inventory.delete`) hides it and removes its open
  shopping request; the page asks first and says when a request goes too, and
  the server refuses if a request appeared after the question was shown. The
  item can be brought back for `DELETED_ITEM_RESTORE_DAYS` (30 days,
  `inventory.restore`), unless its name is in use again. Purchases stay in the
  history. After 30 days the record stays in the file, hidden, because the
  purchase history refers to it.
- Purchases are read one page (`PURCHASED_PAGE_SIZE`, 20) at a time, newest
  first: the last `RECENT_PURCHASE_DAYS` (30) by default, everything before
  that under 更早. The search runs in SQLite over all of them.
- Using stock up, low-stock synchronisation, product selection, and
  purchase-restock each run in a single repository transaction; a unique
  index allows at most one open shopping request per linked inventory
  product.
- The repository (`src/repository.ts`) uses schema version 4, upgrades
  versions 1 to 3 in place in one transaction (a failed upgrade leaves the
  old store as it was), rejects unknown schema versions without rewriting
  the file, and returns sanitized errors instead of raw SQLite messages.
  Version 4 adds the `undo_records` table and the optional payload field
  `deletedAt`, and leaves existing rows as they are.
  The upgrade is one-way: a build that only knows version 3 would show deleted
  items as live, so it refuses a version 4 store. Take a backup before the
  first start after upgrading. Backups can be taken from any of versions 1 to
  4; a restored copy is upgraded to version 4.
- The HTTP layer caps form bodies at 16 KiB, rejects cross-site form posts
  (`sec-fetch-site` / `origin` checks), requires a double-submit CSRF token
  (form field + `SameSite=Strict` cookie) on every POST (F4), and sends
  `no-store`, `nosniff`, `referrer-policy: same-origin`, and a restrictive
  CSP on responses. (`no-referrer` would make browsers send `Origin: null`
  with this page's own forms, which the origin check refuses.)
- Trusted session (F3): the household and actor for each request come from
  a host-injected `resolveTrustedSession` (`src/trusted-session.ts`), never
  from client values. Sessions are exact-shape validated (subject,
  household, `viewer`/`editor` role, active, not revoked) and fail closed
  with 401. Asking for another household (query/form) or writing as a
  viewer is denied with 403; write outcomes and denials (including CSRF and
  cross-site ones) go to the host `auditLog` sink. A viewer's page leaves out
  every control that changes data. Covered by `test/trusted-session-backup-export.test.ts`
  (cross-household read/write, viewer, malformed sessions, audit trail).
- Family sign-in (FP-I2): `--members-file` turns on accounts from a private
  members file (exactly `0600`, owned by the current user, no symlink; scrypt
  hashes only). Sessions live in memory for 12 hours behind an `HttpOnly`,
  `SameSite=Strict` cookie (plus `Secure` under TLS), each with its own CSRF
  token. The members file is re-read on every request, so disabling a member or
  resetting a password ends their sessions on the next request, and nobody
  gets in while the file is unreadable or its permissions are loosened. Five failures in 15 minutes lock an account for 15
  minutes and 20 lock a device address; unknown, disabled, and
  wrong-password sign-ins get the same answer. Sign-ins, writes, and denials
  are appended to a `0600` JSON-lines file that never holds passwords,
  cookies, or text typed into the account box. The password hashing, token,
  and attempt-limit code is shared with the Mission parent sign-in
  (`packages/domain/src/local-auth.ts`). Setup, in Traditional Chinese:
  [inventory-shopping-family-login.md](inventory-shopping-family-login.md).
  Covered by `test/family-login.test.ts`.
- Lockout release (FP-I5): an editor sees the locked accounts of their own
  household with the time left and ends a lockout with
  `POST /inventory-shopping/members/<id>/unlock`; role, household, origin, and
  CSRF checks are those of every other write. An account in another household
  gets the same 404 as one that does not exist. The members command does the
  same for every household (`locked`, `unlock <account>`) through a loopback port
  whose random token is in a `0600` file beside the members file. Both are
  audited as `member.unlock`. The limits themselves are unchanged, and the
  device limit cannot be ended early, which caps guessing by an editor who
  keeps unlocking. Covered by `test/family-login.test.ts`.
- Bounded audit file (FP-I5): at 10 MB the file is renamed and a new one
  started; 5 full files are kept (`--audit-max-mb`, `--audit-keep`). Covered by
  `test/audit-rotation.test.ts` (limits, full disk, kill at each step, several
  servers at once, permissions).
- Leaving loopback (FP-I2): the server refuses to bind anything but loopback
  unless it has both a sign-in (`--members-file`, or an injected resolver)
  and TLS (`--tls-cert`, `--tls-key`), and says which one is missing.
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
  JSON envelope (`inventory-shopping-export` v3, SHA-256 checksum, `0600`,
  never overwrites), `restore-export` reads v1 to v3 and validates them
  exactly (v1 has no `location`/`expiresOn`, v1 and v2 have no `deletedAt`;
  undo records are not exported; unknown
  schema/version, checksum mismatch, duplicate or orphan records all fail
  closed) into a new store, and `drill` exports, restores, and proves the
  records identical. CLI: `npm run export|restore-export|drill --workspace
  @family-platform/inventory-shopping -- ...`.
- Behaviour is covered by `packages/inventory-shopping/test/workflows.test.ts`
  (low-stock flow, household isolation, persistence across restart, schema
  v1 migration, cross-site rejection), `test/one-page-inventory.test.ts`
  (schema upgrades, using stock up, expiry, location filter, older backups),
  `test/undo-delete.test.ts` (undo, delete and bring back, paged purchases),
  plus the boundary pins in `test/product-boundary.test.ts`.

## Limits to know about

- **No sign-in without a members file.** With neither `--members-file` nor an
  injected resolver, the surface falls back to a loopback demo session
  (subject `local-operator`, editor of `local-household` or the configured
  `householdId`), so anyone using this computer can read and write. The
  server binds `127.0.0.1:4174` by default and cannot leave loopback in this
  mode. With no audit sink configured, records are dropped.
- **Home network only.** The family sign-in is meant for phones on the same
  Wi-Fi, not for the internet: there is no second factor, no password
  recovery page, no proxy support, and sessions end when the server stops.
  Do not forward the port on the router. Audit records beyond the
  kept files are deleted for good.
  The Family Home shell embeds this page without the family sign-in and
  stays on loopback.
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
- **Minimal configuration.** The standalone CLI takes the port, host, members
  file, TLS files, and audit file with its limits; the database path is a fixed default
  unless a host program embeds the surface with options.
- **Incomplete lifecycle.** An item has one expiry date (restocking keeps the
  old one until someone edits it). Undo covers purchases and uses only, not
  edits. Deleted items are never erased from the file. The inventory list and
  the open requests are not paged, and are filtered in memory.

## Promotion checklist

Before calling this a formal product, in dependency order:

1. ~~Decide the canonical surface...~~ Defaults to `/inventory-shopping`
   (FP-I1); remaining: running `npm run import:legacy-inventory` (FP-I4) on
   the real data, which is the owner's step
   ([canonical-inventory-migration.md](canonical-inventory-migration.md)).
2. ~~Add a trusted session...~~ Done in F3; the credential check and the
   persisted audit file landed in FP-I2 (above).
3. ~~Put the surface behind TLS before binding anything other than
   loopback~~ Enforced at start-up in FP-I2; the certificate is prepared by
   the operator. Remaining: a check with a real phone.
4. Schedule the encrypted backup command (persisted last-run state,
   interval and retry policy), choose the off-site mirror location
   (encryption landed in F8/ADR 0021), and set
   a schema migration policy beyond the current v1→v2→v3→v4 steps.
5. ~~Fill lifecycle gaps the product needs (delete/undo, pagination)~~ Done
   in FP-I3 (above).

## Verify locally

```sh
npm run test --workspace @family-platform/inventory-shopping
npm run typecheck --workspace @family-platform/inventory-shopping
npm run demo:inventory-shopping   # http://127.0.0.1:4174/inventory-shopping
```
