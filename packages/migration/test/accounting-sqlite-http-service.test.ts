import {
  deepStrictEqual,
  equal,
  ok,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  createAccountingSqliteHttpService,
  type AccountingSqliteHttpService,
} from '../src/index.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import {
  createAccountingSqliteHttpServiceFixture,
  makeSqliteHttpServiceRequest,
  sqliteHttpServiceVerifiedSession,
} from './fixtures/accounting-sqlite-http-service.js';
import { validAccountingBackupV2 } from './fixtures/valid-accounting-backup-v2.js';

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
