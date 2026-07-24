import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  deepStrictEqual,
  equal,
  notEqual,
  ok,
  strictEqual,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccountingHttpRequest } from '@family-platform/domain';
import type { AccountingSessionWorkflowErrorCode } from '../src/index.js';
import { handleAccountingHttpRequest } from '../src/index.js';
import {
  commitSummary,
  createAccountingRequestFixture,
  ledgerView,
  planSummary,
  previewSummary,
  requestActor,
  requestContext,
  rollbackView,
} from './fixtures/accounting-request-adapter.js';
import {
  ACCOUNTING_HTTP_PATH,
  validAccountingHttpRequest,
} from './fixtures/accounting-http-adapter.js';

const COMMON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

describe('exact valid route delegates to the B006B request adapter', () => {
  test('a valid POST parses the body and delegates exactly once', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest(),
    );
    strictEqual(response.status, 200);
    deepStrictEqual(JSON.parse(response.bodyText), { ok: true, data: ledgerView });
    equal(fixture.calls.length, 1);
    strictEqual(fixture.calls[0]?.operation, 'read_ledger');
    strictEqual(fixture.calls[0]?.actor, requestActor);
  });
});

const successRequests = [
  {
    operation: 'start_preview',
    body: { operation: 'start_preview', payload: { backup: { version: 2 } } },
    expected: previewSummary,
  },
  {
    operation: 'prepare_plan',
    body: {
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
    body: { operation: 'commit_plan', payload: { planSessionId: 'plan-session-1' } },
    expected: commitSummary,
  },
  {
    operation: 'read_ledger',
    body: { operation: 'read_ledger', payload: {} },
    expected: ledgerView,
  },
  {
    operation: 'rollback_migration',
    body: {
      operation: 'rollback_migration',
      payload: { migrationRunId: 'migration-run-1' },
    },
    expected: rollbackView(),
  },
] as const;

describe('every B006B success envelope maps to HTTP 200', () => {
  for (const entry of successRequests) {
    test(`${entry.operation} success maps to 200`, async () => {
      const fixture = createAccountingRequestFixture();
      const response = await handleAccountingHttpRequest(
        fixture.workflow,
        requestContext(),
        validAccountingHttpRequest({ bodyText: JSON.stringify(entry.body) }),
      );
      strictEqual(response.status, 200);
      deepStrictEqual(JSON.parse(response.bodyText), { ok: true, data: entry.expected });
    });
  }
});

const errorMapping = [
  ['invalid_actor_context', 'invalid_request', 400],
  ['not_authorized', 'access_denied', 403],
  ['session_unavailable', 'resource_unavailable', 404],
  ['plan_not_ready', 'operation_conflict', 409],
  ['authorization_unavailable', 'service_unavailable', 503],
  ['accounting_operation_failed', 'internal_error', 500],
] as const satisfies ReadonlyArray<
  readonly [AccountingSessionWorkflowErrorCode, string, number]
>;

const startPreviewHttpBody = { operation: 'start_preview', payload: { backup: { version: 2 } } };

describe('B006B application error codes map to the approved HTTP status', () => {
  for (const [workflowCode, adapterCode, status] of errorMapping) {
    test(`${workflowCode} -> ${adapterCode} -> ${status}`, async () => {
      const fixture = createAccountingRequestFixture();
      fixture.workflow.startPreview = async () => ({
        status: 'error',
        error: { code: workflowCode, message: 'private workflow detail' },
      });
      const response = await handleAccountingHttpRequest(
        fixture.workflow,
        requestContext('request-err'),
        validAccountingHttpRequest({ bodyText: JSON.stringify(startPreviewHttpBody) }),
      );
      strictEqual(response.status, status);
      deepStrictEqual(JSON.parse(response.bodyText), {
        ok: false,
        error: { code: adapterCode },
        requestId: 'request-err',
      });
      ok(!response.bodyText.includes('private workflow detail'));
    });
  }

  test('rollback not_found is indistinguishable from an unavailable session', async () => {
    const fixture = createAccountingRequestFixture();
    fixture.workflow.rollbackMigrationView = async () => ({
      status: 'success',
      value: { status: 'not_found' },
    });
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        bodyText: JSON.stringify({
          operation: 'rollback_migration',
          payload: { migrationRunId: 'missing-run' },
        }),
      }),
    );
    strictEqual(response.status, 404);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'resource_unavailable' },
    });
  });
});

