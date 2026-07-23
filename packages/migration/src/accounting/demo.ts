import type {
  AccountingActorContext,
  HouseholdId,
} from '@family-platform/domain';
import {
  createAccountingMigrationApplication,
  type AccountingMigrationApplicationDependencies,
} from './composition.js';
import type { CurrencyByTransactionLegacyId } from './plan.js';

export const ACCOUNTING_MIGRATION_DEMO_SUMMARY_KEYS = [
  'previewAcceptedTransactionCount',
  'previewAcceptedBalanceCount',
  'previewRejectedCount',
  'previewDuplicateCount',
  'previewUnmappedCount',
  'planStatus',
  'commitStatus',
  'migrationRunId',
  'committedTransactionCount',
  'committedBalanceCount',
  'activeTransactionCountBeforeRollback',
  'activeBalanceCountBeforeRollback',
  'rollbackStatus',
  'activeTransactionCountAfterRollback',
  'activeBalanceCountAfterRollback',
  'migrationRunFinalStatus',
] as const;

export interface AccountingMigrationDemoSummary {
  readonly previewAcceptedTransactionCount: number;
  readonly previewAcceptedBalanceCount: number;
  readonly previewRejectedCount: number;
  readonly previewDuplicateCount: number;
  readonly previewUnmappedCount: number;
  readonly planStatus: 'ready';
  readonly commitStatus: 'committed';
  readonly migrationRunId: string;
  readonly committedTransactionCount: number;
  readonly committedBalanceCount: number;
  readonly activeTransactionCountBeforeRollback: number;
  readonly activeBalanceCountBeforeRollback: number;
  readonly rollbackStatus: 'rolled_back';
  readonly activeTransactionCountAfterRollback: number;
  readonly activeBalanceCountAfterRollback: number;
  readonly migrationRunFinalStatus: 'rolled_back';
}

export interface AccountingMigrationDemoInput {
  readonly dependencies: AccountingMigrationApplicationDependencies;
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly backup: unknown;
  readonly currencyByTransactionLegacyId: CurrencyByTransactionLegacyId;
}

const invariantFailure = (): Error =>
  new Error('Synthetic Accounting migration demo invariant failed.');

export async function runAccountingMigrationDemo({
  dependencies,
  actor,
  householdId,
  backup,
  currencyByTransactionLegacyId,
}: AccountingMigrationDemoInput): Promise<AccountingMigrationDemoSummary> {
  const application = createAccountingMigrationApplication(dependencies);

  const previewResult = await application.previewAccountingBackup({
    actor,
    householdId,
    backup,
  });
  if (previewResult.status !== 'success') throw invariantFailure();
  const preview = previewResult.value;

  const planResult = await application.planAccountingMigration({
    actor,
    preview,
    currencyByTransactionLegacyId,
  });
  if (planResult.status !== 'success' || planResult.value.status !== 'ready') {
    throw invariantFailure();
  }
  const plan = planResult.value;

  const commitResult = await application.commitAccountingMigration({
    actor,
    plan: plan.plan,
  });
  if (commitResult.status !== 'success') throw invariantFailure();
  const commit = commitResult.value;
  if (commit.status !== 'committed') throw invariantFailure();

  const ledgerBeforeResult = await application.readAccountingLedger({
    actor,
    householdId,
  });
  if (ledgerBeforeResult.status !== 'success') throw invariantFailure();
  const ledgerBefore = ledgerBeforeResult.value;

  const rollbackResult = await application.rollbackAccountingMigration({
    actor,
    householdId,
    migrationRunId: commit.run.migrationRunId,
  });
  if (rollbackResult.status !== 'success') throw invariantFailure();
  const rollback = rollbackResult.value;
  if (rollback.status !== 'rolled_back') throw invariantFailure();

  const ledgerAfterResult = await application.readAccountingLedger({
    actor,
    householdId,
  });
  if (ledgerAfterResult.status !== 'success') throw invariantFailure();
  const ledgerAfter = ledgerAfterResult.value;
  const finalRun = ledgerAfter.migrationRuns.find(
    run => run.migrationRunId === commit.run.migrationRunId,
  );

  if (
    ledgerBefore.transactions.length !== commit.createdTransactionCount
    || ledgerBefore.balances.length !== commit.createdBalanceCount
    || ledgerAfter.transactions.length !== 0
    || ledgerAfter.balances.length !== 0
    || finalRun?.status !== 'rolled_back'
  ) {
    throw invariantFailure();
  }

  return {
    previewAcceptedTransactionCount: preview.counts.acceptedTransactions,
    previewAcceptedBalanceCount: preview.counts.acceptedBalances,
    previewRejectedCount: preview.counts.rejectedRecords,
    previewDuplicateCount: preview.counts.duplicateRecords,
    previewUnmappedCount: preview.counts.unmappedFields,
    planStatus: plan.status,
    commitStatus: commit.status,
    migrationRunId: commit.run.migrationRunId,
    committedTransactionCount: commit.createdTransactionCount,
    committedBalanceCount: commit.createdBalanceCount,
    activeTransactionCountBeforeRollback: ledgerBefore.transactions.length,
    activeBalanceCountBeforeRollback: ledgerBefore.balances.length,
    rollbackStatus: rollback.status,
    activeTransactionCountAfterRollback: ledgerAfter.transactions.length,
    activeBalanceCountAfterRollback: ledgerAfter.balances.length,
    migrationRunFinalStatus: finalRun.status,
  };
}
