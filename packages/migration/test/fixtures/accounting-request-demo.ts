import type {
  AccountingAuthorizationPort,
  AccountingCapability,
  AccountingRequestContext,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import {
  runAccountingRequestDemo,
  type AccountingRequestDemoInput,
  type AccountingRequestDemoSummary,
} from '../../src/index.js';
import { explicitTransactionCurrencies } from './accounting-application-core.js';
import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const syntheticRequestDemoHouseholdId = 'household-request-demo';

export const syntheticRequestDemoActor = {
  subjectId: 'subject-request-demo',
  householdId: syntheticRequestDemoHouseholdId,
};

export const syntheticRequestDemoTrustedRequestId = 'trusted-request-b007';

export const syntheticRequestDemoAuthorizationEpoch = 'authorization-epoch-request-demo-b016';

export const syntheticRequestDemoTrustedContext: AccountingRequestContext = {
  actor: syntheticRequestDemoActor,
  authorizationEpoch: syntheticRequestDemoAuthorizationEpoch,
  requestId: syntheticRequestDemoTrustedRequestId,
};

export const syntheticRequestDemoSpoofedRequest = {
  operation: 'start_preview',
  payload: {
    backup: structuredClone(validAccountingBackupV2),
    householdId: 'attacker-household',
  },
};

export const syntheticRequestDemoClock: Clock = {
  now: () => 1_784_937_600_000,
};

export const syntheticRequestDemoCapabilities: readonly AccountingCapability[] = [
  'accounting.backup.preview',
  'accounting.migration.plan',
  'accounting.migration.commit',
  'accounting.ledger.read',
  'accounting.migration.rollback',
];

export const createSyntheticRequestDemoSessionIdGenerator = (): AccountingSessionIdGenerator => {
  const ids = ['preview-session-request-demo', 'plan-session-request-demo'];
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) {
        throw new Error('The synthetic request-demo session-id generator has no more ids.');
      }
      index += 1;
      return id;
    },
  };
};

export const createSyntheticRequestDemoAuthorization = (): AccountingAuthorizationPort => {
  const allowedCapabilities = new Set(syntheticRequestDemoCapabilities);
  return {
    authorize: request => {
      const isExactSyntheticActor =
        request.subjectId === syntheticRequestDemoActor.subjectId
        && request.householdId === syntheticRequestDemoActor.householdId;
      return isExactSyntheticActor && allowedCapabilities.has(request.capability)
        ? 'allow'
        : 'deny';
    },
  };
};

export const createSyntheticAccountingRequestDemoInput = (): AccountingRequestDemoInput => ({
  authorization: createSyntheticRequestDemoAuthorization(),
  clock: syntheticRequestDemoClock,
  sessionIdGenerator: createSyntheticRequestDemoSessionIdGenerator(),
  sessionTtlMs: 5 * 60 * 1000,
  trustedContext: syntheticRequestDemoTrustedContext,
  backup: structuredClone(validAccountingBackupV2),
  currencyByTransactionLegacyId: { ...explicitTransactionCurrencies },
  spoofedRequest: syntheticRequestDemoSpoofedRequest,
});

export const executeSyntheticAccountingRequestDemo =
  async (): Promise<AccountingRequestDemoSummary> =>
    runAccountingRequestDemo(createSyntheticAccountingRequestDemoInput());

const invokedAsScript = process.argv[1] !== undefined
  && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;

if (invokedAsScript) {
  executeSyntheticAccountingRequestDemo()
    .then(summary => {
      console.log(JSON.stringify(summary));
    })
    .catch(() => {
      console.error('accounting_request_demo_invariant_failed');
      process.exitCode = 1;
    });
}
