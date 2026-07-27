import { readFile } from 'node:fs/promises';
import * as http from 'node:http';
import { fileURLToPath } from 'node:url';
import {
  deepStrictEqual,
  equal,
  notEqual,
  ok,
  strictEqual,
  throws,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { AccountingRequestContext } from '@family-platform/domain';
import type { AccountingSessionWorkflowErrorCode } from '../src/index.js';
import {
  createAccountingNodeHttpServer,
  type CreateAccountingNodeHttpServerOptions,
} from '../src/index.js';
import {
  commitSummary,
  ledgerView,
  planSummary,
  previewSummary,
  rollbackView,
} from './fixtures/accounting-request-adapter.js';
import { ACCOUNTING_HTTP_PATH, readLedgerHttpBody } from './fixtures/accounting-http-adapter.js';
import {
  connectRawSocket,
  createTestNodeHttpServer,
  defaultTestContext,
  makeLoopbackRequest,
  sendRawRequest,
} from './fixtures/accounting-node-http-server.js';

const VALID_CONTENT_TYPE = 'application/json';

describe('createAccountingNodeHttpServer factory and options validation', () => {
  test('returns a Node HTTP server instance without listening', () => {
    const server = createAccountingNodeHttpServer({
      resolveTrustedContext: () => defaultTestContext,
      handleHttpRequest: async () => ({ status: 200, headers: {}, bodyText: '{}' }),
      maxBodyBytes: 1024,
    });
    ok(server instanceof http.Server);
    strictEqual(server.listening, false);
  });

  test('rejects non-plain object or missing options', () => {
    throws(
      () => createAccountingNodeHttpServer(null as unknown as CreateAccountingNodeHttpServerOptions),
      TypeError,
    );
    throws(
      () => createAccountingNodeHttpServer(123 as unknown as CreateAccountingNodeHttpServerOptions),
      TypeError,
    );
    throws(
      () => createAccountingNodeHttpServer([] as unknown as CreateAccountingNodeHttpServerOptions),
      TypeError,
    );
  });

  test('rejects missing or non-function resolveTrustedContext', () => {
    throws(
      () =>
        createAccountingNodeHttpServer({
          resolveTrustedContext: null as unknown as CreateAccountingNodeHttpServerOptions['resolveTrustedContext'],
          handleHttpRequest: async () => ({ status: 200, headers: {}, bodyText: '{}' }),
          maxBodyBytes: 1024,
        }),
      TypeError,
    );
    throws(
      () =>
        createAccountingNodeHttpServer({
          handleHttpRequest: async () => ({ status: 200, headers: {}, bodyText: '{}' }),
          maxBodyBytes: 1024,
        } as unknown as CreateAccountingNodeHttpServerOptions),
      TypeError,
    );
  });

  test('rejects missing or non-function handleHttpRequest', () => {
    throws(
      () =>
        createAccountingNodeHttpServer({
          resolveTrustedContext: () => defaultTestContext,
          handleHttpRequest: 'not a function' as unknown as CreateAccountingNodeHttpServerOptions['handleHttpRequest'],
          maxBodyBytes: 1024,
        }),
      TypeError,
    );
    throws(
      () =>
        createAccountingNodeHttpServer({
          resolveTrustedContext: () => defaultTestContext,
          maxBodyBytes: 1024,
        } as unknown as CreateAccountingNodeHttpServerOptions),
      TypeError,
    );
  });

  test('rejects non-positive, non-integer, non-safe, or missing maxBodyBytes', () => {
    const invalidValues = [0, -1, 1.5, NaN, Infinity, -Infinity, '1024', Symbol('x'), undefined];
    for (const value of invalidValues) {
      throws(
        () =>
          createAccountingNodeHttpServer({
            resolveTrustedContext: () => defaultTestContext,
            handleHttpRequest: async () => ({ status: 200, headers: {}, bodyText: '{}' }),
            maxBodyBytes: value as unknown as number,
          }),
        TypeError,
        `expected rejection for maxBodyBytes ${String(value)}`,
      );
    }
  });
});

describe('ephemeral loopback listener and basic request routing', () => {
  test('test listener binds only to 127.0.0.1 on an OS-assigned port and closes cleanly', async () => {
    const { harness } = createTestNodeHttpServer();
    const serverHarness = await harness;
    try {
      strictEqual(serverHarness.server.listening, true);
      strictEqual(serverHarness.url.startsWith('http://127.0.0.1:'), true);
      notEqual(serverHarness.port, 0);

      const address = serverHarness.server.address();
      ok(address !== null && typeof address === 'object');
      strictEqual((address as { address: string }).address, '127.0.0.1');
    } finally {
      await serverHarness.close();
      strictEqual(serverHarness.server.listening, false);
    }
  });

  test('valid POST delegates to B008 exactly once and calls resolver exactly once with faithful headers', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: {
          'Content-Type': VALID_CONTENT_TYPE,
          'X-Custom-Header': 'test-value',
        },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 200);
      deepStrictEqual(JSON.parse(res.bodyText), {
        ok: true,
        data: ledgerView,
        requestId: 'req-test-123',
      });
      strictEqual(fixture.calls.length, 1);
      strictEqual(resolverCalls.length, 1);

      const info = resolverCalls[0];
      strictEqual(info?.method, 'POST');
      strictEqual(info?.path, ACCOUNTING_HTTP_PATH);
      strictEqual(info?.headers['Content-Type'], VALID_CONTENT_TYPE);
      strictEqual(info?.headers['X-Custom-Header'], 'test-value');
    } finally {
      await serverHarness.close();
    }
  });

  test('resolver receives method, path, and headers, but never the request body', async () => {
    const { harness, resolverCalls } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(resolverCalls.length, 1);
      const info = resolverCalls[0];
      ok(info !== undefined);
      strictEqual(Reflect.ownKeys(info).length, 3);
      strictEqual('body' in info, false);
      strictEqual('bodyText' in info, false);
    } finally {
      await serverHarness.close();
    }
  });

  test('the incoming request object and its properties are not mutated by the bridge', async () => {
    const { harness } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      let observed: { method: string | undefined; url: string | undefined; headerCount: number } | undefined;
      let observedAfterClose: typeof observed;

      serverHarness.server.on('request', (req) => {
        const originalMethod = req.method;
        const originalUrl = req.url;
        const originalHeaderCount = Object.keys(req.headers).length;
        observed = { method: originalMethod, url: originalUrl, headerCount: originalHeaderCount };
        req.on('close', () => {
          observedAfterClose = {
            method: req.method,
            url: req.url,
            headerCount: Object.keys(req.headers).length,
          };
        });
      });

      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE, 'x-extra': 'value' },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });
      strictEqual(res.statusCode, 200);

      await new Promise((resolve) => setImmediate(resolve));

      ok(observed !== undefined);
      ok(observedAfterClose !== undefined);
      deepStrictEqual(observedAfterClose, observed);
    } finally {
      await serverHarness.close();
    }
  });
});