describe('exact route and method', () => {
  test('wrong path returns 404 resource_unavailable', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ path: '/v1/accounting/other' }),
    );
    strictEqual(response.status, 404);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'resource_unavailable' },
    });
    equal(fixture.calls.length, 0);
  });

  test('a trailing slash is rejected as a wrong path', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ path: `${ACCOUNTING_HTTP_PATH}/` }),
    );
    strictEqual(response.status, 404);
    equal(fixture.calls.length, 0);
  });

  test('a query string is rejected as a wrong path', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ path: `${ACCOUNTING_HTTP_PATH}?foo=bar` }),
    );
    strictEqual(response.status, 404);
    equal(fixture.calls.length, 0);
  });

  test('wrong method returns 405 invalid_request', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ method: 'GET' }),
    );
    strictEqual(response.status, 405);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
  });

  test('a 405 response includes exactly the required headers', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ method: 'PATCH' }),
    );
    deepStrictEqual(response.headers, { ...COMMON_HEADERS, allow: 'POST' });
  });
});

describe('Content-Type handling', () => {
  test('missing Content-Type returns 415', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ headers: {} }),
    );
    strictEqual(response.status, 415);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
  });

  test('application/json is accepted', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ headers: { 'content-type': 'application/json' } }),
    );
    strictEqual(response.status, 200);
  });

  test('application/json; charset=utf-8 is accepted', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': 'application/json; charset=utf-8' },
      }),
    );
    strictEqual(response.status, 200);
  });

  test('Content-Type matching is case-insensitive for the key and the value', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'Content-Type': 'APPLICATION/JSON; CHARSET=UTF-8' },
      }),
    );
    strictEqual(response.status, 200);
  });

  test('optional surrounding whitespace is accepted', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': '  application/json ; charset=utf-8  ' },
      }),
    );
    strictEqual(response.status, 200);
  });

  test('additional media-type parameters are rejected', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': 'application/json; boundary=abc' },
      }),
    );
    strictEqual(response.status, 415);
    equal(fixture.calls.length, 0);
  });

  test('duplicate differently cased Content-Type keys are rejected', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: {
          'Content-Type': 'application/json',
          'content-type': 'application/json',
        },
      }),
    );
    strictEqual(response.status, 415);
    equal(fixture.calls.length, 0);
  });

  test('an array-valued Content-Type is rejected', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': ['application/json'] },
      }),
    );
    strictEqual(response.status, 415);
    equal(fixture.calls.length, 0);
  });
});

class RequestClass {
  method = 'POST';
  path = ACCOUNTING_HTTP_PATH;
  headers = { 'content-type': 'application/json' };
  bodyText = '{}';
}

const invalidHttpRequestShapes: ReadonlyArray<readonly [string, unknown]> = [
  ['null request', null],
  ['array request', []],
  ['function request', () => undefined],
  ['class-instance request', new RequestClass()],
  ['unknown request-object key', { ...validAccountingHttpRequest(), extra: true }],
  ['non-string method', { ...validAccountingHttpRequest(), method: 1 }],
  ['non-string path', { ...validAccountingHttpRequest(), path: 1 }],
  ['non-string bodyText', { ...validAccountingHttpRequest(), bodyText: 1 }],
  ['non-plain headers (array)', { ...validAccountingHttpRequest(), headers: [] }],
  ['non-plain headers (null)', { ...validAccountingHttpRequest(), headers: null }],
  [
    'invalid header-value type (number)',
    { ...validAccountingHttpRequest(), headers: { 'content-type': 'application/json', 'x-n': 1 } },
  ],
  [
    'invalid header-value type (nested array of numbers)',
    {
      ...validAccountingHttpRequest(),
      headers: { 'content-type': 'application/json', 'x-n': [1, 2] },
    },
  ],
];

