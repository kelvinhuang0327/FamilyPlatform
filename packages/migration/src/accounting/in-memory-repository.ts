import type {
  AccountingMigrationRun,
  CommittedImportedBalance,
  CommittedImportedTransaction,
  HouseholdBudget,
  HouseholdId,
} from '@family-platform/domain';
import type {
  AccountingMigrationRepository,
  AccountingMigrationRepositoryTransaction,
} from './repository.js';

interface AccountingRepositoryState {
  runs: AccountingMigrationRun[];
  transactions: CommittedImportedTransaction[];
  balances: CommittedImportedBalance[];
  budgets: HouseholdBudget[];
}

export interface InMemoryAccountingMigrationRepositoryOptions {
  beforeTransactionCommit?: () => void;
}

const emptyState = (): AccountingRepositoryState => ({
  runs: [],
  transactions: [],
  balances: [],
  budgets: [],
});

const clone = <T>(value: T): T => structuredClone(value);

const runMatches = (
  run: AccountingMigrationRun,
  householdId: HouseholdId,
  migrationRunId: string,
): boolean => run.householdId === householdId && run.migrationRunId === migrationRunId;

const budgetMatches = (
  budget: HouseholdBudget,
  householdId: HouseholdId,
  month: string,
): boolean => budget.householdId === householdId && budget.month === month;


