import type {
  AccountingActorContext,
  AccountingLedgerView,
  AccountingRequestContext,
  AccountingRollbackView,
} from '@family-platform/domain';
import type {
  AccountingRequestWorkflow,
  AccountingCommitSessionSummary,
  AccountingPlanSessionSummary,
  AccountingPreviewSessionSummary,
} from '../../src/index.js';

export type AccountingRequestWorkflowCall =
  | {
      readonly operation: 'start_preview';
      readonly actor: AccountingActorContext;
      readonly authorizationEpoch: string;
      readonly backup: unknown;
    }
  | {
      readonly operation: 'prepare_plan';
      readonly actor: AccountingActorContext;
      readonly authorizationEpoch: string;
      readonly previewSessionId: string;
      readonly currencyByTransactionLegacyId: Readonly<Record<string, string | undefined>>;
    }
  | {
      readonly operation: 'commit_plan';
      readonly actor: AccountingActorContext;
      readonly authorizationEpoch: string;
      readonly planSessionId: string;
    }
  | {
      readonly operation: 'read_ledger';
      readonly actor: AccountingActorContext;
    }
  | {
      readonly operation: 'rollback_migration';
      readonly actor: AccountingActorContext;
      readonly migrationRunId: string;
    };

export const requestActor: AccountingActorContext = {
  subjectId: 'subject-request',
  householdId: 'household-request',
};

export const requestAuthorizationEpoch = 'authorization-epoch-request-adapter-b016';

export const requestContext = (
  requestId?: string,
  authorizationEpoch: string = requestAuthorizationEpoch,
): AccountingRequestContext =>
  requestId === undefined
    ? { actor: requestActor, authorizationEpoch }
    : { actor: requestActor, authorizationEpoch, requestId };

export const previewSummary: AccountingPreviewSessionSummary = {
  previewSessionId: 'preview-session-1',
  expiresAt: 1_784_937_600_001,
  acceptedTransactionCount: 2,
  acceptedBalanceCount: 1,
  duplicateCount: 0,
  rejectedCount: 0,
  unmappedCount: 2,
  errorCount: 0,
  warningCount: 2,
};

export const planSummary: AccountingPlanSessionSummary = {
  planSessionId: 'plan-session-1',
  expiresAt: 1_784_937_600_002,
  ready: true,
  plannedTransactionCount: 2,
  plannedBalanceCount: 1,
  issueCount: 0,
};

export const commitSummary: AccountingCommitSessionSummary = {
  status: 'committed',
  migrationRunId: 'migration-run-1',
  committedTransactionCount: 2,
  committedBalanceCount: 1,
};

export const ledgerView: AccountingLedgerView = {
  transactions: [{
    transactionId: 'transaction-1',
    migrationRunId: 'migration-run-1',
    occurredOn: '2026-07-23',
    direction: 'expense',
    amount: 125,
    currency: 'TWD',
  }],
  balances: [{
    balanceId: 'balance-1',
    migrationRunId: 'migration-run-1',
    snapshotDate: '2026-07-23',
    currency: 'TWD',
    balance: 400,
  }],
  migrationRuns: [{
    migrationRunId: 'migration-run-1',
    status: 'committed',
    createdAt: 1_784_937_600_003,
    committedTransactionCount: 2,
    committedBalanceCount: 1,
  }],
};

export const rollbackView = (
  status: 'rolled_back' | 'existing' = 'rolled_back',
): AccountingRollbackView => ({
  status,
  migrationRunId: 'migration-run-1',
  removedTransactionCount: status === 'rolled_back' ? 2 : 0,
  removedBalanceCount: status === 'rolled_back' ? 1 : 0,
});

export interface AccountingRequestFixture {
  readonly calls: AccountingRequestWorkflowCall[];
  readonly workflow: AccountingRequestWorkflow;
}

export const createAccountingRequestFixture = (): AccountingRequestFixture => {
  const calls: AccountingRequestWorkflowCall[] = [];
  const workflow: AccountingRequestWorkflow = {
    async startPreview(actor, backup, authorizationEpoch = requestAuthorizationEpoch) {
      calls.push({ operation: 'start_preview', actor, authorizationEpoch, backup });
      return { status: 'success', value: previewSummary };
    },
    async preparePlan(
      actor,
      previewSessionId,
      currencyByTransactionLegacyId,
      authorizationEpoch = requestAuthorizationEpoch,
    ) {
      calls.push({
        operation: 'prepare_plan',
        actor,
        authorizationEpoch,
        previewSessionId,
        currencyByTransactionLegacyId,
      });
      return { status: 'success', value: planSummary };
    },
    async commitPlan(actor, planSessionId, authorizationEpoch = requestAuthorizationEpoch) {
      calls.push({ operation: 'commit_plan', actor, authorizationEpoch, planSessionId });
      return { status: 'success', value: commitSummary };
    },
    async readLedgerView(actor) {
      calls.push({ operation: 'read_ledger', actor });
      return { status: 'success', value: ledgerView };
    },
    async rollbackMigrationView(actor, migrationRunId) {
      calls.push({ operation: 'rollback_migration', actor, migrationRunId });
      return { status: 'success', value: rollbackView() };
    },
  };
  return { calls, workflow };
};
