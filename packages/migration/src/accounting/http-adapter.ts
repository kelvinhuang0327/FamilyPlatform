import type {
  AccountingHttpHeaderValue,
  AccountingHttpRequest,
  AccountingHttpResponse,
  AccountingRequestContext,
  AccountingRequestErrorCode,
} from '@family-platform/domain';
import type { AccountingRequestWorkflow } from './request-adapter.js';
import { handleAccountingRequest } from './request-adapter.js';

const ACCOUNTING_HTTP_PATH = '/v1/accounting/migration';

const CONTENT_TYPE_PATTERN = /^\s*application\/json\s*(;\s*charset\s*=\s*utf-8\s*)?$/i;

const ERROR_STATUS: Readonly<Record<AccountingRequestErrorCode, number>> = {
  invalid_request: 400,
  access_denied: 403,
  resource_unavailable: 404,
  operation_conflict: 409,
  service_unavailable: 503,
  internal_error: 500,
};

const RESPONSE_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
} as const;

type PlainObject = Record<PropertyKey, unknown>;

const isPlainObject = (value: unknown): value is PlainObject => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasExactKeys = (value: PlainObject, expected: readonly string[]): boolean => {
  const keys = Reflect.ownKeys(value);
  return keys.length === expected.length
    && keys.every(key => typeof key === 'string' && expected.includes(key));
};

const isValidHeaderValue = (value: unknown): value is AccountingHttpHeaderValue =>
  value === undefined
  || typeof value === 'string'
  || (Array.isArray(value) && value.every(item => typeof item === 'string'));

const isValidHeaders = (
  value: unknown,
): value is Readonly<Record<string, AccountingHttpHeaderValue>> =>
  isPlainObject(value)
  && Reflect.ownKeys(value).every(key => typeof key === 'string' && isValidHeaderValue(value[key]));

const isValidHttpRequest = (value: unknown): value is AccountingHttpRequest =>
  isPlainObject(value)
  && hasExactKeys(value, ['method', 'path', 'headers', 'bodyText'])
  && typeof value.method === 'string'
  && typeof value.path === 'string'
  && typeof value.bodyText === 'string'
  && isValidHeaders(value.headers);

const hasValidContentType = (
  headers: Readonly<Record<string, AccountingHttpHeaderValue>>,
): boolean => {
  const matchingKeys = Reflect.ownKeys(headers)
    .filter((key): key is string => typeof key === 'string' && key.toLowerCase() === 'content-type');
  if (matchingKeys.length !== 1) return false;
  const value = headers[matchingKeys[0] as string];
  return typeof value === 'string' && CONTENT_TYPE_PATTERN.test(value);
};

type TransportFailureBody =
  | { readonly ok: false; readonly error: { readonly code: AccountingRequestErrorCode } }
  | {
      readonly ok: false;
      readonly error: { readonly code: AccountingRequestErrorCode };
      readonly requestId: string;
    };

const transportFailure = (
  code: AccountingRequestErrorCode,
  requestId: string | undefined,
): TransportFailureBody =>
  requestId === undefined ? { ok: false, error: { code } } : { ok: false, error: { code }, requestId };

const jsonResponse = (
  status: number,
  body: unknown,
  extraHeaders?: Readonly<Record<string, string>>,
): AccountingHttpResponse => ({
  status,
  headers: extraHeaders === undefined ? RESPONSE_HEADERS : { ...RESPONSE_HEADERS, ...extraHeaders },
  bodyText: JSON.stringify(body),
});

export async function handleAccountingHttpRequest(
  workflow: AccountingRequestWorkflow,
  context: AccountingRequestContext,
  request: unknown,
): Promise<AccountingHttpResponse> {
  let trustedRequestId: string | undefined;

  try {
    trustedRequestId = context?.requestId;

    if (!isValidHttpRequest(request)) {
      return jsonResponse(400, transportFailure('invalid_request', trustedRequestId));
    }

    if (request.path !== ACCOUNTING_HTTP_PATH) {
      return jsonResponse(404, transportFailure('resource_unavailable', trustedRequestId));
    }

    if (request.method !== 'POST') {
      return jsonResponse(
        405,
        transportFailure('invalid_request', trustedRequestId),
        { allow: 'POST' },
      );
    }

    if (!hasValidContentType(request.headers)) {
      return jsonResponse(415, transportFailure('invalid_request', trustedRequestId));
    }

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(request.bodyText);
    } catch {
      return jsonResponse(400, transportFailure('invalid_request', trustedRequestId));
    }

    const result = await handleAccountingRequest(workflow, context, parsedBody);
    return result.ok
      ? jsonResponse(200, result)
      : jsonResponse(ERROR_STATUS[result.error.code], result);
  } catch {
    return jsonResponse(500, transportFailure('internal_error', trustedRequestId));
  }
}
