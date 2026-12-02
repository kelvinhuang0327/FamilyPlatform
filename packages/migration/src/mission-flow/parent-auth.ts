import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const PARENT_SESSION_COOKIE_NAME = 'mission_parent_session';
export const MISSION_CSRF_COOKIE_NAME = 'mission_csrf';
export const ANONYMOUS_CSRF_TTL_MS = 5 * 60 * 1000;

const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_FAILURE_LIMIT = 5;
const MAX_CSRF_TOKENS = 2048;
const MAX_SESSIONS = 4096;
const MAX_LOGIN_BUCKETS = 2048;

export interface VerifiedParentIdentity {
  readonly parentId: string;
  readonly householdId: string;
}

export interface ParentContext extends VerifiedParentIdentity {
  readonly sessionId: string;
  readonly expiresAt: string;
}

export interface CreateParentAuthOptions {
  /** Host supplied verifier. Its result, never request identity fields, defines the parent. */
  readonly verifyCredentials?: (credentials: unknown) => unknown | Promise<unknown>;
  readonly sessionTtlMs?: number;
  /** Clock injection is for deterministic local tests. */
  readonly now?: () => number;
}

export type ParentLoginResult =
  | Readonly<{ ok: true; sessionToken: string; csrfToken: string; context: ParentContext }>
  | Readonly<{ ok: false; reason: 'unavailable' | 'invalid' | 'rate-limited' }>;

interface SessionRecord extends ParentContext {
  readonly csrfToken: string;
  readonly csrfHash: string;
}

interface LoginBucket {
  failures: number;
  windowStartedAt: number;
  blockedUntil: number;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const verifiedIdentity = (value: unknown): VerifiedParentIdentity | null => {
  if (!isPlainObject(value)) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.every((key) => key === 'parentId' || key === 'householdId')) return null;
  if (typeof value.parentId !== 'string' || value.parentId.trim().length === 0
    || typeof value.householdId !== 'string' || value.householdId.trim().length === 0) return null;
  return { parentId: value.parentId, householdId: value.householdId };
};

const tokenHash = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

const isOpaqueToken = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9_-]{43}$/.test(value);

const constantTimeHashMatches = (expectedHash: string, value: string | undefined): boolean => {
  if (!isOpaqueToken(value)) return false;
  const actualHash = tokenHash(value);
  return timingSafeEqual(Buffer.from(expectedHash, 'hex'), Buffer.from(actualHash, 'hex'));
};

const newToken = (): string => randomBytes(32).toString('base64url');

export class ParentAuthService {
  readonly #verifyCredentials: CreateParentAuthOptions['verifyCredentials'];
  readonly #sessionTtlMs: number;
  readonly #now: () => number;
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #anonymousCsrf = new Map<string, number>();
  readonly #loginBuckets = new Map<string, LoginBucket>();

  constructor(options: CreateParentAuthOptions = {}) {
    if (options.verifyCredentials !== undefined && typeof options.verifyCredentials !== 'function') {
      throw new TypeError('Parent verifier must be a host supplied function.');
    }
    const ttl = options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
    if (!Number.isSafeInteger(ttl) || ttl < 60_000 || ttl > 24 * 60 * 60 * 1000) {
      throw new RangeError('Parent session lifetime must be from one minute to one day.');
    }
    this.#verifyCredentials = options.verifyCredentials;
    this.#sessionTtlMs = ttl;
    this.#now = options.now ?? Date.now;
  }

  get configured(): boolean {
    return this.#verifyCredentials !== undefined;
  }

  issueAnonymousCsrfToken(): string {
    const now = this.#now();
    this.#prune(now);
    while (this.#anonymousCsrf.size >= MAX_CSRF_TOKENS) {
      const oldest = this.#anonymousCsrf.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.#anonymousCsrf.delete(oldest);
    }
    const token = newToken();
    this.#anonymousCsrf.set(tokenHash(token), now + ANONYMOUS_CSRF_TTL_MS);
    return token;
  }

  verifyAnonymousCsrf(cookieToken: string | undefined, proof: string | undefined, consume = false): boolean {
    if (!isOpaqueToken(cookieToken) || !isOpaqueToken(proof)
      || !constantTimeHashMatches(tokenHash(cookieToken), proof)) return false;
    const hash = tokenHash(cookieToken);
    const expiresAt = this.#anonymousCsrf.get(hash);
    if (expiresAt === undefined || expiresAt <= this.#now()) {
      this.#anonymousCsrf.delete(hash);
      return false;
    }
    if (consume) this.#anonymousCsrf.delete(hash);
    return true;
  }

