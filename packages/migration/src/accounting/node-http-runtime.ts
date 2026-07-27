import * as http from 'node:http';
import * as net from 'node:net';

export type AccountingNodeHttpRuntimeState =
  | 'idle'
  | 'starting'
  | 'listening'
  | 'stopping'
  | 'stopped';

export interface CreateAccountingNodeHttpRuntimeOptions {
  readonly createServer: () => http.Server;
  readonly host: string;
  readonly port: number;
  readonly shutdownTimeoutMs: number;
}

export type AccountingNodeHttpRuntimeStartResult =
  | { readonly status: 'started' | 'already_started'; readonly host: string; readonly port: number }
  | { readonly status: 'start_failed' | 'lifecycle_closed' };

export interface AccountingNodeHttpRuntimeStopResult {
  readonly status: 'stopped' | 'already_stopped';
  readonly forcedSocketCount: number;
}

export interface AccountingNodeHttpRuntime {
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

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const isValidPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 65535;

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function createAccountingNodeHttpRuntime(
  options: CreateAccountingNodeHttpRuntimeOptions,
): AccountingNodeHttpRuntime {
  if (!isPlainObject(options)) {
    throw new TypeError('createAccountingNodeHttpRuntime: options must be a plain object.');
  }

  const { createServer, host, port, shutdownTimeoutMs } = options;

  if (typeof createServer !== 'function') {
    throw new TypeError('createAccountingNodeHttpRuntime: createServer must be a function.');
  }
  if (!isNonEmptyString(host)) {
    throw new TypeError('createAccountingNodeHttpRuntime: host must be a non-empty string.');
  }
  if (!isValidPort(port)) {
    throw new TypeError('createAccountingNodeHttpRuntime: port must be an integer from 0 through 65535.');
  }
  if (!isPositiveSafeInteger(shutdownTimeoutMs)) {
    throw new TypeError('createAccountingNodeHttpRuntime: shutdownTimeoutMs must be a positive safe integer.');
  }

  const server = createServer();
  if (
    server === null ||
    typeof server !== 'object' ||
    typeof server.listen !== 'function' ||
    typeof server.close !== 'function'
  ) {
    throw new TypeError('createAccountingNodeHttpRuntime: createServer must return a Node HTTP server.');
  }

  let state: AccountingNodeHttpRuntimeState = 'idle';
  let boundHost = host;
  let boundPort = port;

  const trackedSockets = new Set<net.Socket>();

  server.on('connection', (socket: net.Socket) => {
    trackedSockets.add(socket);
    socket.once('close', () => {
      trackedSockets.delete(socket);
    });
  });

  let startPromise: Promise<AccountingNodeHttpRuntimeStartResult> | null = null;
  let stopPromise: Promise<AccountingNodeHttpRuntimeStopResult> | null = null;

  const executeStopSequence = (): Promise<AccountingNodeHttpRuntimeStopResult> => {
    state = 'stopping';
    return new Promise<AccountingNodeHttpRuntimeStopResult>((resolve) => {
      let settled = false;
      let forcedCount = 0;
      let shutdownTimer: NodeJS.Timeout | undefined = undefined;

      const finalize = (forced: number) => {
        if (settled) return;
        settled = true;
        if (shutdownTimer !== undefined) {
          clearTimeout(shutdownTimer);
          shutdownTimer = undefined;
        }
        trackedSockets.clear();
        state = 'stopped';
        resolve({
          status: 'stopped',
          forcedSocketCount: forced,
        });
      };

      shutdownTimer = setTimeout(() => {
        forcedCount = trackedSockets.size;
        for (const socket of trackedSockets) {
          try {
            socket.destroy();
          } catch {
            // ignore
          }
        }
      }, shutdownTimeoutMs);

      try {
        server.close(() => {
          finalize(forcedCount);
        });
      } catch {
        finalize(forcedCount);
      }
    });
  };

  const start = (): Promise<AccountingNodeHttpRuntimeStartResult> => {
    if (state === 'listening') {
      return Promise.resolve({
        status: 'already_started',
        host: boundHost,
        port: boundPort,
      });
    }

    if (state === 'starting' && startPromise !== null) {
      return startPromise;
    }

    if (state === 'stopping' || state === 'stopped') {
      return Promise.resolve({ status: 'lifecycle_closed' });
    }

    state = 'starting';

    startPromise = new Promise<AccountingNodeHttpRuntimeStartResult>((resolve) => {
      let settled = false;

      const onError = (_err: unknown) => {
        if (settled) return;
        settled = true;
        state = 'stopped';
        try {
          server.close();
        } catch {
          // ignore
        }
        for (const socket of trackedSockets) {
          try {
            socket.destroy();
          } catch {
            // ignore
          }
        }
        trackedSockets.clear();
        resolve({ status: 'start_failed' });
      };

      server.once('error', onError);

      server.listen(port, host, () => {
        if (settled) return;
        settled = true;
        server.removeListener('error', onError);

        const addr = server.address();
        if (addr !== null && typeof addr === 'object') {
          boundPort = addr.port;
          boundHost = host;
        }

        state = 'listening';
        resolve({
          status: 'started',
          host: boundHost,
          port: boundPort,
        });
      });
    });

    return startPromise;
  };

  const stop = (): Promise<AccountingNodeHttpRuntimeStopResult> => {
    if (state === 'idle') {
      state = 'stopped';
      return Promise.resolve({ status: 'stopped', forcedSocketCount: 0 });
    }

    if (state === 'stopped') {
      return Promise.resolve({ status: 'already_stopped', forcedSocketCount: 0 });
    }

    if (stopPromise !== null) {
      return stopPromise;
    }

    if (state === 'starting') {
      stopPromise = (async (): Promise<AccountingNodeHttpRuntimeStopResult> => {
        if (startPromise !== null) {
          await startPromise.catch(() => undefined);
        }
        if ((state as AccountingNodeHttpRuntimeState) === 'listening') {
          return executeStopSequence();
        }
        return { status: 'stopped', forcedSocketCount: 0 };
      })();
      return stopPromise;
    }

    stopPromise = executeStopSequence();
    return stopPromise;
  };

  const getState = (): AccountingNodeHttpRuntimeState => state;

  return {
    start,
    stop,
    getState,
  };
}
