/**
 * Family sign-in for /inventory-shopping: checks a member's password, issues
 * an in-memory session, and re-checks the member on every request.
 *
 * The members file is re-read per request on purpose. A password reset or a
 * disabled member therefore takes effect on the very next request, without
 * restarting the server or telling it anything.
 */
import { createHash, randomBytes } from 'node:crypto';
import {
  AnonymousCsrfTokens,
  LoginAttemptLimiter,
  isOpaqueToken,
  isPassword,
  newOpaqueToken,
  opaqueTokenHash,
  parsePasswordHashRecord,
  verifyPassword,
  type ParsedPasswordHash,
} from '@family-platform/domain/local-auth';
import {
  FamilyLoginConfigError,
  normalizeMemberId,
  normalizePassword,
  readFamilyMembers,
  type FamilyMember,
} from './family-members.js';
import type { InventoryShoppingTrustedSession } from './trusted-session.js';

export const DEFAULT_FAMILY_SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 1024;
/**
 * Per device address, across accounts. Higher than the per-account limit so
 * one person's typos do not lock out the rest of a shared device.
 */
const ADDRESS_FAILURE_LIMIT = 20;

export interface FamilyLoginOptions {
  /** Private (0600) members file written by the members command. */
  readonly membersFilePath: string;
  readonly sessionTtlMs?: number;
}

export interface FamilyIdentity {
  readonly session: InventoryShoppingTrustedSession;
  readonly displayName: string;
  readonly csrfToken: string;
}

export type FamilyLoginResult =
  | { readonly ok: true; readonly member: FamilyMember; readonly sessionToken: string }
  | {
    readonly ok: false;
    readonly reason: 'invalid_credentials' | 'rate_limited' | 'unavailable';
    /** Set only when the submitted account exists; for the audit log, never for the response. */
    readonly member?: FamilyMember;
  };

/** Rounded up, so it never promises a sign-in that would still be refused. */
export const formatLockoutRemaining = (remainingMs: number): string =>
  `還要等 ${Math.max(1, Math.ceil(remainingMs / 60_000))} 分鐘`;

/** One active member who cannot sign in until `blockedUntil`. */
export interface MemberLockout {
  readonly member: FamilyMember;
  readonly blockedUntil: number;
}

export type MemberUnlockResult =
  | { readonly ok: true; readonly member: FamilyMember }
  | {
    readonly ok: false;
    readonly reason: 'not_locked' | 'not_found' | 'cross_household';
    /** Set only when the account exists; for the audit log, never for the response. */
    readonly member?: FamilyMember;
  };

interface SessionRecord {
  readonly memberId: string;
  readonly fingerprint: string;
  readonly csrfToken: string;
  readonly expiresAt: number;
}

/** Changes with the password or household, so older sessions stop matching. */
const credentialFingerprint = ({ memberId, householdId, passwordHash }: FamilyMember): string =>
  createHash('sha256')
    .update(JSON.stringify([memberId, householdId, passwordHash.salt, passwordHash.hash]), 'utf8')
    .digest('hex');

export class FamilyLogin {
  readonly #membersFilePath: string;
  readonly #sessionTtlMs: number;
  readonly #now: () => number;
  readonly #sessions = new Map<string, SessionRecord>();
  readonly #addressAttempts = new LoginAttemptLimiter(ADDRESS_FAILURE_LIMIT);
  // Kept apart so that trying thousands of made-up accounts cannot push a real
  // account's failure count out of the bounded table.
  readonly #memberAttempts = new LoginAttemptLimiter();
  readonly #unknownAccountAttempts = new LoginAttemptLimiter();
  /** Never matches; gives an unknown account the same work as a wrong password. */
  readonly #decoy: ParsedPasswordHash = { salt: randomBytes(16), hash: randomBytes(32) };
  #loginQueue: Promise<unknown> = Promise.resolve();

  /** Double-submit tokens for the login form itself. */
  readonly loginFormTokens = new AnonymousCsrfTokens();

