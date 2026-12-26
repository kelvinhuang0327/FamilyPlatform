/**
 * Password and login primitives shared by every local sign-in (Mission parent
 * review, family login for /inventory-shopping). Node-only, so it is a
 * separate entry point (`@family-platform/domain/local-auth`) instead of part
 * of the package index.
 */
import { createHash, randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';

export const PASSWORD_SCRYPT_PARAMETERS = Object.freeze({
  N: 16_384,
  r: 8,
  p: 1,
  keyLength: 32,
  saltLengthBytes: 16,
});

const SCRYPT_MAX_MEMORY_BYTES = 32 * 1024 * 1024;
const MAX_PASSWORD_BYTES = 1_024;

/** What may be stored for a password: a salted scrypt hash, never the password. */
export interface PasswordHashRecord {
  readonly algorithm: 'scrypt';
  readonly version: 'scrypt-v1';
  readonly parameters: Readonly<typeof PASSWORD_SCRYPT_PARAMETERS>;
  readonly salt: string;
  readonly hash: string;
}

export interface ParsedPasswordHash {
  readonly salt: Buffer;
  readonly hash: Buffer;
}

export const isPlainRecord = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export const hasExactKeys = (value: Record<string, unknown>, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every((key) => typeof key === 'string' && expected.includes(key));
};

export const isPassword = (value: unknown): value is string =>
  typeof value === 'string'
  && value.trim().length > 0
  && Buffer.byteLength(value, 'utf8') <= MAX_PASSWORD_BYTES;

const derivePasswordKey = (password: string, salt: Buffer): Promise<Buffer> => new Promise((resolve, reject) => {
  scryptCallback(password, salt, PASSWORD_SCRYPT_PARAMETERS.keyLength, {
    N: PASSWORD_SCRYPT_PARAMETERS.N,
    r: PASSWORD_SCRYPT_PARAMETERS.r,
    p: PASSWORD_SCRYPT_PARAMETERS.p,
    maxmem: SCRYPT_MAX_MEMORY_BYTES,
  }, (error, derivedKey) => {
    if (error !== null) reject(error);
    else resolve(derivedKey);
  });
});

/** Derives and returns a salted record only; it never persists credentials. */
export const createPasswordHash = async (password: string): Promise<PasswordHashRecord> => {
  if (!isPassword(password)) {
    throw new TypeError('Password must be nonblank and at most 1024 UTF-8 bytes.');
  }

  const salt = randomBytes(PASSWORD_SCRYPT_PARAMETERS.saltLengthBytes);
  const derivedKey = await derivePasswordKey(password, salt);
  return Object.freeze({
    algorithm: 'scrypt',
    version: 'scrypt-v1',
    parameters: PASSWORD_SCRYPT_PARAMETERS,
    salt: salt.toString('base64url'),
    hash: derivedKey.toString('base64url'),
  });
};

const decodeCanonicalBase64Url = (value: unknown, expectedBytes: number): Buffer | null => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  const decoded = Buffer.from(value, 'base64url');
  if (decoded.length !== expectedBytes || decoded.toString('base64url') !== value) return null;
  return decoded;
};

/** Accepts exactly the shape `createPasswordHash` writes; anything else is null. */
export const parsePasswordHashRecord = (value: unknown): ParsedPasswordHash | null => {
  if (!isPlainRecord(value)
    || !hasExactKeys(value, ['algorithm', 'version', 'parameters', 'salt', 'hash'])
    || value.algorithm !== 'scrypt'
    || value.version !== 'scrypt-v1'
    || !isPlainRecord(value.parameters)) return null;

  const { parameters } = value;
  const expected = Object.entries(PASSWORD_SCRYPT_PARAMETERS);
  if (!hasExactKeys(parameters, expected.map(([key]) => key))
    || expected.some(([key, setting]) => parameters[key] !== setting)) return null;

  const salt = decodeCanonicalBase64Url(value.salt, PASSWORD_SCRYPT_PARAMETERS.saltLengthBytes);
  const hash = decodeCanonicalBase64Url(value.hash, PASSWORD_SCRYPT_PARAMETERS.keyLength);
  return salt === null || hash === null ? null : { salt, hash };
};

export const verifyPassword = async (
  { salt, hash }: ParsedPasswordHash,
  password: string,
): Promise<boolean> => timingSafeEqual(hash, await derivePasswordKey(password, salt));

