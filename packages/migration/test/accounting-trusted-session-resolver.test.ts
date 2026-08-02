import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  deepStrictEqual,
  equal,
  ok,
  rejects,
  strictEqual,
  throws,
} from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  createAccountingTrustedSessionResolver,
  type AccountingHttpRequestInfo,
  type CreateAccountingTrustedSessionResolverOptions,
} from '../src/index.js';
import {
  createTestNodeHttpServer,
  makeLoopbackRequest,
} from './fixtures/accounting-node-http-server.js';
import {
  accountingVerifiedSession,
  trustedSessionRequestInfo,
} from './fixtures/accounting-trusted-session-resolver.js';

const READ_LEDGER_BODY = JSON.stringify({
  operation: 'read_ledger',
  payload: {},
});

const expectSanitizedFailure = async (failure: Promise<unknown>): Promise<void> => {
  await rejects(
    failure,
    (reason: unknown) => {
      deepStrictEqual(reason, { code: 'trusted_session_unavailable' });
      strictEqual(reason instanceof Error, false);
      strictEqual(
        typeof reason === 'object' && reason !== null && 'message' in reason,
        false,
      );
      strictEqual(
        typeof reason === 'object' && reason !== null && 'stack' in reason,
        false,
      );
      return true;
    },
  );
};

describe('createAccountingTrustedSessionResolver construction', () => {
  test('constructs without calling the host dependency', () => {
    let calls = 0;
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => {
        calls += 1;
        return accountingVerifiedSession();
      },
    });

    strictEqual(typeof resolver, 'function');
    strictEqual(calls, 0);
  });

  test('rejects non-plain options and a missing or non-function dependency', () => {
    const invalidOptions = [null, undefined, 1, 'options', [], new Date()];
    for (const value of invalidOptions) {
      throws(
        () => createAccountingTrustedSessionResolver(
          value as unknown as CreateAccountingTrustedSessionResolverOptions,
        ),
        TypeError,
      );
    }

    throws(
      () => createAccountingTrustedSessionResolver(
        {} as CreateAccountingTrustedSessionResolverOptions,
      ),
      TypeError,
    );
    throws(
      () => createAccountingTrustedSessionResolver({
        resolveVerifiedSession: 'not-a-function',
      } as unknown as CreateAccountingTrustedSessionResolverOptions),
      TypeError,
    );
  });
});

describe('verified host-session validation and mapping', () => {
  test('calls the host resolver exactly once and maps only the exact B009 context', async () => {
    const session = accountingVerifiedSession('mapping');
    const calls: AccountingHttpRequestInfo[] = [];
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: (requestInfo) => {
        calls.push(requestInfo);
        return session;
      },
    });

    const context = await resolver(trustedSessionRequestInfo);

    strictEqual(calls.length, 1);
    strictEqual(calls[0], trustedSessionRequestInfo);
    deepStrictEqual(context, {
      actor: {
        subjectId: 'trusted-subject-mapping',
        householdId: 'trusted-household-mapping',
        requestId: 'trusted-actor-request-mapping',
      },
      authorizationEpoch: 'trusted-epoch-mapping',
      requestId: 'trusted-context-request-mapping',
    });
    strictEqual(context.actor === session.actor, false);
    deepStrictEqual(Reflect.ownKeys(context), ['actor', 'authorizationEpoch', 'requestId']);
  });

  test('accepts a valid verified session without either optional request ID', async () => {
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => ({
        subjectId: 'subject-no-request',
        actor: {
          subjectId: 'subject-no-request',
          householdId: 'household-no-request',
        },
        authorizedHouseholdId: 'household-no-request',
        authorizationEpoch: 'epoch-no-request',
        active: true,
        revoked: false,
      }),
    });

    deepStrictEqual(await resolver(trustedSessionRequestInfo), {
      actor: {
        subjectId: 'subject-no-request',
        householdId: 'household-no-request',
      },
      authorizationEpoch: 'epoch-no-request',
    });
  });

  test('rejects missing and malformed sessions with one stable sanitized failure', async () => {
    const valid = accountingVerifiedSession('malformed');
    const malformedSessions: unknown[] = [
      undefined,
      null,
      [],
      {},
      { ...valid, subjectId: '' },
      { ...valid, actor: null },
      { ...valid, actor: { ...valid.actor, householdId: '' } },
      { ...valid, subjectId: 'different-subject' },
      { ...valid, requestId: '' },
      { ...valid, unexpected: true },
      { ...valid, authorizationEpoch: '' },
      { ...valid, authorizationEpoch: '   ' },
      (() => {
        const { authorizationEpoch: _omitted, ...rest } = valid;
        return rest;
      })(),
    ];

    for (const session of malformedSessions) {
      const resolver = createAccountingTrustedSessionResolver({
        resolveVerifiedSession: () => session,
      });
      await expectSanitizedFailure(Promise.resolve(resolver(trustedSessionRequestInfo)));
    }
  });

  test('rejects inactive and revoked sessions', async () => {
    const valid = accountingVerifiedSession('lifecycle');
    for (const session of [
      { ...valid, active: false },
      { ...valid, revoked: true },
    ]) {
      const resolver = createAccountingTrustedSessionResolver({
        resolveVerifiedSession: () => session,
      });
      await expectSanitizedFailure(Promise.resolve(resolver(trustedSessionRequestInfo)));
    }
  });

  test('rejects a session whose authorized household does not match its actor', async () => {
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => ({
        ...accountingVerifiedSession('unauthorized'),
        authorizedHouseholdId: 'different-household',
      }),
    });

    await expectSanitizedFailure(Promise.resolve(resolver(trustedSessionRequestInfo)));
  });

  test('sanitizes synchronous and asynchronous raw provider failures', async () => {
    for (const resolveVerifiedSession of [
      () => {
        throw new Error('provider-secret-sync');
      },
      async () => {
        throw new Error('provider-secret-async');
      },
    ]) {
      const resolver = createAccountingTrustedSessionResolver({
        resolveVerifiedSession,
      });
      await expectSanitizedFailure(Promise.resolve(resolver(trustedSessionRequestInfo)));
    }
  });
});

