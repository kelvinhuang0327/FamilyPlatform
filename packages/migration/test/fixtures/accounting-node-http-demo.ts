import type {
  AccountingAuthorizationPort,
  AccountingCapability,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import {
  runAccountingNodeHttpDemo,
  type AccountingNodeHttpDemoInput,
  type AccountingNodeHttpDemoResult,
  type AccountingVerifiedSession,
} from '../../src/index.js';
import { explicitTransactionCurrencies } from './accounting-application-core.js';
import { validAccountingBackupV2 } from './valid-accounting-backup-v2.js';

export const syntheticNodeHttpDemoHouseholdId = 'household-node-http-demo-fixture';

export const syntheticNodeHttpDemoActor = {
  subjectId: 'subject-node-http-demo-fixture',
  householdId: syntheticNodeHttpDemoHouseholdId,
};

export const syntheticNodeHttpDemoTrustedRequestId = 'trusted-request-node-http-fixture-b010';

export const syntheticNodeHttpDemoAuthorizationEpoch = 'authorization-epoch-node-http-demo-fixture-b016';

export const syntheticNodeHttpDemoVerifiedSession: AccountingVerifiedSession = {
  subjectId: syntheticNodeHttpDemoActor.subjectId,
  actor: syntheticNodeHttpDemoActor,
  authorizedHouseholdId: syntheticNodeHttpDemoActor.householdId,
  authorizationEpoch: syntheticNodeHttpDemoAuthorizationEpoch,
  active: true,
  revoked: false,
  requestId: syntheticNodeHttpDemoTrustedRequestId,
};

export const syntheticNodeHttpDemoSpoofedRequestPayload = {
  backup: structuredClone(validAccountingBackupV2),
  householdId: 'attacker-household-fixture',
  subjectId: 'attacker-subject-fixture',
  requestId: 'attacker-request-fixture',
  actor: {
    subjectId: 'attacker-subject-fixture',
    householdId: 'attacker-household-fixture',
  },
};

export const syntheticNodeHttpDemoClock: Clock = {
  now: () => 1_784_937_600_000,
};

export const syntheticNodeHttpDemoCapabilities: readonly AccountingCapability[] = [
  'accounting.backup.preview',
  'accounting.migration.plan',
  'accounting.migration.commit',
  'accounting.ledger.read',
  'accounting.migration.rollback',
];

export const createSyntheticNodeHttpDemoSessionIdGenerator = (): AccountingSessionIdGenerator => {
  const ids = ['preview-session-node-http-fixture', 'plan-session-node-http-fixture'];
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) {
        throw new Error('The synthetic node-http-demo fixture session-id generator has no more ids.');
      }
      index += 1;
      return id;
    },
  };
};

export const createSyntheticNodeHttpDemoAuthorization = (): AccountingAuthorizationPort => {
  const allowedCapabilities = new Set(syntheticNodeHttpDemoCapabilities);
  return {
    authorize: (request) => {
      const isExactSyntheticActor =
        request.subjectId === syntheticNodeHttpDemoActor.subjectId
        && request.householdId === syntheticNodeHttpDemoActor.householdId;
      return isExactSyntheticActor && allowedCapabilities.has(request.capability)
        ? 'allow'
        : 'deny';
    },
  };
};

export const createSyntheticAccountingNodeHttpDemoInput = (): AccountingNodeHttpDemoInput => ({
  authorization: createSyntheticNodeHttpDemoAuthorization(),
  clock: syntheticNodeHttpDemoClock,
  sessionIdGenerator: createSyntheticNodeHttpDemoSessionIdGenerator(),
  sessionTtlMs: 5 * 60 * 1000,
  verifiedSession: structuredClone(syntheticNodeHttpDemoVerifiedSession),
  backup: structuredClone(validAccountingBackupV2),
  currencyByTransactionLegacyId: { ...explicitTransactionCurrencies },
  spoofedRequestPayload: syntheticNodeHttpDemoSpoofedRequestPayload,
});

export const executeSyntheticAccountingNodeHttpDemo =
  async (): Promise<AccountingNodeHttpDemoResult> =>
    runAccountingNodeHttpDemo(createSyntheticAccountingNodeHttpDemoInput());

const invokedAsScript = process.argv[1] !== undefined
  && new URL(import.meta.url).pathname === new URL(`file://${process.argv[1]}`).pathname;

if (invokedAsScript) {
  executeSyntheticAccountingNodeHttpDemo()
    .then((summary) => {
      console.log(JSON.stringify(summary));
    })
    .catch(() => {
      console.error('accounting_node_http_demo_invariant_failed');
      process.exitCode = 1;
    });
}
