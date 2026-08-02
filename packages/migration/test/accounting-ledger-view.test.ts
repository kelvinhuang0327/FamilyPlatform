import {
  deepStrictEqual,
  equal,
  notStrictEqual,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccountingActorContext } from '@family-platform/domain';
import {
  createAccountingMigrationService,
  createAccountingMigrationSessionWorkflow,
  InMemoryAccountingMigrationRepository,
  InMemoryAccountingSessionRepository,
  projectAccountingLedgerView,
} from '../src/index.js';
import { explicitTransactionCurrencies, fixedClock } from './fixtures/accounting-application-core.js';
import {
  recordAuthorization,
  syntheticActor,
  syntheticBackup,
} from './fixtures/accounting-authorization-service.js';
import {
  createSequentialSessionIdGenerator,
  createSessionWorkflowContext,
  SESSION_TTL_MS,
} from './fixtures/accounting-session-workflow.js';
import {
  createRawAccountingLedger,
  expectedAccountingLedgerView,
  rawLedgerForbiddenKeys,
} from './fixtures/accounting-ledger-view.js';

const keys = (value: object): string[] => Object.keys(value).sort();

const recursivelyContainsKey = (value: unknown, forbiddenKey: string): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(value, forbiddenKey)) return true;
  return Object.values(value).some(child => recursivelyContainsKey(child, forbiddenKey));
};

const prepareCommittedLedger = async (
  actor: AccountingActorContext = syntheticActor(),
) => {
  const context = createSessionWorkflowContext();
  const preview = await context.workflow.startPreview(actor, syntheticBackup());
  if (preview.status !== 'success') throw new Error('fixture preview failed');
  const plan = await context.workflow.preparePlan(
    actor,
    preview.value.previewSessionId,
    explicitTransactionCurrencies,
  );
  if (plan.status !== 'success') throw new Error('fixture plan failed');
  const commit = await context.workflow.commitPlan(actor, plan.value.planSessionId);
  if (commit.status !== 'success') throw new Error('fixture commit failed');
  return { context, actor, migrationRunId: commit.value.migrationRunId };
};

describe('accounting ledger view projection', () => {
  test('successful raw ledger projects to the approved top-level keys only', () => {
    deepStrictEqual(keys(projectAccountingLedgerView(createRawAccountingLedger())), [
      'balances',
      'migrationRuns',
      'transactions',
    ]);
  });

  test('transaction rows contain exactly six approved keys', () => {
    const row = projectAccountingLedgerView(createRawAccountingLedger()).transactions[0]!;
    deepStrictEqual(keys(row), [
      'amount',
      'currency',
      'direction',
      'migrationRunId',
      'occurredOn',
      'transactionId',
    ]);
  });

  test('balance rows contain exactly five approved keys', () => {
    const row = projectAccountingLedgerView(createRawAccountingLedger()).balances[0]!;
    deepStrictEqual(keys(row), [
      'balance',
      'balanceId',
      'currency',
      'migrationRunId',
      'snapshotDate',
    ]);
  });

  test('migration-run rows contain exactly five approved keys', () => {
    const row = projectAccountingLedgerView(createRawAccountingLedger()).migrationRuns[0]!;
    deepStrictEqual(keys(row), [
      'committedBalanceCount',
      'committedTransactionCount',
      'createdAt',
      'migrationRunId',
      'status',
    ]);
  });

  test('approved transaction scalar values are preserved exactly', () => {
    deepStrictEqual(
      projectAccountingLedgerView(createRawAccountingLedger()).transactions,
      expectedAccountingLedgerView().transactions,
    );
  });

  test('approved balance scalar values are preserved exactly without sign or unit changes', () => {
    deepStrictEqual(
      projectAccountingLedgerView(createRawAccountingLedger()).balances,
      expectedAccountingLedgerView().balances,
    );
  });

  test('approved migration-run scalar values are preserved exactly', () => {
    deepStrictEqual(
      projectAccountingLedgerView(createRawAccountingLedger()).migrationRuns,
      expectedAccountingLedgerView().migrationRuns,
    );
  });

  test('source array order is preserved', () => {
    const result = projectAccountingLedgerView(createRawAccountingLedger());
    deepStrictEqual(result.transactions.map(row => row.transactionId), [
      'transaction-first',
      'transaction-second',
    ]);
    deepStrictEqual(result.balances.map(row => row.balanceId), ['balance-first', 'balance-second']);
    deepStrictEqual(result.migrationRuns.map(row => row.migrationRunId), [
      'run-committed',
      'run-rolled-back',
    ]);
  });

  test('empty ledger projects to three empty arrays', () => {
    deepStrictEqual(projectAccountingLedgerView({
      householdId: 'household-empty',
      transactions: [],
      balances: [],
      migrationRuns: [],
    }), {
      transactions: [],
      balances: [],
      migrationRuns: [],
    });
  });

  for (const forbiddenKey of rawLedgerForbiddenKeys) {
    test(`${forbiddenKey} is absent at every depth`, () => {
      equal(
        recursivelyContainsKey(projectAccountingLedgerView(createRawAccountingLedger()), forbiddenKey),
        false,
      );
    });
  }

  test('raw input is not mutated', () => {
    const raw = createRawAccountingLedger();
    const before = structuredClone(raw);
    projectAccountingLedgerView(raw);
    deepStrictEqual(raw, before);
  });

  test('output arrays and row objects do not share identity with raw input', () => {
    const raw = createRawAccountingLedger();
    const result = projectAccountingLedgerView(raw);
    notStrictEqual(result.transactions, raw.transactions);
    notStrictEqual(result.balances, raw.balances);
    notStrictEqual(result.migrationRuns, raw.migrationRuns);
    notStrictEqual(result.transactions[0], raw.transactions[0]);
    notStrictEqual(result.balances[0], raw.balances[0]);
    notStrictEqual(result.migrationRuns[0], raw.migrationRuns[0]);
  });

  test('repeated projection is deterministic', () => {
    const raw = createRawAccountingLedger();
    equal(
      JSON.stringify(projectAccountingLedgerView(raw)),
      JSON.stringify(projectAccountingLedgerView(structuredClone(raw))),
    );
  });
});

