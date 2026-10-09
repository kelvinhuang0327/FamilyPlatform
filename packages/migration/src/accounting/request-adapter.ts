import type {
  AccountingActorContext,
  AccountingLedgerView,
  AccountingRequestContext,
  AccountingRequestErrorCode,
  AccountingRequestResponse,
  AccountingRollbackView,
} from '@family-platform/domain';
import type {
  AccountingCommitSessionSummary,
  AccountingMigrationSessionWorkflow,
  AccountingPlanSessionSummary,
  AccountingPreviewSessionSummary,
  AccountingSessionWorkflowErrorCode,
  AccountingSessionWorkflowResult,
} from './session-workflow.js';

export type AccountingRequestData =
  | AccountingPreviewSessionSummary
  | AccountingPlanSessionSummary
  | AccountingCommitSessionSummary
  | AccountingLedgerView
  | AccountingRollbackView;

export type AccountingRequestWorkflow = Pick<
  AccountingMigrationSessionWorkflow,
  'startPreview' | 'preparePlan' | 'commitPlan' | 'readLedgerView' | 'rollbackMigrationView'
>;

type PlainObject = Record<PropertyKey, unknown>;

type ParsedAccountingRequest =
  | { readonly operation: 'start_preview'; readonly backup: unknown }
  | {
      readonly operation: 'prepare_plan';
      readonly previewSessionId: string;
      readonly currencyByTransactionLegacyId: Readonly<Record<string, string>>;
    }
  | { readonly operation: 'commit_plan'; readonly planSessionId: string }
  | { readonly operation: 'read_ledger' }
  | { readonly operation: 'rollback_migration'; readonly migrationRunId: string };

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

const validContextRequestId = (value: unknown): value is string | undefined =>
  value === undefined || isNonEmptyString(value);

const isValidContext = (context: unknown): context is AccountingRequestContext => {
  if (!isPlainObject(context)) return false;
  const expectedKeys = context.requestId === undefined
    ? ['actor', 'authorizationEpoch']
    : ['actor', 'authorizationEpoch', 'requestId'];
  return hasExactKeys(context, expectedKeys)
    && isValidActor(context.actor)
    && isNonEmptyString(context.authorizationEpoch)
    && validContextRequestId(context.requestId);
};

const parseCurrencyMap = (
  value: unknown,
): Readonly<Record<string, string>> | undefined => {
  if (!isPlainObject(value)) return undefined;
  const keys = Reflect.ownKeys(value);
  if (!keys.every(key => typeof key === 'string' && isNonEmptyString(key))) return undefined;
  if (!keys.every(key => isNonEmptyString(value[key]))) return undefined;
  return Object.fromEntries(keys.map(key => [key, value[key] as string]));
};

const parseAccountingRequest = (request: unknown): ParsedAccountingRequest | undefined => {
  try {
    if (!isPlainObject(request) || !hasExactKeys(request, ['operation', 'payload'])) {
      return undefined;
    }
    if (!isPlainObject(request.payload)) return undefined;

    switch (request.operation) {
      case 'start_preview':
        return hasExactKeys(request.payload, ['backup'])
          ? { operation: 'start_preview', backup: request.payload.backup }
          : undefined;
      case 'prepare_plan': {
        if (!hasExactKeys(request.payload, [
          'previewSessionId',
          'currencyByTransactionLegacyId',
        ])) return undefined;
        if (!isNonEmptyString(request.payload.previewSessionId)) return undefined;
        const currencyByTransactionLegacyId = parseCurrencyMap(
          request.payload.currencyByTransactionLegacyId,
        );
        return currencyByTransactionLegacyId === undefined
          ? undefined
          : {
              operation: 'prepare_plan',
              previewSessionId: request.payload.previewSessionId,
              currencyByTransactionLegacyId,
            };
      }
      case 'commit_plan':
        return hasExactKeys(request.payload, ['planSessionId'])
          && isNonEmptyString(request.payload.planSessionId)
          ? { operation: 'commit_plan', planSessionId: request.payload.planSessionId }
          : undefined;
      case 'read_ledger':
        return hasExactKeys(request.payload, [])
          ? { operation: 'read_ledger' }
          : undefined;
      case 'rollback_migration':
        return hasExactKeys(request.payload, ['migrationRunId'])
          && isNonEmptyString(request.payload.migrationRunId)
          ? {
              operation: 'rollback_migration',
              migrationRunId: request.payload.migrationRunId,
            }
          : undefined;
      default:
        return undefined;
    }
  } catch {
    return undefined;
  }
};

