import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingCapability,
} from '@family-platform/domain';

export type AccountingMigrationServiceErrorCode =
  | 'invalid_actor_context'
  | 'not_authorized'
  | 'authorization_unavailable'
  | 'household_scope_mismatch'
  | 'invalid_transaction'
  | 'transaction_not_found'
  | 'invalid_budget'
  | 'accounting_operation_failed';

export interface AccountingMigrationServiceError {
  readonly code: AccountingMigrationServiceErrorCode;
  readonly message: string;
}

export type AccountingMigrationServiceResult<T> =
  | {
      readonly status: 'success';
      readonly value: T;
    }
  | {
      readonly status: 'error';
      readonly error: AccountingMigrationServiceError;
    };

type AuthorizationResult =
  | { readonly status: 'authorized' }
  | {
      readonly status: 'error';
      readonly error: AccountingMigrationServiceError;
    };

const error = (
  code: AccountingMigrationServiceErrorCode,
  message: string,
): AccountingMigrationServiceError => ({ code, message });

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isValidActorContext = (actor: AccountingActorContext): boolean =>
  isNonEmptyString(actor?.subjectId)
  && isNonEmptyString(actor?.householdId)
  && (actor.requestId === undefined || isNonEmptyString(actor.requestId));

export const invalidActorContextError = (): AccountingMigrationServiceError =>
  error('invalid_actor_context', 'A valid actor context is required.');

export const householdScopeMismatchError = (): AccountingMigrationServiceError =>
  error('household_scope_mismatch', 'The requested Accounting scope is not allowed.');

export const invalidBudgetError = (
  message = 'A valid monthly budget amount and month are required.',
): AccountingMigrationServiceError => error('invalid_budget', message);

export const accountingOperationFailedError = (): AccountingMigrationServiceError =>
  error('accounting_operation_failed', 'The Accounting operation failed.');


export async function authorizeAccountingOperation(
  authorization: AccountingAuthorizationPort,
  actor: AccountingActorContext,
  capability: AccountingCapability,
): Promise<AuthorizationResult> {
  if (!isValidActorContext(actor)) {
    return { status: 'error', error: invalidActorContextError() };
  }

  try {
    const decision = await authorization.authorize({
      subjectId: actor.subjectId,
      householdId: actor.householdId,
      capability,
    });
    if (decision === 'allow') return { status: 'authorized' };
    if (decision === 'deny') {
      return {
        status: 'error',
        error: error('not_authorized', 'The Accounting operation is not authorized.'),
      };
    }
    return {
      status: 'error',
      error: error('authorization_unavailable', 'Authorization is unavailable.'),
    };
  } catch {
    return {
      status: 'error',
      error: error('authorization_unavailable', 'Authorization is unavailable.'),
    };
  }
}
