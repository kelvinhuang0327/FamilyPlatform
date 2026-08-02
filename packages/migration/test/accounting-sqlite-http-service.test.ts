import {
  deepStrictEqual,
  equal,
  notEqual,
  ok,
} from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import type { AccountingAuthorizationPort, AccountingSessionIdGenerator } from '@family-platform/domain';
import {
  createAccountingSqliteHttpService,
  type AccountingSqliteHttpService,
  type AccountingVerifiedSession,
} from '../src/index.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import { createControllableClock } from './fixtures/accounting-session-workflow.js';
import {
  createAccountingSqliteHttpServiceFixture,
  makeSqliteHttpServiceRequest,
  sqliteHttpServiceAuthorizationEpoch,
  sqliteHttpServiceHouseholdId,
  sqliteHttpServiceVerifiedSession,
} from './fixtures/accounting-sqlite-http-service.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

const withRawDatabase = <T>(
  databasePath: string,
  operation: (database: DatabaseSync) => T,
): T => {
  const database = new DatabaseSync(databasePath);
  try {
    return operation(database);
  } finally {
    database.close();
  }
};

const readPreviewRow = (databasePath: string, previewSessionId: string) =>
  withRawDatabase(databasePath, database => database.prepare(`
    SELECT status, expires_at, payload FROM accounting_preview_sessions WHERE preview_session_id = ?
  `).get(previewSessionId));

const readPlanRow = (databasePath: string, planSessionId: string) =>
  withRawDatabase(databasePath, database => database.prepare(`
    SELECT status, expires_at, payload, commit_payload FROM accounting_plan_sessions WHERE plan_session_id = ?
  `).get(planSessionId));

const countMigrationRuns = (databasePath: string): number =>
  Number(withRawDatabase(databasePath, database => database.prepare(
    'SELECT COUNT(*) AS n FROM migration_runs',
  ).get())?.n ?? -1);

const scriptedSessionIdGenerator = (ids: readonly string[]): AccountingSessionIdGenerator => {
  let index = 0;
  return {
    generate: () => {
      const id = ids[index];
      if (id === undefined) throw new Error('The scripted session-id generator has no more ids.');
      index += 1;
      return id;
    },
  };
};

const errorCode = (body: unknown): unknown =>
  (body as { readonly error?: { readonly code?: unknown } }).error?.code;

interface StartedService {
  readonly service: AccountingSqliteHttpService;
  readonly port: number;
}

const startService = async (
  service: AccountingSqliteHttpService,
): Promise<StartedService> => {
  const result = await service.start();
  equal(result.status, 'started');
  if (result.status !== 'started') throw new Error('The test service did not start.');
  equal(result.host, '127.0.0.1');
  ok(result.port > 0);
  return { service, port: result.port };
};

const successData = <T>(body: unknown): T => {
  ok(body !== null && typeof body === 'object' && !Array.isArray(body));
  const envelope = body as {
    readonly ok?: unknown;
    readonly data?: unknown;
    readonly requestId?: unknown;
  };
  equal(envelope.ok, true);
  equal(envelope.requestId, sqliteHttpServiceVerifiedSession.requestId);
  return envelope.data as T;
};

