import type {
  AccountingAuthorizationPort,
  AccountingRequestContext,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import { InMemoryAccountingMigrationRepository } from './in-memory-repository.js';
import { InMemoryAccountingSessionRepository } from './in-memory-session-repository.js';
import { createAccountingMigrationApplication } from './composition.js';
import { createAccountingMigrationSessionWorkflow } from './session-workflow.js';
import type {
  AccountingCommitSessionSummary,
  AccountingPlanSessionSummary,
  AccountingPreviewSessionSummary,
} from './session-workflow.js';
import { handleAccountingRequest, type AccountingRequestWorkflow } from './request-adapter.js';
import type { CurrencyByTransactionLegacyId } from './plan.js';

export const ACCOUNTING_REQUEST_DEMO_SUMMARY_KEYS = [
  'status',
  'spoofRejected',
  'spoofSideEffectsPrevented',
  'previewTransactionCount',
  'previewBalanceCount',
  'planStatus',
  'commitStatus',
  'migrationRunId',
  'ledgerTransactionCountBeforeRollback',
  'ledgerBalanceCountBeforeRollback',
  'rollbackStatus',
  'removedTransactionCount',
  'removedBalanceCount',
  'ledgerTransactionCountAfterRollback',
  'ledgerBalanceCountAfterRollback',
  'rolledBackAuditVisible',
  'trustedRequestIdsEchoed',
] as const;

export interface AccountingRequestDemoSummary {
  readonly status: 'pass';
  readonly spoofRejected: boolean;
  readonly spoofSideEffectsPrevented: boolean;
  readonly previewTransactionCount: number;
  readonly previewBalanceCount: number;
  readonly planStatus: 'ready' | 'blocked';
  readonly commitStatus: 'committed' | 'existing';
  readonly migrationRunId: string;
  readonly ledgerTransactionCountBeforeRollback: number;
  readonly ledgerBalanceCountBeforeRollback: number;
  readonly rollbackStatus: 'rolled_back' | 'existing';
  readonly removedTransactionCount: number;
  readonly removedBalanceCount: number;
  readonly ledgerTransactionCountAfterRollback: number;
  readonly ledgerBalanceCountAfterRollback: number;
  readonly rolledBackAuditVisible: boolean;
  readonly trustedRequestIdsEchoed: boolean;
}

export interface AccountingRequestDemoInput {
  readonly authorization: AccountingAuthorizationPort;
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
  readonly trustedContext: AccountingRequestContext;
  readonly backup: unknown;
  readonly currencyByTransactionLegacyId: CurrencyByTransactionLegacyId;
  readonly spoofedRequest: unknown;
}

const invariantFailure = (): Error =>
  new Error('Synthetic Accounting request-boundary demo invariant failed.');

export async function runAccountingRequestDemo(
  input: AccountingRequestDemoInput,
): Promise<AccountingRequestDemoSummary> {
  const repository = new InMemoryAccountingMigrationRepository();
  const sessionRepository = new InMemoryAccountingSessionRepository();
  const service = createAccountingMigrationApplication({
    authorization: input.authorization,
    repository,
    clock: input.clock,
  });
  const sessionWorkflow = createAccountingMigrationSessionWorkflow({
    service,
    sessionRepository,
    authorization: input.authorization,
    clock: input.clock,
    sessionIdGenerator: input.sessionIdGenerator,
    sessionTtlMs: input.sessionTtlMs,
  });

  let workflowCallCount = 0;
  const countingWorkflow: AccountingRequestWorkflow = {
    startPreview: (actor, backup, authorizationEpoch) => {
      workflowCallCount += 1;
      return sessionWorkflow.startPreview(actor, backup, authorizationEpoch);
    },
    preparePlan: (actor, previewSessionId, currencyByTransactionLegacyId, authorizationEpoch) => {
      workflowCallCount += 1;
      return sessionWorkflow.preparePlan(
        actor,
        previewSessionId,
        currencyByTransactionLegacyId,
        authorizationEpoch,
      );
    },
    commitPlan: (actor, planSessionId, authorizationEpoch) => {
      workflowCallCount += 1;
      return sessionWorkflow.commitPlan(actor, planSessionId, authorizationEpoch);
    },
    readLedgerView: actor => {
      workflowCallCount += 1;
      return sessionWorkflow.readLedgerView(actor);
    },
    rollbackMigrationView: (actor, migrationRunId) => {
      workflowCallCount += 1;
      return sessionWorkflow.rollbackMigrationView(actor, migrationRunId);
    },
  };

  const trustedRequestId = input.trustedContext.requestId;
  const requestIds: Array<string | undefined> = [];

  const spoofResponse = await handleAccountingRequest(
    countingWorkflow,
    input.trustedContext,
    input.spoofedRequest,
  );
  const spoofRejected = spoofResponse.ok === false && spoofResponse.error.code === 'invalid_request';
  const spoofSideEffectsPrevented = workflowCallCount === 0;
  if (!spoofRejected || !spoofSideEffectsPrevented) throw invariantFailure();
  requestIds.push(spoofResponse.requestId);

  const previewResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'start_preview',
    payload: { backup: input.backup },
  });
  if (!previewResponse.ok) throw invariantFailure();
  requestIds.push(previewResponse.requestId);
  const previewSummary = previewResponse.data as AccountingPreviewSessionSummary;

  const planResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: previewSummary.previewSessionId,
      currencyByTransactionLegacyId: input.currencyByTransactionLegacyId,
    },
  });
  if (!planResponse.ok) throw invariantFailure();
  requestIds.push(planResponse.requestId);
  const planSummary = planResponse.data as AccountingPlanSessionSummary;
  if (!planSummary.ready) throw invariantFailure();

  const commitResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'commit_plan',
    payload: { planSessionId: planSummary.planSessionId },
  });
  if (!commitResponse.ok) throw invariantFailure();
  requestIds.push(commitResponse.requestId);
  const commitSummary = commitResponse.data as AccountingCommitSessionSummary;

  const ledgerBeforeResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'read_ledger',
    payload: {},
  });
  if (!ledgerBeforeResponse.ok) throw invariantFailure();
  requestIds.push(ledgerBeforeResponse.requestId);
  const ledgerBefore = ledgerBeforeResponse.data as { transactions: unknown[]; balances: unknown[] };

  const rollbackResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'rollback_migration',
    payload: { migrationRunId: commitSummary.migrationRunId },
  });
  if (!rollbackResponse.ok) throw invariantFailure();
  requestIds.push(rollbackResponse.requestId);
  const rollbackView = rollbackResponse.data as
    | { status: 'rolled_back' | 'existing'; migrationRunId: string; removedTransactionCount: number; removedBalanceCount: number }
    | { status: 'not_found' };
  if (rollbackView.status === 'not_found') throw invariantFailure();

  const ledgerAfterResponse = await handleAccountingRequest(countingWorkflow, input.trustedContext, {
    operation: 'read_ledger',
    payload: {},
  });
  if (!ledgerAfterResponse.ok) throw invariantFailure();
  requestIds.push(ledgerAfterResponse.requestId);
  const ledgerAfter = ledgerAfterResponse.data as {
    transactions: unknown[];
    balances: unknown[];
    migrationRuns: Array<{ migrationRunId: string; status: string }>;
  };

  if (ledgerAfter.transactions.length !== 0 || ledgerAfter.balances.length !== 0) {
    throw invariantFailure();
  }

  const rolledBackAuditVisible = ledgerAfter.migrationRuns.some(
    run => run.migrationRunId === commitSummary.migrationRunId && run.status === 'rolled_back',
  );
  if (!rolledBackAuditVisible) throw invariantFailure();

  const trustedRequestIdsEchoed = trustedRequestId !== undefined
    && requestIds.every(requestId => requestId === trustedRequestId);
  if (!trustedRequestIdsEchoed) throw invariantFailure();

  return {
    status: 'pass',
    spoofRejected,
    spoofSideEffectsPrevented,
    previewTransactionCount: previewSummary.acceptedTransactionCount,
    previewBalanceCount: previewSummary.acceptedBalanceCount,
    planStatus: planSummary.ready ? 'ready' : 'blocked',
    commitStatus: commitSummary.status,
    migrationRunId: commitSummary.migrationRunId,
    ledgerTransactionCountBeforeRollback: ledgerBefore.transactions.length,
    ledgerBalanceCountBeforeRollback: ledgerBefore.balances.length,
    rollbackStatus: rollbackView.status,
    removedTransactionCount: rollbackView.removedTransactionCount,
    removedBalanceCount: rollbackView.removedBalanceCount,
    ledgerTransactionCountAfterRollback: ledgerAfter.transactions.length,
    ledgerBalanceCountAfterRollback: ledgerAfter.balances.length,
    rolledBackAuditVisible,
    trustedRequestIdsEchoed,
  };
}
