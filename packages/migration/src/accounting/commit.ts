import type {
  AccountingCommitResult,
  AccountingMigrationRun,
  Clock,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import type {
  AccountingMigrationRepository,
  AccountingMigrationRepositoryTransaction,
} from './repository.js';
import { compareStatementTransactions } from './statement-duplicates.js';

export class AccountingStatementDuplicatesChangedError extends Error {}

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown repository failure.';

export interface CommitAccountingMigrationInput {
  plan: ResolvedAccountingMigrationPlan;
  repository: AccountingMigrationRepository;
  clock: Clock;
}

export interface RunAccountingMigrationCommitInTransactionInput {
  plan: ResolvedAccountingMigrationPlan;
  transaction: AccountingMigrationRepositoryTransaction;
  clock: Clock;
}

/**
 * Transaction-owned commit body, factored out so a caller that already holds an open
 * transaction (e.g. one atomically combining this migration write with a plan-session
 * transition) can reuse the exact same commit logic instead of nesting transactions.
 */
export function runAccountingMigrationCommitInTransaction({
  plan,
  transaction,
  clock,
}: RunAccountingMigrationCommitInTransactionInput): AccountingCommitResult {
  const existing = transaction.findRunByFingerprint(
    plan.householdId,
    plan.sourceFingerprint,
  ) ?? (plan.statementFileFingerprint !== undefined && plan.statementFileFingerprint !== plan.sourceFingerprint
    ? transaction.findRunByFingerprint(plan.householdId, plan.statementFileFingerprint) : undefined);
  if (existing !== undefined) {
    return {
      status: 'existing',
      run: existing,
      createdTransactionCount: 0,
      createdBalanceCount: 0,
    };
  }

  if (plan.statementDuplicateGuard) {
    if (!transaction.listActiveTransactions) throw new AccountingStatementDuplicatesChangedError('Statement duplicate check is unavailable in this adapter.');
    const current = compareStatementTransactions(plan.transactions, transaction.listActiveTransactions(plan.householdId));
    if (current.matchFingerprint !== plan.statementDuplicateGuard.matchFingerprint) {
      throw new AccountingStatementDuplicatesChangedError('Statement duplicate candidates changed; preview and review this source again.');
    }
  }

  const run: AccountingMigrationRun = {
    migrationRunId: plan.migrationRunId,
    householdId: plan.householdId,
    sourceSystem: plan.sourceSystem,
    sourceVersion: plan.sourceVersion,
    sourceFingerprint: plan.sourceFingerprint,
    status: 'committed',
    createdAt: clock.now(),
    committedTransactionCount: plan.transactions.length,
    committedBalanceCount: plan.balances.length,
  };

  transaction.saveRun(run);
  transaction.saveTransactions(plan.transactions);
  transaction.saveBalances(plan.balances);

  return {
    status: 'committed',
    run,
    createdTransactionCount: plan.transactions.length,
    createdBalanceCount: plan.balances.length,
  };
}

export function commitAccountingMigration({
  plan,
  repository,
  clock,
}: CommitAccountingMigrationInput): AccountingCommitResult {
  try {
    return repository.transaction(transaction =>
      runAccountingMigrationCommitInTransaction({ plan, transaction, clock }));
  } catch (error) {
    return {
      status: 'failed',
      code: 'ATOMIC_COMMIT_FAILED',
      message: errorMessage(error),
    };
  }
}
