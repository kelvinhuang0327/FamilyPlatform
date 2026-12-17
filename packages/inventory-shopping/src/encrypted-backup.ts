import {
  createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID, scryptSync,
} from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  constants, copyFileSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync,
  renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_BACKUP_KEEP, exportInventoryShoppingStore, verifyInventoryShoppingSnapshot,
} from './backup.js';
import { InventoryShoppingRepositoryError } from './repository.js';

/**
 * F8: encrypted backups (ADR 0021, key-custody option A).
 *
 * Envelope encryption with a dual wrap: every backup gets a fresh random
 * 32-byte data-encryption key (DEK); the payload is AES-256-GCM under the
 * DEK, and the DEK itself is wrapped twice — once by a random wrapping key
 * held in the macOS Keychain (so scheduled backups need no human input) and
 * once by a key derived from the FamilyPlatform passphrase via scrypt (so an
 * off-site copy can be restored on a clean machine). Either wrap alone can
 * unwrap the DEK. A wrong passphrase/key, or any tampering with the header,
 * wraps, or payload, fails closed: decryption is all-or-nothing in memory
 * and no partial plaintext is ever written.
 *
 * The passphrase is FamilyPlatform-specific (Healthy uses a different one),
 * lives only in the owner's password manager + paper recovery envelope, and
 * must never enter git, logs, argv, or env files. Callers pass it in memory.
 */
export const ENCRYPTED_BACKUP_SCHEMA = 'family-platform-encrypted-backup';
export const ENCRYPTED_BACKUP_VERSION = 1;
export const ENCRYPTED_BACKUP_EXTENSION = '.fpenc';
export const DEFAULT_BACKUP_KEY_ID = 'inventory-shopping-backup-v1';
const KEYCHAIN_SERVICE = 'family-platform-backup';
const MIN_PASSPHRASE_LENGTH = 12;
// scrypt work factors for new wraps. Stored per-wrap so they can be raised
// later without breaking old backups; decrypt-side bounds reject hostile
// parameters instead of attempting them.
const SCRYPT = { N: 32_768, r: 8, p: 1 } as const;
const SCRYPT_MAXMEM = 128 * 1024 * 1024;

export type EncryptedBackupKind = 'sqlite-snapshot' | 'export-json';

export interface BackupCredentials {
  readonly passphrase?: string | undefined;
  readonly keychain?: BackupKeychain | undefined;
}

/** Abstraction over the OS key store so tests can use a fake. */
export interface BackupKeychain {
  /** The wrapping key for `keyId`, or undefined when none is stored yet. */
  getWrappingKey(keyId: string): Buffer | undefined;
  /** Existing wrapping key, creating and storing a random one if absent. */
  getOrCreateWrappingKey(keyId: string): Buffer;
}

const fail = (message: string): InventoryShoppingRepositoryError =>
  new InventoryShoppingRepositoryError(message);
const DECRYPT_FAIL = 'The encrypted backup could not be decrypted with the supplied passphrase or keychain key; refusing to restore.';

/**
 * macOS Keychain via the `security` CLI. The wrapping key is stored as a
 * generic password (base64) under service `family-platform-backup`, account
 * = keyId. Note: `security add-generic-password -w <value>` briefly exposes
 * the key in this process's argv to same-user processes; the threat model
 * (ADR 0021) already excludes malware running as the owner, which could read
 * the Keychain directly anyway.
 */