describe('authorized readLedgerView workflow', () => {
  test('readLedgerView invokes the existing readLedger operation', async () => {
    const context = createSessionWorkflowContext();
    const originalReadLedger = context.workflow.readLedger.bind(context.workflow);
    let calls = 0;
    context.workflow.readLedger = actor => {
      calls += 1;
      return originalReadLedger(actor);
    };
    await context.workflow.readLedgerView(syntheticActor());
    equal(calls, 1);
  });

  test('authorization denial is preserved unchanged', async () => {
    const context = createSessionWorkflowContext({ decide: () => 'deny' });
    deepStrictEqual(await context.workflow.readLedgerView(syntheticActor()), {
      status: 'error',
      error: {
        code: 'not_authorized',
        message: 'The Accounting operation is not authorized.',
      },
    });
  });

  test('authorization unavailable is preserved unchanged', async () => {
    const context = createSessionWorkflowContext({
      decide: () => {
        throw new Error('synthetic-private-authorization-detail');
      },
    });
    deepStrictEqual(await context.workflow.readLedgerView(syntheticActor()), {
      status: 'error',
      error: {
        code: 'authorization_unavailable',
        message: 'Authorization is unavailable.',
      },
    });
  });

  test('household isolation is preserved', async () => {
    const { context } = await prepareCommittedLedger();
    const otherHousehold = await context.workflow.readLedgerView(
      syntheticActor('household-beta', 'subject-beta'),
    );
    equal(otherHousehold.status, 'success');
    if (otherHousehold.status !== 'success') return;
    deepStrictEqual(otherHousehold.value, {
      transactions: [],
      balances: [],
      migrationRuns: [],
    });
  });

  test('existing accounting operation failures are preserved and sanitized', async () => {
    class FailingReadRepository extends InMemoryAccountingMigrationRepository {
      override listActiveTransactions(): never {
        throw new Error('synthetic-private-ledger-detail');
      }
    }
    const authorization = recordAuthorization();
    const service = createAccountingMigrationService({
      authorization: authorization.port,
      repository: new FailingReadRepository(),
      clock: fixedClock,
    });
    const workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: new InMemoryAccountingSessionRepository(),
      authorization: authorization.port,
      clock: fixedClock,
      sessionIdGenerator: createSequentialSessionIdGenerator('failure'),
      sessionTtlMs: SESSION_TTL_MS,
    });
    deepStrictEqual(await workflow.readLedgerView(syntheticActor()), {
      status: 'error',
      error: {
        code: 'accounting_operation_failed',
        message: 'The Accounting operation failed.',
      },
    });
  });

  test('rolled-back records remain absent from the active public ledger', async () => {
    const { context, actor, migrationRunId } = await prepareCommittedLedger();
    await context.workflow.rollbackMigration(actor, migrationRunId);
    const result = await context.workflow.readLedgerView(actor);
    equal(result.status, 'success');
    if (result.status !== 'success') return;
    deepStrictEqual(result.value.transactions, []);
    deepStrictEqual(result.value.balances, []);
  });

  test('rolled-back migration status remains visible in public audit rows', async () => {
    const { context, actor, migrationRunId } = await prepareCommittedLedger();
    await context.workflow.rollbackMigration(actor, migrationRunId);
    const result = await context.workflow.readLedgerView(actor);
    equal(result.status, 'success');
    if (result.status !== 'success') return;
    equal(result.value.migrationRuns[0]?.migrationRunId, migrationRunId);
    equal(result.value.migrationRuns[0]?.status, 'rolled_back');
  });

  test('public errors contain neither a raw ledger nor sensitive source values', async () => {
    const context = createSessionWorkflowContext({ decide: () => 'deny' });
    const serialized = JSON.stringify(await context.workflow.readLedgerView(syntheticActor()));
    equal(serialized.includes('householdId'), false);
    equal(serialized.includes('sourceDescription'), false);
    equal(serialized.includes('Synthetic Private'), false);
  });
});
