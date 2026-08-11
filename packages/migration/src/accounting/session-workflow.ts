import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingCommitResult,
  AccountingLedger,
  AccountingLedgerView,
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingRollbackResult,
  AccountingRollbackView,
  AccountingSessionId,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import type {
  AccountingMigrationServiceErrorCode,
  AccountingMigrationServiceResult,
} from './authorization.js';
import { authorizeAccountingOperation } from './authorization.js';
import type { CurrencyByTransactionLegacyId } from './plan.js';
import type { AccountingMigrationService } from './service.js';
import type {
  AccountingTransactionInput,
  AccountingTransactionOperation,
} from './transactions.js';
import type {
  AccountingAtomicPlanCommitCapable,
  AccountingSessionRepository,
} from './session-repository.js';
import { projectAccountingLedgerView } from './ledger-view.js';
import { projectAccountingRollbackView } from './rollback-view.js';

export type AccountingSessionWorkflowErrorCode =
  | 'session_unavailable'
  | 'plan_not_ready'
  | AccountingMigrationServiceErrorCode;

export interface AccountingSessionWorkflowError {
  readonly code: AccountingSessionWorkflowErrorCode;
  readonly message: string;
}

export type AccountingSessionWorkflowResult<T> =
  | {
      readonly status: 'success';
      readonly value: T;
    }
  | {
      readonly status: 'error';
      readonly error: AccountingSessionWorkflowError;
    };

export interface AccountingPreviewSessionSummary {
  readonly previewSessionId: AccountingSessionId;
  readonly expiresAt: number;
  readonly acceptedTransactionCount: number;
  readonly acceptedBalanceCount: number;
  readonly duplicateCount: number;
  readonly rejectedCount: number;
  readonly unmappedCount: number;
  readonly errorCount: number;
  readonly warningCount: number;
}

export interface AccountingPlanSessionSummary {
  readonly planSessionId: AccountingSessionId;
  readonly expiresAt: number;
  readonly ready: boolean;
  readonly plannedTransactionCount: number;
  readonly plannedBalanceCount: number;
  readonly issueCount: number;
}

export interface AccountingCommitSessionSummary {
  readonly status: 'committed' | 'existing';
  readonly migrationRunId: string;
  readonly committedTransactionCount: number;
  readonly committedBalanceCount: number;
}

export interface AccountingMigrationSessionWorkflowDependencies {
  readonly service: AccountingMigrationService;
  readonly sessionRepository: AccountingSessionRepository;
  readonly authorization: AccountingAuthorizationPort;
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
}