export const createMacOsKeychain = (): BackupKeychain => {
  const requireDarwin = (): void => {
    if (process.platform !== 'darwin') {
      throw fail('The macOS Keychain is only available on macOS; encrypted backup creation fails closed on this platform.');
    }
  };
  const getWrappingKey = (keyId: string): Buffer | undefined => {
    requireDarwin();
    let encoded: string;
    try {
      encoded = execFileSync(
        'security',
        ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', keyId, '-w'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
    } catch (error) {
      // Exit 44 = item not found; anything else (locked keychain, denied
      // access) must fail closed rather than look like "no key".
      if ((error as { status?: number }).status === 44) return undefined;
      throw fail('Reading the backup wrapping key from the macOS Keychain failed.');
    }
    const key = Buffer.from(encoded, 'base64');
    if (key.length !== 32 || key.toString('base64') !== encoded) {
      throw fail('The backup wrapping key stored in the macOS Keychain is malformed.');
    }
    return key;
  };
  return {
    getWrappingKey,
    getOrCreateWrappingKey(keyId: string): Buffer {
      const existing = getWrappingKey(keyId);
      if (existing !== undefined) return existing;
      const key = randomBytes(32);
      try {
        execFileSync(
          'security',
          ['add-generic-password', '-s', KEYCHAIN_SERVICE, '-a', keyId, '-w', key.toString('base64')],
          { stdio: 'ignore' },
        );
      } catch {
        // Lost a race with another creator: use the stored key, never ours.
        const stored = getWrappingKey(keyId);
        if (stored !== undefined) return stored;
        throw fail('Storing the backup wrapping key in the macOS Keychain failed.');
      }
      return key;
    },
  };
};

/** In-memory keychain for tests and drills. Never use for real backups. */
export const createInMemoryBackupKeychain = (
  seed: Readonly<Record<string, Buffer>> = {},
): BackupKeychain & { readonly keys: Map<string, Buffer> } => {
  const keys = new Map(Object.entries(seed).map(([id, key]) => [id, Buffer.from(key)]));
  return {
    keys,
    getWrappingKey: (keyId) => {
      const key = keys.get(keyId);
      return key === undefined ? undefined : Buffer.from(key);
    },
    getOrCreateWrappingKey(keyId: string): Buffer {
      let key = keys.get(keyId);
      if (key === undefined) {
        key = randomBytes(32);
        keys.set(keyId, key);
      }
      return Buffer.from(key);
    },
  };
};

interface KeychainWrap {
  readonly type: 'keychain';
  readonly keyId: string;
  readonly iv: string;
  readonly wrappedDek: string;
  readonly tag: string;
}
interface PassphraseWrap {
  readonly type: 'passphrase';
  readonly kdf: 'scrypt';
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly salt: string;
  readonly iv: string;
  readonly wrappedDek: string;
  readonly tag: string;
}
interface Envelope {
  readonly schema: typeof ENCRYPTED_BACKUP_SCHEMA;
  readonly version: typeof ENCRYPTED_BACKUP_VERSION;
  readonly kind: EncryptedBackupKind;
  readonly createdAt: string;
  readonly cipher: 'aes-256-gcm';
  readonly payloadIv: string;
  readonly payloadTag: string;
  readonly wraps: readonly [KeychainWrap, PassphraseWrap];
  readonly payload: string;
}

const b64 = (bytes: Buffer): string => bytes.toString('base64');
const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Object.keys(value);
  return keys.length === expected.length && keys.every(key => expected.includes(key));
};
const decodeB64 = (value: unknown, lengths: readonly number[]): Buffer => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw fail(DECRYPT_FAIL);
  const bytes = Buffer.from(value, 'base64');
  if (!lengths.includes(bytes.length) || bytes.toString('base64') !== value) throw fail(DECRYPT_FAIL);
  return bytes;
};

// Header fields bound into every GCM tag, so swapping headers/wraps between
// backups (or editing kind/createdAt) fails authentication.
const coreAad = (e: Pick<Envelope, 'schema' | 'version' | 'kind' | 'createdAt' | 'cipher'>): Buffer =>
  Buffer.from(JSON.stringify([e.schema, e.version, e.kind, e.createdAt, e.cipher]), 'utf8');

const gcmEncrypt = (key: Buffer, plaintext: Buffer, aad: Buffer): { iv: Buffer; tag: Buffer; ciphertext: Buffer } => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv, tag: cipher.getAuthTag(), ciphertext };
};

const gcmDecrypt = (key: Buffer, iv: Buffer, tag: Buffer, ciphertext: Buffer, aad: Buffer): Buffer => {
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  // final() throws on tag mismatch before any plaintext is released.
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
};

