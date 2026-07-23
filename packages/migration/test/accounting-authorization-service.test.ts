import {
  deepStrictEqual,
  equal,
  notStrictEqual,
  ok,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  AccountingActorContext,
  AccountingAuthorizationRequest,
  AccountingMigrationPreview,
} from '@family-platform/domain';
import {
  commitAccountingMigration,
  createAccountingMigrationService,
  InMemoryAccountingMigrationRepository,
  planAccountingMigration,
  previewAccountingBackup,
  readAccountingLedger,
  rollbackAccountingMigration,
} from '../src/index.js';
import {
  createSyntheticPreview,
  explicitTransactionCurrencies,
} from './fixtures/accounting-application-core.js';
import {
  fixedClock,
  ObservedAccountingMigrationRepository,
  recordAuthorization,
  syntheticActor,
  syntheticBackup,
  syntheticReadyPlan,
} from './fixtures/accounting-authorization-service.js';

const createService = (
  authorization = recordAuthorization(),
  repository = new ObservedAccountingMigrationRepository(),
) => ({
  authorization,
  repository,
  service: createAccountingMigrationService({
    authorization: authorization.port,
    repository,
    clock: fixedClock,
  }),
});

const errorCode = (
  result: Awaited<ReturnType<
  ReturnType<typeof createAccountingMigrationService>['readAccountingLedger']
  >>,
): string | undefined => result.status === 'error' ? result.error.code : undefined;

