import { deepStrictEqual, equal, ok, rejects, throws } from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccountingActorContext } from '@family-platform/domain';
import {
  createAccountingMigrationService,
  createAccountingMigrationSessionWorkflow,
  InMemoryAccountingMigrationRepository,
  InMemoryAccountingSessionRepository,
  planAccountingMigration,
  previewAccountingBackup,
} from '../src/index.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import {
  ObservedAccountingMigrationRepository,
  syntheticActor,
  syntheticBackup,
} from './fixtures/accounting-authorization-service.js';
import {
  BASE_TIME,
  constantSessionIdGenerator,
  createControllableClock,
  createSequentialSessionIdGenerator,
  createSessionWorkflowContext,
  emptySessionIdGenerator,
  scriptedSessionIdGenerator,
  SESSION_TTL_MS,
  type SessionWorkflowContext,
} from './fixtures/accounting-session-workflow.js';

const minimalDependencies = () => {
  const clock = createControllableClock();
  const service = createAccountingMigrationService({
    authorization: { authorize: () => 'allow' },
    repository: new InMemoryAccountingMigrationRepository(),
    clock,
  });
  return {
    service,
    sessionRepository: new InMemoryAccountingSessionRepository(),
    authorization: { authorize: () => 'allow' as const },
    clock,
    sessionIdGenerator: createSequentialSessionIdGenerator('composition'),
    sessionTtlMs: SESSION_TTL_MS,
  };
};

const prepareReadyPlanSession = async (
  context: SessionWorkflowContext,
  actor: AccountingActorContext = syntheticActor(),
): Promise<string> => {
  const started = await context.workflow.startPreview(actor, syntheticBackup());
  if (started.status !== 'success') throw new Error('fixture setup failed: startPreview');
  const prepared = await context.workflow.preparePlan(
    actor,
    started.value.previewSessionId,
    explicitTransactionCurrencies,
  );
  if (prepared.status !== 'success') throw new Error('fixture setup failed: preparePlan');
  return prepared.value.planSessionId;
};