describe('raw header reconstruction for B008 Content-Type ambiguity check', () => {
  test('differently cased duplicate Content-Type headers survive reconstruction and are rejected by B008 with 415', async () => {
    // Node's own http.request client treats header names case-insensitively and
    // collapses same-name-different-case entries before they reach the wire, so a
    // raw socket is used here to send two genuinely distinct header lines.
    const { harness, fixture } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const bodyText = JSON.stringify(readLedgerHttpBody);
      const head = [
        'POST /v1/accounting/migration HTTP/1.1',
        'Host: 127.0.0.1',
        `Content-Type: ${VALID_CONTENT_TYPE}`,
        `content-type: ${VALID_CONTENT_TYPE}`,
        `Content-Length: ${Buffer.byteLength(bodyText, 'utf8')}`,
        'Connection: close',
        '',
        bodyText,
      ].join('\r\n');

      const result = await sendRawRequest(serverHarness.port, [head]);
      const statusLine = /^HTTP\/1\.1 (\d+)/.exec(result.raw);
      const bodyStart = result.raw.indexOf('\r\n\r\n') + 4;

      strictEqual(statusLine?.[1], '415');
      deepStrictEqual(JSON.parse(result.raw.slice(bodyStart)), {
        ok: false,
        error: { code: 'invalid_request' },
        requestId: 'req-test-123',
      });
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('repeated same-name Content-Type headers become a string array and are rejected with 415', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': [VALID_CONTENT_TYPE, VALID_CONTENT_TYPE] },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 415);
      strictEqual(fixture.calls.length, 0);
      deepStrictEqual(resolverCalls[0]?.headers['content-type'], [VALID_CONTENT_TYPE, VALID_CONTENT_TYPE]);
    } finally {
      await serverHarness.close();
    }
  });

  test('ordinary single-valued headers remain available to the resolver unchanged', async () => {
    const { harness, resolverCalls } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE, 'x-trace-id': 'trace-abc-123' },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(resolverCalls[0]?.headers['x-trace-id'], 'trace-abc-123');
    } finally {
      await serverHarness.close();
    }
  });
});

