import {
  deepStrictEqual,
  equal,
  ok,
  strictEqual,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type {
  AccountingRequestContext,
} from '@family-platform/domain';
import type {
  AccountingSessionWorkflowErrorCode,
} from '../src/index.js';
import {
  handleAccountingRequest,
} from '../src/index.js';
import {
  commitSummary,
  createAccountingRequestFixture,
  ledgerView,
  planSummary,
  previewSummary,
  requestActor,
  requestAuthorizationEpoch,
  requestContext,
  rollbackView,
} from './fixtures/accounting-request-adapter.js';

const validRequests = [
  {
    operation: 'start_preview',
    request: { operation: 'start_preview', payload: { backup: { version: 2 } } },
    expected: previewSummary,
  },
  {
    operation: 'prepare_plan',
    request: {
      operation: 'prepare_plan',
      payload: {
        previewSessionId: 'preview-session-1',
        currencyByTransactionLegacyId: { 'legacy-1': 'TWD' },
      },
    },
    expected: planSummary,
  },
  {
    operation: 'commit_plan',
    request: { operation: 'commit_plan', payload: { planSessionId: 'plan-session-1' } },
    expected: commitSummary,
  },
  {
    operation: 'read_ledger',
    request: { operation: 'read_ledger', payload: {} },
    expected: ledgerView,
  },
  {
    operation: 'rollback_migration',
    request: {
      operation: 'rollback_migration',
      payload: { migrationRunId: 'migration-run-1' },
    },
    expected: rollbackView(),
  },
] as const;

describe('exact Accounting request routing', () => {
  for (const entry of validRequests) {
    test(`accepts and routes ${entry.operation}`, async () => {
      const fixture = createAccountingRequestFixture();
      const result = await handleAccountingRequest(
        fixture.workflow,
        requestContext(),
        entry.request,
      );
      deepStrictEqual(result, { ok: true, data: entry.expected });
      equal(fixture.calls.length, 1);
      equal(fixture.calls[0]?.operation, entry.operation);
      strictEqual(fixture.calls[0]?.actor, requestActor);
    });
  }

  test('the injected facade exposes exactly the five approved workflow calls', () => {
    const keys = Object.keys(createAccountingRequestFixture().workflow).sort();
    deepStrictEqual(keys, [
      'commitPlan',
      'preparePlan',
      'readLedgerView',
      'rollbackMigrationView',
      'startPreview',
    ]);
    equal(keys.includes('readLedger'), false);
    equal(keys.includes('rollbackMigration'), false);
    equal(keys.some(key => /repository/i.test(key)), false);
  });

  test('an empty currency map is syntactically accepted and delegated', async () => {
    const fixture = createAccountingRequestFixture();
    const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'prepare_plan',
      payload: {
        previewSessionId: 'preview-session-1',
        currencyByTransactionLegacyId: {},
      },
    });
    equal(result.ok, true);
    equal(fixture.calls.length, 1);
  });
});

