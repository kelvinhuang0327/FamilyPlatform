import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingBudgetProgress,
  AccountingCommitResult,
  AccountingLedger,
  AccountingMigrationPlanResult,
  AccountingMigrationPreview,
  AccountingRollbackResult,
  Clock,
  HouseholdBudget,
  HouseholdBudgetInput,
  HouseholdId,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import {
  accountingOperationFailedError,
  authorizeAccountingOperation,
  householdScopeMismatchError,
  invalidBudgetError,
  type AccountingMigrationServiceResult,
} from './authorization.js';
import {
  commitAccountingMigration as commitAccountingMigrationCore,
} from './commit.js';
import {
  calculateAccountingBudgetProgress,
  isValidAccountingMonth,
  normalizeAccountingMonth,
} from './monthly-summary.js';
import {
  planAccountingMigration as planAccountingMigrationCore,
  type CurrencyByTransactionLegacyId,
} from './plan.js';
import { previewAccountingBackup as previewAccountingBackupCore } from './preview.js';
import type { AccountingStatementReconciliationInput } from './statement-reconciliation.js';
import { readAccountingLedger as readAccountingLedgerCore } from './ledger.js';
import type { AccountingMigrationRepository } from './repository.js';
import {
  rollbackAccountingMigration as rollbackAccountingMigrationCore,
} from './rollback.js';
import {
  createAccountingTransaction,
  deleteAccountingTransaction,
  updateAccountingTransaction,
  type AccountingTransactionInput,
  type AccountingTransactionOperation,
} from './transactions.js';

export interface AccountingMigrationServiceDependencies {
  readonly authorization: AccountingAuthorizationPort;
  readonly repository: AccountingMigrationRepository;
  readonly clock: Clock;
}

export interface PreviewAccountingBackupServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly backup: unknown;
  readonly reconciliation?: AccountingStatementReconciliationInput;
}

export interface PlanAccountingMigrationServiceInput {
  readonly actor: AccountingActorContext;
  readonly preview: AccountingMigrationPreview;
  readonly currencyByTransactionLegacyId: CurrencyByTransactionLegacyId;
  readonly acknowledgePossibleDuplicates?: boolean;
}

export interface CommitAccountingMigrationServiceInput {
  readonly actor: AccountingActorContext;
  readonly plan: ResolvedAccountingMigrationPlan;
}

export interface ReadAccountingLedgerServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
}

export interface RollbackAccountingMigrationServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly migrationRunId: string;
}

export interface CreateAccountingTransactionServiceInput {
  readonly actor: AccountingActorContext;
  readonly transaction: AccountingTransactionInput;
}

export interface UpdateAccountingTransactionServiceInput {
  readonly actor: AccountingActorContext;
  readonly transactionId: string;
  readonly transaction: AccountingTransactionInput;
}

export interface DeleteAccountingTransactionServiceInput {
  readonly actor: AccountingActorContext;
  readonly transactionId: string;
}

export interface GetBudgetServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly month: string;
}

export interface SetBudgetServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly input: HouseholdBudgetInput;
}

export interface GetBudgetProgressServiceInput {
  readonly actor: AccountingActorContext;
  readonly householdId: HouseholdId;
  readonly month: string;
}