  /** Throws when the members file is unusable or nobody in it could sign in. */
  constructor(options: FamilyLoginOptions, now: () => number) {
    this.#membersFilePath = options.membersFilePath;
    this.#sessionTtlMs = options.sessionTtlMs ?? DEFAULT_FAMILY_SESSION_TTL_MS;
    this.#now = now;
    if (!Number.isSafeInteger(this.#sessionTtlMs) || this.#sessionTtlMs <= 0) {
      throw new RangeError('Family session lifetime must be a positive number of milliseconds.');
    }
    if (!readFamilyMembers(this.#membersFilePath).some(member => member.active)) {
      throw new FamilyLoginConfigError(`成員設定檔裡沒有啟用中的成員：${this.#membersFilePath}。請先用 members 指令新增。`);
    }
  }

  get sessionTtlMs(): number {
    return this.#sessionTtlMs;
  }

  authenticate(sessionToken: string | undefined): FamilyIdentity | undefined {
    if (!isOpaqueToken(sessionToken)) return undefined;
    const key = opaqueTokenHash(sessionToken);
    const record = this.#sessions.get(key);
    if (record === undefined) return undefined;
    if (record.expiresAt <= this.#now()) {
      this.#sessions.delete(key);
      return undefined;
    }
    const members = this.#readMembers();
    if (members === undefined) return undefined;
    const member = members.find(candidate => candidate.memberId === record.memberId);
    if (member === undefined || !member.active || credentialFingerprint(member) !== record.fingerprint) {
      this.#sessions.delete(key);
      return undefined;
    }
    return {
      session: {
        subjectId: member.memberId,
        householdId: member.householdId,
        role: member.role,
        active: true,
        revoked: false,
      },
      displayName: member.displayName,
      csrfToken: record.csrfToken,
    };
  }

  /**
   * One login at a time: parallel guesses would otherwise all pass the
   * attempt limit before the first failure is counted.
   */
  login(
    memberIdInput: string,
    password: string,
    remoteAddress: string,
    priorSessionToken?: string,
  ): Promise<FamilyLoginResult> {
    const result = this.#loginQueue.then(() =>
      this.#login(memberIdInput, password, remoteAddress, priorSessionToken));
    this.#loginQueue = result.catch(() => undefined);
    return result;
  }

  logout(sessionToken: string | undefined): void {
    if (isOpaqueToken(sessionToken)) this.#sessions.delete(opaqueTokenHash(sessionToken));
  }

  /** Active members who are locked out now; without a household, everyone's. */
  lockouts(householdId?: string): readonly MemberLockout[] {
    const now = this.#now();
    return (this.#readMembers() ?? []).flatMap(member => {
      const blockedUntil = member.active && (householdId === undefined || member.householdId === householdId)
        ? this.#memberAttempts.blockedUntil(opaqueTokenHash(member.memberId), now)
        : undefined;
      return blockedUntil === undefined ? [] : [{ member, blockedUntil }];
    });
  }

  /**
   * Ends one member's lockout. The caller decides who may do this. The
   * per-device limit stays, so unlocking over and over does not allow
   * endless guessing. Queued with the logins, so a guess being checked right
   * now is still counted.
   */
  unlock(memberIdInput: string, householdId?: string): Promise<MemberUnlockResult> {
    const result = this.#loginQueue.then((): MemberUnlockResult => {
      const memberId = normalizeMemberId(memberIdInput);
      const member = this.#readMembers()?.find(candidate => candidate.memberId === memberId && candidate.active);
      if (member === undefined) return { ok: false, reason: 'not_found' };
      if (householdId !== undefined && member.householdId !== householdId) {
        return { ok: false, reason: 'cross_household', member };
      }
      const accountKey = opaqueTokenHash(memberId);
      if (this.#memberAttempts.blockedUntil(accountKey, this.#now()) === undefined) {
        return { ok: false, reason: 'not_locked', member };
      }
      this.#memberAttempts.clear(accountKey);
      return { ok: true, member };
    });
    this.#loginQueue = result.catch(() => undefined);
    return result;
  }

  async #login(
    memberIdInput: string,
    password: string,
    remoteAddress: string,
    priorSessionToken: string | undefined,
  ): Promise<FamilyLoginResult> {
    const now = this.#now();
    this.#prune(now);
    const members = this.#readMembers();
    if (members === undefined) return { ok: false, reason: 'unavailable' };

    const memberId = normalizeMemberId(memberIdInput);
    const member = members.find(candidate => candidate.memberId === memberId);
    const known = member === undefined ? {} : { member };
    const accountAttempts = member === undefined ? this.#unknownAccountAttempts : this.#memberAttempts;
    const accountKey = opaqueTokenHash(memberId);
    const attempts = [
      this.#addressAttempts.open(remoteAddress, now),
      accountAttempts.open(accountKey, now),
    ];
    if (attempts.some(attempt => attempt.blocked)) return { ok: false, reason: 'rate_limited', ...known };

    const candidate = normalizePassword(password);
    const expected = member === undefined ? null : parsePasswordHashRecord(member.passwordHash);
    const matches = isPassword(candidate) && await verifyPassword(expected ?? this.#decoy, candidate);
    if (!matches || member === undefined || !member.active) {
      const lockedOut = attempts.map(attempt => attempt.fail()).includes(true);
      return { ok: false, reason: lockedOut ? 'rate_limited' : 'invalid_credentials', ...known };
    }

    accountAttempts.clear(accountKey);
    this.logout(priorSessionToken);
    while (this.#sessions.size >= MAX_SESSIONS) {
      const oldest = this.#sessions.keys().next().value as string;
      this.#sessions.delete(oldest);
    }
    const sessionToken = newOpaqueToken();
    this.#sessions.set(opaqueTokenHash(sessionToken), {
      memberId: member.memberId,
      fingerprint: credentialFingerprint(member),
      csrfToken: newOpaqueToken(),
      expiresAt: now + this.#sessionTtlMs,
    });
    return { ok: true, member, sessionToken };
  }

  /** An unreadable or loosened members file signs nobody in, and lets nobody stay in. */
  #readMembers(): readonly FamilyMember[] | undefined {
    try {
      return readFamilyMembers(this.#membersFilePath);
    } catch {
      return undefined;
    }
  }

  #prune(now: number): void {
    this.#addressAttempts.prune(now);
    this.#memberAttempts.prune(now);
    this.#unknownAccountAttempts.prune(now);
    for (const [key, record] of this.#sessions) {
      if (record.expiresAt <= now) this.#sessions.delete(key);
    }
  }
}