describe('Accounting authorization capabilities', () => {
  test('requests the exact preview capability', async () => {
    const context = createService();
    await context.service.previewAccountingBackup({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      backup: syntheticBackup(),
    });
    equal(context.authorization.requests[0]?.capability, 'accounting.backup.preview');
  });

  test('requests the exact plan capability', async () => {
    const context = createService();
    await context.service.planAccountingMigration({
      actor: syntheticActor(),
      preview: createSyntheticPreview(),
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    equal(context.authorization.requests[0]?.capability, 'accounting.migration.plan');
  });

  test('requests the exact commit capability', async () => {
    const context = createService();
    await context.service.commitAccountingMigration({
      actor: syntheticActor(),
      plan: syntheticReadyPlan(),
    });
    equal(context.authorization.requests[0]?.capability, 'accounting.migration.commit');
  });

  test('requests the exact ledger-read capability', async () => {
    const context = createService();
    await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    equal(context.authorization.requests[0]?.capability, 'accounting.ledger.read');
  });

  test('requests the exact rollback capability', async () => {
    const context = createService();
    await context.service.rollbackAccountingMigration({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: 'synthetic-run',
    });
    equal(context.authorization.requests[0]?.capability, 'accounting.migration.rollback');
  });

  test('sends only subject, household, and capability to authorization', async () => {
    const context = createService();
    await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    deepStrictEqual(Object.keys(context.authorization.requests[0] ?? {}).sort(), [
      'capability',
      'householdId',
      'subjectId',
    ]);
  });
});

describe('Accounting authorization fail-closed behavior', () => {
  test('rejects an empty subject before authorization', async () => {
    const context = createService();
    const actor: AccountingActorContext = { subjectId: ' ', householdId: 'household-alpha' };
    const result = await context.service.readAccountingLedger({
      actor,
      householdId: 'household-alpha',
    });
    equal(errorCode(result), 'invalid_actor_context');
    equal(context.authorization.requests.length, 0);
    equal(context.repository.readCalls, 0);
  });

  test('rejects an empty household before authorization', async () => {
    const context = createService();
    const actor: AccountingActorContext = { subjectId: 'subject-alpha', householdId: '' };
    const result = await context.service.readAccountingLedger({ actor, householdId: '' });
    equal(errorCode(result), 'invalid_actor_context');
    equal(context.authorization.requests.length, 0);
    equal(context.repository.readCalls, 0);
  });

  test('denied preview does not inspect or invoke the preview producer', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const poison = new Proxy({}, {
      get: () => {
        throw new Error('backup was inspected');
      },
      ownKeys: () => {
        throw new Error('backup was inspected');
      },
    });
    const result = await context.service.previewAccountingBackup({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      backup: poison,
    });
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'not_authorized');
  });

  test('denied plan does not inspect or invoke the planner', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const poison = new Proxy({} as AccountingMigrationPreview, {
      get: () => {
        throw new Error('preview was inspected');
      },
    });
    const result = await context.service.planAccountingMigration({
      actor: syntheticActor(),
      preview: poison,
      currencyByTransactionLegacyId: {},
    });
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'not_authorized');
  });

  test('denied commit performs zero repository writes', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const result = await context.service.commitAccountingMigration({
      actor: syntheticActor(),
      plan: syntheticReadyPlan(),
    });
    equal(result.status, 'error');
    equal(context.repository.transactionCalls, 0);
  });

  test('denied ledger read returns no ledger data and performs zero reads', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const result = await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    equal(result.status, 'error');
    equal('value' in result, false);
    equal(context.repository.readCalls, 0);
  });

  test('denied rollback changes no state', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const committed = commitAccountingMigration({
      plan: syntheticReadyPlan(),
      repository: context.repository,
      clock: fixedClock,
    });
    if (committed.status === 'failed') return;
    const before = readAccountingLedger(context.repository, 'household-alpha');
    const transactionsBefore = context.repository.transactionCalls;
    const result = await context.service.rollbackAccountingMigration({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: committed.run.migrationRunId,
    });
    equal(result.status, 'error');
    equal(context.repository.transactionCalls, transactionsBefore);
    deepStrictEqual(readAccountingLedger(context.repository, 'household-alpha'), before);
  });

  test('authorization adapter exceptions fail closed', async () => {
    const context = createService(recordAuthorization(() => {
      throw new Error('provider detail must not escape');
    }));
    const result = await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    equal(errorCode(result), 'authorization_unavailable');
    equal(context.repository.readCalls, 0);
  });

  test('authorization failures contain neither provider details nor stack traces', async () => {
    const context = createService(recordAuthorization(() => {
      const failure = new Error('synthetic-sensitive-provider-detail');
      failure.stack = 'synthetic-sensitive-stack';
      throw failure;
    }));
    const result = await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    const serialized = JSON.stringify(result);
    equal(serialized.includes('synthetic-sensitive-provider-detail'), false);
    equal(serialized.includes('synthetic-sensitive-stack'), false);
    equal(serialized.includes('stack'), false);
  });

  test('unauthorized rollback does not reveal whether a run exists', async () => {
    const context = createService(recordAuthorization(() => 'deny'));
    const committed = commitAccountingMigration({
      plan: syntheticReadyPlan(),
      repository: context.repository,
      clock: fixedClock,
    });
    if (committed.status === 'failed') return;
    const existing = await context.service.rollbackAccountingMigration({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: committed.run.migrationRunId,
    });
    const absent = await context.service.rollbackAccountingMigration({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: 'absent-run',
    });
    deepStrictEqual(absent, existing);
  });

  test('unauthorized ledger read does not reveal household record counts', async () => {
    const populated = createService(recordAuthorization(() => 'deny'));
    commitAccountingMigration({
      plan: syntheticReadyPlan(),
      repository: populated.repository,
      clock: fixedClock,
    });
    const empty = createService(recordAuthorization(() => 'deny'));
    const populatedResult = await populated.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    const emptyResult = await empty.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    deepStrictEqual(populatedResult, emptyResult);
  });

  test('authorization for one capability does not grant another capability', async () => {
    const authorization = recordAuthorization(request =>
      request.capability === 'accounting.backup.preview' ? 'allow' : 'deny');
    const context = createService(authorization);
    const preview = await context.service.previewAccountingBackup({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      backup: syntheticBackup(),
    });
    const ledger = await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    equal(preview.status, 'success');
    equal(ledger.status, 'error');
    equal(authorization.requests.length, 2);
  });

  test('authorization for one household does not grant another household', async () => {
    const authorization = recordAuthorization(request =>
      request.householdId === 'household-alpha' ? 'allow' : 'deny');
    const context = createService(authorization);
    const alpha = await context.service.readAccountingLedger({
      actor: syntheticActor('household-alpha'),
      householdId: 'household-alpha',
    });
    const beta = await context.service.readAccountingLedger({
      actor: syntheticActor('household-beta'),
      householdId: 'household-beta',
    });
    equal(alpha.status, 'success');
    equal(beta.status, 'error');
  });

  test('authorization for one subject does not grant another subject', async () => {
    const authorization = recordAuthorization(request =>
      request.subjectId === 'subject-alpha' ? 'allow' : 'deny');
    const context = createService(authorization);
    const alpha = await context.service.readAccountingLedger({
      actor: syntheticActor('household-alpha', 'subject-alpha'),
      householdId: 'household-alpha',
    });
    const beta = await context.service.readAccountingLedger({
      actor: syntheticActor('household-alpha', 'subject-beta'),
      householdId: 'household-alpha',
    });
    equal(alpha.status, 'success');
    equal(beta.status, 'error');
  });
});