describe('trusted context separation', () => {
  test('passes the trusted actor object without deriving it from payload', async () => {
    const fixture = createAccountingRequestFixture();
    await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'start_preview',
      payload: { backup: { subjectId: 'spoofed-inside-backup' } },
    });
    strictEqual(fixture.calls[0]?.actor, requestActor);
  });

  for (const forbiddenKey of ['actor', 'subjectId', 'householdId', 'requestId'] as const) {
    test(`rejects payload ${forbiddenKey} before any workflow call`, async () => {
      const fixture = createAccountingRequestFixture();
      const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
        operation: 'read_ledger',
        payload: { [forbiddenKey]: 'spoofed' },
      });
      deepStrictEqual(result, { ok: false, error: { code: 'invalid_request' } });
      equal(fixture.calls.length, 0);
    });
  }

  test('echoes a valid trusted request ID on success', async () => {
    const fixture = createAccountingRequestFixture();
    deepStrictEqual(
      await handleAccountingRequest(fixture.workflow, requestContext('request-123'), {
        operation: 'read_ledger',
        payload: {},
      }),
      { ok: true, data: ledgerView, requestId: 'request-123' },
    );
  });

  test('echoes a valid trusted request ID on request failure', async () => {
    const fixture = createAccountingRequestFixture();
    deepStrictEqual(
      await handleAccountingRequest(fixture.workflow, requestContext('request-123'), null),
      { ok: false, error: { code: 'invalid_request' }, requestId: 'request-123' },
    );
  });

  for (const requestId of ['', '   ']) {
    test(`rejects empty trusted request ID ${JSON.stringify(requestId)}`, async () => {
      const fixture = createAccountingRequestFixture();
      const context = { actor: requestActor, authorizationEpoch: requestAuthorizationEpoch, requestId };
      deepStrictEqual(
        await handleAccountingRequest(fixture.workflow, context, {
          operation: 'read_ledger',
          payload: {},
        }),
        { ok: false, error: { code: 'invalid_request' } },
      );
      equal(fixture.calls.length, 0);
    });
  }

  test('rejects an invalid trusted actor before any workflow call', async () => {
    const fixture = createAccountingRequestFixture();
    const context = {
      actor: { subjectId: '', householdId: 'household-request' },
    } as AccountingRequestContext;
    deepStrictEqual(
      await handleAccountingRequest(fixture.workflow, context, {
        operation: 'read_ledger',
        payload: {},
      }),
      { ok: false, error: { code: 'invalid_request' } },
    );
    equal(fixture.calls.length, 0);
  });
});

class RequestClass {
  operation = 'read_ledger';
  payload = {};
}

class PayloadClass {}

const invalidEnvelopes: ReadonlyArray<readonly [string, unknown]> = [
  ['null request', null],
  ['array request', []],
  ['class-instance request', new RequestClass()],
  ['function request', () => undefined],
  ['unsupported operation', { operation: 'delete_ledger', payload: {} }],
  ['unknown envelope key', { operation: 'read_ledger', payload: {}, extra: true }],
  ['missing operation', { payload: {} }],
  ['missing payload', { operation: 'read_ledger' }],
];

describe('strict envelope validation', () => {
  for (const [name, request] of invalidEnvelopes) {
    test(`rejects ${name} with zero workflow calls`, async () => {
      const fixture = createAccountingRequestFixture();
      deepStrictEqual(
        await handleAccountingRequest(fixture.workflow, requestContext(), request),
        { ok: false, error: { code: 'invalid_request' } },
      );
      equal(fixture.calls.length, 0);
    });
  }

  test('rejects a symbol envelope key', async () => {
    const fixture = createAccountingRequestFixture();
    const request = {
      operation: 'read_ledger',
      payload: {},
      [Symbol('private')]: true,
    };
    equal((await handleAccountingRequest(fixture.workflow, requestContext(), request)).ok, false);
    equal(fixture.calls.length, 0);
  });
});