const derivePassphraseKey = (passphrase: string, salt: Buffer, N: number, r: number, p: number): Buffer =>
  scryptSync(passphrase, salt, 32, { N, r, p, maxmem: SCRYPT_MAXMEM });

const wrapWithPassphrase = (dek: Buffer, passphrase: string, core: Buffer): PassphraseWrap => {
  const salt = randomBytes(16);
  const kek = derivePassphraseKey(passphrase, salt, SCRYPT.N, SCRYPT.r, SCRYPT.p);
  const aad = Buffer.concat([core, Buffer.from(`|wrap|passphrase|scrypt|${SCRYPT.N}|${SCRYPT.r}|${SCRYPT.p}`, 'utf8')]);
  const { iv, tag, ciphertext } = gcmEncrypt(kek, dek, aad);
  return {
    type: 'passphrase', kdf: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p,
    salt: b64(salt), iv: b64(iv), wrappedDek: b64(ciphertext), tag: b64(tag),
  };
};

const requirePassphrase = (passphrase: string | undefined): string => {
  if (passphrase === undefined || passphrase.length < MIN_PASSPHRASE_LENGTH) {
    throw fail(`A backup passphrase of at least ${MIN_PASSPHRASE_LENGTH} characters is required.`);
  }
  return passphrase;
};

export interface EncryptBackupOptions {
  readonly kind: EncryptedBackupKind;
  readonly passphrase: string;
  readonly keychain: BackupKeychain;
  readonly keyId?: string;
  readonly now?: () => Date;
}

/** Encrypts arbitrary backup bytes into a dual-wrapped envelope. */
export const encryptBackupPayload = (plaintext: Buffer, options: EncryptBackupOptions): Buffer => {
  const passphrase = requirePassphrase(options.passphrase);
  const keyId = options.keyId ?? DEFAULT_BACKUP_KEY_ID;
  const header = {
    schema: ENCRYPTED_BACKUP_SCHEMA as typeof ENCRYPTED_BACKUP_SCHEMA,
    version: ENCRYPTED_BACKUP_VERSION as typeof ENCRYPTED_BACKUP_VERSION,
    kind: options.kind,
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
    cipher: 'aes-256-gcm' as const,
  };
  const core = coreAad(header);
  const dek = randomBytes(32);
  const wrappingKey = options.keychain.getOrCreateWrappingKey(keyId);
  if (wrappingKey.length !== 32) throw fail('The keychain wrapping key must be 32 bytes.');
  const keychainWrap = gcmEncrypt(
    wrappingKey, dek, Buffer.concat([core, Buffer.from(`|wrap|keychain|${keyId}`, 'utf8')]),
  );
  const payload = gcmEncrypt(dek, plaintext, core);
  const envelope: Envelope = {
    ...header,
    payloadIv: b64(payload.iv),
    payloadTag: b64(payload.tag),
    wraps: [
      { type: 'keychain', keyId, iv: b64(keychainWrap.iv), wrappedDek: b64(keychainWrap.ciphertext), tag: b64(keychainWrap.tag) },
      wrapWithPassphrase(dek, passphrase, core),
    ],
    payload: b64(payload.ciphertext),
  };
  return Buffer.from(`${JSON.stringify(envelope, null, 2)}\n`, 'utf8');
};

