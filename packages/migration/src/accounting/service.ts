import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingCommitResult,
  AccountingLedger,
  AccountingMigrationPlanResult,
  AccountingMigrationPreview,
  AccountingRollbackResult,
  Clock,
  HouseholdId,
  ResolvedAccountingMigrationPlan,
} from '@family-platform/domain';
import {
  accountingOperationFailedError,
  authorizeAccountingOperation,
  householdScopeMismatchError,
  type AccountingMigrationServiceResult,
} from './authorization.js';
import {
  commitAccountingMigration as commitAccountingMigrationCore,
} from './commit.js';
import {
  planAccountingMigration as planAccountingMigrationCore,
  type CurrencyByTransactionLegacyId,
} from './plan.js';
import { previewAccountingBackup as previewAccountingBackupCore } from './preview.js';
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
}

export interface PlanAccountingMigrationServiceInput {
  readonly actor: AccountingActorContext;
  readonly preview: AccountingMigrationPreview;
  readonly currencyByTransactionLegacyId: CurrencyByTransactionLegacyId;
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
        return success(previewAccountingBackupCore(input.backup, input.householdId));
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
  };
}
