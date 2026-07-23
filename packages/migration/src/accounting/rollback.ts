import type {
  AccountingRollbackResult,
  HouseholdId,
} from '@family-platform/domain';
import type { AccountingMigrationRepository } from './repository.js';

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : 'Unknown repository failure.';

export interface RollbackAccountingMigrationInput {
  householdId: HouseholdId;
  migrationRunId: string;
  repository: AccountingMigrationRepository;
}

export function rollbackAccountingMigration({
  householdId,
  migrationRunId,
  repository,
}: RollbackAccountingMigrationInput): AccountingRollbackResult {
  try {
    return repository.transaction(transaction => {
      const run = transaction.findRunById(householdId, migrationRunId);
      if (run === undefined) {
        return {
          status: 'not_found',
          householdId,
          migrationRunId,
        };
      }
      if (run.status === 'rolled_back') {
        return {
          status: 'existing',
          run,
          removedTransactionCount: 0,
          removedBalanceCount: 0,
        };
      }

      const removedTransactionCount = transaction.removeTransactionsByRun(
        householdId,
        migrationRunId,
      );
      const removedBalanceCount = transaction.removeBalancesByRun(
        householdId,
        migrationRunId,
      );
      const rolledBackRun = { ...run, status: 'rolled_back' as const };
      transaction.replaceRun(rolledBackRun);

      return {
        status: 'rolled_back',
        run: rolledBackRun,
        removedTransactionCount,
        removedBalanceCount,
      };
    });
  } catch (error) {
    return {
      status: 'failed',
      code: 'ATOMIC_ROLLBACK_FAILED',
      message: errorMessage(error),
    };
  }
}