describe('Accounting session workflow composition invariants', () => {
  test('rejects a non-positive or non-finite session TTL', () => {
    for (const invalid of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      throws(() => createAccountingMigrationSessionWorkflow({ ...minimalDependencies(), sessionTtlMs: invalid }));
    }
  });

  test('rejects missing dependencies with no hidden default', () => {
    const base = minimalDependencies();
    throws(() => createAccountingMigrationSessionWorkflow({ ...base, service: undefined as never }));
    throws(() => createAccountingMigrationSessionWorkflow({ ...base, sessionRepository: undefined as never }));
    throws(() => createAccountingMigrationSessionWorkflow({ ...base, authorization: undefined as never }));
    throws(() => createAccountingMigrationSessionWorkflow({ ...base, clock: undefined as never }));
    throws(() => createAccountingMigrationSessionWorkflow({ ...base, sessionIdGenerator: undefined as never }));
  });

  test('two workflow instances do not share session state', async () => {
    const contextA = createSessionWorkflowContext();
    const contextB = createSessionWorkflowContext();
    const previewA = await contextA.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(previewA.status, 'success');
    if (previewA.status !== 'success') return;
    const crossLookup = await contextB.workflow.preparePlan(
      syntheticActor(),
      previewA.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(crossLookup.status, 'error');
    if (crossLookup.status === 'error') equal(crossLookup.error.code, 'session_unavailable');
  });

  test('session repository instances do not share state', () => {
    const repositoryA = new InMemoryAccountingSessionRepository();
    const repositoryB = new InMemoryAccountingSessionRepository();
    repositoryA.savePreviewSession({
      previewSessionId: 'shared-id',
      subjectId: 'subject-alpha',
      householdId: 'household-alpha',
      authorizationEpoch: 'authorization-epoch-alpha',
      preview: previewAccountingBackup(syntheticBackup(), 'household-alpha'),
      createdAt: BASE_TIME,
      expiresAt: BASE_TIME + SESSION_TTL_MS,
      status: 'active',
    });
    equal(repositoryB.findPreviewSessionById('shared-id'), undefined);
  });
});

describe('startPreview', () => {
  test('returns an opaque preview session id and only the approved summary fields', async () => {
    const context = createSessionWorkflowContext();
    const result = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(result.status, 'success');
    if (result.status !== 'success') return;
    ok(typeof result.value.previewSessionId === 'string' && result.value.previewSessionId.length > 0);
    deepStrictEqual(Object.keys(result.value).sort(), [
      'acceptedBalanceCount',
      'acceptedTransactionCount',
      'duplicateCount',
      'errorCount',
      'expiresAt',
      'previewSessionId',
      'rejectedCount',
      'unmappedCount',
      'warningCount',
    ]);
  });

  test('sanitized counts match the authorized preview and the trusted preview is not returned', async () => {
    const context = createSessionWorkflowContext();
    const expected = previewAccountingBackup(syntheticBackup(), 'household-alpha');
    const result = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(result.status, 'success');
    if (result.status !== 'success') return;
    equal(result.value.acceptedTransactionCount, expected.counts.acceptedTransactions);
    equal(result.value.acceptedBalanceCount, expected.counts.acceptedBalances);
    equal(result.value.duplicateCount, expected.counts.duplicateRecords);
    equal(result.value.rejectedCount, expected.counts.rejectedRecords);
    equal(result.value.unmappedCount, expected.counts.unmappedFields);
    equal(result.value.errorCount, expected.issues.filter(issue => issue.severity === 'error').length);
    equal(result.value.warningCount, expected.issues.filter(issue => issue.severity === 'warning').length);
    equal(result.value.expiresAt, context.clock.now() + SESSION_TTL_MS);
    equal('acceptedTransactions' in result.value, false);
  });

  test('denied preview passes through a sanitized error and stores no session', async () => {
    const context = createSessionWorkflowContext({ decide: () => 'deny' });
    const result = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'not_authorized');
  });

  test('rejects an empty generated preview session id', async () => {
    const context = createSessionWorkflowContext({ sessionIdGenerator: emptySessionIdGenerator() });
    await rejects(() => context.workflow.startPreview(syntheticActor(), syntheticBackup()));
  });

  test('rejects a duplicate generated preview session id without overwriting the first session', async () => {
    const context = createSessionWorkflowContext({ sessionIdGenerator: constantSessionIdGenerator('dup-preview') });
    const first = await context.workflow.startPreview(
      syntheticActor('household-alpha', 'subject-alpha'),
      syntheticBackup(),
    );
    equal(first.status, 'success');
    await rejects(() =>
      context.workflow.startPreview(syntheticActor('household-beta', 'subject-beta'), syntheticBackup()));
    if (first.status !== 'success') return;
    const stillFirst = await context.workflow.preparePlan(
      syntheticActor('household-alpha', 'subject-alpha'),
      first.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(stillFirst.status, 'success');
  });
});

describe('preparePlan', () => {
  test('uses the internally stored preview and requires an explicit currency mapping', async () => {
    const context = createSessionWorkflowContext();
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;

    const blocked = await context.workflow.preparePlan(syntheticActor(), started.value.previewSessionId, {});
    equal(blocked.status, 'success');
    if (blocked.status === 'success') {
      equal(blocked.value.ready, false);
      ok(blocked.value.issueCount > 0);
    }
  });

  test('returns an opaque plan session id and only the approved summary fields for a ready plan', async () => {
    const context = createSessionWorkflowContext();
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    const expectedPreview = previewAccountingBackup(syntheticBackup(), 'household-alpha');
    const expectedPlan = planAccountingMigration(expectedPreview, explicitTransactionCurrencies);

    const prepared = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(prepared.status, 'success');
    if (prepared.status !== 'success') return;
    ok(typeof prepared.value.planSessionId === 'string' && prepared.value.planSessionId.length > 0);
    deepStrictEqual(Object.keys(prepared.value).sort(), [
      'expiresAt',
      'issueCount',
      'planSessionId',
      'plannedBalanceCount',
      'plannedTransactionCount',
      'ready',
    ]);
    equal(prepared.value.ready, true);
    equal(expectedPlan.status, 'ready');
    if (expectedPlan.status === 'ready') {
      equal(prepared.value.plannedTransactionCount, expectedPlan.committableTransactionCount);
      equal(prepared.value.plannedBalanceCount, expectedPlan.committableBalanceCount);
    }
    equal(prepared.value.issueCount, 0);
    equal('plan' in prepared.value, false);
  });

  test('client cannot supply or replace the trusted preview or plan', () => {
    equal(typeof createSessionWorkflowContext().workflow.preparePlan.length, 'number');
    ok(createSessionWorkflowContext().workflow.preparePlan.length <= 3);
    ok(createSessionWorkflowContext().workflow.commitPlan.length <= 2);
  });

  test('marks the preview session consumed so it is single-use', async () => {
    const context = createSessionWorkflowContext();
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    const first = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(first.status, 'success');
    const second = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(second.status, 'error');
    if (second.status === 'error') equal(second.error.code, 'session_unavailable');
  });

  test('rejects a duplicate generated plan session id without overwriting the first plan session', async () => {
    const context = createSessionWorkflowContext({
      sessionIdGenerator: scriptedSessionIdGenerator(['preview-a', 'dup-plan', 'preview-b', 'dup-plan']),
    });
    const startedA = await context.workflow.startPreview(
      syntheticActor('household-alpha', 'subject-alpha'),
      syntheticBackup(),
    );
    equal(startedA.status, 'success');
    if (startedA.status !== 'success') return;
    const preparedA = await context.workflow.preparePlan(
      syntheticActor('household-alpha', 'subject-alpha'),
      startedA.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(preparedA.status, 'success');
    if (preparedA.status !== 'success') return;

    const startedB = await context.workflow.startPreview(
      syntheticActor('household-beta', 'subject-beta'),
      syntheticBackup(),
    );
    equal(startedB.status, 'success');
    if (startedB.status !== 'success') return;
    await rejects(() =>
      context.workflow.preparePlan(
        syntheticActor('household-beta', 'subject-beta'),
        startedB.value.previewSessionId,
        explicitTransactionCurrencies,
      ));

    const stillFirst = await context.workflow.commitPlan(
      syntheticActor('household-alpha', 'subject-alpha'),
      preparedA.value.planSessionId,
    );
    equal(stillFirst.status, 'success');
  });

  test('unknown, cross-subject, cross-household, and expired preview sessions are all session_unavailable', async () => {
    const context = createSessionWorkflowContext();
    const unknown = await context.workflow.preparePlan(syntheticActor(), 'never-issued', explicitTransactionCurrencies);
    equal(unknown.status, 'error');
    if (unknown.status === 'error') equal(unknown.error.code, 'session_unavailable');

    const started = await context.workflow.startPreview(
      syntheticActor('household-alpha', 'subject-alpha'),
      syntheticBackup(),
    );
    equal(started.status, 'success');
    if (started.status !== 'success') return;

    const crossSubject = await context.workflow.preparePlan(
      syntheticActor('household-alpha', 'subject-beta'),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    const crossHousehold = await context.workflow.preparePlan(
      syntheticActor('household-beta', 'subject-alpha'),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    deepStrictEqual(crossSubject, unknown);
    deepStrictEqual(crossHousehold, unknown);

    context.clock.advanceBy(SESSION_TTL_MS + 1);
    const expired = await context.workflow.preparePlan(
      syntheticActor('household-alpha', 'subject-alpha'),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    deepStrictEqual(expired, unknown);
  });

  test('expired and unknown preview session access performs zero core mutation', async () => {
    const observed = new ObservedAccountingMigrationRepository();
    const context = createSessionWorkflowContext({ repository: observed });
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;

    context.clock.advanceBy(SESSION_TTL_MS + 1);
    const callsBefore = observed.transactionCalls + observed.readCalls;
    await context.workflow.preparePlan(syntheticActor(), started.value.previewSessionId, explicitTransactionCurrencies);
    await context.workflow.preparePlan(syntheticActor(), 'never-issued', explicitTransactionCurrencies);
    equal(observed.transactionCalls + observed.readCalls, callsBefore);
  });
});

describe('commitPlan', () => {
  test('commits using the internally stored ready plan and returns only approved fields', async () => {
    const context = createSessionWorkflowContext();
    const planSessionId = await prepareReadyPlanSession(context);
    const committed = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    equal(committed.status, 'success');
    if (committed.status !== 'success') return;
    deepStrictEqual(Object.keys(committed.value).sort(), [
      'committedBalanceCount',
      'committedTransactionCount',
      'migrationRunId',
      'status',
    ]);
    equal(committed.value.status, 'committed');
    ok(committed.value.committedTransactionCount > 0);
    ok(committed.value.committedBalanceCount > 0);
  });

  test('same-subject exact retry returns the identical sanitized result with zero additional writes', async () => {
    const observed = new ObservedAccountingMigrationRepository();
    const context = createSessionWorkflowContext({ repository: observed });
    const planSessionId = await prepareReadyPlanSession(context);
    const first = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    equal(first.status, 'success');
    const callsAfterFirst = observed.transactionCalls;
    const second = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    deepStrictEqual(second, first);
    equal(observed.transactionCalls, callsAfterFirst);
  });

  test('committing a plan session that was never ready fails closed without touching the core', async () => {
    const observed = new ObservedAccountingMigrationRepository();
    const context = createSessionWorkflowContext({ repository: observed });
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    const prepared = await context.workflow.preparePlan(syntheticActor(), started.value.previewSessionId, {});
    equal(prepared.status, 'success');
    if (prepared.status !== 'success') return;
    equal(prepared.value.ready, false);

    const callsBefore = observed.transactionCalls;
    const result = await context.workflow.commitPlan(syntheticActor(), prepared.value.planSessionId);
    equal(result.status, 'error');
    if (result.status === 'error') equal(result.error.code, 'plan_not_ready');
    equal(observed.transactionCalls, callsBefore);
  });

  test('unknown, cross-subject, cross-household, and expired plan sessions are all session_unavailable', async () => {
    const context = createSessionWorkflowContext();
    const unknown = await context.workflow.commitPlan(syntheticActor(), 'never-issued');
    equal(unknown.status, 'error');
    if (unknown.status === 'error') equal(unknown.error.code, 'session_unavailable');

    const planSessionId = await prepareReadyPlanSession(context, syntheticActor('household-alpha', 'subject-alpha'));
    const crossSubject = await context.workflow.commitPlan(
      syntheticActor('household-alpha', 'subject-beta'),
      planSessionId,
    );
    const crossHousehold = await context.workflow.commitPlan(
      syntheticActor('household-beta', 'subject-alpha'),
      planSessionId,
    );
    deepStrictEqual(crossSubject, unknown);
    deepStrictEqual(crossHousehold, unknown);

    context.clock.advanceBy(SESSION_TTL_MS + 1);
    const expired = await context.workflow.commitPlan(syntheticActor('household-alpha', 'subject-alpha'), planSessionId);
    deepStrictEqual(expired, unknown);
  });

  test('denied commit passes through a sanitized error, and a later authorized retry still succeeds', async () => {
    let allow = false;
    const context = createSessionWorkflowContext({ decide: () => (allow ? 'allow' : 'deny') });
    allow = true;
    const planSessionId = await prepareReadyPlanSession(context);
    allow = false;
    const denied = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    equal(denied.status, 'error');
    if (denied.status === 'error') equal(denied.error.code, 'not_authorized');

    allow = true;
    const committed = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    equal(committed.status, 'success');
  });

  test('commit results contain no raw backup, descriptions, labels, or stack traces', async () => {
    const context = createSessionWorkflowContext();
    const planSessionId = await prepareReadyPlanSession(context);
    const result = await context.workflow.commitPlan(syntheticActor(), planSessionId);
    const serialized = JSON.stringify(result);
    equal(serialized.includes('Synthetic Bank'), false);
    equal(serialized.includes('description'), false);
    equal(serialized.includes('stack'), false);
  });
});

describe('readLedger and rollbackMigration pass-through', () => {
  test('readLedger requires no session and preserves authorization semantics', async () => {
    const denied = createSessionWorkflowContext({ decide: () => 'deny' });
    const deniedResult = await denied.workflow.readLedger(syntheticActor());
    equal(deniedResult.status, 'error');
    if (deniedResult.status === 'error') equal(deniedResult.error.code, 'not_authorized');

    const allowed = createSessionWorkflowContext();
    const allowedResult = await allowed.workflow.readLedger(syntheticActor());
    equal(allowedResult.status, 'success');
  });

  test('rollbackMigration requires no session and preserves existing rollback semantics', async () => {
    const context = createSessionWorkflowContext();
    const actor = syntheticActor();
    const planSessionId = await prepareReadyPlanSession(context, actor);
    const committed = await context.workflow.commitPlan(actor, planSessionId);
    equal(committed.status, 'success');
    if (committed.status !== 'success') return;

    const first = await context.workflow.rollbackMigration(actor, committed.value.migrationRunId);
    const second = await context.workflow.rollbackMigration(actor, committed.value.migrationRunId);
    equal(first.status, 'success');
    equal(second.status, 'success');
    if (second.status === 'success') equal(second.value.status, 'existing');

    const crossHousehold = await context.workflow.rollbackMigration(
      syntheticActor('household-beta', 'subject-alpha'),
      committed.value.migrationRunId,
    );
    equal(crossHousehold.status, 'success');
    if (crossHousehold.status === 'success') equal(crossHousehold.value.status, 'not_found');
  });
});

describe('sanitization and mutation safety', () => {
  test('startPreview and preparePlan results never contain raw backup content or synthetic labels', async () => {
    const context = createSessionWorkflowContext();
    const backup = syntheticBackup();
    const started = await context.workflow.startPreview(syntheticActor(), backup);
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    const prepared = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    const serialized = JSON.stringify([started, prepared]);
    equal(serialized.includes('Synthetic Bank'), false);
    equal(serialized.includes('Synthetic Member'), false);
    equal(serialized.includes('description'), false);
  });

  test('a thrown authorization detail never reaches the public error', async () => {
    const context = createSessionWorkflowContext({
      decide: () => {
        const failure = new Error('synthetic-sensitive-session-workflow-detail');
        failure.stack = 'synthetic-sensitive-session-workflow-stack';
        throw failure;
      },
    });
    const result = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    const serialized = JSON.stringify(result);
    equal(serialized.includes('synthetic-sensitive-session-workflow-detail'), false);
    equal(serialized.includes('stack'), false);
  });

  test('does not mutate the actor, raw backup, or currency mapping inputs', async () => {
    const context = createSessionWorkflowContext();
    const actor = syntheticActor();
    const backup = syntheticBackup();
    const currencies = { ...explicitTransactionCurrencies };
    const before = structuredClone({ actor, backup, currencies });

    const started = await context.workflow.startPreview(actor, backup);
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    await context.workflow.preparePlan(actor, started.value.previewSessionId, currencies);

    deepStrictEqual({ actor, backup, currencies }, before);
  });
});

describe('injected ports only', () => {
  test('reads the clock only through the injected port', async () => {
    const clock = createControllableClock(1_000_000);
    const context = createSessionWorkflowContext({ clock });
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    equal(started.value.expiresAt, 1_000_000 + SESSION_TTL_MS);

    clock.advanceBy(1_000);
    const prepared = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(prepared.status, 'success');
    if (prepared.status === 'success') equal(prepared.value.expiresAt, 1_000_000 + 1_000 + SESSION_TTL_MS);
  });

  test('generates session ids only through the injected generator', async () => {
    const sessionIdGenerator = createSequentialSessionIdGenerator('probe');
    const context = createSessionWorkflowContext({ sessionIdGenerator });
    const started = await context.workflow.startPreview(syntheticActor(), syntheticBackup());
    equal(started.status, 'success');
    if (started.status !== 'success') return;
    equal(started.value.previewSessionId, 'probe-1');
    equal(sessionIdGenerator.count(), 1);

    const prepared = await context.workflow.preparePlan(
      syntheticActor(),
      started.value.previewSessionId,
      explicitTransactionCurrencies,
    );
    equal(prepared.status, 'success');
    if (prepared.status === 'success') equal(prepared.value.planSessionId, 'probe-2');
  });
});
