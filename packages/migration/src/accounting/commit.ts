import type {
  AccountingCommitResult,
  AccountingMigrationRun,
  Clock,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import type { AccountingMigrationRepository } from './repository.js';

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown repository failure.';

export interface CommitAccountingMigrationInput {
  plan: ResolvedAccountingMigrationPlan;
  repository: AccountingMigrationRepository;
  clock: Clock;
}

export function commitAccountingMigration({
  plan,
  repository,
  clock,
}: CommitAccountingMigrationInput): AccountingCommitResult {
  try {
    return repository.transaction(transaction => {
      const existing = transaction.findRunByFingerprint(
        plan.householdId,
        plan.sourceFingerprint,
      );
      if (existing !== undefined) {
        return {
          status: 'existing',
          run: existing,
          createdTransactionCount: 0,
          createdBalanceCount: 0,
        };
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
    });
  } catch (error) {
    return {
      status: 'failed',
      code: 'ATOMIC_COMMIT_FAILED',
      message: errorMessage(error),
    };
  }
}