/** 256-bit random token for session and CSRF cookies. */
export const newOpaqueToken = (): string => randomBytes(32).toString('base64url');

export const isOpaqueToken = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9_-]{43}$/.test(value);

/** Servers keep only this hash, so a memory dump does not reveal live cookies. */
export const opaqueTokenHash = (value: string): string =>
  createHash('sha256').update(value, 'utf8').digest('hex');

export const opaqueTokenMatches = (expectedHash: string, value: string | undefined): boolean => {
  if (!isOpaqueToken(value)) return false;
  const actualHash = opaqueTokenHash(value);
  return timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(actualHash, 'hex'));
};

export const ANONYMOUS_CSRF_TTL_MS = 5 * 60 * 1000;
const MAX_CSRF_TOKENS = 2048;

/** Short-lived double-submit tokens for forms sent before anyone is signed in. */
export class AnonymousCsrfTokens {
  readonly #expiresAt = new Map<string, number>();

  issue(now: number): string {
    this.prune(now);
    while (this.#expiresAt.size >= MAX_CSRF_TOKENS) {
      const oldest = this.#expiresAt.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.#expiresAt.delete(oldest);
    }
    const token = newOpaqueToken();
    this.#expiresAt.set(opaqueTokenHash(token), now + ANONYMOUS_CSRF_TTL_MS);
    return token;
  }

  verify(cookieToken: string | undefined, proof: string | undefined, now: number, consume = false): boolean {
    if (!isOpaqueToken(cookieToken) || !isOpaqueToken(proof)
      || !opaqueTokenMatches(opaqueTokenHash(cookieToken), proof)) return false;
    const hash = opaqueTokenHash(cookieToken);
    const expiresAt = this.#expiresAt.get(hash);
    if (expiresAt === undefined || expiresAt <= now) {
      this.#expiresAt.delete(hash);
      return false;
    }
    if (consume) this.#expiresAt.delete(hash);
    return true;
  }

  prune(now: number): void {
    for (const [hash, expiresAt] of this.#expiresAt) {
      if (expiresAt <= now) this.#expiresAt.delete(hash);
    }
  }
}

export const LOGIN_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_FAILURE_LIMIT = 5;
const MAX_LOGIN_BUCKETS = 2048;

interface LoginBucket {
  failures: number;
  windowStartedAt: number;
  blockedUntil: number;
}

export interface LoginAttempt {
  readonly blocked: boolean;
  /** Counts one failed login; true when this failure starts the lockout. */
  fail(): boolean;
}

/** Fixed-window failure counter with a full-window lockout, per caller-chosen key. */
export class LoginAttemptLimiter {
  readonly #failureLimit: number;
  readonly #buckets = new Map<string, LoginBucket>();

  constructor(failureLimit = LOGIN_FAILURE_LIMIT) {
    this.#failureLimit = failureLimit;
  }

  open(key: string, now: number): LoginAttempt {
    const bucket = this.#bucket(key, now);
    return {
      blocked: bucket.blockedUntil > now,
      fail: () => {
        bucket.failures += 1;
        if (bucket.failures < this.#failureLimit) return false;
        bucket.blockedUntil = now + LOGIN_WINDOW_MS;
        return true;
      },
    };
  }

  clear(key: string): void {
    this.#buckets.delete(key);
  }

  /** When the lockout ends, or undefined when the key is not locked out. */
  blockedUntil(key: string, now: number): number | undefined {
    const blockedUntil = this.#buckets.get(key)?.blockedUntil ?? 0;
    return blockedUntil > now ? blockedUntil : undefined;
  }

  prune(now: number): void {
    for (const [key, bucket] of this.#buckets) {
      if (now - bucket.windowStartedAt >= LOGIN_WINDOW_MS && bucket.blockedUntil <= now) {
        this.#buckets.delete(key);
      }
    }
  }

  #bucket(key: string, now: number): LoginBucket {
    let bucket = this.#buckets.get(key);
    if (bucket !== undefined && bucket.blockedUntil > now) return bucket;
    if (bucket === undefined || now - bucket.windowStartedAt >= LOGIN_WINDOW_MS) {
      if (this.#buckets.size >= MAX_LOGIN_BUCKETS) {
        const oldest = this.#buckets.keys().next().value as string | undefined;
        if (oldest !== undefined) this.#buckets.delete(oldest);
      }
      bucket = { failures: 0, windowStartedAt: now, blockedUntil: 0 };
      this.#buckets.set(key, bucket);
    }
    return bucket;
  }
}