export interface AccountingMigrationService {
  previewAccountingBackup(
    input: PreviewAccountingBackupServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingMigrationPreview>>;
  planAccountingMigration(
    input: PlanAccountingMigrationServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingMigrationPlanResult>>;
  commitAccountingMigration(
    input: CommitAccountingMigrationServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingCommitResult>>;
  readAccountingLedger(
    input: ReadAccountingLedgerServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingLedger>>;
  rollbackAccountingMigration(
    input: RollbackAccountingMigrationServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingRollbackResult>>;
  createAccountingTransaction(
    input: CreateAccountingTransactionServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  updateAccountingTransaction(
    input: UpdateAccountingTransactionServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  deleteAccountingTransaction(
    input: DeleteAccountingTransactionServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingTransactionOperation>>;
  getBudget(
    input: GetBudgetServiceInput,
  ): Promise<AccountingMigrationServiceResult<HouseholdBudget | null>>;
  setBudget(
    input: SetBudgetServiceInput,
  ): Promise<AccountingMigrationServiceResult<HouseholdBudget>>;
  getBudgetProgress(
    input: GetBudgetProgressServiceInput,
  ): Promise<AccountingMigrationServiceResult<AccountingBudgetProgress | null>>;
}


const success = <T>(value: T): AccountingMigrationServiceResult<T> => ({
  status: 'success',
  value,
});

const scopeMismatch = <T>(): AccountingMigrationServiceResult<T> => ({
  status: 'error',
  error: householdScopeMismatchError(),
});

const operationFailed = <T>(): AccountingMigrationServiceResult<T> => ({
  status: 'error',
  error: accountingOperationFailedError(),
});

const sameHousehold = (actor: AccountingActorContext, householdId: HouseholdId): boolean =>
  actor.householdId === householdId;

export function createAccountingMigrationService({
  authorization,
  repository,
  clock,
}: AccountingMigrationServiceDependencies): AccountingMigrationService {
  return {
    async previewAccountingBackup(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.backup.preview',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();

      try {
        return success(previewAccountingBackupCore(input.backup, input.householdId, input.reconciliation));
      } catch {
        return operationFailed();
      }
    },

    async planAccountingMigration(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.plan',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.preview.householdId)) return scopeMismatch();

      try {
        return success(planAccountingMigrationCore(
          input.preview,
          input.currencyByTransactionLegacyId,
          input.acknowledgePossibleDuplicates,
        ));
      } catch {
        return operationFailed();
      }
    },

    async commitAccountingMigration(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.commit',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.plan.householdId)) return scopeMismatch();

      const result = commitAccountingMigrationCore({
        plan: input.plan,
        repository,
        clock,
      });
      return result.status === 'failed' ? operationFailed() : success(result);
    },

    async readAccountingLedger(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.ledger.read',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();

      try {
        return success(readAccountingLedgerCore(repository, input.householdId));
      } catch {
        return operationFailed();
      }
    },

    async rollbackAccountingMigration(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.rollback',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();

      const result = rollbackAccountingMigrationCore({
        householdId: input.householdId,
        migrationRunId: input.migrationRunId,
        repository,
      });
      return result.status === 'failed' ? operationFailed() : success(result);
    },

    async createAccountingTransaction(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.commit',
      );
      if (authorized.status === 'error') return authorized;
      const result = createAccountingTransaction({
        repository,
        householdId: input.actor.householdId,
        input: input.transaction,
        clock,
      });
      return result.status === 'error'
        ? { status: 'error', error: result }
        : success(result.value);
    },

    async updateAccountingTransaction(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.commit',
      );
      if (authorized.status === 'error') return authorized;
      const result = updateAccountingTransaction({
        repository,
        householdId: input.actor.householdId,
        transactionId: input.transactionId,
        input: input.transaction,
      });
      return result.status === 'error'
        ? { status: 'error', error: result }
        : success(result.value);
    },

    async deleteAccountingTransaction(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.commit',
      );
      if (authorized.status === 'error') return authorized;
      const result = deleteAccountingTransaction({
        repository,
        householdId: input.actor.householdId,
        transactionId: input.transactionId,
      });
      return result.status === 'error'
        ? { status: 'error', error: result }
        : success(result.value);
    },

    async getBudget(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.ledger.read',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();
      if (!isValidAccountingMonth(input.month)) {
        return {
          status: 'error',
          error: invalidBudgetError('A valid month in YYYY-MM format is required.'),
        };
      }

      try {
        const month = normalizeAccountingMonth(input.month);
        const budget = repository.findBudgetByMonth(input.householdId, month);
        return success(budget ?? null);
      } catch {
        return operationFailed();
      }
    },

    async setBudget(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.migration.commit',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();

      if (
        !isValidAccountingMonth(input.input?.month)
        || typeof input.input?.amount !== 'number'
        || !Number.isInteger(input.input.amount)
        || !Number.isFinite(input.input.amount)
        || input.input.amount <= 0
      ) {
        return {
          status: 'error',
          error: invalidBudgetError(),
        };
      }

      try {
        const month = normalizeAccountingMonth(input.input.month);
        const amount = input.input.amount;
        const now = clock.now();

        const result = repository.transaction(transaction => {
          const existing = transaction.findBudgetByMonth(input.householdId, month);
          if (existing === undefined) {
            const created: HouseholdBudget = {
              householdId: input.householdId,
              month,
              amount,
              createdAt: now,
              updatedAt: now,
            };
            transaction.saveBudget(created);
            return created;
          }

          const updated: HouseholdBudget = {
            ...existing,
            amount,
            updatedAt: now,
          };
          transaction.replaceBudget(updated);
          return updated;
        });

        return success(result);
      } catch {
        return operationFailed();
      }
    },

    async getBudgetProgress(input) {
      const authorized = await authorizeAccountingOperation(
        authorization,
        input.actor,
        'accounting.ledger.read',
      );
      if (authorized.status === 'error') return authorized;
      if (!sameHousehold(input.actor, input.householdId)) return scopeMismatch();
      if (!isValidAccountingMonth(input.month)) {
        return {
          status: 'error',
          error: invalidBudgetError('A valid month in YYYY-MM format is required.'),
        };
      }

      try {
        const month = normalizeAccountingMonth(input.month);
        const budget = repository.findBudgetByMonth(input.householdId, month);
        const transactions = repository.listActiveTransactions(input.householdId);
        const progress = calculateAccountingBudgetProgress(budget, transactions, month);
        return success(progress);
      } catch {
        return operationFailed();
      }
    },
  };
}
