/** Request/response helpers shared by the inventory page and the family login pages. */
import type * as http from 'node:http';
import { TLSSocket } from 'node:tls';
import { timingSafeEqual } from 'node:crypto';

const MAX_FORM_BODY_BYTES = 16 * 1024;

export class RequestError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'RequestError';
    this.statusCode = statusCode;
  }
}

export type ExtraHeaders = Readonly<Record<string, string | readonly string[]>>;

const setExtraHeaders = (response: http.ServerResponse, headers: ExtraHeaders): void => {
  for (const [name, value] of Object.entries(headers)) response.setHeader(name, value);
};

const writeResponse = (
  response: http.ServerResponse,
  statusCode: number,
  contentType: string,
  body: string,
  extraHeaders: ExtraHeaders = {},
): void => {
  if (response.headersSent || !response.writable) return;
  response.statusCode = statusCode;
  response.sendDate = false;
  response.setHeader('content-type', contentType);
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  // Not 'no-referrer': under that policy browsers send `Origin: null` with our own
  // forms, which assertSameOriginForm rejects. Other sites still get no referrer.
  response.setHeader('referrer-policy', 'same-origin');
  response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  setExtraHeaders(response, extraHeaders);
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

export const writeHtml = (
  response: http.ServerResponse,
  statusCode: number,
  body: string,
  extraHeaders: ExtraHeaders = {},
): void => writeResponse(response, statusCode, 'text/html; charset=utf-8', body, extraHeaders);

export const writeJson = (response: http.ServerResponse, statusCode: number, body: unknown): void =>
  writeResponse(response, statusCode, 'application/json; charset=utf-8', JSON.stringify(body));

export const redirect = (
  response: http.ServerResponse,
  location: string,
  extraHeaders: ExtraHeaders = {},
): void => {
  if (response.headersSent || !response.writable) return;
  response.statusCode = 303;
  response.sendDate = false;
  response.setHeader('location', location);
  response.setHeader('cache-control', 'no-store');
  setExtraHeaders(response, extraHeaders);
  response.end();
};

export const readForm = (request: http.IncomingMessage): Promise<URLSearchParams> => new Promise((resolve, reject) => {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let oversized = false;

  request.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_FORM_BODY_BYTES) {
      oversized = true;
      chunks.length = 0;
      return;
    }
    if (!oversized) chunks.push(chunk);
  });
  request.once('aborted', () => reject(new RequestError(400, '表單還沒送完連線就中斷了，請再試一次。')));
  request.once('error', () => reject(new RequestError(400, '無法讀取表單，請再試一次。')));
  request.once('end', () => {
    if (oversized) {
      reject(new RequestError(413, '表單內容太大。'));
      return;
    }
    const contentType = request.headers['content-type']?.split(';', 1)[0]?.trim().toLowerCase();
    if (contentType !== 'application/x-www-form-urlencoded') {
      reject(new RequestError(415, '請用網頁表單送出這個操作。'));
      return;
    }
    resolve(new URLSearchParams(Buffer.concat(chunks).toString('utf8')));
  });
});

/** Every value sent under a cookie name; more than one means someone planted a copy. */
export const cookieValues = (request: http.IncomingMessage, name: string): readonly string[] => {
  const header = request.headers.cookie;
  if (header === undefined) return [];
  return header.split(';').flatMap(part => {
    const separator = part.indexOf('=');
    return separator > 0 && part.slice(0, separator).trim() === name
      ? [part.slice(separator + 1).trim()]
      : [];
  });
};

export const tokenMatches = (expected: string, candidate: string | undefined): boolean => {
  if (candidate === undefined) return false;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const candidateBytes = Buffer.from(candidate, 'utf8');
  return expectedBytes.length === candidateBytes.length
    && timingSafeEqual(expectedBytes, candidateBytes);
};

/** True when this connection itself is TLS; forwarded headers are never trusted. */
export const isTlsRequest = (request: http.IncomingMessage): boolean =>
  request.socket instanceof TLSSocket;

/** Rejects a form that a page on another site or origin submitted. */
export const assertSameOriginForm = (request: http.IncomingMessage): void => {
  const fetchSite = request.headers['sec-fetch-site'];
  if (fetchSite === 'cross-site') throw new RequestError(403, '不接受從其他網站送出的表單。');
  const origin = request.headers.origin;
  const requestHost = request.headers.host;
  if (origin !== undefined && requestHost !== undefined) {
    let parsedOrigin: URL;
    try {
      parsedOrigin = new URL(origin);
    } catch {
      throw new RequestError(403, '不接受這個來源送出的表單。');
    }
    const expectedOrigin = `${isTlsRequest(request) ? 'https' : 'http'}://${requestHost}`;
    if (parsedOrigin.origin !== expectedOrigin) {
      throw new RequestError(403, '不接受這個來源送出的表單。');
    }
  }
};