describe('Accounting SQLite HTTP service composition', () => {
  test('exports one explicit, side-effect-free lifecycle composition', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const service = fixture.openService();

    equal(typeof createAccountingSqliteHttpService, 'function');
    equal(service.getState(), 'idle');

    const started = await startService(service);
    equal(service.getState(), 'listening');

    const ledger = await makeSqliteHttpServiceRequest(
      started.port,
      'read_ledger',
      {},
    );
    equal(ledger.statusCode, 200);
    deepStrictEqual(
      successData<{
        readonly transactions: readonly unknown[];
        readonly balances: readonly unknown[];
        readonly migrationRuns: readonly unknown[];
      }>(ledger.body),
      {
        transactions: [],
        balances: [],
        migrationRuns: [],
      },
    );

    deepStrictEqual(
      await service.stop(),
      { status: 'stopped', forcedSocketCount: 0 },
    );
    equal(service.getState(), 'stopped');
    deepStrictEqual(
      await service.stop(),
      { status: 'already_stopped', forcedSocketCount: 0 },
    );
    deepStrictEqual(await service.start(), { status: 'lifecycle_closed' });
  });

  test('persists commits and rollback audit across independent service restarts', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);

    const first = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(
      first.port,
      'start_preview',
      { backup: structuredClone(validAccountingBackupV2) },
    );
    equal(previewResponse.statusCode, 200);
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);

    const planResponse = await makeSqliteHttpServiceRequest(
      first.port,
      'prepare_plan',
      {
        previewSessionId: preview.previewSessionId,
        currencyByTransactionLegacyId: explicitTransactionCurrencies,
      },
    );
    equal(planResponse.statusCode, 200);
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);

    const commitResponse = await makeSqliteHttpServiceRequest(
      first.port,
      'commit_plan',
      { planSessionId: plan.planSessionId },
    );
    equal(commitResponse.statusCode, 200);
    const commit = successData<{
      readonly status: string;
      readonly migrationRunId: string;
      readonly committedTransactionCount: number;
      readonly committedBalanceCount: number;
    }>(commitResponse.body);
    equal(commit.status, 'committed');
    equal(commit.committedTransactionCount, 2);
    equal(commit.committedBalanceCount, 1);
    await first.service.stop();

    const second = await startService(fixture.openService());
    const persistedLedgerResponse = await makeSqliteHttpServiceRequest(
      second.port,
      'read_ledger',
      {},
    );
    equal(persistedLedgerResponse.statusCode, 200);
    const persistedLedger = successData<{
      readonly transactions: readonly unknown[];
      readonly balances: readonly unknown[];
      readonly migrationRuns: ReadonlyArray<{
        readonly migrationRunId: string;
        readonly status: string;
      }>;
    }>(persistedLedgerResponse.body);
    equal(persistedLedger.transactions.length, 2);
    equal(persistedLedger.balances.length, 1);
    equal(persistedLedger.migrationRuns.length, 1);
    equal(persistedLedger.migrationRuns[0]?.migrationRunId, commit.migrationRunId);
    equal(persistedLedger.migrationRuns[0]?.status, 'committed');

    const rollbackResponse = await makeSqliteHttpServiceRequest(
      second.port,
      'rollback_migration',
      { migrationRunId: commit.migrationRunId },
    );
    equal(rollbackResponse.statusCode, 200);
    deepStrictEqual(
      successData(rollbackResponse.body),
      {
        status: 'rolled_back',
        migrationRunId: commit.migrationRunId,
        removedTransactionCount: 2,
        removedBalanceCount: 1,
      },
    );
    await second.service.stop();

    const third = await startService(fixture.openService());
    const rolledBackLedgerResponse = await makeSqliteHttpServiceRequest(
      third.port,
      'read_ledger',
      {},
    );
    equal(rolledBackLedgerResponse.statusCode, 200);
    const rolledBackLedger = successData<{
      readonly transactions: readonly unknown[];
      readonly balances: readonly unknown[];
      readonly migrationRuns: ReadonlyArray<{
        readonly migrationRunId: string;
        readonly status: string;
      }>;
    }>(rolledBackLedgerResponse.body);
    equal(rolledBackLedger.transactions.length, 0);
    equal(rolledBackLedger.balances.length, 0);
    equal(rolledBackLedger.migrationRuns.length, 1);
    equal(rolledBackLedger.migrationRuns[0]?.migrationRunId, commit.migrationRunId);
    equal(rolledBackLedger.migrationRuns[0]?.status, 'rolled_back');
    await third.service.stop();
  });

  test('finishes active HTTP work before closing the owned SQLite repository', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    let releaseProvider: (() => void) | undefined;
    let providerStarted: (() => void) | undefined;
    const providerStartedPromise = new Promise<void>(resolve => {
      providerStarted = resolve;
    });
    const providerReleasePromise = new Promise<void>(resolve => {
      releaseProvider = resolve;
    });
    const service = fixture.openService({
      resolveVerifiedSession: async () => {
        providerStarted?.();
        await providerReleasePromise;
        return structuredClone(sqliteHttpServiceVerifiedSession);
      },
    });
    const started = await startService(service);

    const requestPromise = makeSqliteHttpServiceRequest(
      started.port,
      'read_ledger',
      {},
    );
    await providerStartedPromise;
    const stopPromise = service.stop();
    releaseProvider?.();

    const response = await requestPromise;
    equal(response.statusCode, 200);
    deepStrictEqual(
      successData<{
        readonly transactions: readonly unknown[];
        readonly balances: readonly unknown[];
        readonly migrationRuns: readonly unknown[];
      }>(response.body),
      {
        transactions: [],
        balances: [],
        migrationRuns: [],
      },
    );
    deepStrictEqual(
      await stopPromise,
      { status: 'stopped', forcedSocketCount: 0 },
    );
  });
});

