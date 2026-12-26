import { randomBytes } from 'node:crypto';
import {
  AnonymousCsrfTokens,
  LoginAttemptLimiter,
  isOpaqueToken,
  isPlainRecord as isPlainObject,
  newOpaqueToken as newToken,
  opaqueTokenHash as tokenHash,
  opaqueTokenMatches as constantTimeHashMatches,
} from '@family-platform/domain/local-auth';

export { ANONYMOUS_CSRF_TTL_MS } from '@family-platform/domain/local-auth';

export const PARENT_SESSION_COOKIE_NAME = 'mission_parent_session';
export const MISSION_CSRF_COOKIE_NAME = 'mission_csrf';

const DEFAULT_SESSION_TTL_MS = 30 * 60 * 1000;
const MAX_SESSIONS = 4096;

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

const verifiedIdentity = (value: unknown): VerifiedParentIdentity | null => {
  if (!isPlainObject(value)) return null;
  const keys = Reflect.ownKeys(value);
  if (keys.length !== 2 || !keys.every((key) => key === 'parentId' || key === 'householdId')) return null;
  if (typeof value.parentId !== 'string' || value.parentId.trim().length === 0
    || typeof value.householdId !== 'string' || value.householdId.trim().length === 0) return null;
  return { parentId: value.parentId, householdId: value.householdId };
};

export class ParentAuthService {
  readonly #verifyCredentials: CreateParentAuthOptions['verifyCredentials'];
  readonly #sessionTtlMs: number;
  readonly #now: () => number;
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #anonymousCsrf = new AnonymousCsrfTokens();
  readonly #loginAttempts = new LoginAttemptLimiter();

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
    return this.#anonymousCsrf.issue(now);
  }

  verifyAnonymousCsrf(cookieToken: string | undefined, proof: string | undefined, consume = false): boolean {
    return this.#anonymousCsrf.verify(cookieToken, proof, this.#now(), consume);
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
    const attempt = this.#loginAttempts.open(remoteAddress, now);
    if (attempt.blocked) return { ok: false, reason: 'rate-limited' };

    let identity: VerifiedParentIdentity | null = null;
    try {
      identity = verifiedIdentity(await this.#verifyCredentials(credentials));
    } catch {
      identity = null;
    }
    if (identity === null) {
      return { ok: false, reason: attempt.fail() ? 'rate-limited' : 'invalid' };
    }

    this.#loginAttempts.clear(remoteAddress);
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

  #prune(now: number): void {
    this.#anonymousCsrf.prune(now);
    this.#loginAttempts.prune(now);
    for (const [hash, record] of this.#sessions) {
      if (Date.parse(record.expiresAt) <= now) this.#sessions.delete(hash);
    }
  }
}
