import {
  deepStrictEqual,
  equal,
  notStrictEqual,
  ok,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  AccountingActorContext,
  AccountingRollbackResult,
} from '@family-platform/domain';
import {
  projectAccountingRollbackView,
} from '../src/index.js';
import { explicitTransactionCurrencies } from './fixtures/accounting-application-core.js';
import {
  syntheticActor,
  syntheticBackup,
} from './fixtures/accounting-authorization-service.js';
import {
  createSessionWorkflowContext,
  type SessionWorkflowContext,
} from './fixtures/accounting-session-workflow.js';
import {
  createRawRollbackSuccess,
  rawRollbackForbiddenKeys,
} from './fixtures/accounting-rollback-view.js';

const keys = (value: object): string[] => Object.keys(value).sort();

const recursivelyContainsKey = (value: unknown, forbiddenKey: string): boolean => {
  if (value === null || typeof value !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(value, forbiddenKey)) return true;
  return Object.values(value).some(child => recursivelyContainsKey(child, forbiddenKey));
};

const prepareCommittedMigration = async (
  context: SessionWorkflowContext,
  actor: AccountingActorContext = syntheticActor(),
): Promise<{
  readonly migrationRunId: string;
  readonly committedTransactionCount: number;
  readonly committedBalanceCount: number;
}> => {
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
  return commit.value;
};

describe('accounting rollback view projection', () => {
  for (const status of ['rolled_back', 'existing'] as const) {
    test(`${status} projects to exactly four approved keys`, () => {
      deepStrictEqual(keys(projectAccountingRollbackView(createRawRollbackSuccess(status))), [
        'migrationRunId',
        'removedBalanceCount',
        'removedTransactionCount',
        'status',
      ]);
    });

    test(`${status} preserves the exact status, run ID, and removed counts`, () => {
      const raw = createRawRollbackSuccess(status);
      deepStrictEqual(projectAccountingRollbackView(raw), {
        status,
        migrationRunId: raw.run.migrationRunId,
        removedTransactionCount: raw.removedTransactionCount,
        removedBalanceCount: raw.removedBalanceCount,
      });
    });
  }

  for (const forbiddenKey of rawRollbackForbiddenKeys) {
    test(`${forbiddenKey} is absent at every depth`, () => {
      equal(
        recursivelyContainsKey(
          projectAccountingRollbackView(createRawRollbackSuccess()),
          forbiddenKey,
        ),
        false,
      );
    });
  }

  test('raw result and nested run are not mutated', () => {
    const raw = createRawRollbackSuccess();
    const before = structuredClone(raw);
    projectAccountingRollbackView(raw);
    deepStrictEqual(raw, before);
    deepStrictEqual(raw.run, before.run);
  });

  test('output shares identity with neither the raw result nor its run', () => {
    const raw = createRawRollbackSuccess();
    const projected = projectAccountingRollbackView(raw);
    notStrictEqual(projected, raw);
    notStrictEqual(projected, raw.run);
  });

  test('repeated projection is deterministic', () => {
    const raw = createRawRollbackSuccess();
    deepStrictEqual(
      projectAccountingRollbackView(raw),
      projectAccountingRollbackView(structuredClone(raw)),
    );
  });
});