  getSession(sessionToken: string | undefined): ParentContext | null {
    if (!isOpaqueToken(sessionToken)) return null;
    const hash = tokenHash(sessionToken);
    const record = this.#sessions.get(hash);
    if (record === undefined) return null;
    if (Date.parse(record.expiresAt) <= this.#now()) {
      this.#sessions.delete(hash);
      return null;
    }
    return {
      parentId: record.parentId,
      householdId: record.householdId,
      sessionId: record.sessionId,
      expiresAt: record.expiresAt,
    };
  }

  getSessionCsrfToken(sessionToken: string | undefined): string | null {
    if (!isOpaqueToken(sessionToken)) return null;
    const hash = tokenHash(sessionToken);
    const record = this.#sessions.get(hash);
    if (record === undefined || Date.parse(record.expiresAt) <= this.#now()) {
      this.#sessions.delete(hash);
      return null;
    }
    return record.csrfToken;
  }

  verifySessionCsrf(
    sessionToken: string | undefined,
    cookieToken: string | undefined,
    proof: string | undefined,
  ): boolean {
    if (!isOpaqueToken(sessionToken) || !isOpaqueToken(cookieToken) || !isOpaqueToken(proof)
      || !constantTimeHashMatches(tokenHash(cookieToken), proof)) return false;
    const hash = tokenHash(sessionToken);
    const record = this.#sessions.get(hash);
    if (record === undefined || Date.parse(record.expiresAt) <= this.#now()) {
      this.#sessions.delete(hash);
      return false;
    }
    return constantTimeHashMatches(record.csrfHash, cookieToken);
  }

  async login(credentials: unknown, remoteAddress: string, priorSessionToken?: string): Promise<ParentLoginResult> {
    if (this.#verifyCredentials === undefined) return { ok: false, reason: 'unavailable' };
    const now = this.#now();
    this.#prune(now);
    const bucket = this.#loginBucket(remoteAddress, now);
    if (bucket.blockedUntil > now) return { ok: false, reason: 'rate-limited' };

    let identity: VerifiedParentIdentity | null = null;
    try {
      identity = verifiedIdentity(await this.#verifyCredentials(credentials));
    } catch {
      identity = null;
    }
    if (identity === null) {
      bucket.failures += 1;
      if (bucket.failures >= LOGIN_FAILURE_LIMIT) {
        bucket.blockedUntil = now + LOGIN_WINDOW_MS;
        return { ok: false, reason: 'rate-limited' };
      }
      return { ok: false, reason: 'invalid' };
    }

    this.#loginBuckets.delete(remoteAddress);
    this.revokeSession(priorSessionToken);
    if (this.#sessions.size >= MAX_SESSIONS) return { ok: false, reason: 'unavailable' };

    const sessionToken = newToken();
    const sessionHash = tokenHash(sessionToken);
    const csrfToken = newToken();
    const context: ParentContext = {
      parentId: identity.parentId,
      householdId: identity.householdId,
      sessionId: randomBytes(16).toString('hex'),
      expiresAt: new Date(now + this.#sessionTtlMs).toISOString(),
    };
    this.#sessions.set(sessionHash, { ...context, csrfToken, csrfHash: tokenHash(csrfToken) });
    return { ok: true, sessionToken, csrfToken, context };
  }

  revokeSession(sessionToken: string | undefined): void {
    if (!isOpaqueToken(sessionToken)) return;
    this.#sessions.delete(tokenHash(sessionToken));
  }

  #loginBucket(remoteAddress: string, now: number): LoginBucket {
    let bucket = this.#loginBuckets.get(remoteAddress);
    if (bucket !== undefined && bucket.blockedUntil > now) return bucket;
    if (bucket === undefined || now - bucket.windowStartedAt >= LOGIN_WINDOW_MS) {
      if (this.#loginBuckets.size >= MAX_LOGIN_BUCKETS) {
        const oldest = this.#loginBuckets.keys().next().value as string | undefined;
        if (oldest !== undefined) this.#loginBuckets.delete(oldest);
      }
      bucket = { failures: 0, windowStartedAt: now, blockedUntil: 0 };
      this.#loginBuckets.set(remoteAddress, bucket);
    }
    return bucket;
  }

  #prune(now: number): void {
    for (const [hash, expiresAt] of this.#anonymousCsrf) {
      if (expiresAt <= now) this.#anonymousCsrf.delete(hash);
    }
    for (const [hash, record] of this.#sessions) {
      if (Date.parse(record.expiresAt) <= now) this.#sessions.delete(hash);
    }
    for (const [address, bucket] of this.#loginBuckets) {
      if (now - bucket.windowStartedAt >= LOGIN_WINDOW_MS && bucket.blockedUntil <= now) {
        this.#loginBuckets.delete(address);
      }
    }
  }
}