describe('Accounting household scope boundary', () => {
  test('rejects preview household mismatch after authorization', async () => {
    const context = createService();
    const result = await context.service.previewAccountingBackup({
      actor: syntheticActor('household-alpha'),
      householdId: 'household-beta',
      backup: syntheticBackup(),
    });
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'household_scope_mismatch');
    equal(context.authorization.requests.length, 1);
  });

  test('rejects plan household mismatch after authorization', async () => {
    const context = createService();
    const result = await context.service.planAccountingMigration({
      actor: syntheticActor('household-alpha'),
      preview: createSyntheticPreview('household-beta'),
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'household_scope_mismatch');
  });

  test('commit household mismatch performs zero writes', async () => {
    const context = createService();
    const result = await context.service.commitAccountingMigration({
      actor: syntheticActor('household-alpha'),
      plan: syntheticReadyPlan('household-beta'),
    });
    equal(result.status, 'error');
    equal(context.repository.transactionCalls, 0);
  });

  test('ledger returns only the actor household', async () => {
    const context = createService();
    commitAccountingMigration({
      plan: syntheticReadyPlan('household-alpha'),
      repository: context.repository,
      clock: fixedClock,
    });
    commitAccountingMigration({
      plan: syntheticReadyPlan('household-beta'),
      repository: context.repository,
      clock: fixedClock,
    });
    const result = await context.service.readAccountingLedger({
      actor: syntheticActor('household-alpha'),
      householdId: 'household-alpha',
    });
    equal(result.status, 'success');
    if (result.status !== 'success') return;
    equal(result.value.householdId, 'household-alpha');
    ok(result.value.transactions.every(record => record.householdId === 'household-alpha'));
    ok(result.value.migrationRuns.every(run => run.householdId === 'household-alpha'));
  });

  test('rollback cannot target another household', async () => {
    const context = createService();
    const committed = commitAccountingMigration({
      plan: syntheticReadyPlan('household-beta'),
      repository: context.repository,
      clock: fixedClock,
    });
    if (committed.status === 'failed') return;
    const transactionsBefore = context.repository.transactionCalls;
    const result = await context.service.rollbackAccountingMigration({
      actor: syntheticActor('household-alpha'),
      householdId: 'household-beta',
      migrationRunId: committed.run.migrationRunId,
    });
    equal(result.status, 'error');
    equal(context.repository.transactionCalls, transactionsBefore);
  });
});