describe('client-controlled input isolation', () => {
  test('authorization, cookie, request-ID, actor, household, and role headers cannot override trusted values', async () => {
    const session = accountingVerifiedSession('headers');
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => session,
    });
    const requestInfo: AccountingHttpRequestInfo = {
      ...trustedSessionRequestInfo,
      headers: {
        ...trustedSessionRequestInfo.headers,
        authorization: 'Bearer attacker-token',
        cookie: 'session=attacker-cookie',
        'x-request-id': 'attacker-request',
        'x-subject-id': 'attacker-subject',
        'x-household-id': 'attacker-household',
        'x-accounting-role': 'admin',
      },
    };

    deepStrictEqual(await resolver(requestInfo), {
      actor: session.actor,
      authorizationEpoch: 'trusted-epoch-headers',
      requestId: 'trusted-context-request-headers',
    });
  });

  test('a spoofed request body cannot supply actor or household through the B009 boundary', async () => {
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => accountingVerifiedSession('body'),
    });
    const { harness, fixture } = createTestNodeHttpServer({
      resolveTrustedContext: resolver,
    });
    const serverHarness = await harness;

    try {
      const response = await makeLoopbackRequest(serverHarness.url, {
        headers: {
          'content-type': 'application/json',
          authorization: 'Bearer attacker-token',
          cookie: 'session=attacker-cookie',
          'x-household-id': 'attacker-household',
        },
        bodyText: JSON.stringify({
          operation: 'read_ledger',
          payload: {
            actor: {
              subjectId: 'attacker-subject',
              householdId: 'attacker-household',
            },
          },
        }),
      });

      strictEqual(response.statusCode, 400);
      deepStrictEqual(JSON.parse(response.bodyText), {
        ok: false,
        error: { code: 'invalid_request' },
        requestId: 'trusted-context-request-body',
      });
      strictEqual(fixture.calls.length, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('request IDs come only from the host session', async () => {
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => accountingVerifiedSession('request-id'),
    });

    const context = await resolver({
      ...trustedSessionRequestInfo,
      headers: {
        ...trustedSessionRequestInfo.headers,
        'x-request-id': 'attacker-request-id',
      },
    });

    strictEqual(context.requestId, 'trusted-context-request-request-id');
  });
});

