import type {
  AccountingActorContext,
  AccountingRequestContext,
} from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from './node-http-server.js';

export interface AccountingVerifiedSession {
  readonly subjectId: string;
  readonly actor: AccountingActorContext;
  readonly authorizedHouseholdId: AccountingActorContext['householdId'];
  /** Host-provided, trusted epoch value binding this session. Required and non-empty; never client-suppliable. */
  readonly authorizationEpoch: string;
  readonly active: true;
  readonly revoked: false;
  readonly requestId?: string;
}

export interface ResolveAccountingVerifiedSession {
  (requestInfo: AccountingHttpRequestInfo): unknown | Promise<unknown>;
}

export interface CreateAccountingTrustedSessionResolverOptions {
  readonly resolveVerifiedSession: ResolveAccountingVerifiedSession;
}

type PlainObject = Record<PropertyKey, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (value: PlainObject, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every(key => typeof key === 'string' && expected.includes(key));
};

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isValidActor = (value: unknown): value is AccountingActorContext => {
  if (!isPlainObject(value)) return false;
  const expectedKeys = value.requestId === undefined
    ? ['subjectId', 'householdId']
    : ['subjectId', 'householdId', 'requestId'];
  return hasExactKeys(value, expectedKeys)
    && isNonEmptyString(value.subjectId)
    && isNonEmptyString(value.householdId)
    && (value.requestId === undefined || isNonEmptyString(value.requestId));
};

const isVerifiedSession = (value: unknown): value is AccountingVerifiedSession => {
  if (!isPlainObject(value)) return false;
  const expectedKeys = value.requestId === undefined
    ? ['subjectId', 'actor', 'authorizedHouseholdId', 'authorizationEpoch', 'active', 'revoked']
    : ['subjectId', 'actor', 'authorizedHouseholdId', 'authorizationEpoch', 'active', 'revoked', 'requestId'];
  return hasExactKeys(value, expectedKeys)
    && isNonEmptyString(value.subjectId)
    && isValidActor(value.actor)
    && isNonEmptyString(value.authorizedHouseholdId)
    && isNonEmptyString(value.authorizationEpoch)
    && value.subjectId === value.actor.subjectId
    && value.authorizedHouseholdId === value.actor.householdId
    && value.active === true
    && value.revoked === false
    && (value.requestId === undefined || isNonEmptyString(value.requestId));
};

const sanitizedResolutionFailure = (): Readonly<{ code: 'trusted_session_unavailable' }> =>
  Object.freeze({ code: 'trusted_session_unavailable' });

const trustedContextFromSession = (
  session: AccountingVerifiedSession,
): AccountingRequestContext => {
  const actor: AccountingActorContext = session.actor.requestId === undefined
    ? {
        subjectId: session.actor.subjectId,
        householdId: session.actor.householdId,
      }
    : {
        subjectId: session.actor.subjectId,
        householdId: session.actor.householdId,
        requestId: session.actor.requestId,
      };

  return session.requestId === undefined
    ? { actor, authorizationEpoch: session.authorizationEpoch }
    : { actor, authorizationEpoch: session.authorizationEpoch, requestId: session.requestId };
};

export function createAccountingTrustedSessionResolver(
  options: CreateAccountingTrustedSessionResolverOptions,
): AccountingTrustedContextResolver {
  if (!isPlainObject(options)) {
    throw new TypeError(
      'createAccountingTrustedSessionResolver: options must be a plain object.',
    );
  }

  const { resolveVerifiedSession } = options;
  if (typeof resolveVerifiedSession !== 'function') {
    throw new TypeError(
      'createAccountingTrustedSessionResolver: resolveVerifiedSession must be a function.',
    );
  }

  return async (requestInfo): Promise<AccountingRequestContext> => {
    try {
      const session = await resolveVerifiedSession(requestInfo);
      if (!isVerifiedSession(session)) throw sanitizedResolutionFailure();
      return trustedContextFromSession(session);
    } catch {
      throw sanitizedResolutionFailure();
    }
  };
}