describe('Accounting service preserves application-core behavior', () => {
  test('authorized preview preserves the FP2-B001 result', async () => {
    const context = createService();
    const backup = syntheticBackup();
    const expected = previewAccountingBackup(structuredClone(backup), 'household-alpha');
    const result = await context.service.previewAccountingBackup({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      backup,
    });
    equal(result.status, 'success');
    if (result.status === 'success') deepStrictEqual(result.value, expected);
  });

  test('authorized plan preserves explicit-currency requirements', async () => {
    const context = createService();
    const preview = createSyntheticPreview();
    const expected = planAccountingMigration(preview, {});
    const result = await context.service.planAccountingMigration({
      actor: syntheticActor(),
      preview,
      currencyByTransactionLegacyId: {},
    });
    equal(result.status, 'success');
    if (result.status === 'success') deepStrictEqual(result.value, expected);
    if (result.status === 'success') equal(result.value.status, 'blocked');
  });

  test('authorized commit preserves FP2-B002 idempotency', async () => {
    const context = createService();
    const input = { actor: syntheticActor(), plan: syntheticReadyPlan() };
    const first = await context.service.commitAccountingMigration(input);
    const second = await context.service.commitAccountingMigration(input);
    equal(first.status, 'success');
    equal(second.status, 'success');
    if (second.status !== 'success') return;
    if (second.value.status === 'failed') return;
    equal(second.value.status, 'existing');
    equal(second.value.createdTransactionCount, 0);
    equal(second.value.createdBalanceCount, 0);
  });

  test('authorized rollback preserves FP2-B002 rollback semantics', async () => {
    const context = createService();
    const committed = await context.service.commitAccountingMigration({
      actor: syntheticActor(),
      plan: syntheticReadyPlan(),
    });
    if (committed.status !== 'success' || committed.value.status === 'failed') return;
    const input = {
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: committed.value.run.migrationRunId,
    };
    const first = await context.service.rollbackAccountingMigration(input);
    const second = await context.service.rollbackAccountingMigration(input);
    equal(first.status, 'success');
    equal(second.status, 'success');
    if (second.status === 'success') equal(second.value.status, 'existing');
  });

  test('authorized ledger excludes rolled-back active records', async () => {
    const context = createService();
    const committed = await context.service.commitAccountingMigration({
      actor: syntheticActor(),
      plan: syntheticReadyPlan(),
    });
    if (committed.status !== 'success' || committed.value.status === 'failed') return;
    await context.service.rollbackAccountingMigration({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      migrationRunId: committed.value.run.migrationRunId,
    });
    const ledger = await context.service.readAccountingLedger({
      actor: syntheticActor(),
      householdId: 'household-alpha',
    });
    equal(ledger.status, 'success');
    if (ledger.status !== 'success') return;
    equal(ledger.value.transactions.length, 0);
    equal(ledger.value.balances.length, 0);
    equal(ledger.value.migrationRuns[0]?.status, 'rolled_back');
  });

  test('service does not mutate actor, backup, preview, plan, or resolution input', async () => {
    const context = createService();
    const actor = syntheticActor();
    const backup = syntheticBackup();
    const preview = createSyntheticPreview();
    const plan = syntheticReadyPlan();
    const currencies = { ...explicitTransactionCurrencies };
    const before = structuredClone({ actor, backup, preview, plan, currencies });
    await context.service.previewAccountingBackup({
      actor,
      householdId: 'household-alpha',
      backup,
    });
    await context.service.planAccountingMigration({
      actor,
      preview,
      currencyByTransactionLegacyId: currencies,
    });
    await context.service.commitAccountingMigration({ actor, plan });
    deepStrictEqual({ actor, backup, preview, plan, currencies }, before);
  });

  test('public errors contain no raw backup or transaction descriptions', async () => {
    const sensitiveDescription = 'synthetic-private-transaction-description';
    const authorization = recordAuthorization(() => {
      throw new Error(sensitiveDescription);
    });
    const context = createService(authorization);
    const backup = syntheticBackup() as {
      domains: { accounting: { transactions: Array<{ description: string }> } };
    };
    backup.domains.accounting.transactions[0]!.description = sensitiveDescription;
    const result = await context.service.previewAccountingBackup({
      actor: syntheticActor(),
      householdId: 'household-alpha',
      backup,
    });
    equal(JSON.stringify(result).includes(sensitiveDescription), false);
  });

  test('repository failures become stable non-sensitive service errors', async () => {
    const repository = new InMemoryAccountingMigrationRepository({
      beforeTransactionCommit: () => {
        throw new Error('synthetic-private-bank-and-member-label');
      },
    });
    const authorization = recordAuthorization();
    const service = createAccountingMigrationService({
      authorization: authorization.port,
      repository,
      clock: fixedClock,
    });
    const result = await service.commitAccountingMigration({
      actor: syntheticActor(),
      plan: syntheticReadyPlan(),
    });
    equal(result.status, 'error');
    if (result.status !== 'error') return;
    equal(result.error.code, 'accounting_operation_failed');
    equal(JSON.stringify(result).includes('synthetic-private-bank-and-member-label'), false);
  });

  test('each request causes a separate authorization call with no hidden cache', async () => {
    const context = createService();
    const input = {
      actor: syntheticActor(),
      householdId: 'household-alpha',
    };
    await context.service.readAccountingLedger(input);
    await context.service.readAccountingLedger(input);
    await context.service.readAccountingLedger(input);
    equal(context.authorization.requests.length, 3);
    notStrictEqual(context.authorization.requests[0], context.authorization.requests[1]);
    notStrictEqual(context.authorization.requests[1], context.authorization.requests[2]);
  });

  test('synchronous and asynchronous authorization decisions are both supported', async () => {
    const requests: AccountingAuthorizationRequest[] = [];
    const service = createAccountingMigrationService({
      authorization: {
        authorize: request => {
          requests.push({ ...request });
          return requests.length === 1 ? 'allow' : Promise.resolve('allow');
        },
      },
      repository: new InMemoryAccountingMigrationRepository(),
      clock: fixedClock,
    });
    const input = { actor: syntheticActor(), householdId: 'household-alpha' };
    equal((await service.readAccountingLedger(input)).status, 'success');
    equal((await service.readAccountingLedger(input)).status, 'success');
    equal(requests.length, 2);
  });

  test('authorized operation failures never expose account identifiers or labels', async () => {
    const context = createService();
    const malformed = new Proxy({} as AccountingMigrationPreview, {
      get: (_target, property) => {
        if (property === 'householdId') return 'household-alpha';
        throw new Error('account-123 Synthetic Bank Synthetic Member');
      },
    });
    const result = await context.service.planAccountingMigration({
      actor: syntheticActor(),
      preview: malformed,
      currencyByTransactionLegacyId: {},
    });
    equal(result.status, 'error');
    const serialized = JSON.stringify(result);
    equal(serialized.includes('account-123'), false);
    equal(serialized.includes('Synthetic Bank'), false);
    equal(serialized.includes('Synthetic Member'), false);
  });
});
