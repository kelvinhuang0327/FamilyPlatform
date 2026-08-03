import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingCapability,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import { createAccountingMigrationApplication } from '../accounting/composition.js';
import { createAccountingMigrationSessionWorkflow } from '../accounting/session-workflow.js';
import { SqliteAccountingMigrationRepository } from '../accounting/sqlite-migration-repository.js';

export interface ActualMigrationResult {
  readonly migrationRunId: string;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly committedLedgerRowCount: number;
  readonly restartPersistenceObserved: boolean;
  readonly committedReplayObserved: boolean;
  readonly rollbackAuditVisible: boolean;
  readonly removedTransactionCount: number;
  readonly removedBalanceCount: number;
  readonly householdBoundary: string;
  readonly authorizationBoundary: string;
}

const defaultSyntheticActor: AccountingActorContext = {
  subjectId: 'subject-outcome-lab-actual',
  householdId: 'household-outcome-lab-actual',
};

const defaultAuthorizationEpoch = 'auth-epoch-outcome-lab-actual-v1';

const allowedCapabilities: readonly AccountingCapability[] = [
  'accounting.backup.preview',
  'accounting.migration.plan',
  'accounting.migration.commit',
  'accounting.ledger.read',
  'accounting.migration.rollback',
];

const createAuthorizationPort = (): AccountingAuthorizationPort => {
  const capabilitySet = new Set(allowedCapabilities);
  return {
    authorize: (request) => {
      const matchActor =
        request.subjectId === defaultSyntheticActor.subjectId &&
        request.householdId === defaultSyntheticActor.householdId;
      return matchActor && capabilitySet.has(request.capability) ? 'allow' : 'deny';
    },
  };
};

const fixedClock: Clock = {
  now: () => 1_784_937_600_000,
};

const createScriptedSessionIdGenerator = (): AccountingSessionIdGenerator => {
  const ids = [
    'preview-session-outcome-lab-1',
    'plan-session-outcome-lab-1',
    'preview-session-outcome-lab-2',
    'plan-session-outcome-lab-2',
  ];
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) {
        throw new Error('Synthetic session ID generator exhausted.');
      }
      index += 1;
      return id;
    },
  };
};

export const syntheticBackupV2Fixture = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    accounting: {
      transactions: [
        {
          id: 'tx-outcome-income-1',
          date: '2026/07/20',
          type: 'income',
          amount: 60_000,
          bank: 'Synthetic Lab Bank',
          member: 'Synthetic Lab Member',
          mainCategory: 'Income',
          subCategory: 'Salary',
          description: 'Synthetic outcome lab salary',
          importBatchId: 'batch-synthetic-lab-1',
          importBatchLabel: 'Synthetic lab batch',
          importSourceFileName: 'synthetic-lab.csv',
          importBatchImportedAt: 1_784_764_800_100,
          createdAt: 1_784_764_800_200,
          updatedAt: 1_784_764_800_300,
        },
        {
          id: 'tx-outcome-expense-1',
          date: '2026/07/21',
          type: 'expense',
          amount: 2_500,
          bank: 'Synthetic Lab Bank',
          member: 'Synthetic Lab Member',
          mainCategory: 'Food',
          subCategory: 'Groceries',
          description: 'Synthetic outcome lab groceries',
          balance: 57_500,
          createdAt: 1_784_851_200_000,
          updatedAt: 1_784_851_200_100,
        },
      ],
      accountBalances: [
        {
          id: 'balance-outcome-1',
          date: '2026/07/21',
          accountType: 'checking',
          accountNumber: 'SYNTHETIC-LAB-9999',
          currency: 'TWD',
          balance: 57_500,
          createdAt: 1_784_851_200_200,
        },
      ],
    },
  },
};