describe('body collection, byte-count limits, and multibyte UTF-8 handling', () => {
  test('empty body is permitted and delegated to B008', async () => {
    const { harness, fixture } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: '',
      });

      strictEqual(fixture.calls.length, 0);
      strictEqual(res.statusCode, 400);
      deepStrictEqual(JSON.parse(res.bodyText), {
        ok: false,
        error: { code: 'invalid_request' },
        requestId: 'req-test-123',
      });
    } finally {
      await serverHarness.close();
    }
  });

  test('body exactly at maxBodyBytes limit is accepted', async () => {
    const bodyText = JSON.stringify({ operation: 'read_ledger', payload: {} });
    const exactBytes = Buffer.byteLength(bodyText, 'utf8');

    const { harness, fixture } = createTestNodeHttpServer({ maxBodyBytes: exactBytes });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText,
      });

      strictEqual(res.statusCode, 200);
      strictEqual(fixture.calls.length, 1);
    } finally {
      await serverHarness.close();
    }
  });

  test('Content-Length header exceeding maxBodyBytes returns 413 before calling resolver or B008', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer({ maxBodyBytes: 10 });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE, 'content-length': '500' },
        bodyText: 'x'.repeat(500),
      });

      strictEqual(res.statusCode, 413);
      deepStrictEqual(JSON.parse(res.bodyText), { ok: false, error: { code: 'invalid_request' } });
      strictEqual(res.headers['content-length'], String(Buffer.byteLength(res.bodyText, 'utf8')));
      strictEqual('date' in res.headers, false);
      strictEqual(resolverCalls.length, 0);
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('chunked transfer body crossing maxBodyBytes returns 413 before calling resolver or B008', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer({ maxBodyBytes: 20 });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify({ operation: 'read_ledger', payload: { extra: 'a'.repeat(200) } }),
      });

      strictEqual(res.statusCode, 413);
      deepStrictEqual(JSON.parse(res.bodyText), { ok: false, error: { code: 'invalid_request' } });
      strictEqual(resolverCalls.length, 0);
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('multibyte UTF-8 body is counted by raw bytes, not character count', async () => {
    const multibyteStr = JSON.stringify({ char: '𠮷' });
    const rawByteLength = Buffer.byteLength(multibyteStr, 'utf8');
    ok(rawByteLength > multibyteStr.length);

    const { harness, resolverCalls } = createTestNodeHttpServer({ maxBodyBytes: rawByteLength - 1 });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: multibyteStr,
      });

      strictEqual(res.statusCode, 413);
      strictEqual(resolverCalls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('multi-chunk body preserves exact byte order across separate TCP writes', async () => {
    const { harness, fixture } = createTestNodeHttpServer({ maxBodyBytes: 4096 });
    const serverHarness = await harness;

    try {
      const bodyText = JSON.stringify({
        operation: 'rollback_migration',
        payload: { migrationRunId: 'order-sensitive-run-id-7f3a9c' },
      });
      const contentLength = Buffer.byteLength(bodyText, 'utf8');
      const third = Math.ceil(bodyText.length / 3);
      const part1 = bodyText.slice(0, third);
      const part2 = bodyText.slice(third, third * 2);
      const part3 = bodyText.slice(third * 2);

      const head = [
        'POST /v1/accounting/migration HTTP/1.1',
        'Host: 127.0.0.1',
        `Content-Type: ${VALID_CONTENT_TYPE}`,
        `Content-Length: ${contentLength}`,
        'Connection: close',
        '',
        '',
      ].join('\r\n');

      const result = await sendRawRequest(serverHarness.port, [head, part1, part2, part3]);
      const bodyStart = result.raw.indexOf('\r\n\r\n') + 4;
      const responseBody = result.raw.slice(bodyStart);

      strictEqual(fixture.calls.length, 1);
      strictEqual(fixture.calls[0]?.operation, 'rollback_migration');
      strictEqual(
        (fixture.calls[0] as { migrationRunId: string }).migrationRunId,
        'order-sensitive-run-id-7f3a9c',
      );
      deepStrictEqual(JSON.parse(responseBody), {
        ok: true,
        data: rollbackView(),
        requestId: 'req-test-123',
      });
    } finally {
      await serverHarness.close();
    }
  });
});

