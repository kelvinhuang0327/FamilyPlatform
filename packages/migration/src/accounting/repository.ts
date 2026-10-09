import type {
  AccountingMigrationRun,
  CommittedImportedBalance,
  CommittedImportedTransaction,
  HouseholdBudget,
  HouseholdId,
} from '@family-platform/domain';

export interface AccountingMigrationRepositoryTransaction {
  /** Optional on older adapters; guarded statement commits reject unsupported adapters safely. */
  listActiveTransactions?(householdId: HouseholdId): CommittedImportedTransaction[];
  findRunByFingerprint(
    householdId: HouseholdId,
    sourceFingerprint: string,
  ): AccountingMigrationRun | undefined;
  findRunById(
    householdId: HouseholdId,
    migrationRunId: string,
  ): AccountingMigrationRun | undefined;
  saveRun(run: AccountingMigrationRun): void;
  replaceRun(run: AccountingMigrationRun): void;
  saveTransactions(transactions: readonly CommittedImportedTransaction[]): void;
  findTransactionById(
    householdId: HouseholdId,
    transactionId: string,
  ): CommittedImportedTransaction | undefined;
  replaceTransaction(transaction: CommittedImportedTransaction): void;
  removeTransactionById(householdId: HouseholdId, transactionId: string): number;
  saveBalances(balances: readonly CommittedImportedBalance[]): void;
  removeTransactionsByRun(householdId: HouseholdId, migrationRunId: string): number;
  removeBalancesByRun(householdId: HouseholdId, migrationRunId: string): number;
  findBudgetByMonth(
    householdId: HouseholdId,
    month: string,
  ): HouseholdBudget | undefined;
  saveBudget(budget: HouseholdBudget): void;
  replaceBudget(budget: HouseholdBudget): void;
}

export interface AccountingMigrationRepository {
  transaction<T>(operation: (transaction: AccountingMigrationRepositoryTransaction) => T): T;
  findRunById(
    householdId: HouseholdId,
    migrationRunId: string,
  ): AccountingMigrationRun | undefined;
  listRuns(householdId: HouseholdId): AccountingMigrationRun[];
  listActiveTransactions(householdId: HouseholdId): CommittedImportedTransaction[];
  listActiveBalances(householdId: HouseholdId): CommittedImportedBalance[];
  findBudgetByMonth(
    householdId: HouseholdId,
    month: string,
  ): HouseholdBudget | undefined;
}