const parseEnvelope = (bytes: Buffer): Envelope => {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw fail(DECRYPT_FAIL);
  }
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['schema', 'version', 'kind', 'createdAt', 'cipher', 'payloadIv', 'payloadTag', 'wraps', 'payload'])
    || value.schema !== ENCRYPTED_BACKUP_SCHEMA
    || value.version !== ENCRYPTED_BACKUP_VERSION
    || (value.kind !== 'sqlite-snapshot' && value.kind !== 'export-json')
    || typeof value.createdAt !== 'string' || Number.isNaN(Date.parse(value.createdAt))
    || value.cipher !== 'aes-256-gcm'
    || !Array.isArray(value.wraps) || value.wraps.length !== 2) {
    throw fail(DECRYPT_FAIL);
  }
  const [keychainWrap, passphraseWrap] = value.wraps as unknown[];
  if (!isPlainRecord(keychainWrap)
    || !hasExactKeys(keychainWrap, ['type', 'keyId', 'iv', 'wrappedDek', 'tag'])
    || keychainWrap.type !== 'keychain'
    || typeof keychainWrap.keyId !== 'string' || keychainWrap.keyId.length === 0) {
    throw fail(DECRYPT_FAIL);
  }
  if (!isPlainRecord(passphraseWrap)
    || !hasExactKeys(passphraseWrap, ['type', 'kdf', 'N', 'r', 'p', 'salt', 'iv', 'wrappedDek', 'tag'])
    || passphraseWrap.type !== 'passphrase' || passphraseWrap.kdf !== 'scrypt'
    || typeof passphraseWrap.N !== 'number' || typeof passphraseWrap.r !== 'number'
    || typeof passphraseWrap.p !== 'number'
    // Bounds: a tampered/hostile envelope must not turn restore into a DoS.
    || !Number.isInteger(passphraseWrap.N) || passphraseWrap.N < 2 ** 10 || passphraseWrap.N > 2 ** 20
    || (passphraseWrap.N & (passphraseWrap.N - 1)) !== 0
    || !Number.isInteger(passphraseWrap.r) || passphraseWrap.r < 1 || passphraseWrap.r > 16
    || !Number.isInteger(passphraseWrap.p) || passphraseWrap.p < 1 || passphraseWrap.p > 8) {
    throw fail(DECRYPT_FAIL);
  }
  // Validate every base64 field's shape up front (inspect relies on this).
  decodeB64(value.payloadIv, [12]);
  decodeB64(value.payloadTag, [16]);
  decodeB64(keychainWrap.iv, [12]);
  decodeB64(keychainWrap.wrappedDek, [32]);
  decodeB64(keychainWrap.tag, [16]);
  decodeB64(passphraseWrap.salt, [16, 24, 32]);
  decodeB64(passphraseWrap.iv, [12]);
  decodeB64(passphraseWrap.wrappedDek, [32]);
  decodeB64(passphraseWrap.tag, [16]);
  if (typeof value.payload !== 'string' || value.payload.length === 0) throw fail(DECRYPT_FAIL);
  const payload = Buffer.from(value.payload, 'base64');
  if (payload.length === 0 || payload.toString('base64') !== value.payload) throw fail(DECRYPT_FAIL);
  return value as unknown as Envelope;
};

const unwrapDek = (envelope: Envelope, credentials: BackupCredentials): Buffer => {
  const core = coreAad(envelope);
  const [keychainWrap, passphraseWrap] = envelope.wraps;
  const attempts: Array<() => Buffer> = [];
  if (credentials.passphrase !== undefined) {
    attempts.push(() => {
      const kek = derivePassphraseKey(
        credentials.passphrase!, decodeB64(passphraseWrap.salt, [16, 24, 32]),
        passphraseWrap.N, passphraseWrap.r, passphraseWrap.p,
      );
      const aad = Buffer.concat([core, Buffer.from(
        `|wrap|passphrase|scrypt|${passphraseWrap.N}|${passphraseWrap.r}|${passphraseWrap.p}`, 'utf8',
      )]);
      return gcmDecrypt(kek, decodeB64(passphraseWrap.iv, [12]), decodeB64(passphraseWrap.tag, [16]),
        decodeB64(passphraseWrap.wrappedDek, [32]), aad);
    });
  }
  if (credentials.keychain !== undefined) {
    attempts.push(() => {
      const wrappingKey = credentials.keychain!.getWrappingKey(keychainWrap.keyId);
      if (wrappingKey === undefined || wrappingKey.length !== 32) throw new Error('no key');
      const aad = Buffer.concat([core, Buffer.from(`|wrap|keychain|${keychainWrap.keyId}`, 'utf8')]);
      return gcmDecrypt(wrappingKey, decodeB64(keychainWrap.iv, [12]), decodeB64(keychainWrap.tag, [16]),
        decodeB64(keychainWrap.wrappedDek, [32]), aad);
    });
  }
  for (const attempt of attempts) {
    try {
      const dek = attempt();
      if (dek.length === 32) return dek;
    } catch {
      // Either wrap may open the backup; try the next credential.
    }
  }
  throw fail(DECRYPT_FAIL);
};

