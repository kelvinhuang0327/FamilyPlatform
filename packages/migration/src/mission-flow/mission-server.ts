import * as http from 'node:http';
import { renderMissionPage } from './mission-page.js';

export const MISSION_PATH = '/mission';

export interface MissionServerOptions {
  readonly host?: string;
  readonly port?: number;
}

export interface StartedMissionServer {
  readonly server: http.Server;
  readonly baseUrl: string;
}

const writeHtml = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writeText = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

export const createMissionServer = (): http.Server => http.createServer((request, response) => {
  if (request.method !== 'GET') {
    writeText(response, 405, 'Method Not Allowed');
    return;
  }

  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname === MISSION_PATH) {
    writeHtml(response, 200, renderMissionPage());
    return;
  }

  writeText(response, 404, 'Not Found');
});

export const startMissionServer = async (
  options: MissionServerOptions = {},
): Promise<StartedMissionServer> => {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const server = createMissionServer();

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Mission server did not expose a TCP address.');
  }

  return { server, baseUrl: `http://${host}:${address.port}` };
};

const parsePort = (args: readonly string[]): number => {
  const portIndex = args.indexOf('--port');
  const value = portIndex >= 0 ? args[portIndex + 1] : undefined;
  const port = value === undefined ? 4173 : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected --port to be an integer from 0 to 65535.');
  }
  return port;
};

const main = async (): Promise<void> => {
  const started = await startMissionServer({ port: parsePort(process.argv.slice(2)) });
  console.log(`Mission server listening at ${started.baseUrl}${MISSION_PATH}`);
  const shutdown = (): void => {
    started.server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
