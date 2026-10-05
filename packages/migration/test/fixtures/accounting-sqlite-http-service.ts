import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as http from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { after, type TestContext } from 'node:test';
import type {
  AccountingAuthorizationPort,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import {
  createAccountingSqliteHttpService,
  type AccountingSqliteHttpService,
  type AccountingVerifiedSession,
  type CreateAccountingSqliteHttpServiceOptions,
} from '../../src/index.js';

export const SQLITE_HTTP_SERVICE_TEST_ROOT = mkdtempSync(join(tmpdir(), 'fp2-b015-sqlite-service-'));

after(async () => {
  await rm(SQLITE_HTTP_SERVICE_TEST_ROOT, { force: true, recursive: true });
});

export const sqliteHttpServiceHouseholdId = 'household-sqlite-http-service';

export const sqliteHttpServiceAuthorizationEpoch = 'authorization-epoch-sqlite-http-service';

export const sqliteHttpServiceVerifiedSession: AccountingVerifiedSession = {
  subjectId: 'subject-sqlite-http-service',
  actor: {
    subjectId: 'subject-sqlite-http-service',
    householdId: sqliteHttpServiceHouseholdId,
  },
  authorizedHouseholdId: sqliteHttpServiceHouseholdId,
  authorizationEpoch: sqliteHttpServiceAuthorizationEpoch,
  active: true,
  revoked: false,
  requestId: 'request-sqlite-http-service',
};

const authorization: AccountingAuthorizationPort = {
  authorize: request =>
    request.subjectId === sqliteHttpServiceVerifiedSession.subjectId
      && request.householdId === sqliteHttpServiceHouseholdId
      ? 'allow'
      : 'deny',
};

const clock: Clock = {
  now: () => 1_785_283_200_000,
};

const createSessionIdGenerator = (): AccountingSessionIdGenerator => {
  let nextId = 1;
  return {
    generate: () => `sqlite-http-session-${nextId++}`,
  };
};

export interface AccountingSqliteHttpServiceFixture {
  readonly databasePath: string;
  openService(
    overrides?: Partial<CreateAccountingSqliteHttpServiceOptions>,
  ): AccountingSqliteHttpService;
}

export async function createAccountingSqliteHttpServiceFixture(
  testContext: TestContext,
): Promise<AccountingSqliteHttpServiceFixture> {
  await mkdir(SQLITE_HTTP_SERVICE_TEST_ROOT, { recursive: true });
  const directory = await mkdtemp(join(SQLITE_HTTP_SERVICE_TEST_ROOT, 'case-'));
  const services = new Set<AccountingSqliteHttpService>();
  const databasePath = join(directory, 'accounting.sqlite');

  testContext.after(async () => {
    for (const service of services) await service.stop();
    await rm(directory, { force: true, recursive: true });
  });

  return {
    databasePath,
    openService(overrides = {}) {
      const service = createAccountingSqliteHttpService({
        databaseFilePath: overrides.databaseFilePath ?? databasePath,
        authorization: overrides.authorization ?? authorization,
        clock: overrides.clock ?? clock,
        sessionIdGenerator: overrides.sessionIdGenerator ?? createSessionIdGenerator(),
        sessionTtlMs: overrides.sessionTtlMs ?? 5 * 60 * 1000,
        resolveVerifiedSession:
          overrides.resolveVerifiedSession
          ?? (() => structuredClone(sqliteHttpServiceVerifiedSession)),
        maxBodyBytes: overrides.maxBodyBytes ?? 32_768,
        host: overrides.host ?? '127.0.0.1',
        port: overrides.port ?? 0,
        shutdownTimeoutMs: overrides.shutdownTimeoutMs ?? 1_000,
      });
      services.add(service);
      return service;
    },
  };
}

export interface SqliteHttpServiceResponse {
  readonly statusCode: number;
  readonly body: unknown;
}

export function makeSqliteHttpServiceRequest(
  port: number,
  operation: string,
  payload: unknown,
): Promise<SqliteHttpServiceResponse> {
  const bodyText = JSON.stringify({ operation, payload });

  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: '/v1/accounting/migration',
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(bodyText, 'utf8')),
          connection: 'close',
        },
      },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () => {
          try {
            resolve({
              statusCode: response.statusCode ?? 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
            });
          } catch (error) {
            reject(error);
          }
        });
      },
    );

    request.on('error', reject);
    request.end(bodyText);
  });
}
