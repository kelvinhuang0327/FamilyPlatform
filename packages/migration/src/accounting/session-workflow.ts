import type {
  AccountingActorContext,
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
import type { CurrencyByTransactionLegacyId } from './plan.js';
import type { AccountingMigrationService } from './service.js';
import type { AccountingSessionRepository } from './session-repository.js';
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
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
}

export interface AccountingMigrationSessionWorkflow {
  startPreview(
    actor: AccountingActorContext,
    rawBackup: unknown,
  ): Promise<AccountingSessionWorkflowResult<AccountingPreviewSessionSummary>>;
  preparePlan(
    actor: AccountingActorContext,
    previewSessionId: AccountingSessionId,
    currencyByTransactionLegacyId: CurrencyByTransactionLegacyId,
  ): Promise<AccountingSessionWorkflowResult<AccountingPlanSessionSummary>>;
  commitPlan(
    actor: AccountingActorContext,
    planSessionId: AccountingSessionId,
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

const sameActor = (
  session: { readonly subjectId: string; readonly householdId: string },
  actor: AccountingActorContext,
): boolean => session.subjectId === actor.subjectId && session.householdId === actor.householdId;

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

export function createAccountingMigrationSessionWorkflow(
  dependencies: AccountingMigrationSessionWorkflowDependencies,
): AccountingMigrationSessionWorkflow {
  const service = requireDependency(dependencies?.service, 'service');
  const sessionRepository = requireDependency(dependencies?.sessionRepository, 'sessionRepository');
  const clock = requireDependency(dependencies?.clock, 'clock');
  const sessionIdGenerator = requireDependency(dependencies?.sessionIdGenerator, 'sessionIdGenerator');
  const sessionTtlMs = requirePositiveTtl(dependencies?.sessionTtlMs);

  const resolvePreviewSession = (
    actor: AccountingActorContext,
    previewSessionId: AccountingSessionId,
  ): AccountingPreviewSession | undefined => {
    const session = sessionRepository.findPreviewSessionById(previewSessionId);
    if (session === undefined) return undefined;
    if (!sameActor(session, actor)) return undefined;
    if (session.status !== 'active') return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const resolvePlanSession = (
    actor: AccountingActorContext,
    planSessionId: AccountingSessionId,
  ): AccountingPlanSession | undefined => {
    const session = sessionRepository.findPlanSessionById(planSessionId);
    if (session === undefined) return undefined;
    if (!sameActor(session, actor)) return undefined;
    if (clock.now() >= session.expiresAt) return undefined;
    return session;
  };

  const workflow: AccountingMigrationSessionWorkflow = {
    async startPreview(actor, rawBackup) {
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
        },
      };
    },

    async preparePlan(actor, previewSessionId, currencyByTransactionLegacyId) {
      const previewSession = resolvePreviewSession(actor, previewSessionId);
      if (previewSession === undefined) return sessionUnavailable();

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

      sessionRepository.savePlanSession({
        planSessionId,
        previewSessionId,
        subjectId: actor.subjectId,
        householdId: actor.householdId,
        plan,
        createdAt,
        expiresAt,
        status: 'active',
      });
      sessionRepository.replacePreviewSession({ ...previewSession, status: 'consumed' });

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

    async commitPlan(actor, planSessionId) {
      const planSession = resolvePlanSession(actor, planSessionId);
      if (planSession === undefined) return sessionUnavailable();

      if (planSession.status === 'committed') {
        const cached = planSession.commitResult === undefined
          ? undefined
          : sanitizeCommitResult(planSession.commitResult);
        return cached === undefined ? sessionUnavailable() : { status: 'success', value: cached };
      }

      const plan = planSession.plan;
      if (plan.status !== 'ready') return planNotReady();

      const result = await service.commitAccountingMigration({ actor, plan: plan.plan });
      if (result.status === 'error') return passThroughError(result);

      const sanitized = sanitizeCommitResult(result.value);
      // The composed service already collapses a core 'failed' outcome into status:'error'
      // above, so this only guards the AccountingCommitResult union defensively.
      if (sanitized === undefined) return accountingOperationFailed();

      sessionRepository.replacePlanSession({
        ...planSession,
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
  };

  return workflow;
}
