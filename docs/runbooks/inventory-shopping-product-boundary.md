# Inventory & shopping: demo-to-product boundary

This note records what `packages/inventory-shopping` already guarantees, what
is still demo-only, and what must change before it is treated as a formal
product surface. It describes the code as of Phase 19 (2026-12-11); when a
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
- **Local file durability only.** Data lives in a git-ignored `.runtime/`
  SQLite file with JSON payloads. There is no automated backup, export,
  encryption, WAL/busy-timeout tuning, or multi-process story; deleting the
  file deletes the data. The one verified recovery path is manual: stop the
  server (close the store), copy the SQLite file as a backup, and copy it
  back to restore — pinned by the backup/restore drill in
  `test/product-boundary.test.ts`. A plain file copy while the server is
  running is still not verified, but the same test file now pins the
  primitive an automated backup would use: SQLite `VACUUM INTO` from a
  second connection produces a consistent, integrity-checked,
  point-in-time copy while the store stays open (later live writes do
  not leak into it). The same test file also pins a retention drill:
  sortable timestamped snapshot names prune to the newest two (a test
  fixture keep-count, not product policy) without touching the live
  store, and both retained snapshots stay integrity-clean and
  restorable. There is still no scheduler, retention policy in the app,
  or off-site copy, so automated backup itself remains unimplemented. The
  same test file also pins the current
  export/encryption status: the closed file is a plain (unencrypted)
  SQLite database whose stored payloads parse as JSON objects, so a future
  export reader needs no key or proprietary decoder — but no export format
  is defined yet, and anyone with the file can read its contents. The
  same test file also pins the encryption primitive an encrypted backup
  or export would use: Node stdlib AES-256-GCM encrypts a `VACUUM INTO`
  snapshot so the ciphertext reveals neither the SQLite header nor
  stored names, tampered bytes fail authentication, and decryption
  restores an integrity-clean database. That is a test-fixture drill
  only — the app still stores plaintext, has no key management, and
  defines no encrypted file format. The same test file also pins the
  key-management primitive that would replace that drill's raw random
  key: Node stdlib scrypt derives the AES-256 key from a passphrase plus
  a random per-file salt stored with the envelope, the correct
  passphrase restores an integrity-clean database, and a wrong
  passphrase fails authentication. That is still a test-fixture drill
  only — there is no passphrase prompt, key storage/rotation, or
  recovery story, and no encrypted file format is defined. The same
  test file also pins the export-format primitive that would replace
  that drill's raw `salt|iv|tag` byte offsets: a self-describing JSON
  envelope header (format, version, `exportedAt`, scrypt parameters,
  salt, iv) travels with the base64 ciphertext, the header is bound to
  the ciphertext as AES-256-GCM additional authenticated data so
  metadata such as `exportedAt` cannot be rewritten silently, and an
  unknown format or version is rejected before decryption is
  attempted. That is still a test-fixture drill only — the app itself
  still stores plaintext, adopts no product export/import format, and
  has no passphrase prompt, key storage/rotation, or recovery story. The
  same test file also pins the backup-scheduler decision primitive an
  automated backup would need next, with an injected clock: a run is not
  due before the interval elapses (including under a backwards clock),
  many missed intervals coalesce into exactly one catch-up snapshot
  instead of a burst with the next run anchored to the completed run, a
  failed snapshot does not advance the last-run time so the next tick
  retries, invalid schedule inputs fail closed, and a one-shot timer
  fires exactly once and can be cancelled. That is still a test-fixture
  drill only — the app itself has no scheduler enabled, persists no
  last-run state, and has chosen no interval, startup catch-up, or
  retry/alerting policy. The same test file also pins the key-storage
  primitive an automated (unattended) encrypted backup would need next,
  since it cannot prompt for the scrypt passphrase: a random 32-byte
  data key is created atomically (same-directory temp file, mode
  `0600`, fsync, hard-link into place) so an existing key is never
  silently overwritten, loading refuses group/world-accessible
  permissions and any length other than 32 bytes, a different key
  fails authentication, and a key reloaded from disk (the restart
  path) decrypts a snapshot encrypted before the reload. That is still
  a test-fixture drill only — the app itself stores plaintext, keeps
  no key file, and has no keychain/OS-store integration, key
  rotation, or recovery story; the raw-key layout and POSIX mode
  check are fixtures, and a Windows ACL story is not covered. The same
  test file also pins the key-rotation primitive that stored key would
  need next: a snapshot is decrypted and verified under the old key
  before anything is replaced, the re-encrypted ciphertext and the new
  `0600` key file are swapped in by same-directory rename, a rotation
  attempted with the wrong old key fails authentication and leaves both
  files byte-for-byte intact, and after rotation the retired key no
  longer decrypts while the new key restores an integrity-clean
  database. That is still a test-fixture drill only — the app itself
  stores plaintext, keeps no key file, and has no rotation, crash
  ordering across the two renames, or old-key retention policy. The
  same test file also pins the crash-ordering fixture that rotation
  would need next, since no single rename swaps ciphertext and key
  together: the re-encrypted ciphertext and the new `0600` key are
  staged as fsynced `.next` files, the ciphertext rename is the commit
  point, and recovery verifies before touching anything — a crash
  before commit rolls back by discarding the staged files with the
  old pair byte-for-byte intact, a crash after commit completes by
  promoting the staged key so the new key restores an integrity-clean
  database, and state neither key can decrypt fails closed with every
  file left untouched. That is still a test-fixture drill only — the
  app itself stores plaintext, keeps no key file, and has no
  rotation or crash-recovery policy. The same test file also pins
  the directory-fsync ordering that crash recovery would need next,
  since synced file contents do not make the renames themselves
  durable: each rotation rename (ciphertext commit, then key
  promotion) is followed by an fsync of the directory before the
  next step, the rollback path fsyncs the directory after discarding
  staged files, syncing a missing directory fails closed, and an
  injected directory-sync failure after the commit rename surfaces
  as a rotation failure with the staged key left in place so
  recovery still completes instead of success being pretended. That
  is still a test-fixture drill only — the app itself stores
  plaintext, keeps no key file, and has no rotation or
  crash-recovery policy; who runs recovery at startup, actual
  power-loss behaviour, and directory fsync on Windows are not
  covered. The same test file also pins the old-key retention that
  rotation would need next, since pre-rotation encrypted snapshots
  are still encrypted under the retired key: exactly one previous
  generation is retained as a `0600` `.prev` key file (a fixture
  keep-count, not product policy), staged as `.prev.next` and
  promoted only after the ciphertext commit and key promotion, so
  a crash before commit rolls back without creating or replacing
  `.prev` and a crash after commit completes the retention
  promotion during recovery; the retained key restores the
  pre-rotation snapshot but not the current one, loading it fails
  closed on loose permissions, and a second rotation replaces it,
  so snapshots older than one generation become unrestorable
  unless re-encrypted or expired first. That is still a
  test-fixture drill only — the app itself stores plaintext, keeps
  no key file, and has no rotation or retention policy; how long a
  retained key is kept, secure disposal of retired keys, who runs
  recovery at startup, actual power-loss behaviour, and directory
  fsync on Windows are not covered. The same test file also pins
  the retained-key expiry/disposal that retention would need next,
  since keeping the previous key forever would make rotation
  revoke nothing: with an injected clock the retained key is kept
  before its deadline (including under a backwards clock), due at
  it, and invalid schedule inputs fail closed; disposal at the
  deadline is blocked while any inventoried snapshot still
  decrypts under the retained key, and proceeds only after that
  snapshot is re-encrypted under the current key or expired;
  disposal overwrites the key file in place, fsyncs it, unlinks
  it, and fsyncs the directory in that order, a mid-disposal
  failure surfaces with the file still present so disposal can be
  retried, repeating disposal is an idempotent no-op, and a
  retained file holding the current key is refused untouched.
  That is still a test-fixture drill only — the retention duration
  is a fixture, the app itself stores plaintext, keeps no key
  file, and has no rotation, retention, or disposal policy; who
  runs disposal at startup, the real retention duration, actual
  power-loss behaviour, directory fsync on Windows, and whether
  overwrite erases the key on SSD/copy-on-write/journaling
  filesystems or in filesystem snapshots are not covered.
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
4. Define durability beyond the verified manual file-copy backup/restore
   drill, the pinned `VACUUM INTO` online-snapshot primitive, the pinned
   retention drill, the pinned plaintext-JSON payload status, and the
   pinned AES-256-GCM encrypted-snapshot primitive, the pinned
   scrypt passphrase-derivation primitive, the pinned versioned
   encrypted-envelope header drill, the pinned backup-scheduler
   due-time/coalescing decision drill, the pinned key-file
   storage drill, the pinned key-rotation drill, the pinned
   rotation crash-recovery drill, the pinned directory-fsync
   ordering drill, the pinned one-generation old-key retention
   drill, and the pinned retained-key expiry/disposal drill
   above: enabling automated
   backup scheduling in the app (persisted last-run state, interval and
   startup/retry policy), retention policy/off-site copy, a defined export
   format (and whether it must be encrypted), encryption at rest with
   key management, and schema migration policy beyond the current
   v1→v2 step.
5. Fill lifecycle gaps the product needs (delete/undo, pagination) with
   tests at the service layer first.

## Verify locally

```sh
npm run test --workspace @family-platform/inventory-shopping
npm run typecheck --workspace @family-platform/inventory-shopping
npm run demo:inventory-shopping   # http://127.0.0.1:4174/inventory-shopping
```