export interface DecryptedBackup {
  readonly kind: EncryptedBackupKind;
  readonly createdAt: string;
  readonly plaintext: Buffer;
}

/** Decrypts an envelope with the passphrase and/or keychain key (either suffices). */
export const decryptBackupPayload = (bytes: Buffer, credentials: BackupCredentials): DecryptedBackup => {
  const envelope = parseEnvelope(bytes);
  const dek = unwrapDek(envelope, credentials);
  let plaintext: Buffer;
  try {
    plaintext = gcmDecrypt(dek, decodeB64(envelope.payloadIv, [12]), decodeB64(envelope.payloadTag, [16]),
      Buffer.from(envelope.payload, 'base64'), coreAad(envelope));
  } catch {
    throw fail(DECRYPT_FAIL);
  }
  return { kind: envelope.kind, createdAt: envelope.createdAt, plaintext };
};

/**
 * Passphrase rotation (ADR 0021 rule 3): re-wrap the same DEK under a new
 * passphrase. Payload and keychain wrap are untouched, so old backups do
 * not need re-encryption. Requires the old passphrase or the keychain key.
 */
export const rewrapEncryptedBackupPassphrase = (
  bytes: Buffer,
  credentials: BackupCredentials,
  newPassphrase: string,
): Buffer => {
  const passphrase = requirePassphrase(newPassphrase);
  const envelope = parseEnvelope(bytes);
  const dek = unwrapDek(envelope, credentials);
  const rotated: Envelope = {
    ...envelope,
    wraps: [envelope.wraps[0], wrapWithPassphrase(dek, passphrase, coreAad(envelope))],
  };
  return Buffer.from(`${JSON.stringify(rotated, null, 2)}\n`, 'utf8');
};

export interface BackupInspection {
  readonly encrypted: boolean;
  readonly kind: EncryptedBackupKind | 'plaintext-sqlite' | 'plaintext-export' | 'unknown';
  readonly schema?: string;
  readonly version?: number;
  readonly createdAt?: string;
  readonly keyId?: string;
  readonly wraps?: readonly string[];
}

/**
 * Reports whether a backup file is encrypted (ADR 0021 rule 5): an envelope
 * is reported as encrypted with its wrap types; a plain SQLite snapshot or
 * JSON export is reported as plaintext — never "unknown" for either.
 */
export const inspectBackupBytes = (bytes: Buffer): BackupInspection => {
  try {
    const envelope = parseEnvelope(bytes);
    return {
      encrypted: true,
      kind: envelope.kind,
      schema: envelope.schema,
      version: envelope.version,
      createdAt: envelope.createdAt,
      keyId: envelope.wraps[0].keyId,
      wraps: envelope.wraps.map(wrap => wrap.type),
    };
  } catch {
    // Not an envelope; classify the plaintext forms this package produces.
  }
  if (bytes.subarray(0, 16).toString('latin1') === 'SQLite format 3\0') {
    return { encrypted: false, kind: 'plaintext-sqlite' };
  }
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    if (isPlainRecord(value) && value.schema === 'inventory-shopping-export') {
      return { encrypted: false, kind: 'plaintext-export' };
    }
  } catch {
    // fall through to unknown
  }
  return { encrypted: false, kind: 'unknown' };
};

export const inspectBackupFile = (path: string): BackupInspection =>
  inspectBackupBytes(readFileSync(path));

// --- File-level backup / restore / drill / plaintext retirement ---

const ENCRYPTED_SNAPSHOT_PATTERN = /^inventory-shopping-\d{8}T\d{9}Z\.sqlite\.fpenc$/;
const PLAINTEXT_SNAPSHOT_PATTERN = /^inventory-shopping-\d{8}T\d{9}Z\.sqlite$/;
const PLAINTEXT_EXPORT_PATTERN = /^inventory-shopping-export-\d{8}T\d{9}Z\.json$/;