describe('untrusted HTTP request shape validation', () => {
  for (const [name, request] of invalidHttpRequestShapes) {
    test(`rejects ${name} with 400 and zero workflow calls`, async () => {
      const fixture = createAccountingRequestFixture();
      const response = await handleAccountingHttpRequest(
        fixture.workflow,
        requestContext(),
        request,
      );
      strictEqual(response.status, 400);
      deepStrictEqual(JSON.parse(response.bodyText), {
        ok: false,
        error: { code: 'invalid_request' },
      });
      equal(fixture.calls.length, 0);
    });
  }

  test('rejects a symbol own key on the request object', async () => {
    const fixture = createAccountingRequestFixture();
    const request = { ...validAccountingHttpRequest(), [Symbol('private')]: true };
    const response = await handleAccountingHttpRequest(fixture.workflow, requestContext(), request);
    strictEqual(response.status, 400);
    equal(fixture.calls.length, 0);
  });
});

describe('JSON body parsing', () => {
  test('malformed JSON returns 400 without calling B006B', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ bodyText: '{not json' }),
    );
    strictEqual(response.status, 400);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
    ok(!response.bodyText.includes('{not json'));
  });

  test('a JSON primitive is passed through and handled by B006B validation', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ bodyText: '42' }),
    );
    strictEqual(response.status, 400);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
  });

  test('a JSON array is passed through and handled by B006B validation', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ bodyText: '[1,2,3]' }),
    );
    strictEqual(response.status, 400);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
  });
});

describe('non-mutation of inputs', () => {
  test('does not mutate the parsed JSON value passed to the workflow', async () => {
    const fixture = createAccountingRequestFixture();
    const backup = { nested: { amount: 12 } };
    const body = { operation: 'start_preview', payload: { backup } };
    const beforeBodyText = JSON.stringify(body);

    await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({ bodyText: beforeBodyText }),
    );

    deepStrictEqual(fixture.calls[0]?.operation === 'start_preview' ? fixture.calls[0].backup : undefined, backup);
    strictEqual(beforeBodyText, JSON.stringify(body));
  });

  test('does not mutate the HTTP request object or its headers', async () => {
    const fixture = createAccountingRequestFixture();
    const request: AccountingHttpRequest = validAccountingHttpRequest();
    const before = structuredClone(request);

    await handleAccountingHttpRequest(fixture.workflow, requestContext(), request);

    deepStrictEqual(request, before);
  });

  test('does not mutate the trusted request context', async () => {
    const fixture = createAccountingRequestFixture();
    const context = requestContext('request-immutable');
    const before = structuredClone(context);

    await handleAccountingHttpRequest(fixture.workflow, context, validAccountingHttpRequest());

    deepStrictEqual(context, before);
  });
});

describe('trusted actor and request ID separation from untrusted HTTP data', () => {
  test('the actor is never derived from headers or body fields', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: {
          'content-type': 'application/json',
          'x-subject-id': 'spoofed-subject',
          'x-household-id': 'spoofed-household',
        },
      }),
    );
    strictEqual(response.status, 200);
    strictEqual(fixture.calls[0]?.actor, requestActor);
  });

  test('an Authorization header is ignored', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': 'application/json', authorization: 'Bearer secret-token' },
      }),
    );
    strictEqual(response.status, 200);
    equal(fixture.calls.length, 1);
  });

  test('a Cookie header is ignored', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext(),
      validAccountingHttpRequest({
        headers: { 'content-type': 'application/json', cookie: 'session=secret' },
      }),
    );
    strictEqual(response.status, 200);
    equal(fixture.calls.length, 1);
  });

  test('the trusted request ID is echoed on success', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext('trusted-req-1'),
      validAccountingHttpRequest(),
    );
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: true,
      data: ledgerView,
      requestId: 'trusted-req-1',
    });
  });

  test('the trusted request ID is echoed on a transport failure', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext('trusted-req-2'),
      validAccountingHttpRequest({ path: '/v1/accounting/other' }),
    );
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'resource_unavailable' },
      requestId: 'trusted-req-2',
    });
  });

  test('a header or body request ID cannot override the trusted request ID', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext('trusted-req-3'),
      validAccountingHttpRequest({
        headers: { 'content-type': 'application/json', 'x-request-id': 'header-req-id' },
      }),
    );
    strictEqual(JSON.parse(response.bodyText).requestId, 'trusted-req-3');
  });
});

