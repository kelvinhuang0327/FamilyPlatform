import type {
  AccountingActorContext,
  AccountingAuthorizationPort,
  AccountingAuthorizationRequest,
  AccountingCapability,
  Clock,
} from '@family-platform/domain';
import {
  InMemoryAccountingMigrationRepository,
  runAccountingMigrationDemo,
  type AccountingMigrationDemoInput,
  type AccountingMigrationDemoSummary,
} from '../../src/index.js';
import { explicitTransactionCurrencies } from './accounting-application-core.js';
import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const syntheticDemoHouseholdId = 'household-demo';

export const syntheticDemoActor: AccountingActorContext = {
  subjectId: 'subject-demo',
  householdId: syntheticDemoHouseholdId,
  requestId: 'request-demo',
};

export const syntheticDemoClock: Clock = {
  now: () => 1_784_937_600_000,
};

export const syntheticDemoCapabilities: readonly AccountingCapability[] = [
  'accounting.backup.preview',
  'accounting.migration.plan',
  'accounting.migration.commit',
  'accounting.ledger.read',
  'accounting.migration.rollback',
];

export interface SyntheticAccountingDemoContext {
  readonly input: AccountingMigrationDemoInput;
  readonly authorizationRequests: AccountingAuthorizationRequest[];
  readonly repository: InMemoryAccountingMigrationRepository;
}

export const createSyntheticAccountingDemoContext = (
  deniedCapability?: AccountingCapability,
): SyntheticAccountingDemoContext => {
  const authorizationRequests: AccountingAuthorizationRequest[] = [];
  const allowedCapabilities = new Set(syntheticDemoCapabilities);
  const authorization: AccountingAuthorizationPort = {
    authorize: request => {
      authorizationRequests.push({ ...request });
      const isExactSyntheticActor =
        request.subjectId === syntheticDemoActor.subjectId
        && request.householdId === syntheticDemoActor.householdId;
      return isExactSyntheticActor
        && allowedCapabilities.has(request.capability)
        && request.capability !== deniedCapability
        ? 'allow'
        : 'deny';
    },
  };
  const repository = new InMemoryAccountingMigrationRepository();

  return {
    authorizationRequests,
    repository,
    input: {
      dependencies: {
        authorization,
        repository,
        clock: syntheticDemoClock,
      },
      actor: { ...syntheticDemoActor },
      householdId: syntheticDemoHouseholdId,
      backup: structuredClone(validAccountingBackupV2),
      currencyByTransactionLegacyId: { ...explicitTransactionCurrencies },
    },
  };
};

export const executeSyntheticAccountingDemo =
  async (): Promise<AccountingMigrationDemoSummary> => {
    const context = createSyntheticAccountingDemoContext();
    return runAccountingMigrationDemo(context.input);
  };

const invokedAsScript = process.argv[1] !== undefined
  && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;

if (invokedAsScript) {
  executeSyntheticAccountingDemo()
    .then(summary => {
      console.log(JSON.stringify(summary));
    })
    .catch(() => {
      process.exitCode = 1;
    });
}
