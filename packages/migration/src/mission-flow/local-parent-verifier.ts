import {
  createPasswordHash,
  hasExactKeys,
  isPassword,
  isPlainRecord,
  parsePasswordHashRecord,
  verifyPassword,
  type ParsedPasswordHash,
  type PasswordHashRecord,
} from '@family-platform/domain/local-auth';

const MAX_ID_BYTES = 256;

export type LocalParentPasswordHashRecord = PasswordHashRecord;

export interface LocalParentCredentialConfig {
  readonly parentId: string;
  readonly householdId: string;
  readonly passwordHash: LocalParentPasswordHashRecord;
}

/** Compatible with ParentAuthService's host-supplied verifyCredentials callback. */
export type LocalParentVerifier = (credentials: unknown) => Promise<unknown>;

const isNonblankBoundedId = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= MAX_ID_BYTES;

interface ValidatedConfig {
  readonly parentId: string;
  readonly householdId: string;
  readonly passwordHash: ParsedPasswordHash;
}

const validateConfig = (value: unknown): ValidatedConfig | null => {
  try {
    if (!isPlainRecord(value)
      || !hasExactKeys(value, ['parentId', 'householdId', 'passwordHash'])
      || !isNonblankBoundedId(value.parentId)
      || !isNonblankBoundedId(value.householdId)) return null;

    const passwordHash = parsePasswordHashRecord(value.passwordHash);
    if (passwordHash === null) return null;

    return Object.freeze({
      parentId: value.parentId,
      householdId: value.householdId,
      passwordHash,
    });
  } catch {
    return null;
  }
};

/** Derives and returns a salted record only; it never persists credentials. */
export const createLocalParentPasswordHash = (
  password: string,
): Promise<LocalParentPasswordHashRecord> => createPasswordHash(password);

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

  const { parentId, householdId, passwordHash } = validated;
  return async (credentials: unknown): Promise<unknown> => {
    const password = readSubmittedPassword(credentials);
    if (password === null) return null;

    try {
      if (!await verifyPassword(passwordHash, password)) return null;
      return { parentId, householdId };
    } catch {
      return null;
    }
  };
};