const partialPathFor = (targetPath: string): string =>
  `${targetPath}.${process.pid}-${randomUUID()}.partial`;

const publishExclusive = (partialPath: string, targetPath: string, existsMessage: string): void => {
  try {
    linkSync(partialPath, targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' || existsSync(targetPath)) {
      throw fail(existsMessage);
    }
    renameSync(partialPath, targetPath);
    return;
  }
  rmSync(partialPath, { force: true });
};

const sha256 = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export interface EncryptedBackupOptions extends Omit<EncryptBackupOptions, 'kind'> {
  readonly keep?: number;
  readonly mirrorDirectory?: string | undefined;
}

export interface EncryptedBackupResult {
  readonly snapshotPath: string;
  readonly removedSnapshots: readonly string[];
  readonly mirrorSnapshotPath?: string;
}

const pruneEncrypted = (directory: string, keep: number): string[] => {
  const stale = readdirSync(directory)
    .filter(name => ENCRYPTED_SNAPSHOT_PATTERN.test(name)).sort().reverse().slice(keep)
    .map(name => join(directory, name));
  for (const path of stale) rmSync(path, { force: true });
  return stale;
};

/**
 * Takes a consistent snapshot, encrypts it dual-wrapped, verifies the
 * envelope decrypts back to the exact snapshot bytes, and only then
 * publishes it. The plaintext snapshot exists solely as a private partial
 * file during the run and is removed before returning (success or failure).
 */
export const backupEncryptedInventoryShoppingStore = (
  databaseFilePath: string,
  backupDirectory: string,
  options: EncryptedBackupOptions,
): EncryptedBackupResult => {
  const keep = options.keep ?? DEFAULT_BACKUP_KEEP;
  if (!Number.isSafeInteger(keep) || keep < 1) throw fail('Backup keep count must be a positive integer.');
  requirePassphrase(options.passphrase);
  if (!existsSync(databaseFilePath)) throw fail('The inventory and shopping list store does not exist.');
  mkdirSync(backupDirectory, { recursive: true });
  const now = (options.now ?? (() => new Date()))();
  const stamp = now.toISOString().replace(/[-:.]/g, '');
  const snapshotPath = join(backupDirectory, `inventory-shopping-${stamp}.sqlite${ENCRYPTED_BACKUP_EXTENSION}`);
  if (existsSync(snapshotPath)) throw fail('An encrypted backup with this timestamp already exists.');
  const newest = readdirSync(backupDirectory)
    .filter(name => ENCRYPTED_SNAPSHOT_PATTERN.test(name)).sort().at(-1);
  if (newest !== undefined && newest > basename(snapshotPath)) {
    throw fail('An encrypted backup with a later timestamp already exists; refusing to back up with a backwards clock.');
  }

  const plaintextPartial = partialPathFor(join(backupDirectory, `inventory-shopping-${stamp}.sqlite`));
  const encryptedPartial = partialPathFor(snapshotPath);
  try {
    let source: DatabaseSync | undefined;
    try {
      source = new DatabaseSync(databaseFilePath, { readOnly: true });
      source.exec(`VACUUM INTO '${plaintextPartial.replaceAll("'", "''")}'`);
    } catch {
      throw fail('Failed to snapshot the inventory and shopping list store.');
    } finally {
      if (source?.isOpen) source.close();
    }
    verifyInventoryShoppingSnapshot(plaintextPartial);
    const plaintext = readFileSync(plaintextPartial);
    const envelope = encryptBackupPayload(plaintext, { ...options, kind: 'sqlite-snapshot', now: () => now });
    // Prove the envelope opens (passphrase path) to the exact bytes before
    // publishing; a backup that cannot be decrypted must never look done.
    const check = decryptBackupPayload(envelope, { passphrase: options.passphrase });
    if (sha256(check.plaintext) !== sha256(plaintext)) {
      throw fail('Encrypted backup verification failed; refusing to publish it.');
    }
    writeFileSync(encryptedPartial, envelope, { flag: 'wx', mode: 0o600 });
    publishExclusive(encryptedPartial, snapshotPath, 'An encrypted backup with this timestamp already exists.');
  } finally {
    rmSync(plaintextPartial, { force: true });
    rmSync(encryptedPartial, { force: true });
  }
  const removedSnapshots = pruneEncrypted(backupDirectory, keep);

  if (options.mirrorDirectory === undefined) return { snapshotPath, removedSnapshots };
  const mirrorSnapshotPath = join(options.mirrorDirectory, basename(snapshotPath));
  const mirrorPartial = partialPathFor(mirrorSnapshotPath);
  try {
    mkdirSync(options.mirrorDirectory, { recursive: true });
    const newestMirror = readdirSync(options.mirrorDirectory)
      .filter(name => ENCRYPTED_SNAPSHOT_PATTERN.test(name)).sort().at(-1);
    if (newestMirror !== undefined && newestMirror >= basename(mirrorSnapshotPath)) {
      throw fail('mirror already holds this or a later encrypted backup');
    }
    copyFileSync(snapshotPath, mirrorPartial, constants.COPYFILE_EXCL);
    // The mirror copy must be a decryptable envelope, not just copied bytes.
    decryptBackupPayload(readFileSync(mirrorPartial), { passphrase: options.passphrase });
    publishExclusive(mirrorPartial, mirrorSnapshotPath, 'mirror encrypted backup already exists');
  } catch {
    try { rmSync(mirrorPartial, { force: true }); } catch { /* mirror may not be a directory */ }
    throw fail(`The local encrypted backup was saved, but copying it to the mirror directory failed: ${snapshotPath}`);
  }
  return {
    snapshotPath,
    removedSnapshots: [...removedSnapshots, ...pruneEncrypted(options.mirrorDirectory, keep)],
    mirrorSnapshotPath,
  };
};