describe('client aborts and request-stream failures', () => {
  test('client abort before body completion calls resolver zero times and B008 zero times', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer({ maxBodyBytes: 4096 });
    const serverHarness = await harness;

    try {
      const socket = await connectRawSocket(serverHarness.port);
      await new Promise<void>((resolve) => {
        socket.write(
          [
            'POST /v1/accounting/migration HTTP/1.1',
            'Host: 127.0.0.1',
            `Content-Type: ${VALID_CONTENT_TYPE}`,
            'Content-Length: 1000',
            '',
            '',
          ].join('\r\n'),
          () => resolve(),
        );
      });
      await new Promise<void>((resolve) => {
        socket.write('partial-body-only', () => resolve());
      });
      socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 100));

      strictEqual(resolverCalls.length, 0);
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('server remains usable for a subsequent request after a client abort', async () => {
    const { harness, fixture } = createTestNodeHttpServer({ maxBodyBytes: 4096 });
    const serverHarness = await harness;

    try {
      const socket = await connectRawSocket(serverHarness.port);
      await new Promise<void>((resolve) => {
        socket.write(
          [
            'POST /v1/accounting/migration HTTP/1.1',
            'Host: 127.0.0.1',
            `Content-Type: ${VALID_CONTENT_TYPE}`,
            'Content-Length: 1000',
            '',
            'partial-body-only',
          ].join('\r\n'),
          () => resolve(),
        );
      });
      socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 100));

      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 200);
      strictEqual(fixture.calls.length, 1);
    } finally {
      await serverHarness.close();
    }
  });

  test('a malformed request stream never crashes the server, never leaks internals, and the server stays usable', async () => {
    const { harness, fixture } = createTestNodeHttpServer({ maxBodyBytes: 4096 });
    const serverHarness = await harness;

    try {
      const malformedHead = [
        'POST /v1/accounting/migration HTTP/1.1',
        'Host: 127.0.0.1',
        `Content-Type: ${VALID_CONTENT_TYPE}`,
        'Transfer-Encoding: chunked',
        '',
        '',
      ].join('\r\n');

      const result = await sendRawRequest(serverHarness.port, [malformedHead, 'not-a-valid-chunk-size\r\n']);

      ok(!result.raw.includes('at ') && !result.raw.toLowerCase().includes('stack'));

      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });
      strictEqual(res.statusCode, 200);
      strictEqual(fixture.calls.length, 1);
    } finally {
      await serverHarness.close();
    }
  });

  test('handleHttpRequest throwing after body collection returns sanitized 500 without leaking details', async () => {
    const { harness } = createTestNodeHttpServer({
      handleHttpRequest: async () => {
        throw new Error('Secret internal workflow failure detail');
      },
    });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 500);
      deepStrictEqual(JSON.parse(res.bodyText), { ok: false, error: { code: 'internal_error' } });
      ok(!res.bodyText.includes('Secret internal workflow failure detail'));
      strictEqual('date' in res.headers, false);
    } finally {
      await serverHarness.close();
    }
  });
});

