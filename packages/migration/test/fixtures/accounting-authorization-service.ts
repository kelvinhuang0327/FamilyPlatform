import type {
  AccountingActorContext,
  AccountingAuthorizationDecision,
  AccountingAuthorizationPort,
  AccountingAuthorizationRequest,
  HouseholdId,
} from '@family-platform/domain';
import {
  InMemoryAccountingMigrationRepository,
  type AccountingMigrationRepository,
  type AccountingMigrationRepositoryTransaction,
} from '../../src/index.js';
import {
  createResolvedSyntheticPlan,
  fixedClock,
} from './accounting-application-core.js';
import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const syntheticActor = (
  householdId: HouseholdId = 'household-alpha',
  subjectId = 'subject-alpha',
): AccountingActorContext => ({
  subjectId,
  householdId,
  requestId: `request-${subjectId}-${householdId}`,
});

export const syntheticBackup = (): unknown =>
  structuredClone(validAccountingBackupV2);

export const syntheticReadyPlan = (householdId: HouseholdId = 'household-alpha') =>
  createResolvedSyntheticPlan(householdId);

export interface AuthorizationRecorder {
  readonly port: AccountingAuthorizationPort;
  readonly requests: AccountingAuthorizationRequest[];
}

export const recordAuthorization = (
  decide: (
    request: AccountingAuthorizationRequest,
  ) => AccountingAuthorizationDecision | Promise<AccountingAuthorizationDecision> =
  () => 'allow',
): AuthorizationRecorder => {
  const requests: AccountingAuthorizationRequest[] = [];
  return {
    requests,
    port: {
      authorize: async request => {
        requests.push({ ...request });
        return decide(request);
      },
    },
  };
};

export class ObservedAccountingMigrationRepository
implements AccountingMigrationRepository {
  readonly inner = new InMemoryAccountingMigrationRepository();
  transactionCalls = 0;
  readCalls = 0;

  transaction<T>(operation: (transaction: AccountingMigrationRepositoryTransaction) => T): T {
    this.transactionCalls += 1;
    return this.inner.transaction(operation);
  }

  findRunById(householdId: HouseholdId, migrationRunId: string) {
    this.readCalls += 1;
    return this.inner.findRunById(householdId, migrationRunId);
  }

  listRuns(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listRuns(householdId);
  }

  listActiveTransactions(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listActiveTransactions(householdId);
  }

  findTransactionById(householdId: HouseholdId, transactionId: string) {
    this.readCalls += 1;
    return this.inner.transaction(transaction =>
      transaction.findTransactionById(householdId, transactionId));
  }

  replaceTransaction(transaction: Parameters<NonNullable<AccountingMigrationRepositoryTransaction['replaceTransaction']>>[0]) {
    return this.inner.transaction(inner => inner.replaceTransaction(transaction));
  }

  removeTransactionById(householdId: HouseholdId, transactionId: string) {
    return this.inner.transaction(transaction =>
      transaction.removeTransactionById(householdId, transactionId));
  }

  listActiveBalances(householdId: HouseholdId) {
    this.readCalls += 1;
    return this.inner.listActiveBalances(householdId);
  }

  findBudgetByMonth(householdId: HouseholdId, month: string) {
    this.readCalls += 1;
    return this.inner.findBudgetByMonth(householdId, month);
  }
}


export { fixedClock };
