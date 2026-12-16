# Inventory & shopping: synthetic key-rotation drill

A rehearsal script for the key-rotation primitives pinned in
`packages/inventory-shopping/test/product-boundary.test.ts`, including
the Phase 20 retained-key expiry-state/startup-check drill (PR #35).
Run it only with synthetic data and synthetic keys, in a throwaway
directory, to practise the sequence and its failure handling before
any real encrypted backup exists.

> **Scope warning.** The app itself still stores plaintext SQLite,
> keeps no key or metadata file, and has no encryption, rotation,
> retention, disposal, or startup check. Everything below describes
> test-fixture behaviour, not a product feature and not product
> policy: the one-generation retention bound and the retention
> duration are fixtures. Never run this drill against a real
> `.runtime/` store, a real backup, or a key that protects anything.
> If real rotation lands, rewrite this runbook in the same change.

## Fixture inventory

All files live side by side in one synthetic directory; every key and
metadata file is `0600`, staged as a `.next` file, fsynced, renamed
into place, and followed by a directory fsync.

| File | Contents |
| --- | --- |
| `inventory-shopping.key` | Current 32-byte data key (synthetic) |
| `inventory-shopping.key.prev` | Exactly one retained previous key generation |
| `inventory-shopping.key.prev.meta.json` | Retention sidecar: `version`, `retainedAt`, SHA-256 `fingerprint` of the retained key — never key material, in hex, base64, or any other form |
| `*.sqlite.enc` | AES-256-GCM encrypted snapshot (IV + auth tag + ciphertext) |
| `*.next` | Staged replacement, not yet committed |

Record only fingerprints (SHA-256 hex) in drill notes. A note that
contains key bytes, a passphrase, or decrypted household data fails
the drill.

## Drill sequence

1. **Prepare synthetic state.** Create a throwaway store with invented
   items, snapshot it (`VACUUM INTO`), encrypt the snapshot under a
   freshly generated synthetic old key, and write the `0600` key file
   atomically without overwriting an existing one. A truncated key
   file or loose permissions must fail closed before anything is read
   as a key.
2. **Verify before replacing.** Decrypt and authenticate the snapshot
   under the old key first. Rehearse the failure: rotating with a
   wrong old key must fail authentication and leave ciphertext and
   key byte-for-byte intact, with no `.next` files left behind. If
   anything changed, stop — the drill has found a defect, not a
   step to retry past.
3. **Stage, then commit.** Stage the re-encrypted ciphertext and the
   new `0600` key as fsynced `.next` files beside the live pair. The
   ciphertext rename is the commit point; promote the new key only
   after it. After a successful rotation the old key must no longer
   decrypt the current snapshot, the new key must restore an
   integrity-clean database (`PRAGMA integrity_check` = `ok`), and
   the live store must be untouched.
4. **Retain exactly one previous generation.** Stage the old key as
   `.prev.next` and promote it to `.prev` only after the commit, so
   pre-rotation snapshots stay restorable. A second rotation replaces
   `.prev`: snapshots older than one generation become unrestorable
   unless re-encrypted or expired first. State that bound out loud in
   the drill notes; do not discover it during a real restore.
5. **Persist retention metadata.** Write the sidecar
   (`version: 1`, `retainedAt`, retained-key fingerprint) staged,
   fsynced, renamed, directory-fsynced, `0600`. Confirm the staged
   file is gone and the metadata contains no key material.
6. **Rehearse interruption at every point.** Kill the drill before
   the ciphertext rename, between the two renames, and after key
   promotion. Recovery verifies before touching anything:
   current pair still decrypts → rotation never committed, discard
   staged files (roll back, existing `.prev` untouched); current
   pair fails but the staged key decrypts → promote the staged key
   and the staged previous key (complete); neither key decrypts →
   fail closed, every file byte-for-byte intact, manual intervention.
   A staged previous key equal to the current key means "never
   committed" (discard); one that differs means "new key live"
   (promote). Never guess from timestamps or file presence alone.
7. **Startup disposal check.** With an injected clock, walk the
   table below. Disposal, when it proceeds, is pinned in order:
   overwrite the retained key in place, fsync the file, unlink the
   key, fsync the directory, only then unlink the metadata, fsync
   the directory again — so a crash in between leaves orphan
   metadata the next startup removes idempotently. Repeating the
   check after disposal is a no-op (`absent`).

   | State at startup | Outcome |
   | --- | --- |
   | No retained key, no metadata | `absent`, no-op |
   | No retained key, metadata present | `orphan-metadata-removed` |
   | Retained key, no metadata | `unknown-age` — never disposed, however old it looks |
   | Corrupt metadata, unknown version, loose permissions, or fingerprint mismatch | Fail closed, key and metadata untouched |
   | Retained file actually holds the current key | Refuse disposal untouched — key state is confused |
   | Before the deadline, including a backwards clock (`now < retainedAt`) | `kept` |
   | Due, but an inventoried snapshot still decrypts under the retained key | `blocked-dependent-snapshot` — re-encrypt or expire that snapshot first |
   | Due and no snapshot depends on it | `disposed`, in the pinned order above |
   | Non-finite clock or non-positive retention | Fail closed, nothing touched |

8. **Close out.** Restore the current snapshot under the current key,
   verify integrity and workspace contents against the synthetic
   seed, confirm the live store never changed, then delete the whole
   drill directory. Keep only the notes: date, fixture parameters,
   fingerprints, which interruption points were rehearsed, and any
   step whose observed behaviour differed from this runbook.

## Abort criteria

Stop the drill and preserve the directory for inspection if any of
these occur: a failed rotation changes any file; recovery cannot
decide roll-back vs complete from decryption alone; disposal runs
while a dependent snapshot exists, before the deadline, or with
unknown/corrupt metadata; metadata contains key material; any file
is looser than `0600`; or the restored snapshot fails its integrity
check. Each is a defect in the primitive or the runbook, to fix
before the drill is re-run — not a step to force through.

## Not covered

Who would run recovery or the startup check in a real product, the
real retention duration and generation bound, key storage in an OS
keychain, Windows ACLs and directory fsync, actual power-loss
behaviour, and whether overwrite erases key bytes on SSD,
copy-on-write, or journaling filesystems or in filesystem snapshots.
The pinned tests are the authority for the fixture behaviour; this
runbook only sequences them:

```sh
npm run test --workspace @family-platform/inventory-shopping
```
