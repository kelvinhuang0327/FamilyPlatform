import * as http from 'node:http';
import { renderMissionPage } from './mission-page.js';
import {
  generateMissionChecklistPdf,
  MISSION_EXPORT_PATH,
  MISSION_PDF_FILENAME,
  parseMissionStatePayload,
} from './mission-pdf.js';

export { MISSION_EXPORT_PATH };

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

const writePdf = (response: http.ServerResponse, body: Buffer): void => {
  response.statusCode = 200;
  response.setHeader('content-type', 'application/pdf');
  response.setHeader('content-disposition', `attachment; filename="${MISSION_PDF_FILENAME}"`);
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(body.length));
  response.end(body);
};

const MAX_REQUEST_BODY_BYTES = 512 * 1024;

const readRequestBody = (request: http.IncomingMessage): Promise<Buffer> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let tooLarge = false;

  request.on('data', (chunk: Buffer | string) => {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buffer.length;
    if (totalBytes <= MAX_REQUEST_BODY_BYTES) chunks.push(buffer);
    else tooLarge = true;
  });
  request.on('end', () => {
    if (tooLarge) reject(new Error('request-too-large'));
    else resolve(Buffer.concat(chunks));
  });
  request.on('error', reject);
});

export const serveMissionPdfExport = async (
  request: http.IncomingMessage,
  response: http.ServerResponse,
): Promise<void> => {
  if (request.method !== 'POST') {
    writeText(response, 405, 'Method Not Allowed');
    return;
  }

  const contentType = request.headers['content-type'] ?? '';
  const isJsonRequest = /^application\/json(?:\s*;|$)/i.test(contentType);
  const isFormRequest = /^application\/x-www-form-urlencoded(?:\s*;|$)/i.test(contentType);
  if (!isJsonRequest && !isFormRequest) {
    writeText(response, 415, 'Mission export requires a structured session state.');
    return;
  }

  try {
    const requestBody = await readRequestBody(request);
    const payloadText = isJsonRequest
      ? requestBody.toString('utf8')
      : new URLSearchParams(requestBody.toString('utf8')).get('missionState') ?? '';
    const payload: unknown = JSON.parse(payloadText);
    const state = parseMissionStatePayload(payload);
    if (state === null) {
      writeText(response, 400, 'Invalid Mission session state.');
      return;
    }
    writePdf(response, generateMissionChecklistPdf(state));
  } catch {
    writeText(response, 400, 'Invalid Mission session state.');
  }
};

export const createMissionServer = (): http.Server => http.createServer((request, response) => {
  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  if (requestUrl.pathname === MISSION_EXPORT_PATH) {
    void serveMissionPdfExport(request, response);
    return;
  }

  if (request.method !== 'GET') {
    writeText(response, 405, 'Method Not Allowed');
    return;
  }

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