const invalidPayloads: ReadonlyArray<readonly [string, unknown]> = [
  ['null payload', { operation: 'read_ledger', payload: null }],
  ['array payload', { operation: 'read_ledger', payload: [] }],
  ['class-instance payload', { operation: 'read_ledger', payload: new PayloadClass() }],
  ['unknown start key', {
    operation: 'start_preview',
    payload: { backup: {}, actor: requestActor },
  }],
  ['missing backup', { operation: 'start_preview', payload: {} }],
  ['empty preview-session ID', {
    operation: 'prepare_plan',
    payload: { previewSessionId: '', currencyByTransactionLegacyId: {} },
  }],
  ['whitespace preview-session ID', {
    operation: 'prepare_plan',
    payload: { previewSessionId: '  ', currencyByTransactionLegacyId: {} },
  }],
  ['array currency mapping', {
    operation: 'prepare_plan',
    payload: { previewSessionId: 'preview-1', currencyByTransactionLegacyId: [] },
  }],
  ['empty currency mapping key', {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: 'preview-1',
      currencyByTransactionLegacyId: { '': 'TWD' },
    },
  }],
  ['empty currency mapping value', {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: 'preview-1',
      currencyByTransactionLegacyId: { transaction: '' },
    },
  }],
  ['whitespace currency mapping value', {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: 'preview-1',
      currencyByTransactionLegacyId: { transaction: '  ' },
    },
  }],
  ['non-string currency', {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: 'preview-1',
      currencyByTransactionLegacyId: { transaction: 123 },
    },
  }],
  ['unknown prepare key', {
    operation: 'prepare_plan',
    payload: {
      previewSessionId: 'preview-1',
      currencyByTransactionLegacyId: {},
      requestId: 'spoofed',
    },
  }],
  ['empty plan-session ID', {
    operation: 'commit_plan',
    payload: { planSessionId: '' },
  }],
  ['whitespace plan-session ID', {
    operation: 'commit_plan',
    payload: { planSessionId: '   ' },
  }],
  ['unknown commit key', {
    operation: 'commit_plan',
    payload: { planSessionId: 'plan-1', extra: true },
  }],
  ['non-empty ledger payload', {
    operation: 'read_ledger',
    payload: { extra: true },
  }],
  ['empty migration-run ID', {
    operation: 'rollback_migration',
    payload: { migrationRunId: '' },
  }],
  ['whitespace migration-run ID', {
    operation: 'rollback_migration',
    payload: { migrationRunId: '   ' },
  }],
  ['unknown rollback key', {
    operation: 'rollback_migration',
    payload: { migrationRunId: 'run-1', extra: true },
  }],
];

describe('strict operation payload validation', () => {
  for (const [name, request] of invalidPayloads) {
    test(`rejects ${name} with zero workflow calls`, async () => {
      const fixture = createAccountingRequestFixture();
      deepStrictEqual(
        await handleAccountingRequest(fixture.workflow, requestContext(), request),
        { ok: false, error: { code: 'invalid_request' } },
      );
      equal(fixture.calls.length, 0);
    });
  }

  test('rejects a symbol payload key', async () => {
    const fixture = createAccountingRequestFixture();
    const payload = { [Symbol('private')]: true };
    equal(
      (await handleAccountingRequest(fixture.workflow, requestContext(), {
        operation: 'read_ledger',
        payload,
      })).ok,
      false,
    );
    equal(fixture.calls.length, 0);
  });
});

describe('input immutability', () => {
  test('does not mutate context, request, backup, or nested currency mapping', async () => {
    const fixture = createAccountingRequestFixture();
    const context = requestContext('request-immutable');
    const backup = { nested: { amount: 12 } };
    const startRequest = { operation: 'start_preview', payload: { backup } };
    const currencies = { 'legacy-1': 'TWD' };
    const planRequest = {
      operation: 'prepare_plan',
      payload: {
        previewSessionId: 'preview-session-1',
        currencyByTransactionLegacyId: currencies,
      },
    };
    const before = structuredClone({ context, startRequest, planRequest });

    await handleAccountingRequest(fixture.workflow, context, startRequest);
    await handleAccountingRequest(fixture.workflow, context, planRequest);

    deepStrictEqual({ context, startRequest, planRequest }, before);
    strictEqual(
      fixture.calls[1]?.operation === 'prepare_plan'
        ? fixture.calls[1].currencyByTransactionLegacyId === currencies
        : true,
      false,
    );
  });
});

const errorMapping = [
  ['invalid_actor_context', 'invalid_request'],
  ['not_authorized', 'access_denied'],
  ['household_scope_mismatch', 'access_denied'],
  ['authorization_unavailable', 'service_unavailable'],
  ['session_unavailable', 'resource_unavailable'],
  ['plan_not_ready', 'operation_conflict'],
  ['accounting_operation_failed', 'internal_error'],
] as const satisfies ReadonlyArray<
  readonly [AccountingSessionWorkflowErrorCode, string]
>;