export interface AccountingMigrationSessionWorkflow {
  /**
   * authorizationEpoch is trailing and optional so pre-existing callers outside this
   * feature's scope keep compiling unchanged; the trusted HTTP/request boundary
   * (request-adapter.ts) always supplies it explicitly and never omits it.
   */
  startPreview(
    actor: AccountingActorContext,
    rawBackup: unknown,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingPreviewSessionSummary>>;
  preparePlan(
    actor: AccountingActorContext,
    previewSessionId: AccountingSessionId,
    currencyByTransactionLegacyId: CurrencyByTransactionLegacyId,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingPlanSessionSummary>>;
  commitPlan(
    actor: AccountingActorContext,
    planSessionId: AccountingSessionId,
    authorizationEpoch?: string,
  ): Promise<AccountingSessionWorkflowResult<AccountingCommitSessionSummary>>;
  readLedger(
    actor: AccountingActorContext,
  ): Promise<AccountingMigrationServiceResult<AccountingLedger>>;
  readLedgerView(
    actor: AccountingActorContext,
  ): Promise<AccountingMigrationServiceResult<AccountingLedgerView>>;
  rollbackMigration(
    actor: AccountingActorContext,
    migrationRunId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingRollbackResult>>;
  rollbackMigrationView(
    actor: AccountingActorContext,
    migrationRunId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingRollbackView>>;
  createTransaction(
    actor: AccountingActorContext,
    transaction: AccountingTransactionInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  updateTransaction(
    actor: AccountingActorContext,
    transactionId: string,
    transaction: AccountingTransactionInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  deleteTransaction(
    actor: AccountingActorContext,
    transactionId: string,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
}

type SessionUnavailableResult = {
  readonly status: 'error';
  readonly error: AccountingSessionWorkflowError;
};

const requireDependency = <T>(value: T | undefined, name: string): T => {
  if (value === undefined || value === null) {
    throw new TypeError(`Accounting migration session workflow ${name} dependency is required.`);
  }
  return value;
};

const requirePositiveTtl = (sessionTtlMs: number): number => {
  if (typeof sessionTtlMs !== 'number' || !Number.isFinite(sessionTtlMs) || sessionTtlMs <= 0) {
    throw new TypeError(
      'Accounting migration session workflow sessionTtlMs must be an explicit positive number.',
    );
  }
  return sessionTtlMs;
};

const requireGeneratedId = (id: AccountingSessionId): AccountingSessionId => {
  if (typeof id !== 'string' || id.trim().length === 0) {
    throw new Error('The injected session-ID generator returned an empty session ID.');
  }
  return id;
};

const sessionUnavailable = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'session_unavailable', message: 'The requested session is not available.' },
});

const planNotReady = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'plan_not_ready', message: 'The migration plan is not ready to commit.' },
});

const accountingOperationFailed = (): SessionUnavailableResult => ({
  status: 'error',
  error: { code: 'accounting_operation_failed', message: 'The Accounting operation failed.' },
});

const accountingServiceOperationFailed = <T>(): AccountingMigrationServiceResult<T> => ({
  status: 'error',
  error: { code: 'accounting_operation_failed', message: 'The Accounting operation failed.' },
});

const passThroughError = (result: {
  readonly status: 'error';
  readonly error: { readonly code: AccountingMigrationServiceErrorCode; readonly message: string };
}): SessionUnavailableResult => ({
  status: 'error',
  error: { code: result.error.code, message: result.error.message },
});

const sameActorAndEpoch = (
  session: {
    readonly subjectId: string;
    readonly householdId: string;
    readonly authorizationEpoch: string;
  },
  actor: AccountingActorContext,
  authorizationEpoch: string,
): boolean =>
  session.subjectId === actor.subjectId
  && session.householdId === actor.householdId
  && session.authorizationEpoch === authorizationEpoch;

const sanitizeCommitResult = (
  commitResult: AccountingCommitResult,
): AccountingCommitSessionSummary | undefined => {
  if (commitResult.status === 'failed') return undefined;
  return {
    status: commitResult.status,
    migrationRunId: commitResult.run.migrationRunId,
    committedTransactionCount: commitResult.createdTransactionCount,
    committedBalanceCount: commitResult.createdBalanceCount,
  };
};

const sanitizeRollbackResult = (
  rollbackResult: AccountingRollbackResult,
): AccountingRollbackView | undefined => {
  if (rollbackResult.status === 'failed') return undefined;
  if (rollbackResult.status === 'not_found') return { status: 'not_found' };
  return projectAccountingRollbackView(rollbackResult);
};

/**
 * Used only when a caller omits authorizationEpoch (pre-existing, non-HTTP-boundary
 * callers outside this feature's scope). Never used on the trusted HTTP/request path,
 * where authorizationEpoch is a required, validated field.
 */
const UNSPECIFIED_AUTHORIZATION_EPOCH = 'unspecified-authorization-epoch';

const hasAtomicPlanCommit = (
  sessionRepository: AccountingSessionRepository,
): sessionRepository is AccountingSessionRepository & AccountingAtomicPlanCommitCapable =>
  typeof (sessionRepository as Partial<AccountingAtomicPlanCommitCapable>).runAtomicPlanCommit === 'function';

export function createAccountingMigrationSessionWorkflow(
  dependencies: AccountingMigrationSessionWorkflowDependencies,
): AccountingMigrationSessionWorkflow {
  const service = requireDependency(dependencies?.service, 'service');
  const sessionRepository = requireDependency(dependencies?.sessionRepository, 'sessionRepository');
  const authorization = requireDependency(dependencies?.authorization, 'authorization');
  const clock = requireDependency(dependencies?.clock, 'clock');
  const sessionIdGenerator = requireDependency(dependencies?.sessionIdGenerator, 'sessionIdGenerator');
  const sessionTtlMs = requirePositiveTtl(dependencies?.sessionTtlMs);

  const resolvePreviewSession = (
    actor: AccountingActorContext,
    authorizationEpoch: string,
    previewSessionId: AccountingSessionId,
  ): AccountingPreviewSession | undefined => {
    const session = sessionRepository.findPreviewSessionById(previewSessionId);
    if (session === undefined) return undefined;
    if (!sameActorAndEpoch(session, actor, authorizationEpoch)) return undefined;
    if (session.status !== 'active') return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const resolvePlanSession = (
    actor: AccountingActorContext,
    authorizationEpoch: string,
    planSessionId: AccountingSessionId,
  ): AccountingPlanSession | undefined => {
    const session = sessionRepository.findPlanSessionById(planSessionId);
    if (session === undefined) return undefined;
    if (!sameActorAndEpoch(session, actor, authorizationEpoch)) return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const workflow: AccountingMigrationSessionWorkflow = {
    async startPreview(actor, rawBackup, authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH) {
      const result = await service.previewAccountingBackup({
        actor,
        householdId: actor.householdId,
        backup: rawBackup,
      });
      if (result.status === 'error') return passThroughError(result);

      const preview = result.value;
      const previewSessionId = requireGeneratedId(sessionIdGenerator.generate());
      const createdAt = clock.now();
      const expiresAt = createdAt + sessionTtlMs;

      sessionRepository.savePreviewSession({
        previewSessionId,
        subjectId: actor.subjectId,
        householdId: actor.householdId,
        authorizationEpoch,
        preview,
        createdAt,
        expiresAt,
        status: 'active',
      });

      return {
        status: 'success',
        value: {
          previewSessionId,
          expiresAt,
          acceptedTransactionCount: preview.counts.acceptedTransactions,
          acceptedBalanceCount: preview.counts.acceptedBalances,
          duplicateCount: preview.counts.duplicateRecords,
          rejectedCount: preview.counts.rejectedRecords,
          unmappedCount: preview.counts.unmappedFields,
          errorCount: preview.issues.filter(issue => issue.severity === 'error').length,
          warningCount: preview.issues.filter(issue => issue.severity === 'warning').length,
        },
      };
    },

    async preparePlan(
      actor,
      previewSessionId,
      currencyByTransactionLegacyId,
      authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH,
    ) {
      const previewSession = resolvePreviewSession(actor, authorizationEpoch, previewSessionId);
      if (previewSession === undefined || previewSession.preview === undefined) {
        return sessionUnavailable();
      }

      const result = await service.planAccountingMigration({
        actor,
        preview: previewSession.preview,
        currencyByTransactionLegacyId,
      });
      if (result.status === 'error') return passThroughError(result);

      const plan = result.value;
      const planSessionId = requireGeneratedId(sessionIdGenerator.generate());
      const createdAt = clock.now();
      const expiresAt = createdAt + sessionTtlMs;

      const claim = sessionRepository.claimPreviewSessionForPlan({
        previewSessionId,
        subjectId: actor.subjectId,
        householdId: actor.householdId,
        authorizationEpoch,
        now: clock.now(),
        planSession: {
          planSessionId,
          previewSessionId,
          subjectId: actor.subjectId,
          householdId: actor.householdId,
          authorizationEpoch,
          plan,
          createdAt,
          expiresAt,
          status: 'active',
        },
      });
      if (claim.status === 'lost') return sessionUnavailable();

      return {
        status: 'success',
        value: {
          planSessionId,
          expiresAt,
          ready: plan.status === 'ready',
          plannedTransactionCount: plan.committableTransactionCount,
          plannedBalanceCount: plan.committableBalanceCount,
          issueCount: plan.issues.length,
        },
      };
    },

    async commitPlan(actor, planSessionId, authorizationEpoch = UNSPECIFIED_AUTHORIZATION_EPOCH) {
      const planSession = resolvePlanSession(actor, authorizationEpoch, planSessionId);
      if (planSession === undefined) return sessionUnavailable();

      if (planSession.status === 'committed') {
        const authResult = await authorizeAccountingOperation(
          authorization,
          actor,
          'accounting.migration.commit',
        );
        if (authResult.status === 'error') {
          return { status: 'error', error: { ...authResult.error } };
        }
        const cached = planSession.commitResult === undefined
          ? undefined
          : sanitizeCommitResult(planSession.commitResult);
        return cached === undefined ? sessionUnavailable() : { status: 'success', value: cached };
      }

      const plan = planSession.plan;
      if (plan === undefined || plan.status !== 'ready') return planNotReady();

      if (hasAtomicPlanCommit(sessionRepository)) {
        const authResult = await authorizeAccountingOperation(
          authorization,
          actor,
          'accounting.migration.commit',
        );
        if (authResult.status === 'error') {
          return { status: 'error', error: { ...authResult.error } };
        }

        const claim = sessionRepository.runAtomicPlanCommit({
          planSessionId,
          subjectId: actor.subjectId,
          householdId: actor.householdId,
          authorizationEpoch,
          now: clock.now(),
          clock,
        });
        if (claim.status === 'lost') return sessionUnavailable();
        if (claim.status === 'not_ready') return planNotReady();

        const sanitized = sanitizeCommitResult(claim.value);
        if (sanitized === undefined) return accountingOperationFailed();
        return { status: 'success', value: sanitized };
      }

      const result = await service.commitAccountingMigration({ actor, plan: plan.plan });
      if (result.status === 'error') return passThroughError(result);

      const sanitized = sanitizeCommitResult(result.value);
      // The composed service already collapses a core 'failed' outcome into status:'error'
      // above, so this only guards the AccountingCommitResult union defensively.
      if (sanitized === undefined) return accountingOperationFailed();

      sessionRepository.replacePlanSession({
        ...planSession,
        plan: undefined,
        status: 'committed',
        commitResult: result.value,
      });

      return { status: 'success', value: sanitized };
    },

    readLedger(actor) {
      return service.readAccountingLedger({ actor, householdId: actor.householdId });
    },

    async readLedgerView(actor) {
      const result = await workflow.readLedger(actor);
      if (result.status === 'error') return result;
      return { status: 'success', value: projectAccountingLedgerView(result.value) };
    },

    rollbackMigration(actor, migrationRunId) {
      return service.rollbackAccountingMigration({
        actor,
        householdId: actor.householdId,
        migrationRunId,
      });
    },

    async rollbackMigrationView(actor, migrationRunId) {
      const result = await workflow.rollbackMigration(actor, migrationRunId);
      if (result.status === 'error') return result;

      const sanitized = sanitizeRollbackResult(result.value);
      // The composed service already collapses a core 'failed' outcome into status:'error'
      // above, so this only guards the AccountingRollbackResult union defensively.
      if (sanitized === undefined) {
        return accountingServiceOperationFailed<AccountingRollbackView>();
      }

      return { status: 'success', value: sanitized };
    },

    createTransaction(actor, transaction) {
      return service.createAccountingTransaction({ actor, transaction });
    },

    updateTransaction(actor, transactionId, transaction) {
      return service.updateAccountingTransaction({ actor, transactionId, transaction });
    },

    deleteTransaction(actor, transactionId) {
      return service.deleteAccountingTransaction({ actor, transactionId });
    },
  };

  return workflow;
}