export async function executeSyntheticAccountingMigrationWorkflow(): Promise<ActualMigrationResult> {
  const tempDir = await mkdtemp(join(tmpdir(), 'fp2-b017-outcomes-'));
  const databaseFilePath = join(tempDir, 'accounting-outcome-lab.db');

  try {
    const authorization = createAuthorizationPort();
    const sessionIdGenerator = createScriptedSessionIdGenerator();
    const sessionTtlMs = 5 * 60 * 1000;

    let repository = new SqliteAccountingMigrationRepository(databaseFilePath);
    let service = createAccountingMigrationApplication({
      authorization,
      repository,
      clock: fixedClock,
    });
    let workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: repository,
      authorization,
      clock: fixedClock,
      sessionIdGenerator,
      sessionTtlMs,
    });

    // 1. Preview
    const previewResult = await workflow.startPreview(
      defaultSyntheticActor,
      syntheticBackupV2Fixture,
      defaultAuthorizationEpoch,
    );

    if (previewResult.status !== 'success') {
      throw new Error(`Preview failed: ${previewResult.error.message}`);
    }

    const {
      previewSessionId,
      acceptedTransactionCount,
      acceptedBalanceCount,
      rejectedCount,
      duplicateCount,
    } = previewResult.value;

    const acceptedCount = acceptedTransactionCount + acceptedBalanceCount;

    // 2. Prepare Plan
    const planResult = await workflow.preparePlan(
      defaultSyntheticActor,
      previewSessionId,
      { 'tx-outcome-income-1': 'TWD', 'tx-outcome-expense-1': 'TWD' },
      defaultAuthorizationEpoch,
    );

    if (planResult.status !== 'success' || !planResult.value.ready) {
      throw new Error('Plan preparation failed or plan was not ready.');
    }

    const { planSessionId } = planResult.value;

    // 3. Commit Plan
    const commitResult = await workflow.commitPlan(
      defaultSyntheticActor,
      planSessionId,
      defaultAuthorizationEpoch,
    );

    if (commitResult.status !== 'success' || commitResult.value.status !== 'committed') {
      throw new Error('Plan commit failed.');
    }

    const { migrationRunId, committedTransactionCount, committedBalanceCount } =
      commitResult.value;
    const committedLedgerRowCount = committedTransactionCount + committedBalanceCount;

    // 4. Test Committed Replay (attempting to commit the same plan session again)
    const replayResult = await workflow.commitPlan(
      defaultSyntheticActor,
      planSessionId,
      defaultAuthorizationEpoch,
    );

    const committedReplayObserved =
      replayResult.status === 'success' &&
      (replayResult.value.status === 'committed' || replayResult.value.status === 'existing') &&
      replayResult.value.migrationRunId === migrationRunId;


    // 5. Test Restart Persistence across independent repository instances
    repository.close();

    repository = new SqliteAccountingMigrationRepository(databaseFilePath);
    service = createAccountingMigrationApplication({
      authorization,
      repository,
      clock: fixedClock,
    });
    workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: repository,
      authorization,
      clock: fixedClock,
      sessionIdGenerator,
      sessionTtlMs,
    });

    const ledgerBeforeRollback = await workflow.readLedgerView(defaultSyntheticActor);
    const restartPersistenceObserved =
      ledgerBeforeRollback.status === 'success' &&
      ledgerBeforeRollback.value.transactions.length === committedTransactionCount &&
      ledgerBeforeRollback.value.balances.length === committedBalanceCount;

    // 6. Test Rollback
    const rollbackResult = await workflow.rollbackMigrationView(
      defaultSyntheticActor,
      migrationRunId,
    );

    if (rollbackResult.status !== 'success' || rollbackResult.value.status !== 'rolled_back') {
      throw new Error('Rollback failed.');
    }

    const { removedTransactionCount, removedBalanceCount } = rollbackResult.value;

    // 7. Verify Rollback Audit Visibility in Ledger
    const ledgerAfterRollback = await workflow.readLedgerView(defaultSyntheticActor);
    const rollbackAuditVisible =
      ledgerAfterRollback.status === 'success' &&
      ledgerAfterRollback.value.transactions.length === 0 &&
      ledgerAfterRollback.value.balances.length === 0 &&
      ledgerAfterRollback.value.migrationRuns.some(
        run => run.migrationRunId === migrationRunId && run.status === 'rolled_back',
      );

    repository.close();

    return {
      migrationRunId,
      acceptedCount,
      rejectedCount,
      duplicateCount,
      committedLedgerRowCount,
      restartPersistenceObserved,
      committedReplayObserved,
      rollbackAuditVisible,
      removedTransactionCount,
      removedBalanceCount,
      householdBoundary: defaultSyntheticActor.householdId,
      authorizationBoundary: `subject:${defaultSyntheticActor.subjectId}`,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}