describe('deterministic and minimal response envelopes', () => {
  test('every response includes the exact Content-Type and Cache-Control headers', async () => {
    const fixture = createAccountingRequestFixture();
    const responses = await Promise.all([
      handleAccountingHttpRequest(fixture.workflow, requestContext(), validAccountingHttpRequest()),
      handleAccountingHttpRequest(
        fixture.workflow,
        requestContext(),
        validAccountingHttpRequest({ path: '/nope' }),
      ),
      handleAccountingHttpRequest(
        fixture.workflow,
        requestContext(),
        validAccountingHttpRequest({ headers: {} }),
      ),
      handleAccountingHttpRequest(
        fixture.workflow,
        requestContext(),
        validAccountingHttpRequest({ bodyText: 'not json' }),
      ),
    ]);
    for (const response of responses) {
      strictEqual(response.headers['content-type'], 'application/json; charset=utf-8');
      strictEqual(response.headers['cache-control'], 'no-store');
    }
  });

  test('the body is one deterministic JSON line with no trailing newline', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext('det-1'),
      validAccountingHttpRequest(),
    );
    ok(!response.bodyText.includes('\n'));
    notEqual(response.bodyText.at(-1), '\n');
    strictEqual(response.bodyText, JSON.stringify({ ok: true, data: ledgerView, requestId: 'det-1' }));

    const secondFixture = createAccountingRequestFixture();
    const second = await handleAccountingHttpRequest(
      secondFixture.workflow,
      requestContext('det-1'),
      validAccountingHttpRequest(),
    );
    strictEqual(response.bodyText, second.bodyText);
  });

  test('an unexpected handler exception returns a sanitized 500', async () => {
    const fixture = createAccountingRequestFixture();
    fixture.workflow.readLedgerView = async () => {
      throw new Error('raw internal secret: connection string leaked');
    };
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      requestContext('req-exc'),
      validAccountingHttpRequest(),
    );
    strictEqual(response.status, 500);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'internal_error' },
      requestId: 'req-exc',
    });
    ok(!response.bodyText.includes('connection string'));
  });

  test('a malformed context never rejects the returned promise; B006B rejects it as invalid_request', async () => {
    const fixture = createAccountingRequestFixture();
    const response = await handleAccountingHttpRequest(
      fixture.workflow,
      null as unknown as ReturnType<typeof requestContext>,
      validAccountingHttpRequest(),
    );
    strictEqual(response.status, 400);
    deepStrictEqual(JSON.parse(response.bodyText), {
      ok: false,
      error: { code: 'invalid_request' },
    });
    equal(fixture.calls.length, 0);
  });
});

describe('side-effect boundary', () => {
  test('the production HTTP adapter imports only the approved B006B request adapter', async () => {
    const sourcePath = fileURLToPath(
      new URL('../src/accounting/http-adapter.ts', import.meta.url),
    );
    const source = await readFile(sourcePath, 'utf8');
    const forbiddenPatterns = [
      /session-workflow\.js/,
      /repository\.js/,
      /in-memory-repository\.js/,
      /in-memory-session-repository\.js/,
      /authorization\.js/,
      /\bfs\b/,
      /node:fs/,
      /node:net/,
      /node:http/,
      /node:https/,
      /node:child_process/,
      /node:dgram/,
      /process\.env/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bfetch\(/,
    ];
    for (const pattern of forbiddenPatterns) {
      equal(pattern.test(source), false, `unexpected pattern ${pattern} in http-adapter.ts`);
    }
    ok(source.includes("from './request-adapter.js'"));
  });
});
