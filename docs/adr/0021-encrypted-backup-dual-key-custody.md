# ADR 0021: Encrypted backups with dual key custody (Keychain + passphrase)

- Status: accepted
- Date: 2026-12-17

## Context

Inventory/shopping backups were plaintext: `backup` wrote unencrypted SQLite
snapshots and `export`/`drill` wrote unencrypted JSON, so any copy that left
the machine (cloud sync, USB, accidental commit) was readable by whoever got
it. The owner decided the key-custody question (F7) on 2026-12-17, choosing
option A — dual-layer envelope encryption — over pure-passphrase (breaks
scheduled backups), pure-Keychain (single point of failure on machine loss),
cloud KMS (account/cost/offline-restore burden), and staying plaintext. The
same strategy applies to Healthy (H5/H6) with a **different passphrase**.

## Decision

Implemented in `packages/inventory-shopping/src/encrypted-backup.ts`
(F8), wired into `src/backup-cli.ts`:

1. **Envelope format** (`family-platform-encrypted-backup` v1, `.fpenc`):
   each backup gets a fresh random 32-byte DEK; the payload (SQLite snapshot
   or JSON export) is AES-256-GCM under the DEK. The DEK is wrapped twice:
   by a random wrapping key in the macOS Keychain (service
   `family-platform-backup`, account = keyId, default
   `inventory-shopping-backup-v1`) and by a scrypt-derived key
   (N=32768, r=8, p=1, per-backup salt; parameters stored per wrap and
   bounds-checked on decrypt) from the FamilyPlatform passphrase. Either
   wrap alone unwraps the DEK. Header fields are bound into every GCM tag,
   so editing kind/createdAt or swapping wraps between backups fails
   authentication.
2. **Custody**: the passphrase is FamilyPlatform-only (Healthy uses another),
   stored in the owner's password manager plus a paper recovery envelope
   (location is the owner's choice, never recorded here). It never enters
   git, logs, argv, or env files; the CLI prompts on the terminal with echo
   off. Minimum length 12 at creation.
3. **Fail-closed**: wrong passphrase/key, tampering, unknown schema/version,
   or hostile KDF parameters all refuse restore with one generic error;
   decryption is all-or-nothing in memory and no partial plaintext file is
   left behind. `inspect` reports `Encrypted backup (...)` vs
   `NOT encrypted (plaintext-sqlite|plaintext-export)` (exit 3 when plain).
4. **Write path**: `backup-encrypted` snapshots via `VACUUM INTO` to a
   private partial, verifies the snapshot, encrypts, proves the envelope
   decrypts back to the exact bytes, then publishes exclusively (0600) with
   the same retention/mirror/backwards-clock rules as plaintext backup. The
   plaintext partial is removed on success and failure. On non-macOS,
   creation fails closed (no Keychain); passphrase-only restore/drill works
   anywhere, which is the off-site recovery path.
5. **Plaintext retirement**: `retire-plaintext` encrypts every plaintext
   snapshot/export in the backup directory, verifies each envelope decrypts
   to the exact original bytes, and only then deletes the plaintext. A
   pre-existing `.fpenc` must match its plaintext twin or the run stops with
   both untouched. Plaintext and encrypted copies do not coexist long-term.
6. **Rotation**: yearly or on suspected leak, re-wrap the DEK under a new
   passphrase (`rewrapEncryptedBackupPassphrase`); payload and Keychain wrap
   are untouched, old backups need no re-encryption. On actual leak,
   re-encrypt or destroy affected off-site copies.
7. **Restore drill**: quarterly and after rotation, run
   `drill-encrypted --passphrase` against an off-site copy in a clean
   directory; "decrypts" alone is not completion — the drill restores a
   fresh store and verifies its records export cleanly. Covered by
   `test/encrypted-backup.test.ts` (both credential paths, wrong-key and
   tamper table, retirement, rotation, CLI).

## Consequences

- There is no back door: password manager + paper envelope both lost and the
  original Mac's Keychain unavailable means the backups are unrecoverable.
  That risk is accepted and mitigated by the dual custody, not by weakening
  encryption.
- Encryption protects backup files that leave the machine; it does not
  protect against malware running as the owner (which can read the live
  store and the Keychain), nor availability if the only copy is local —
  the mirror copy is now safe to place off-site.
- The `security add-generic-password -w` call briefly exposes the wrapping
  key in argv to same-user processes; accepted under the threat model above.
- Still open (unchanged): scheduling the backup command, choosing the
  off-site mirror location, and encrypting the live store at rest.