describe('request isolation and B009 rejection behavior', () => {
  test('sequential and concurrent calls retain no session or request state', async () => {
    const requestA: AccountingHttpRequestInfo = {
      ...trustedSessionRequestInfo,
      path: '/request-a',
    };
    const requestB: AccountingHttpRequestInfo = {
      ...trustedSessionRequestInfo,
      path: '/request-b',
    };
    const sessions = new Map<AccountingHttpRequestInfo, unknown>([
      [requestA, accountingVerifiedSession('A')],
      [requestB, accountingVerifiedSession('B')],
    ]);
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: async (requestInfo) => {
        if (requestInfo === requestA) {
          await new Promise(resolve => setImmediate(resolve));
        }
        return sessions.get(requestInfo);
      },
    });

    const sequentialA = await resolver(requestA);
    const sequentialB = await resolver(requestB);
    const [concurrentA, concurrentB] = await Promise.all([
      resolver(requestA),
      resolver(requestB),
    ]);

    strictEqual(sequentialA.actor.subjectId, 'trusted-subject-A');
    strictEqual(sequentialB.actor.subjectId, 'trusted-subject-B');
    strictEqual(concurrentA.actor.subjectId, 'trusted-subject-A');
    strictEqual(concurrentB.actor.subjectId, 'trusted-subject-B');
    strictEqual(concurrentA.requestId, 'trusted-context-request-A');
    strictEqual(concurrentB.requestId, 'trusted-context-request-B');
  });

  test('missing sessions are rejected by B009 before B008 receives any context', async () => {
    let b008Calls = 0;
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => undefined,
    });
    const { harness } = createTestNodeHttpServer({
      resolveTrustedContext: resolver,
      handleHttpRequest: async () => {
        b008Calls += 1;
        return { status: 200, headers: {}, bodyText: '{}' };
      },
    });
    const serverHarness = await harness;

    try {
      const response = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': 'application/json' },
        bodyText: READ_LEDGER_BODY,
      });

      strictEqual(response.statusCode, 500);
      deepStrictEqual(JSON.parse(response.bodyText), {
        ok: false,
        error: { code: 'internal_error' },
      });
      strictEqual(b008Calls, 0);
    } finally {
      await serverHarness.close();
    }
  });

  test('raw provider errors are sanitized by B009 before B008', async () => {
    let b008Calls = 0;
    const resolver = createAccountingTrustedSessionResolver({
      resolveVerifiedSession: () => {
        throw new Error('provider-password-and-stack');
      },
    });
    const { harness } = createTestNodeHttpServer({
      resolveTrustedContext: resolver,
      handleHttpRequest: async () => {
        b008Calls += 1;
        return { status: 200, headers: {}, bodyText: '{}' };
      },
    });
    const serverHarness = await harness;

    try {
      const response = await makeLoopbackRequest(serverHarness.url, {
        headers: { 'content-type': 'application/json' },
        bodyText: READ_LEDGER_BODY,
      });

      strictEqual(response.statusCode, 500);
      strictEqual(b008Calls, 0);
      equal(response.bodyText.includes('provider-password-and-stack'), false);
      equal(response.bodyText.includes('stack'), false);
    } finally {
      await serverHarness.close();
    }
  });
});

describe('production side-effect boundary', () => {
  test('import and construction source has no filesystem, network, environment, DB, credential, or body access', async () => {
    const sourcePath = fileURLToPath(
      new URL('../src/accounting/trusted-session-resolver.ts', import.meta.url),
    );
    const source = await readFile(sourcePath, 'utf8');
    const forbiddenPatterns = [
      /node:fs/,
      /node:http/,
      /node:https/,
      /node:net/,
      /node:tls/,
      /node:dgram/,
      /node:child_process/,
      /process\.env/,
      /\bfetch\(/,
      /\.listen\(/,
      /\bAuthorization\b/,
      /\bauthorization\b/,
      /\bCookie\b/,
      /\bcookie\b/,
      /\bbodyText\b/,
      /\bpassword\b/,
      /\btoken\b/,
      /\bdatabase\b/i,
      /\bsequelize\b/i,
      /\bprisma\b/i,
    ];

    for (const pattern of forbiddenPatterns) {
      equal(pattern.test(source), false, `unexpected production pattern ${pattern}`);
    }

    ok(source.includes('resolveVerifiedSession(requestInfo)'));
  });
});