const responseWithRequestId = <T extends object>(
  response: T,
  requestId: string | undefined,
): T & { readonly requestId?: string } =>
  requestId === undefined ? response : { ...response, requestId };

const failure = (
  code: AccountingRequestErrorCode,
  requestId?: string,
): AccountingRequestResponse<never> =>
  responseWithRequestId({ ok: false, error: { code } }, requestId);

const success = <T>(
  data: T,
  requestId?: string,
): AccountingRequestResponse<T> =>
  responseWithRequestId({ ok: true, data }, requestId);

const mapWorkflowError = (
  code: AccountingSessionWorkflowErrorCode,
): AccountingRequestErrorCode => {
  switch (code) {
    case 'invalid_actor_context':
      return 'invalid_request';
    case 'not_authorized':
    case 'household_scope_mismatch':
      return 'access_denied';
    case 'authorization_unavailable':
      return 'service_unavailable';
    case 'session_unavailable':
      return 'resource_unavailable';
    case 'plan_not_ready':
    case 'duplicate_confirmation_required':
      return 'operation_conflict';
    case 'invalid_transaction':
    case 'invalid_budget':
      return 'invalid_request';
    case 'transaction_not_found':
      return 'resource_unavailable';
    case 'accounting_operation_failed':
      return 'internal_error';
  }
};


const adaptWorkflowResult = <T>(
  result: AccountingSessionWorkflowResult<T>,
  requestId: string | undefined,
): AccountingRequestResponse<T> =>
  result.status === 'success'
    ? success(result.value, requestId)
    : failure(mapWorkflowError(result.error.code), requestId);

export async function handleAccountingRequest(
  workflow: AccountingRequestWorkflow,
  context: AccountingRequestContext,
  request: unknown,
): Promise<AccountingRequestResponse<AccountingRequestData>> {
  let trustedRequestId: string | undefined;
  try {
    if (!isValidContext(context)) return failure('invalid_request');
    trustedRequestId = context.requestId;
  } catch {
    return failure('invalid_request');
  }

  const parsed = parseAccountingRequest(request);
  if (parsed === undefined) return failure('invalid_request', trustedRequestId);

  try {
    switch (parsed.operation) {
      case 'start_preview':
        return adaptWorkflowResult(
          await workflow.startPreview(context.actor, parsed.backup, context.authorizationEpoch),
          trustedRequestId,
        );
      case 'prepare_plan':
        return adaptWorkflowResult(
          await workflow.preparePlan(
            context.actor,
            parsed.previewSessionId,
            parsed.currencyByTransactionLegacyId,
            context.authorizationEpoch,
          ),
          trustedRequestId,
        );
      case 'commit_plan':
        return adaptWorkflowResult(
          await workflow.commitPlan(context.actor, parsed.planSessionId, context.authorizationEpoch),
          trustedRequestId,
        );
      case 'read_ledger': {
        const result = await workflow.readLedgerView(context.actor);
        return result.status === 'success'
          ? success(result.value, trustedRequestId)
          : failure(mapWorkflowError(result.error.code), trustedRequestId);
      }
      case 'rollback_migration': {
        const result = await workflow.rollbackMigrationView(
          context.actor,
          parsed.migrationRunId,
        );
        if (result.status === 'error') {
          return failure(mapWorkflowError(result.error.code), trustedRequestId);
        }
        return result.value.status === 'not_found'
          ? failure('resource_unavailable', trustedRequestId)
          : success(result.value, trustedRequestId);
      }
    }
  } catch {
    return failure('internal_error', trustedRequestId);
  }
}