describe('authorized rollbackMigrationView workflow', () => {
  test('invokes the existing authorized rollbackMigration operation exactly once', async () => {
    const context = createSessionWorkflowContext();
    const raw = createRawRollbackSuccess();
    let calls = 0;
    context.workflow.rollbackMigration = async () => {
      calls += 1;
      return { status: 'success', value: raw };
    };

    const result = await context.workflow.rollbackMigrationView(
      syntheticActor(),
      raw.run.migrationRunId,
    );

    equal(calls, 1);
    deepStrictEqual(result, {
      status: 'success',
      value: projectAccountingRollbackView(raw),
    });
  });

  test('new rollback and exact retry preserve rolled_back and existing semantics', async () => {
    const context = createSessionWorkflowContext();
    const actor = syntheticActor();
    const committed = await prepareCommittedMigration(context, actor);

    const first = await context.workflow.rollbackMigrationView(
      actor,
      committed.migrationRunId,
    );
    const second = await context.workflow.rollbackMigrationView(
      actor,
      committed.migrationRunId,
    );

    equal(first.status, 'success');
    equal(second.status, 'success');
    if (first.status !== 'success' || second.status !== 'success') return;
    if (first.value.status === 'not_found' || second.value.status === 'not_found') {
      throw new Error('fixture rollback unexpectedly returned not_found');
    }
    equal(first.value.status, 'rolled_back');
    equal(second.value.status, 'existing');
    equal(first.value.migrationRunId, committed.migrationRunId);
    equal(first.value.removedTransactionCount, committed.committedTransactionCount);
    equal(first.value.removedBalanceCount, committed.committedBalanceCount);
    equal(second.value.migrationRunId, committed.migrationRunId);
    equal(second.value.removedTransactionCount, 0);
    equal(second.value.removedBalanceCount, 0);
  });

  test('authorization denial is preserved unchanged', async () => {
    const context = createSessionWorkflowContext({ decide: () => 'deny' });
    deepStrictEqual(
      await context.workflow.rollbackMigrationView(syntheticActor(), 'run-private'),
      {
        status: 'error',
        error: {
          code: 'not_authorized',
          message: 'The Accounting operation is not authorized.',
        },
      },
    );
  });

  test('authorization unavailable is preserved unchanged', async () => {
    const context = createSessionWorkflowContext({
      decide: () => {
        throw new Error('synthetic-private-authorization-detail');
      },
    });
    deepStrictEqual(
      await context.workflow.rollbackMigrationView(syntheticActor(), 'run-private'),
      {
        status: 'error',
        error: {
          code: 'authorization_unavailable',
          message: 'Authorization is unavailable.',
        },
      },
    );
  });

  test('invalid actor context is preserved unchanged', async () => {
    const context = createSessionWorkflowContext();
    deepStrictEqual(
      await context.workflow.rollbackMigrationView(
        { subjectId: '', householdId: 'household-alpha' },
        'run-private',
      ),
      {
        status: 'error',
        error: {
          code: 'invalid_actor_context',
          message: 'A valid actor context is required.',
        },
      },
    );
  });

  test('cross-household lookup is indistinguishable from an unknown run', async () => {
    const context = createSessionWorkflowContext();
    const owner = syntheticActor('household-alpha', 'subject-alpha');
    const committed = await prepareCommittedMigration(context, owner);
    const crossHousehold = await context.workflow.rollbackMigrationView(
      syntheticActor('household-beta', 'subject-beta'),
      committed.migrationRunId,
    );
    const unknown = await context.workflow.rollbackMigrationView(
      owner,
      'unknown-run',
    );
    deepStrictEqual(crossHousehold, unknown);
    deepStrictEqual(crossHousehold, {
      status: 'success',
      value: { status: 'not_found' },
    });
  });

  test('not_found omits requested and household identifiers', async () => {
    const context = createSessionWorkflowContext();
    const result = await context.workflow.rollbackMigrationView(
      syntheticActor(),
      'synthetic-private-requested-run',
    );
    const serialized = JSON.stringify(result);
    equal(serialized.includes('synthetic-private-requested-run'), false);
    equal(serialized.includes('household-alpha'), false);
    deepStrictEqual(result, {
      status: 'success',
      value: { status: 'not_found' },
    });
  });

  test('defensive raw failure becomes the existing sanitized operation error', async () => {
    const context = createSessionWorkflowContext();
    context.workflow.rollbackMigration = async () => ({
      status: 'success',
      value: {
        status: 'failed',
        code: 'ATOMIC_ROLLBACK_FAILED',
        message: 'synthetic-private-repository-detail',
      },
    });
    deepStrictEqual(
      await context.workflow.rollbackMigrationView(syntheticActor(), 'run-private'),
      {
        status: 'error',
        error: {
          code: 'accounting_operation_failed',
          message: 'The Accounting operation failed.',
        },
      },
    );
  });

  test('public failures contain no raw run, stack, or private failure detail', async () => {
    const context = createSessionWorkflowContext();
    const rawFailure: AccountingRollbackResult = {
      status: 'failed',
      code: 'ATOMIC_ROLLBACK_FAILED',
      message: 'synthetic-private-repository-detail',
    };
    context.workflow.rollbackMigration = async () => ({
      status: 'success',
      value: rawFailure,
    });
    const serialized = JSON.stringify(
      await context.workflow.rollbackMigrationView(syntheticActor(), 'run-private'),
    );
    equal(serialized.includes('run'), false);
    equal(serialized.includes('stack'), false);
    equal(serialized.includes('synthetic-private-repository-detail'), false);
  });

  test('successful public results expose no raw migration metadata', async () => {
    const context = createSessionWorkflowContext();
    const raw = createRawRollbackSuccess();
    context.workflow.rollbackMigration = async () => ({
      status: 'success',
      value: raw,
    });
    const result = await context.workflow.rollbackMigrationView(
      syntheticActor(),
      raw.run.migrationRunId,
    );
    equal(result.status, 'success');
    if (result.status !== 'success' || result.value.status === 'not_found') return;
    deepStrictEqual(keys(result.value), [
      'migrationRunId',
      'removedBalanceCount',
      'removedTransactionCount',
      'status',
    ]);
    for (const forbiddenKey of rawRollbackForbiddenKeys) {
      equal(recursivelyContainsKey(result, forbiddenKey), false);
    }
    ok(result.value.migrationRunId.length > 0);
  });
});