/** Decrypts an encrypted snapshot to a new store path; never overwrites. */
export const restoreEncryptedInventoryShoppingBackup = (
  encryptedPath: string,
  targetDatabaseFilePath: string,
  credentials: BackupCredentials,
): void => {
  const { kind, plaintext } = decryptBackupPayload(readFileSync(encryptedPath), credentials);
  if (kind !== 'sqlite-snapshot') throw fail('This encrypted backup is not a store snapshot; refusing to restore it as one.');
  if (existsSync(targetDatabaseFilePath)) throw fail('Restore target already exists; choose a new path.');
  mkdirSync(dirname(targetDatabaseFilePath), { recursive: true });
  const partialPath = partialPathFor(targetDatabaseFilePath);
  try {
    writeFileSync(partialPath, plaintext, { flag: 'wx', mode: 0o600 });
    verifyInventoryShoppingSnapshot(partialPath);
    publishExclusive(partialPath, targetDatabaseFilePath, 'Restore target already exists; choose a new path.');
  } catch (error) {
    rmSync(partialPath, { force: true });
    if (error instanceof InventoryShoppingRepositoryError) throw error;
    throw fail('Failed to restore the encrypted inventory and shopping list backup.');
  }
};

/** Decrypts any encrypted backup to a new file path; never overwrites. */
export const decryptEncryptedBackupToFile = (
  encryptedPath: string,
  targetPath: string,
  credentials: BackupCredentials,
): EncryptedBackupKind => {
  const { kind, plaintext } = decryptBackupPayload(readFileSync(encryptedPath), credentials);
  if (existsSync(targetPath)) throw fail('Decrypt target already exists; choose a new path.');
  mkdirSync(dirname(targetPath), { recursive: true });
  const partialPath = partialPathFor(targetPath);
  try {
    writeFileSync(partialPath, plaintext, { flag: 'wx', mode: 0o600 });
    publishExclusive(partialPath, targetPath, 'Decrypt target already exists; choose a new path.');
  } catch (error) {
    rmSync(partialPath, { force: true });
    throw error;
  }
  return kind;
};

export interface EncryptedRestoreDrillResult {
  readonly restoredPath: string;
  readonly households: readonly string[];
  readonly inventoryCount: number;
  readonly shoppingCount: number;
}