describe('Accounting session persistence, epoch binding, and atomicity', () => {
  test('an unexpired preview and plan survive close/reopen without their original expiresAt changing', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const clock = createControllableClock();
    const sessionTtlMs = 60_000;

    const first = await startService(fixture.openService({ clock, sessionTtlMs }));
    const previewResponse = await makeSqliteHttpServiceRequest(first.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    equal(previewResponse.statusCode, 200);
    const preview = successData<{ readonly previewSessionId: string; readonly expiresAt: number }>(
      previewResponse.body,
    );
    equal(readPreviewRow(fixture.databasePath, preview.previewSessionId)?.expires_at, preview.expiresAt);
    await first.service.stop();

    clock.advanceBy(10_000);
    const second = await startService(fixture.openService({ clock, sessionTtlMs }));
    equal(
      readPreviewRow(fixture.databasePath, preview.previewSessionId)?.expires_at,
      preview.expiresAt,
      'restart must not extend the preview TTL',
    );

    const planResponse = await makeSqliteHttpServiceRequest(second.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    equal(planResponse.statusCode, 200);
    const plan = successData<{ readonly planSessionId: string; readonly expiresAt: number }>(planResponse.body);
    equal(readPlanRow(fixture.databasePath, plan.planSessionId)?.expires_at, plan.expiresAt);
    await second.service.stop();

    clock.advanceBy(20_000);
    const third = await startService(fixture.openService({ clock, sessionTtlMs }));
    equal(
      readPlanRow(fixture.databasePath, plan.planSessionId)?.expires_at,
      plan.expiresAt,
      'restart must not extend the plan TTL',
    );

    const commitResponse = await makeSqliteHttpServiceRequest(third.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(commitResponse.statusCode, 200);
    equal(successData<{ readonly status: string }>(commitResponse.body).status, 'committed');
    await third.service.stop();
  });

  test('expired preview, plan, and tombstone rows become unavailable and are purged on the next start', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const clock = createControllableClock();
    const sessionTtlMs = 1_000;

    const first = await startService(fixture.openService({ clock, sessionTtlMs }));
    const previewResponse = await makeSqliteHttpServiceRequest(first.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);

    const planResponse = await makeSqliteHttpServiceRequest(first.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);
    equal(readPreviewRow(fixture.databasePath, preview.previewSessionId)?.status, 'consumed');
    await first.service.stop();

    clock.advanceBy(sessionTtlMs + 1);
    const second = await startService(fixture.openService({ clock, sessionTtlMs }));

    equal(
      readPreviewRow(fixture.databasePath, preview.previewSessionId),
      undefined,
      'the expired consumed tombstone must be purged',
    );
    equal(readPlanRow(fixture.databasePath, plan.planSessionId), undefined, 'the expired plan must be purged');

    const commitResponse = await makeSqliteHttpServiceRequest(second.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(commitResponse.statusCode, 404);
    equal(errorCode(commitResponse.body), 'resource_unavailable');
    await second.service.stop();
  });

  test('a changed authorization epoch cannot resume a preview or plan, or replay a committed result', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);

    const first = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(first.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);
    const planResponse = await makeSqliteHttpServiceRequest(first.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);

    const committedPreviewResponse = await makeSqliteHttpServiceRequest(first.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const committedPreview = successData<{ readonly previewSessionId: string }>(committedPreviewResponse.body);
    const committedPlanResponse = await makeSqliteHttpServiceRequest(first.port, 'prepare_plan', {
      previewSessionId: committedPreview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const committedPlan = successData<{ readonly planSessionId: string }>(committedPlanResponse.body);
    const firstCommit = await makeSqliteHttpServiceRequest(first.port, 'commit_plan', {
      planSessionId: committedPlan.planSessionId,
    });
    equal(firstCommit.statusCode, 200);
    await first.service.stop();

    const otherEpochSession: AccountingVerifiedSession = {
      ...structuredClone(sqliteHttpServiceVerifiedSession),
      authorizationEpoch: 'a-different-authorization-epoch',
    };
    const second = await startService(fixture.openService({
      resolveVerifiedSession: () => structuredClone(otherEpochSession),
    }));

    const resumeResponse = await makeSqliteHttpServiceRequest(second.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(resumeResponse.statusCode, 404);
    equal(errorCode(resumeResponse.body), 'resource_unavailable');

    const replayResponse = await makeSqliteHttpServiceRequest(second.port, 'commit_plan', {
      planSessionId: committedPlan.planSessionId,
    });
    equal(replayResponse.statusCode, 404);
    equal(errorCode(replayResponse.body), 'resource_unavailable');
    await second.service.stop();
  });

  test('denied or unavailable authorization blocks a cached committed replay without leaking the sanitized result', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);

    const first = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(first.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);
    const planResponse = await makeSqliteHttpServiceRequest(first.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);
    const commitResponse = await makeSqliteHttpServiceRequest(first.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(commitResponse.statusCode, 200);
    const originalMigrationRunId = successData<{ readonly migrationRunId: string }>(
      commitResponse.body,
    ).migrationRunId;
    await first.service.stop();

    const denyingAuthorization: AccountingAuthorizationPort = { authorize: () => 'deny' };
    const second = await startService(fixture.openService({ authorization: denyingAuthorization }));
    const deniedReplay = await makeSqliteHttpServiceRequest(second.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(deniedReplay.statusCode, 403);
    equal(errorCode(deniedReplay.body), 'access_denied');
    await second.service.stop();

    const unavailableAuthorization: AccountingAuthorizationPort = {
      authorize: () => {
        throw new Error('synthetic-authorization-outage');
      },
    };
    const third = await startService(fixture.openService({ authorization: unavailableAuthorization }));
    const unavailableReplay = await makeSqliteHttpServiceRequest(third.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(unavailableReplay.statusCode, 503);
    equal(errorCode(unavailableReplay.body), 'service_unavailable');
    await third.service.stop();

    const fourth = await startService(fixture.openService());
    const okReplay = await makeSqliteHttpServiceRequest(fourth.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(okReplay.statusCode, 200);
    equal(
      successData<{ readonly migrationRunId: string }>(okReplay.body).migrationRunId,
      originalMigrationRunId,
    );
    await fourth.service.stop();
  });

  test('two concurrent claims on one preview session yield exactly one successful plan', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const started = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(started.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);

    const [first, second] = await Promise.all([
      makeSqliteHttpServiceRequest(started.port, 'prepare_plan', {
        previewSessionId: preview.previewSessionId,
        currencyByTransactionLegacyId: explicitTransactionCurrencies,
      }),
      makeSqliteHttpServiceRequest(started.port, 'prepare_plan', {
        previewSessionId: preview.previewSessionId,
        currencyByTransactionLegacyId: explicitTransactionCurrencies,
      }),
    ]);

    deepStrictEqual([first.statusCode, second.statusCode].sort(), [200, 404]);
    equal([first, second].filter(response => response.statusCode === 200).length, 1);
    await started.service.stop();
  });

  test('an injected failure between plan insertion and preview consumption leaves no partial transition', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const collidingPlanSessionId = 'colliding-plan-session-id';

    const started = await startService(fixture.openService({
      sessionIdGenerator: scriptedSessionIdGenerator(['preview-1', collidingPlanSessionId]),
    }));

    const previewResponse = await makeSqliteHttpServiceRequest(started.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    equal(previewResponse.statusCode, 200);
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);
    equal(preview.previewSessionId, 'preview-1');

    withRawDatabase(fixture.databasePath, database => {
      database.prepare(`
        INSERT INTO accounting_plan_sessions (
          plan_session_id, preview_session_id, subject_id, household_id, authorization_epoch,
          status, created_at, expires_at, payload, commit_payload
        ) VALUES (?, ?, ?, ?, ?, 'active', ?, ?, NULL, NULL)
      `).run(
        collidingPlanSessionId,
        'unrelated-preview',
        sqliteHttpServiceVerifiedSession.subjectId,
        sqliteHttpServiceHouseholdId,
        sqliteHttpServiceAuthorizationEpoch,
        0,
        999_999_999_999,
      );
    });

    const planResponse = await makeSqliteHttpServiceRequest(started.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    equal(planResponse.statusCode, 500);
    equal(errorCode(planResponse.body), 'internal_error');

    const previewRow = readPreviewRow(fixture.databasePath, preview.previewSessionId);
    equal(previewRow?.status, 'active', 'the preview must not be left consumed by a rolled-back claim');
    notEqual(previewRow?.payload, null, 'the preview payload must not be minimized by a rolled-back claim');
    await started.service.stop();
  });

  test('an injected migration-write failure rolls back both the migration write and the plan-session transition', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const started = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(started.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);
    const planResponse = await makeSqliteHttpServiceRequest(started.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);

    withRawDatabase(fixture.databasePath, database => {
      database.exec(`
        CREATE TRIGGER reject_migration_insert
        BEFORE INSERT ON migration_runs
        BEGIN
          SELECT RAISE(ABORT, 'synthetic migration-insert trigger');
        END;
      `);
    });

    const commitResponse = await makeSqliteHttpServiceRequest(started.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(commitResponse.statusCode, 500);
    equal(errorCode(commitResponse.body), 'internal_error');

    equal(countMigrationRuns(fixture.databasePath), 0, 'the migration write must not persist');
    const planRow = readPlanRow(fixture.databasePath, plan.planSessionId);
    equal(planRow?.status, 'active', 'the plan must not be left committed by a rolled-back transaction');
    notEqual(planRow?.payload, null, 'the plan payload must not be minimized by a rolled-back transaction');
    await started.service.stop();
  });

  test('a consumed preview and committed plan retain no raw payload, and replay performs zero additional migration writes', async t => {
    const fixture = await createAccountingSqliteHttpServiceFixture(t);
    const started = await startService(fixture.openService());
    const previewResponse = await makeSqliteHttpServiceRequest(started.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    const preview = successData<{ readonly previewSessionId: string }>(previewResponse.body);

    const planResponse = await makeSqliteHttpServiceRequest(started.port, 'prepare_plan', {
      previewSessionId: preview.previewSessionId,
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    const plan = successData<{ readonly planSessionId: string }>(planResponse.body);
    equal(readPreviewRow(fixture.databasePath, preview.previewSessionId)?.payload, null);

    const firstCommit = await makeSqliteHttpServiceRequest(started.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(firstCommit.statusCode, 200);
    const firstCommitData = successData<{
      readonly migrationRunId: string;
      readonly committedTransactionCount: number;
      readonly committedBalanceCount: number;
    }>(firstCommit.body);

    const planRow = readPlanRow(fixture.databasePath, plan.planSessionId);
    equal(planRow?.payload, null, 'the committed plan must retain no plan payload');
    notEqual(planRow?.commit_payload, null, 'the committed plan must retain a sanitized commit result for replay');

    const runsAfterFirstCommit = countMigrationRuns(fixture.databasePath);
    equal(runsAfterFirstCommit, 1);

    const secondCommit = await makeSqliteHttpServiceRequest(started.port, 'commit_plan', {
      planSessionId: plan.planSessionId,
    });
    equal(secondCommit.statusCode, 200);
    deepStrictEqual(successData(secondCommit.body), firstCommitData);
    equal(
      countMigrationRuns(fixture.databasePath),
      runsAfterFirstCommit,
      'a sanitized replay must not write additional migration rows',
    );
    await started.service.stop();
  });

  test('separately configured database files keep preview and plan sessions completely isolated', async t => {
    const fixtureA = await createAccountingSqliteHttpServiceFixture(t);
    const fixtureB = await createAccountingSqliteHttpServiceFixture(t);
    notEqual(fixtureA.databasePath, fixtureB.databasePath);

    const serviceA = await startService(fixtureA.openService({
      sessionIdGenerator: scriptedSessionIdGenerator(['shared-preview-id', 'shared-plan-id']),
    }));
    const serviceB = await startService(fixtureB.openService({
      sessionIdGenerator: scriptedSessionIdGenerator(['shared-preview-id', 'shared-plan-id']),
    }));

    const previewA = await makeSqliteHttpServiceRequest(serviceA.port, 'start_preview', {
      backup: structuredClone(validAccountingBackupV2),
    });
    equal(previewA.statusCode, 200);

    const crossFilePlan = await makeSqliteHttpServiceRequest(serviceB.port, 'prepare_plan', {
      previewSessionId: 'shared-preview-id',
      currencyByTransactionLegacyId: explicitTransactionCurrencies,
    });
    equal(crossFilePlan.statusCode, 404);
    equal(errorCode(crossFilePlan.body), 'resource_unavailable');

    await serviceA.service.stop();
    await serviceB.service.stop();
  });
});
