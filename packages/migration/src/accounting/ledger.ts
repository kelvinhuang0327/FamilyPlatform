import type {
  AccountingLedger,
  HouseholdId,
} from '@family-platform/domain';
import type { AccountingMigrationRepository } from './repository.js';

export function readAccountingLedger(
  repository: AccountingMigrationRepository,
  householdId: HouseholdId,
): AccountingLedger {
  return {
    householdId,
    transactions: repository.listActiveTransactions(householdId),
    balances: repository.listActiveBalances(householdId),
    migrationRuns: repository.listRuns(householdId),
  };
}
