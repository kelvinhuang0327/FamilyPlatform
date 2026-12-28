/**
 * F3: trusted session boundary for the inventory/shopping surface.
 *
 * The household and actor for every request come from a host-provided
 * session resolver, never from client-supplied values. The host verifies
 * credentials (cookie, bearer token, reverse-proxy identity, ...) and
 * returns a session object; this module validates its exact shape and
 * fails closed on anything else, mirroring the accounting trusted-session
 * resolver (packages/migration/src/accounting/trusted-session-resolver.ts).
 *
 * Authorization is household-scoped: a session may only read/write its own
 * household, and the `viewer` role may not write. Every write outcome and
 * every denied request is reported to the host audit sink.
 */

export type InventoryShoppingRole = 'viewer' | 'editor';

export interface InventoryShoppingTrustedSession {
  readonly subjectId: string;
  readonly householdId: string;
  readonly role: InventoryShoppingRole;
  readonly active: true;
  readonly revoked: false;
}

export interface InventoryShoppingSessionRequestInfo {
  readonly method: string;
  readonly pathname: string;
  /** Raw request headers; the host resolver decides which ones it trusts. */
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
}

/**
 * Host-provided resolver. Return the verified session for this request, or
 * anything else (null, undefined, a malformed object) to deny. Throwing
 * also denies. Client input must never be able to mint a session.
 */
export type ResolveInventoryShoppingTrustedSession = (
  requestInfo: InventoryShoppingSessionRequestInfo,
) => unknown | Promise<unknown>;

export type InventoryShoppingAuditAction =
  | 'workspace.read'
  | 'inventory.create'
  | 'inventory.update'
  | 'inventory.consume'
  | 'inventory.delete'
  | 'inventory.restore'
  | 'shopping.create'
  | 'shopping.select'
  | 'shopping.update'
  | 'shopping.purchase'
  | 'shopping.remove'
  | 'workspace.undo'
  | 'member.unlock'
  | 'unknown';

export interface InventoryShoppingAuditRecord {
  readonly at: number;
  readonly subjectId: string;
  readonly householdId: string;
  readonly role: InventoryShoppingRole;
  readonly action: InventoryShoppingAuditAction;
  readonly outcome: 'allowed' | 'denied';
  /** Present on denials: 'cross_household' | 'insufficient_role' | 'csrf' | 'not_found' | 'not_locked'. */
  readonly reason?: string;
  /** Household the client asked for, when it differs from the session's. */
  readonly requestedHouseholdId?: string;
  /** Inventory or shopping item that a completed write touched. */
  readonly itemId?: string;
  /** Member whose sign-in lockout the actor ended, or tried to. */
  readonly targetMemberId?: string;
}

export type InventoryShoppingAuditSink = (record: InventoryShoppingAuditRecord) => void;

type PlainObject = Record<PropertyKey, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const SESSION_KEYS = ['subjectId', 'householdId', 'role', 'active', 'revoked'] as const;

/** Exact-shape validation: extra keys (e.g. a smuggled override) deny. */
export const isInventoryShoppingTrustedSession = (
  value: unknown,
): value is InventoryShoppingTrustedSession => {
  if (!isPlainObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  return keys.length === SESSION_KEYS.length
    && keys.every(key => typeof key === 'string' && (SESSION_KEYS as readonly string[]).includes(key))
    && isNonEmptyString(value.subjectId)
    && isNonEmptyString(value.householdId)
    && (value.role === 'viewer' || value.role === 'editor')
    && value.active === true
    && value.revoked === false;
};

/** Resolves and validates a session; returns undefined on any failure. */
export const resolveTrustedSession = async (
  resolve: ResolveInventoryShoppingTrustedSession,
  requestInfo: InventoryShoppingSessionRequestInfo,
): Promise<InventoryShoppingTrustedSession | undefined> => {
  try {
    const session = await resolve(requestInfo);
    if (!isInventoryShoppingTrustedSession(session)) return undefined;
    // Copy into a frozen record so a host object mutated later (or getters)
    // cannot change the authorized identity mid-request.
    return Object.freeze({
      subjectId: session.subjectId.trim(),
      householdId: session.householdId.trim(),
      role: session.role,
      active: true,
      revoked: false,
    });
  } catch {
    return undefined;
  }
};

export type InventoryShoppingAuthorization =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'cross_household' | 'insufficient_role' };

/**
 * Household + role authorization for one action. `requestedHouseholdId` is
 * the household the client explicitly asked for (query/form), if any; the
 * effective household is always the session's, and asking for another one
 * is denied rather than silently ignored.
 */
export const authorizeInventoryShopping = (
  session: InventoryShoppingTrustedSession,
  access: 'read' | 'write',
  requestedHouseholdId: string | undefined,
): InventoryShoppingAuthorization => {
  if (requestedHouseholdId !== undefined
    && requestedHouseholdId.trim() !== session.householdId) {
    return { allowed: false, reason: 'cross_household' };
  }
  if (access === 'write' && session.role !== 'editor') {
    return { allowed: false, reason: 'insufficient_role' };
  }
  return { allowed: true };
};

/**
 * Loopback demo session used when the host injects no resolver. This is
 * the old fixed-household behaviour expressed as a session: anyone who can
 * reach the port is the local editor. Only safe on loopback (see the
 * product-boundary runbook); a host exposing the surface beyond loopback
 * must inject a real resolver.
 */
export const createLoopbackDemoSessionResolver = (
  householdId: string,
): ResolveInventoryShoppingTrustedSession => () => ({
  subjectId: 'local-operator',
  householdId,
  role: 'editor',
  active: true,
  revoked: false,
});
