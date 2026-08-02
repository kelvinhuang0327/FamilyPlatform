import type {
  AccountingAuthorizationPort,
  AccountingSessionIdGenerator,
  Clock,
} from '@family-platform/domain';
import { createAccountingMigrationApplication } from './composition.js';
import { handleAccountingHttpRequest } from './http-adapter.js';
import { createAccountingNodeHttpServer } from './node-http-server.js';
import {
  createAccountingNodeHttpRuntime,
  type AccountingNodeHttpRuntimeStartResult,
  type AccountingNodeHttpRuntimeState,
  type AccountingNodeHttpRuntimeStopResult,
} from './node-http-runtime.js';
import { createAccountingMigrationSessionWorkflow } from './session-workflow.js';
import { SqliteAccountingMigrationRepository } from './sqlite-migration-repository.js';
import {
  createAccountingTrustedSessionResolver,
  type ResolveAccountingVerifiedSession,
} from './trusted-session-resolver.js';

export interface CreateAccountingSqliteHttpServiceOptions {
  readonly databaseFilePath: string;
  readonly authorization: AccountingAuthorizationPort;
  readonly clock: Clock;
  readonly sessionIdGenerator: AccountingSessionIdGenerator;
  readonly sessionTtlMs: number;
  readonly resolveVerifiedSession: ResolveAccountingVerifiedSession;
  readonly maxBodyBytes: number;
  readonly host: string;
  readonly port: number;
  readonly shutdownTimeoutMs: number;
}

export interface AccountingSqliteHttpService {
  start(): Promise<AccountingNodeHttpRuntimeStartResult>;
  stop(): Promise<AccountingNodeHttpRuntimeStopResult>;
  getState(): AccountingNodeHttpRuntimeState;
}

type PlainObject = Record<PropertyKey, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

export function createAccountingSqliteHttpService(
  options: CreateAccountingSqliteHttpServiceOptions,
): AccountingSqliteHttpService {
  if (!isPlainObject(options)) {
    throw new TypeError('createAccountingSqliteHttpService: options must be a plain object.');
  }

  const {
    databaseFilePath,
    authorization,
    clock,
    sessionIdGenerator,
    sessionTtlMs,
    resolveVerifiedSession,
    maxBodyBytes,
    host,
    port,
    shutdownTimeoutMs,
  } = options;

  const repository = new SqliteAccountingMigrationRepository(databaseFilePath);

  try {
    const service = createAccountingMigrationApplication({
      authorization,
      repository,
      clock,
    });
    const workflow = createAccountingMigrationSessionWorkflow({
      service,
      sessionRepository: repository,
      authorization,
      clock,
      sessionIdGenerator,
      sessionTtlMs,
    });
    const resolveTrustedContext = createAccountingTrustedSessionResolver({
      resolveVerifiedSession,
    });
    const runtime = createAccountingNodeHttpRuntime({
      createServer: () => createAccountingNodeHttpServer({
        resolveTrustedContext,
        handleHttpRequest: (context, request) =>
          handleAccountingHttpRequest(workflow, context, request),
        maxBodyBytes,
      }),
      host,
      port,
      shutdownTimeoutMs,
    });

    let inFlightStop: Promise<AccountingNodeHttpRuntimeStopResult> | null = null;

    const stop = (): Promise<AccountingNodeHttpRuntimeStopResult> => {
      if (inFlightStop !== null) return inFlightStop;

      inFlightStop = (async () => {
        try {
          return await runtime.stop();
        } finally {
          repository.close();
        }
      })();
      void inFlightStop.then(
        () => {
          inFlightStop = null;
        },
        () => {
          inFlightStop = null;
        },
      );
      return inFlightStop;
    };

    const start = (): Promise<AccountingNodeHttpRuntimeStartResult> => {
      if (runtime.getState() === 'idle') repository.purgeExpired(clock.now());
      return runtime.start();
    };

    return {
      start,
      stop,
      getState: () => runtime.getState(),
    };
  } catch (error) {
    repository.close();
    throw error;
  }
}
