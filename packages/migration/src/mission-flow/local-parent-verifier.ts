import {
  randomBytes,
  scrypt as scryptCallback,
  timingSafeEqual,
} from 'node:crypto';

const SCRYPT_PARAMETERS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keyLength: 32,
  saltLengthBytes: 16,
});

const SCRYPT_MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const MAX_PASSWORD_BYTES = 1_024;
const MAX_ID_BYTES = 256;

export interface LocalParentPasswordHashRecord {
  readonly algorithm: 'scrypt';
  readonly version: 'scrypt-v1';
  readonly parameters: Readonly<typeof SCRYPT_PARAMETERS>;
  readonly salt: string;
  readonly hash: string;
}

export interface LocalParentCredentialConfig {
  readonly parentId: string;
  readonly householdId: string;
  readonly passwordHash: LocalParentPasswordHashRecord;
}

/** Compatible with ParentAuthService's host-supplied verifyCredentials callback. */
export type LocalParentVerifier = (credentials: unknown) => Promise<unknown>;

const derivePasswordKey = (password: string, salt: Buffer): Promise<Buffer> => new Promise((resolve, reject) => {
  scryptCallback(password, salt, SCRYPT_PARAMETERS.keyLength, {
    N: SCRYPT_PARAMETERS.N,
    r: SCRYPT_PARAMETERS.r,
    p: SCRYPT_PARAMETERS.p,
    maxmem: SCRYPT_MAX_MEMORY_BYTES,
  }, (error, derivedKey) => {
    if (error !== null) reject(error);
    else resolve(derivedKey);
  });
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every((key) => typeof key === 'string' && expected.includes(key));
};

const isNonblankBoundedId = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= MAX_ID_BYTES;

const isPassword = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES;

const decodeCanonicalBase64Url = (value: unknown, expectedBytes: number): Buffer | null => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== expectedBytes || decoded.toString('base64url') !== value) return null;
  return decoded;
};

interface ValidatedConfig {
  readonly parentId: string;
  readonly householdId: string;
  readonly salt: Buffer;
  readonly hash: Buffer;
}

const validateConfig = (value: unknown): ValidatedConfig | null => {
  try {
    if (!isPlainRecord(value)
      || !hasExactKeys(value, ['parentId', 'householdId', 'passwordHash'])
      || !isNonblankBoundedId(value.parentId)
      || !isNonblankBoundedId(value.householdId)
      || !isPlainRecord(value.passwordHash)) return null;

    const record = value.passwordHash;
    if (!hasExactKeys(record, ['algorithm', 'version', 'parameters', 'salt', 'hash'])
      || record.algorithm !== 'scrypt'
      || record.version !== 'scrypt-v1'
      || !isPlainRecord(record.parameters)) return null;

    const parameters = record.parameters;
    const parameterKeys = ['N', 'r', 'p', 'keyLength', 'saltLengthBytes'];
    if (!hasExactKeys(parameters, parameterKeys)
      || parameters.N !== SCRYPT_PARAMETERS.N
      || parameters.r !== SCRYPT_PARAMETERS.r
      || parameters.p !== SCRYPT_PARAMETERS.p
      || parameters.keyLength !== SCRYPT_PARAMETERS.keyLength
      || parameters.saltLengthBytes !== SCRYPT_PARAMETERS.saltLengthBytes) return null;

    const salt = decodeCanonicalBase64Url(record.salt, SCRYPT_PARAMETERS.saltLengthBytes);
    const hash = decodeCanonicalBase64Url(record.hash, SCRYPT_PARAMETERS.keyLength);
    if (salt === null || hash === null) return null;

    return Object.freeze({
      parentId: value.parentId,
      householdId: value.householdId,
      salt,
      hash,
    });
  } catch {
    return null;
  }
};

/** Derives and returns a salted record only; it never persists credentials. */
export const createLocalParentPasswordHash = async (
  password: string,
): Promise<LocalParentPasswordHashRecord> => {
  if (!isPassword(password)) {
    throw new TypeError('Password must be nonblank and at most 1024 UTF-8 bytes.');
  }

  const salt = randomBytes(SCRYPT_PARAMETERS.saltLengthBytes);
  const derivedKey = await derivePasswordKey(password, salt);
  return Object.freeze({
    algorithm: 'scrypt',
    version: 'scrypt-v1',
    parameters: SCRYPT_PARAMETERS,
    salt: salt.toString('base64url'),
    hash: derivedKey.toString('base64url'),
  });
};

const readSubmittedPassword = (credentials: unknown): string | null => {
  try {
    if (!isPlainRecord(credentials)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(credentials, 'password');
    if (descriptor === undefined || !('value' in descriptor) || !isPassword(descriptor.value)) return null;
    return descriptor.value;
  } catch {
    return null;
  }
};

/**
 * Creates a PET-08-compatible verifier from trusted host configuration.
 * Missing or malformed configuration returns undefined, leaving parent auth disabled.
 */
export const createLocalParentVerifier = (
  config: LocalParentCredentialConfig | null | undefined,
): LocalParentVerifier | undefined => {
  const validated = validateConfig(config);
  if (validated === null) return undefined;

  const { parentId, householdId, salt, hash } = validated;
  return async (credentials: unknown): Promise<unknown> => {
    const password = readSubmittedPassword(credentials);
    if (password === null) return null;

    try {
      const actual = await derivePasswordKey(password, salt);
      if (!timingSafeEqual(hash, actual)) return null;
      return { parentId, householdId };
    } catch {
      return null;
    }
  };
};