describe('stable and sanitized result mapping', () => {
  for (const [workflowCode, adapterCode] of errorMapping) {
    test(`maps ${workflowCode} to ${adapterCode}`, async () => {
      const fixture = createAccountingRequestFixture();
      fixture.workflow.startPreview = async () => ({
        status: 'error',
        error: {
          code: workflowCode,
          message: 'private workflow detail',
        },
      });
      deepStrictEqual(
        await handleAccountingRequest(fixture.workflow, requestContext('request-err'), {
          operation: 'start_preview',
          payload: { backup: { privateBackup: true } },
        }),
        {
          ok: false,
          error: { code: adapterCode },
          requestId: 'request-err',
        },
      );
    });
  }

  test('maps rollback not_found to the same resource-unavailable envelope as a session', async () => {
    const fixture = createAccountingRequestFixture();
    fixture.workflow.rollbackMigrationView = async () => ({
      status: 'success',
      value: { status: 'not_found' },
    });
    const rollback = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'rollback_migration',
      payload: { migrationRunId: 'unknown-or-private' },
    });
    fixture.workflow.commitPlan = async () => ({
      status: 'error',
      error: { code: 'session_unavailable', message: 'private session detail' },
    });
    const session = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'commit_plan',
      payload: { planSessionId: 'unknown-or-private' },
    });
    deepStrictEqual(rollback, session);
    deepStrictEqual(rollback, {
      ok: false,
      error: { code: 'resource_unavailable' },
    });
  });

  test('sanitizes an unexpected exception without message or stack', async () => {
    const fixture = createAccountingRequestFixture();
    fixture.workflow.readLedgerView = async () => {
      throw new Error('private stack and account detail');
    };
    const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'read_ledger',
      payload: {},
    });
    deepStrictEqual(result, { ok: false, error: { code: 'internal_error' } });
    equal(JSON.stringify(result).includes('private'), false);
    deepStrictEqual(Object.keys(result).sort(), ['error', 'ok']);
    if (result.ok) throw new Error('expected failure fixture');
    deepStrictEqual(Object.keys(result.error), ['code']);
  });

  test('ledger success exposes only the B006A view fields', async () => {
    const fixture = createAccountingRequestFixture();
    const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'read_ledger',
      payload: {},
    });
    deepStrictEqual(result, { ok: true, data: ledgerView });
    const serialized = JSON.stringify(result);
    for (const forbidden of [
      'householdId',
      'sourceFingerprint',
      'sourceDescription',
      'sourceAccountTypeLabel',
    ]) {
      equal(serialized.includes(forbidden), false);
    }
  });

  for (const status of ['rolled_back', 'existing'] as const) {
    test(`rollback ${status} remains a successful B006C envelope`, async () => {
      const fixture = createAccountingRequestFixture();
      fixture.workflow.rollbackMigrationView = async () => ({
        status: 'success',
        value: rollbackView(status),
      });
      const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
        operation: 'rollback_migration',
        payload: { migrationRunId: 'migration-run-1' },
      });
      deepStrictEqual(result, { ok: true, data: rollbackView(status) });
      const serialized = JSON.stringify(result);
      for (const forbidden of [
        'householdId',
        'sourceFingerprint',
        'description',
        'account',
      ]) {
        equal(serialized.includes(forbidden), false);
      }
    });
  }

  test('failure envelopes never contain backup data or workflow messages', async () => {
    const fixture = createAccountingRequestFixture();
    fixture.workflow.startPreview = async () => ({
      status: 'error',
      error: {
        code: 'accounting_operation_failed',
        message: 'private-description private-label private-fingerprint private-account',
      },
    });
    const result = await handleAccountingRequest(fixture.workflow, requestContext(), {
      operation: 'start_preview',
      payload: { backup: { privateBackup: 'secret' } },
    });
    const serialized = JSON.stringify(result);
    deepStrictEqual(result, { ok: false, error: { code: 'internal_error' } });
    for (const forbidden of [
      'secret',
      'description',
      'label',
      'fingerprint',
      'account',
      'stack',
    ]) {
      equal(serialized.includes(forbidden), false);
    }
    ok(serialized.length < 100);
  });
});