/**
 * Restore drill (ADR 0021 rule 7): decrypt an encrypted backup into a fresh
 * store in `drillDirectory` and prove the restored records export cleanly.
 * Run with the passphrase (not just the Keychain) to prove the off-site
 * recovery path works on a clean machine.
 */
export const drillEncryptedRestore = (
  encryptedPath: string,
  drillDirectory: string,
  credentials: BackupCredentials,
  options: { readonly now?: () => Date } = {},
): EncryptedRestoreDrillResult => {
  const stamp = (options.now ?? (() => new Date()))().toISOString().replace(/[-:.]/g, '');
  mkdirSync(drillDirectory, { recursive: true });
  const restoredPath = join(drillDirectory, `inventory-shopping-restored-${stamp}.sqlite`);
  if (existsSync(restoredPath)) throw fail('A restore drill with this timestamp already exists.');
  restoreEncryptedInventoryShoppingBackup(encryptedPath, restoredPath, credentials);
  const data = exportInventoryShoppingStore(restoredPath);
  return {
    restoredPath,
    households: [...new Set([
      ...data.inventory.map(item => item.householdId),
      ...data.shopping.map(item => item.householdId),
    ])].sort(),
    inventoryCount: data.inventory.length,
    shoppingCount: data.shopping.length,
  };
};

export interface RetirePlaintextResult {
  readonly converted: readonly string[];
  readonly removedPlaintext: readonly string[];
}

/**
 * Plaintext retirement (ADR 0021 rule 6): every plaintext snapshot/export in
 * `directory` is encrypted dual-wrapped, the envelope is verified to decrypt
 * to the exact original bytes, and only then is the plaintext removed. If a
 * matching `.fpenc` already exists it must decrypt to the same bytes before
 * the plaintext is removed. Any failure stops the run with that plaintext
 * (and all later ones) left untouched.
 */
export const retirePlaintextBackups = (
  directory: string,
  options: Omit<EncryptBackupOptions, 'kind'>,
): RetirePlaintextResult => {
  requirePassphrase(options.passphrase);
  const names = readdirSync(directory)
    .filter(name => PLAINTEXT_SNAPSHOT_PATTERN.test(name) || PLAINTEXT_EXPORT_PATTERN.test(name))
    .sort();
  const converted: string[] = [];
  const removedPlaintext: string[] = [];
  for (const name of names) {
    const plaintextPath = join(directory, name);
    const encryptedPath = `${plaintextPath}${ENCRYPTED_BACKUP_EXTENSION}`;
    const plaintext = readFileSync(plaintextPath);
    if (existsSync(encryptedPath)) {
      const check = decryptBackupPayload(readFileSync(encryptedPath), { passphrase: options.passphrase });
      if (sha256(check.plaintext) !== sha256(plaintext)) {
        throw fail(`Existing encrypted backup does not match its plaintext twin; leaving both untouched: ${name}`);
      }
    } else {
      const kind: EncryptedBackupKind = PLAINTEXT_SNAPSHOT_PATTERN.test(name) ? 'sqlite-snapshot' : 'export-json';
      if (kind === 'sqlite-snapshot') verifyInventoryShoppingSnapshot(plaintextPath);
      const envelope = encryptBackupPayload(plaintext, { ...options, kind });
      const check = decryptBackupPayload(envelope, { passphrase: options.passphrase });
      if (sha256(check.plaintext) !== sha256(plaintext)) {
        throw fail(`Encrypted conversion verification failed; leaving plaintext untouched: ${name}`);
      }
      const partialPath = partialPathFor(encryptedPath);
      try {
        writeFileSync(partialPath, envelope, { flag: 'wx', mode: 0o600 });
        publishExclusive(partialPath, encryptedPath, `Encrypted backup already exists: ${name}`);
      } finally {
        rmSync(partialPath, { force: true });
      }
      converted.push(encryptedPath);
    }
    rmSync(plaintextPath);
    removedPlaintext.push(plaintextPath);
  }
  return { converted, removedPlaintext };
};