describe('resolver failures and malformed context handling', () => {
  test('resolver throw returns sanitized 500 without calling B008 or leaking error details', async () => {
    const { harness, fixture } = createTestNodeHttpServer({
      resolveTrustedContext: () => {
        throw new Error('Secret DB connection password string');
      },
    });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE, 'x-should-not-leak': 'confidential-header-value' },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 500);
      deepStrictEqual(JSON.parse(res.bodyText), { ok: false, error: { code: 'internal_error' } });
      strictEqual(fixture.calls.length, 0);
      ok(!res.bodyText.includes('Secret DB connection'));
      ok(!res.bodyText.includes('confidential-header-value'));
      strictEqual('date' in res.headers, false);
    } finally {
      await serverHarness.close();
    }
  });

  test('resolver rejecting asynchronously returns sanitized 500 without calling B008', async () => {
    const { harness, fixture } = createTestNodeHttpServer({
      resolveTrustedContext: async () => {
        throw new Error('async resolver failure');
      },
    });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 500);
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('malformed resolver context is passed through to B008 and sanitized as 400 invalid_request', async () => {
    const { harness, fixture } = createTestNodeHttpServer({
      resolveTrustedContext: () => null as unknown as AccountingRequestContext,
    });
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 400);
      deepStrictEqual(JSON.parse(res.bodyText), { ok: false, error: { code: 'invalid_request' } });
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });
});

describe('B008 response forwarding', () => {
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
      body: { operation: 'rollback_migration', payload: { migrationRunId: 'migration-run-1' } },
      expected: rollbackView(),
    },
  ] as const;

  for (const entry of successRequests) {
    test(`forwards ${entry.operation} success as HTTP 200 with exact headers and body`, async () => {
      const { harness } = createTestNodeHttpServer();
      const serverHarness = await harness;

      try {
        const res = await makeLoopbackRequest(serverHarness.url, {
          headers: { 'content-type': VALID_CONTENT_TYPE },
          bodyText: JSON.stringify(entry.body),
        });

        strictEqual(res.statusCode, 200);
        strictEqual(res.headers['content-type'], 'application/json; charset=utf-8');
        strictEqual(res.headers['cache-control'], 'no-store');
        strictEqual('date' in res.headers, false);
        strictEqual(res.headers['content-length'], String(Buffer.byteLength(res.bodyText, 'utf8')));
        strictEqual(res.bodyText.includes('\n'), false);
        deepStrictEqual(JSON.parse(res.bodyText), {
          ok: true,
          data: entry.expected,
          requestId: 'req-test-123',
        });
      } finally {
        await serverHarness.close();
      }
    });
  }

  const errorMapping = [
    ['invalid_actor_context', 'invalid_request', 400],
    ['not_authorized', 'access_denied', 403],
    ['session_unavailable', 'resource_unavailable', 404],
    ['plan_not_ready', 'operation_conflict', 409],
    ['authorization_unavailable', 'service_unavailable', 503],
    ['accounting_operation_failed', 'internal_error', 500],
  ] as const satisfies ReadonlyArray<readonly [AccountingSessionWorkflowErrorCode, string, number]>;

  for (const [workflowCode, adapterCode, status] of errorMapping) {
    test(`forwards B008 error ${workflowCode} as HTTP ${status} ${adapterCode} without leaking details`, async () => {
      const { harness, fixture } = createTestNodeHttpServer();
      fixture.workflow.startPreview = async () => ({
        status: 'error',
        error: { code: workflowCode, message: 'private workflow error detail' },
      });
      const serverHarness = await harness;

      try {
        const res = await makeLoopbackRequest(serverHarness.url, {
          headers: { 'content-type': VALID_CONTENT_TYPE },
          bodyText: JSON.stringify({ operation: 'start_preview', payload: { backup: { version: 2 } } }),
        });

        strictEqual(res.statusCode, status);
        deepStrictEqual(JSON.parse(res.bodyText), {
          ok: false,
          error: { code: adapterCode },
          requestId: 'req-test-123',
        });
        ok(!res.bodyText.includes('private workflow error detail'));
      } finally {
        await serverHarness.close();
      }
    });
  }

  test('unknown route path returns HTTP 404 resource_unavailable, preserving non-enumeration', async () => {
    const { harness } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const res = await makeLoopbackRequest(serverHarness.url, {
        path: '/v1/accounting/unknown-endpoint',
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify(readLedgerHttpBody),
      });

      strictEqual(res.statusCode, 404);
      deepStrictEqual(JSON.parse(res.bodyText), {
        ok: false,
        error: { code: 'resource_unavailable' },
        requestId: 'req-test-123',
      });
    } finally {
      await serverHarness.close();
    }
  });
});