export class InMemoryAccountingMigrationRepository
implements AccountingMigrationRepository {
  readonly #options: InMemoryAccountingMigrationRepositoryOptions;
  #state: AccountingRepositoryState = emptyState();

  constructor(options: InMemoryAccountingMigrationRepositoryOptions = {}) {
    this.#options = options;
  }

  transaction<T>(operation: (transaction: AccountingMigrationRepositoryTransaction) => T): T {
    const pending = clone(this.#state);
    let changed = false;
    const transaction = this.#createTransaction(pending, () => {
      changed = true;
    });
    const result = operation(transaction);
    if (changed) {
      this.#options.beforeTransactionCommit?.();
      this.#state = pending;
    }
    return clone(result);
  }

  findRunById(
    householdId: HouseholdId,
    migrationRunId: string,
  ): AccountingMigrationRun | undefined {
    const run = this.#state.runs.find(candidate =>
      runMatches(candidate, householdId, migrationRunId));
    return run === undefined ? undefined : clone(run);
  }

  listRuns(householdId: HouseholdId): AccountingMigrationRun[] {
    return clone(this.#state.runs.filter(run => run.householdId === householdId));
  }

  listActiveTransactions(householdId: HouseholdId): CommittedImportedTransaction[] {
    const activeRunIds = new Set(
      this.#state.runs
        .filter(run => run.householdId === householdId && run.status === 'committed')
        .map(run => run.migrationRunId),
    );
    return clone(this.#state.transactions.filter(transaction =>
      transaction.householdId === householdId
      && activeRunIds.has(transaction.migrationRunId)));
  }

  listActiveBalances(householdId: HouseholdId): CommittedImportedBalance[] {
    const activeRunIds = new Set(
      this.#state.runs
        .filter(run => run.householdId === householdId && run.status === 'committed')
        .map(run => run.migrationRunId),
    );
    return clone(this.#state.balances.filter(balance =>
      balance.householdId === householdId
      && activeRunIds.has(balance.migrationRunId)));
  }

  findBudgetByMonth(
    householdId: HouseholdId,
    month: string,
  ): HouseholdBudget | undefined {
    const budget = this.#state.budgets.find(candidate =>
      budgetMatches(candidate, householdId, month));
    return budget === undefined ? undefined : clone(budget);
  }

  #activeTransaction(
    state: AccountingRepositoryState,
    householdId: HouseholdId,
    transactionId: string,
  ): CommittedImportedTransaction | undefined {
    const activeRunIds = new Set(
      state.runs
        .filter(run => run.householdId === householdId && run.status === 'committed')
        .map(run => run.migrationRunId),
    );
    const transaction = state.transactions.find(candidate =>
      candidate.householdId === householdId
      && candidate.recordId === transactionId
      && activeRunIds.has(candidate.migrationRunId));
    return transaction === undefined ? undefined : clone(transaction);
  }

  #createTransaction(
    state: AccountingRepositoryState,
    markChanged: () => void,
  ): AccountingMigrationRepositoryTransaction {
    return {
      listActiveTransactions: householdId => {
        const activeRunIds = new Set(state.runs.filter(run => run.householdId === householdId && run.status === 'committed').map(run => run.migrationRunId));
        return clone(state.transactions.filter(row => row.householdId === householdId && activeRunIds.has(row.migrationRunId)));
      },
      findRunByFingerprint: (householdId, sourceFingerprint) => {
        const run = state.runs.find(candidate =>
          candidate.householdId === householdId
          && candidate.sourceFingerprint === sourceFingerprint);
        return run === undefined ? undefined : clone(run);
      },
      findRunById: (householdId, migrationRunId) => {
        const run = state.runs.find(candidate =>
          runMatches(candidate, householdId, migrationRunId));
        return run === undefined ? undefined : clone(run);
      },
      saveRun: run => {
        if (state.runs.some(candidate =>
          candidate.householdId === run.householdId
          && candidate.sourceFingerprint === run.sourceFingerprint)) {
          throw new Error('A migration run already exists for this household and fingerprint.');
        }
        state.runs.push(clone(run));
        markChanged();
      },
      replaceRun: run => {
        const index = state.runs.findIndex(candidate =>
          runMatches(candidate, run.householdId, run.migrationRunId));
        if (index < 0) throw new Error('The migration run does not exist.');
        state.runs[index] = clone(run);
        markChanged();
      },
      saveTransactions: transactions => {
        if (transactions.length === 0) return;
        state.transactions.push(...clone(transactions));
        markChanged();
      },
      findTransactionById: (householdId, transactionId) =>
        this.#activeTransaction(state, householdId, transactionId),
      replaceTransaction: transaction => {
        const active = this.#activeTransaction(state, transaction.householdId, transaction.recordId);
        if (active === undefined) throw new Error('The Accounting transaction does not exist.');
        const index = state.transactions.findIndex(candidate =>
          candidate.householdId === transaction.householdId
          && candidate.recordId === transaction.recordId);
        if (index < 0) throw new Error('The Accounting transaction does not exist.');
        state.transactions[index] = clone(transaction);
        markChanged();
      },
      removeTransactionById: (householdId, transactionId) => {
        const active = this.#activeTransaction(state, householdId, transactionId);
        if (active === undefined) return 0;
        const before = state.transactions.length;
        state.transactions = state.transactions.filter(candidate =>
          candidate.householdId !== householdId || candidate.recordId !== transactionId);
        const removed = before - state.transactions.length;
        if (removed > 0) markChanged();
        return removed;
      },
      saveBalances: balances => {
        if (balances.length === 0) return;
        state.balances.push(...clone(balances));
        markChanged();
      },
      removeTransactionsByRun: (householdId, migrationRunId) => {
        const before = state.transactions.length;
        state.transactions = state.transactions.filter(transaction =>
          transaction.householdId !== householdId
          || transaction.migrationRunId !== migrationRunId);
        const removed = before - state.transactions.length;
        if (removed > 0) markChanged();
        return removed;
      },
      removeBalancesByRun: (householdId, migrationRunId) => {
        const before = state.balances.length;
        state.balances = state.balances.filter(balance =>
          balance.householdId !== householdId
          || balance.migrationRunId !== migrationRunId);
        const removed = before - state.balances.length;
        if (removed > 0) markChanged();
        return removed;
      },
      findBudgetByMonth: (householdId, month) => {
        const budget = state.budgets.find(candidate =>
          budgetMatches(candidate, householdId, month));
        return budget === undefined ? undefined : clone(budget);
      },
      saveBudget: budget => {
        if (state.budgets.some(candidate =>
          budgetMatches(candidate, budget.householdId, budget.month))) {
          throw new Error('A budget already exists for this household and month.');
        }
        state.budgets.push(clone(budget));
        markChanged();
      },
      replaceBudget: budget => {
        const index = state.budgets.findIndex(candidate =>
          budgetMatches(candidate, budget.householdId, budget.month));
        if (index < 0) throw new Error('The household budget does not exist.');
        state.budgets[index] = clone(budget);
        markChanged();
      },
    };
  }
}
