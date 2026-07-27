import * as http from 'node:http';
import type {
  AccountingHttpHeaderValue,
  AccountingHttpRequest,
  AccountingHttpResponse,
  AccountingRequestContext,
} from '@family-platform/domain';

export interface AccountingHttpRequestInfo {
  readonly method: string;
  readonly path: string;
  readonly headers: Readonly<Record<string, AccountingHttpHeaderValue>>;
}

export interface AccountingTrustedContextResolver {
  (requestInfo: AccountingHttpRequestInfo): Promise<AccountingRequestContext> | AccountingRequestContext;
}

export interface AccountingHttpContractHandler {
  (
    context: AccountingRequestContext,
    request: AccountingHttpRequest,
  ): Promise<AccountingHttpResponse>;
}

export interface CreateAccountingNodeHttpServerOptions {
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
  readonly handleHttpRequest: AccountingHttpContractHandler;
  readonly maxBodyBytes: number;
}

type PlainObject = Record<PropertyKey, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const isPositiveSafeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

const reconstructHeaders = (
  rawHeaders: readonly string[],
): Record<string, AccountingHttpHeaderValue> => {
  const result: Record<string, string | string[]> = {};

  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    const value = rawHeaders[i + 1];
    if (name === undefined || value === undefined) continue;

    const existing = result[name];
    if (existing === undefined) {
      result[name] = value;
    } else if (Array.isArray(existing)) {
      existing.push(value);
    } else {
      result[name] = [existing, value];
    }
  }

  return result;
};

const sendSanitizedError = (
  res: http.ServerResponse,
  status: number,
  code: 'invalid_request' | 'internal_error',
): void => {
  if (res.headersSent || !res.writable) return;

  const bodyText = JSON.stringify({ ok: false, error: { code } });

  res.statusCode = status;
  res.sendDate = false;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.setHeader('connection', 'close');
  res.setHeader('content-length', String(Buffer.byteLength(bodyText, 'utf8')));
  res.end(bodyText);
};

const sendContractResponse = (
  res: http.ServerResponse,
  response: AccountingHttpResponse,
): void => {
  if (res.headersSent || !res.writable) return;

  res.statusCode = response.status;
  res.sendDate = false;
  for (const [name, value] of Object.entries(response.headers)) {
    res.setHeader(name, value);
  }
  res.setHeader('content-length', String(Buffer.byteLength(response.bodyText, 'utf8')));
  res.end(response.bodyText);
};

export function createAccountingNodeHttpServer(
  options: CreateAccountingNodeHttpServerOptions,
): http.Server {
  if (!isPlainObject(options)) {
    throw new TypeError('createAccountingNodeHttpServer: options must be a plain object.');
  }

  const { resolveTrustedContext, handleHttpRequest, maxBodyBytes } = options;

  if (typeof resolveTrustedContext !== 'function') {
    throw new TypeError('createAccountingNodeHttpServer: resolveTrustedContext must be a function.');
  }
  if (typeof handleHttpRequest !== 'function') {
    throw new TypeError('createAccountingNodeHttpServer: handleHttpRequest must be a function.');
  }
  if (!isPositiveSafeInteger(maxBodyBytes)) {
    throw new TypeError('createAccountingNodeHttpServer: maxBodyBytes must be a positive safe integer.');
  }

  return http.createServer((req, res) => {
    const method = req.method ?? '';
    const path = req.url ?? '';
    const headers = reconstructHeaders(req.rawHeaders);

    let settled = false;
    let totalBytes = 0;
    const chunks: Buffer[] = [];

    const rejectOversized = (): void => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      sendSanitizedError(res, 413, 'invalid_request');
    };

    const declaredLength = req.headers['content-length'];
    if (typeof declaredLength === 'string') {
      const parsedLength = Number(declaredLength);
      if (Number.isFinite(parsedLength) && parsedLength > maxBodyBytes) {
        rejectOversized();
        return;
      }
    }

    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      totalBytes += chunk.length;
      if (totalBytes > maxBodyBytes) {
        rejectOversized();
        return;
      }
      chunks.push(chunk);
    });

    req.on('aborted', () => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
    });

    req.on('error', () => {
      if (settled) return;
      settled = true;
      chunks.length = 0;
      sendSanitizedError(res, 500, 'internal_error');
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;

      const bodyText = Buffer.concat(chunks).toString('utf8');
      const request: AccountingHttpRequest = { method, path, headers, bodyText };

      void (async (): Promise<void> => {
        let context: AccountingRequestContext;
        try {
          context = await resolveTrustedContext({ method, path, headers });
        } catch {
          sendSanitizedError(res, 500, 'internal_error');
          return;
        }

        try {
          const response = await handleHttpRequest(context, request);
          sendContractResponse(res, response);
        } catch {
          sendSanitizedError(res, 500, 'internal_error');
        }
      })();
    });
  });
}
