import * as http from 'node:http';
import * as net from 'node:net';
import { handleAccountingHttpRequest } from '../../src/accounting/http-adapter.js';
import type { CreateAccountingNodeHttpRuntimeOptions } from '../../src/accounting/node-http-runtime.js';
import { createAccountingNodeHttpRuntime } from '../../src/accounting/node-http-runtime.js';
import type {
  AccountingHttpContractHandler,
  AccountingTrustedContextResolver,
} from '../../src/accounting/node-http-server.js';
import { createAccountingNodeHttpServer } from '../../src/accounting/node-http-server.js';
import { createAccountingRequestFixture, requestContext } from './accounting-request-adapter.js';

export interface TestRuntimeFixtureBundle {
  readonly createServerCalls: number;
  readonly fixture: ReturnType<typeof createAccountingRequestFixture>;
  readonly options: CreateAccountingNodeHttpRuntimeOptions;
  readonly runtime: ReturnType<typeof createAccountingNodeHttpRuntime>;
  /** The server the default factory built, so tests can await its socket events instead of sleeping. */
  readonly server: http.Server | undefined;
}

export interface CreateTestRuntimeFixtureOverrides extends Partial<CreateAccountingNodeHttpRuntimeOptions> {
  readonly resolveTrustedContext?: AccountingTrustedContextResolver;
  readonly handleHttpRequest?: AccountingHttpContractHandler;
  readonly maxBodyBytes?: number;
}

export function createTestRuntimeFixture(
  overrides: CreateTestRuntimeFixtureOverrides = {},
): TestRuntimeFixtureBundle {
  let createServerCalls = 0;
  let server: http.Server | undefined;
  const fixture = createAccountingRequestFixture();
  const testContext = requestContext('req-runtime-test-123');

  const defaultCreateServer = (): http.Server => {
    createServerCalls += 1;
    server = createAccountingNodeHttpServer({
      resolveTrustedContext: overrides.resolveTrustedContext ?? (() => testContext),
      handleHttpRequest:
        overrides.handleHttpRequest ??
        ((context, req) => handleAccountingHttpRequest(fixture.workflow, context, req)),
      maxBodyBytes: overrides.maxBodyBytes ?? 1024,
    });
    return server;
  };

  const options: CreateAccountingNodeHttpRuntimeOptions = {
    createServer: overrides.createServer ?? defaultCreateServer,
    host: overrides.host ?? '127.0.0.1',
    port: overrides.port ?? 0,
    shutdownTimeoutMs: overrides.shutdownTimeoutMs ?? 100,
  };

  const runtime = createAccountingNodeHttpRuntime(options);

  return {
    get createServerCalls() {
      return createServerCalls;
    },
    fixture,
    options,
    runtime,
    get server() {
      return server;
    },
  };
}

export interface HangingTrustedContextResolver {
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
  /**
   * Settles once the server has read a whole request and is waiting on the trusted context,
   * i.e. the connection is accepted and has a request in flight that never completes.
   */
  readonly requestInFlight: Promise<void>;
}

export function createHangingTrustedContextResolver(): HangingTrustedContextResolver {
  let markInFlight: () => void = () => undefined;
  const requestInFlight = new Promise<void>((resolve) => {
    markInFlight = resolve;
  });
  return {
    resolveTrustedContext: () => {
      markInFlight();
      return new Promise<never>(() => {});
    },
    requestInFlight,
  };
}

export function connectAndHoldSocket(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write('POST /v1/accounting/migration HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{"op":');
      resolve(socket);
    });
    socket.on('error', reject);
  });
}

export interface RuntimeHttpResponse {
  readonly statusCode: number;
  readonly bodyText: string;
}

export function makeRuntimeHttpRequest(
  port: number,
  path = '/v1/accounting/migration',
  bodyText = JSON.stringify({ operation: 'read_ledger', payload: {} }),
): Promise<RuntimeHttpResponse> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(bodyText, 'utf8')),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.on('error', reject);
    req.write(bodyText);
    req.end();
  });
}
