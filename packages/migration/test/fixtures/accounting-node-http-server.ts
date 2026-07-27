import * as http from 'node:http';
import * as net from 'node:net';
import type { AccountingRequestContext } from '@family-platform/domain';
import { handleAccountingHttpRequest } from '../../src/accounting/http-adapter.js';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
  CreateAccountingNodeHttpServerOptions,
} from '../../src/accounting/node-http-server.js';
import { createAccountingNodeHttpServer } from '../../src/accounting/node-http-server.js';
import { createAccountingRequestFixture, requestContext } from './accounting-request-adapter.js';

export const defaultTestContext: AccountingRequestContext = requestContext('req-test-123');

export interface TestServerHarness {
  readonly server: http.Server;
  readonly url: string;
  readonly port: number;
  readonly close: () => Promise<void>;
}

export interface TestServerBundle {
  readonly harness: Promise<TestServerHarness>;
  readonly fixture: ReturnType<typeof createAccountingRequestFixture>;
  readonly resolverCalls: AccountingHttpRequestInfo[];
}

export function createTestNodeHttpServer(
  overrides: Partial<CreateAccountingNodeHttpServerOptions> = {},
): TestServerBundle {
  const fixture = createAccountingRequestFixture();
  const resolverCalls: AccountingHttpRequestInfo[] = [];

  const defaultResolver: AccountingTrustedContextResolver = (info) => {
    resolverCalls.push(info);
    return defaultTestContext;
  };

  const options: CreateAccountingNodeHttpServerOptions = {
    resolveTrustedContext: overrides.resolveTrustedContext ?? defaultResolver,
    handleHttpRequest:
      overrides.handleHttpRequest
      ?? ((context, request) => handleAccountingHttpRequest(fixture.workflow, context, request)),
    maxBodyBytes: overrides.maxBodyBytes ?? 1024,
  };

  const server = createAccountingNodeHttpServer(options);

  const harness = new Promise<TestServerHarness>((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (address === null || typeof address === 'string') {
        reject(new Error('Failed to obtain server address.'));
        return;
      }
      const port = address.port;
      resolve({
        server,
        url: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise<void>((res, rej) => {
          server.close((err) => (err ? rej(err) : res()));
        }),
      });
    });
  });

  return { harness, fixture, resolverCalls };
}

export interface LoopbackResponse {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly bodyText: string;
}

export function makeLoopbackRequest(
  url: string,
  options: {
    readonly method?: string;
    readonly path?: string;
    readonly headers?: Readonly<Record<string, string | readonly string[]>>;
    readonly bodyText?: string;
  } = {},
): Promise<LoopbackResponse> {
  return new Promise((resolve, reject) => {
    const target = new URL(options.path ?? '/v1/accounting/migration', url);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method: options.method ?? 'POST',
        headers: options.headers as http.OutgoingHttpHeaders | undefined,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            bodyText: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    req.on('error', reject);
    if (options.bodyText !== undefined) req.write(options.bodyText);
    req.end();
  });
}

export interface RawSocketResponse {
  readonly raw: string;
  readonly closedWithoutResponse: boolean;
}

export function sendRawRequest(
  port: number,
  writes: readonly (string | (() => void))[],
): Promise<RawSocketResponse> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      const runNext = (index: number): void => {
        if (index >= writes.length) return;
        const step = writes[index];
        if (typeof step === 'function') {
          step();
        } else if (step !== undefined) {
          socket.write(step);
        }
        setTimeout(() => runNext(index + 1), 20);
      };
      runNext(0);
    });

    let raw = '';
    socket.on('data', (chunk: Buffer) => {
      raw += chunk.toString('utf8');
    });
    socket.on('error', () => {
      resolve({ raw, closedWithoutResponse: raw.length === 0 });
    });
    socket.on('close', () => {
      resolve({ raw, closedWithoutResponse: raw.length === 0 });
    });

    setTimeout(() => {
      socket.destroy();
      reject(new Error('sendRawRequest timed out'));
    }, 5000);
  });
}

export function connectRawSocket(port: number): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => resolve(socket));
    socket.on('error', reject);
  });
}