describe('per-request isolation across sequential and concurrent traffic', () => {
  test('two sequential requests with different operations do not leak state into each other', async () => {
    const { harness, fixture } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const res1 = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify({
          operation: 'rollback_migration',
          payload: { migrationRunId: 'sequential-run-alpha' },
        }),
      });
      const res2 = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': VALID_CONTENT_TYPE },
        bodyText: JSON.stringify({
          operation: 'rollback_migration',
          payload: { migrationRunId: 'sequential-run-beta' },
        }),
      });

      strictEqual(res1.statusCode, 200);
      strictEqual(res2.statusCode, 200);
      strictEqual(fixture.calls.length, 2);
      strictEqual((fixture.calls[0] as { migrationRunId: string }).migrationRunId, 'sequential-run-alpha');
      strictEqual((fixture.calls[1] as { migrationRunId: string }).migrationRunId, 'sequential-run-beta');
    } finally {
      await serverHarness.close();
    }
  });

  test('two concurrent requests with different operations and headers do not mix body, headers, or context', async () => {
    const { harness, fixture, resolverCalls } = createTestNodeHttpServer();
    const serverHarness = await harness;

    try {
      const [resA, resB] = await Promise.all([
        makeLoopbackRequest(serverHarness.url, {
          headers: { 'content-type': VALID_CONTENT_TYPE, 'x-request-tag': 'request-A' },
          bodyText: JSON.stringify({
            operation: 'rollback_migration',
            payload: { migrationRunId: 'concurrent-run-A' },
          }),
        }),
        makeLoopbackRequest(serverHarness.url, {
          headers: { 'content-type': VALID_CONTENT_TYPE, 'x-request-tag': 'request-B' },
          bodyText: JSON.stringify({
            operation: 'rollback_migration',
            payload: { migrationRunId: 'concurrent-run-B' },
          }),
        }),
      ]);

      strictEqual(resA.statusCode, 200);
      strictEqual(resB.statusCode, 200);
      strictEqual(fixture.calls.length, 2);

      const runIds = fixture.calls.map((call) => (call as { migrationRunId: string }).migrationRunId).sort();
      deepStrictEqual(runIds, ['concurrent-run-A', 'concurrent-run-B']);

      const tags = resolverCalls.map((call) => call.headers['x-request-tag']).sort();
      deepStrictEqual(tags, ['request-A', 'request-B']);
    } finally {
      await serverHarness.close();
    }
  });
});

describe('side-effect boundary and production source checks', () => {
  test('production module node-http-server.ts contains no .listen() call', async () => {
    const sourcePath = fileURLToPath(new URL('../src/accounting/node-http-server.ts', import.meta.url));
    const source = await readFile(sourcePath, 'utf8');
    ok(!source.includes('.listen('));
  });

  test('production module has no direct workflow, repository, or environment access', async () => {
    const sourcePath = fileURLToPath(new URL('../src/accounting/node-http-server.ts', import.meta.url));
    const source = await readFile(sourcePath, 'utf8');

    const forbiddenPatterns = [
      /request-adapter\.js/,
      /session-workflow\.js/,
      /repository\.js/,
      /in-memory-repository\.js/,
      /in-memory-session-repository\.js/,
      /authorization\.js/,
      /node:fs/,
      /node:net/,
      /node:https/,
      /node:child_process/,
      /node:dgram/,
      /process\.env/,
      /\bsetTimeout\b/,
      /\bsetInterval\b/,
      /\bfetch\(/,
    ];

    for (const pattern of forbiddenPatterns) {
      equal(pattern.test(source), false, `unexpected pattern ${pattern} in node-http-server.ts`);
    }

    ok(source.includes("from 'node:http'"));
  });

  test('production module holds no module-level mutable request state', async () => {
    const sourcePath = fileURLToPath(new URL('../src/accounting/node-http-server.ts', import.meta.url));
    const source = await readFile(sourcePath, 'utf8');

    const topLevelMutableDeclaration = /^let\s/m;
    ok(!topLevelMutableDeclaration.test(source), 'no top-level `let` declaration is allowed');
  });
});
