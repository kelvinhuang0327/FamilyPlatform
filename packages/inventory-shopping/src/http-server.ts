import { randomBytes, timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';
import { fileURLToPath } from 'node:url';
import type { Clock } from '@family-platform/domain';
import { renderInventoryShoppingPage, type InventoryShoppingPageFilters } from './page.js';
import {
  InventoryShoppingError,
  createInventoryShoppingService,
  type InventoryItemInput,
  type InventoryShoppingService,
  type ShoppingListFilterStatus,
} from './service.js';
import {
  SqliteInventoryShoppingRepository,
  type InventoryShoppingRepository,
} from './repository.js';
import {
  authorizeInventoryShopping,
  createLoopbackDemoSessionResolver,
  resolveTrustedSession,
  type InventoryShoppingAuditAction,
  type InventoryShoppingAuditSink,
  type InventoryShoppingTrustedSession,
  type ResolveInventoryShoppingTrustedSession,
} from './trusted-session.js';

export const INVENTORY_SHOPPING_PATH = '/inventory-shopping';
const MAX_FORM_BODY_BYTES = 16 * 1024;
/** F4: double-submit CSRF cookie; the same token rides in every POST form. */
export const INVENTORY_SHOPPING_CSRF_COOKIE = 'inventory_shopping_csrf';
export const INVENTORY_SHOPPING_CSRF_FIELD = 'csrfToken';
const DEFAULT_HOUSEHOLD_ID = 'local-household';
const DEFAULT_DATABASE_FILE_PATH = fileURLToPath(
  new URL('../../../.runtime/inventory-shopping/inventory-shopping.sqlite', import.meta.url),
);

export interface InventoryShoppingServerOptions {
  /**
   * Household for the loopback demo session, used only when no
   * `resolveTrustedSession` is injected. Mutually exclusive with it: with
   * a real resolver the session alone decides the household.
   */
  readonly householdId?: string;
  /**
   * F3: host-provided trusted session resolver. When set, every page read
   * and write requires a valid session; the session's household replaces
   * any fixed household and client-supplied household values that differ
   * are denied. When unset, a loopback demo session (local editor) is
   * used — only safe while bound to loopback.
   */
  readonly resolveTrustedSession?: ResolveInventoryShoppingTrustedSession;
  /** Receives write outcomes and denied requests. Must not throw. */
  readonly auditLog?: InventoryShoppingAuditSink;
  readonly databaseFilePath?: string;
  readonly repository?: InventoryShoppingRepository;
  readonly clock?: Clock;
  readonly idGenerator?: () => string;
  readonly host?: string;
  readonly port?: number;
}

export interface StartedInventoryShoppingServer {
  readonly server: http.Server;
  readonly baseUrl: string;
  close(): Promise<void>;
}

export type InventoryShoppingUserSurfaceOptions = Omit<InventoryShoppingServerOptions, 'host' | 'port'>;

export interface InventoryShoppingUserSurface {
  handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void>;
  close(): void;
}

class RequestError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'RequestError';
    this.statusCode = statusCode;
  }
}

const writeResponse = (
  response: http.ServerResponse,
  statusCode: number,
  contentType: string,
  body: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void => {
  if (response.headersSent || !response.writable) return;
  response.statusCode = statusCode;
  response.sendDate = false;
  response.setHeader('content-type', contentType);
  response.setHeader('cache-control', 'no-store');
  response.setHeader('x-content-type-options', 'nosniff');
  response.setHeader('referrer-policy', 'no-referrer');
  response.setHeader('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  for (const [name, value] of Object.entries(extraHeaders)) response.setHeader(name, value);
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writeHtml = (
  response: http.ServerResponse,
  statusCode: number,
  body: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): void => writeResponse(response, statusCode, 'text/html; charset=utf-8', body, extraHeaders);

const writeJson = (response: http.ServerResponse, statusCode: number, body: unknown): void =>
  writeResponse(response, statusCode, 'application/json; charset=utf-8', JSON.stringify(body));

const redirect = (response: http.ServerResponse, location: string): void => {
  if (response.headersSent || !response.writable) return;
  response.statusCode = 303;
  response.sendDate = false;
  response.setHeader('location', location);
  response.setHeader('cache-control', 'no-store');
  response.end();
};

const readForm = (request: http.IncomingMessage): Promise<URLSearchParams> => new Promise((resolve, reject) => {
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

const textField = (form: URLSearchParams, key: string): string => form.get(key) ?? '';

const numberField = (form: URLSearchParams, key: string): number => {
  const value = form.get(key);
  return value === null || value.trim() === '' ? Number.NaN : Number(value);
};

const validStatus = (value: string | null): ShoppingListFilterStatus =>
  value === 'needed' || value === 'purchased' ? value : 'all';

/** Absent means "leave it alone"; an empty box means "clear it". */
const optionalTextField = (form: URLSearchParams, key: string): string | undefined =>
  form.get(key) ?? undefined;

const inventoryFields = (form: URLSearchParams): InventoryItemInput => ({
  name: textField(form, 'name'),
  unit: textField(form, 'unit'),
  onHand: numberField(form, 'onHand'),
  lowStockAt: numberField(form, 'lowStockAt'),
  restockTo: numberField(form, 'restockTo'),
  location: optionalTextField(form, 'location'),
  expiresOn: optionalTextField(form, 'expiresOn'),
});

const pageFilters = (url: URL): InventoryShoppingPageFilters => ({
  query: url.searchParams.get('q') ?? '',
  inventoryQuery: url.searchParams.get('inventory_q') ?? '',
  status: validStatus(url.searchParams.get('status')),
  location: url.searchParams.get('location')?.trim() ?? '',
});

const errorPage = (message: string, withReturnLink = false): string =>
  `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>發生錯誤</title><p>${message}</p>${
    withReturnLink ? '<a href="/inventory-shopping">回到庫存與採購</a>' : ''}</html>`;

const redirectWithFilterContext = (response: http.ServerResponse, url: URL, notice: string): void => {
  const parameters = new URLSearchParams();
  for (const key of ['q', 'status', 'inventory_q', 'location'] as const) {
    const value = url.searchParams.get(key);
    if (value !== null) parameters.set(key, value);
  }
  parameters.set('notice', notice);
  redirect(response, `${INVENTORY_SHOPPING_PATH}?${parameters.toString()}`);
};

const errorStatus = (error: unknown): number => {
  if (error instanceof RequestError) return error.statusCode;
  if (error instanceof URIError) return 400;
  if (error instanceof InventoryShoppingError) {
    return error.code === 'invalid_input' ? 400 : error.code === 'not_found' ? 404 : 409;
  }
  return 500;
};

const publicErrorMessage = (error: unknown): string => {
  if (error instanceof RequestError || error instanceof InventoryShoppingError) return error.message;
  if (error instanceof URIError) return '品項代號無效。';
  return '庫存與採購清單無法更新，請再試一次。';
};

const csrfCookieHeader = (token: string): string =>
  `${INVENTORY_SHOPPING_CSRF_COOKIE}=${token}; Path=${INVENTORY_SHOPPING_PATH}; HttpOnly; SameSite=Strict`;

const cookieValue = (request: http.IncomingMessage, name: string): string | undefined => {
  const header = request.headers.cookie;
  if (header === undefined) return undefined;
  for (const part of header.split(';')) {
    const separator = part.indexOf('=');
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
};

const tokenMatches = (expected: string, candidate: string | undefined): boolean => {
  if (candidate === undefined) return false;
  const expectedBytes = Buffer.from(expected, 'utf8');
  const candidateBytes = Buffer.from(candidate, 'utf8');
  return expectedBytes.length === candidateBytes.length
    && timingSafeEqual(expectedBytes, candidateBytes);
};

export function createInventoryShoppingUserSurface(
  options: InventoryShoppingUserSurfaceOptions = {},
): InventoryShoppingUserSurface {
  if (options.resolveTrustedSession !== undefined && options.householdId !== undefined) {
    throw new TypeError(
      'householdId and resolveTrustedSession are mutually exclusive: the session decides the household.',
    );
  }
  const resolveSession = options.resolveTrustedSession
    ?? createLoopbackDemoSessionResolver(options.householdId ?? DEFAULT_HOUSEHOLD_ID);
  const audit = (
    session: InventoryShoppingTrustedSession,
    action: InventoryShoppingAuditAction,
    outcome: 'allowed' | 'denied',
    reason?: string,
    requestedHouseholdId?: string,
  ): void => {
    if (options.auditLog === undefined) return;
    try {
      options.auditLog({
        at: options.clock?.now() ?? Date.now(),
        subjectId: session.subjectId,
        householdId: session.householdId,
        role: session.role,
        action,
        outcome,
        ...(reason === undefined ? {} : { reason }),
        ...(requestedHouseholdId === undefined ? {} : { requestedHouseholdId }),
      });
    } catch {
      // The sink contract is must-not-throw; a broken sink must not turn a
      // completed write into a 500 or mask an authorization denial.
    }
  };
  const requireSession = async (
    request: http.IncomingMessage,
    pathname: string,
  ): Promise<InventoryShoppingTrustedSession> => {
    const session = await resolveTrustedSession(resolveSession, {
      method: request.method ?? '',
      pathname,
      headers: request.headers,
    });
    if (session === undefined) {
      throw new RequestError(401, '需要先登入才能使用，請登入後再試一次。');
    }
    return session;
  };
  // One synchronizer token per surface instance: embedded in POST forms,
  // mirrored in a SameSite=Strict cookie, and required to match both on
  // every POST before any mutation is dispatched.
  const csrfToken = randomBytes(32).toString('base64url');
  const repository = options.repository
    ?? new SqliteInventoryShoppingRepository(options.databaseFilePath ?? DEFAULT_DATABASE_FILE_PATH);
  const service: InventoryShoppingService = createInventoryShoppingService({
    repository,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.idGenerator === undefined ? {} : { idGenerator: options.idGenerator }),
  });

  const renderPage = (
    session: InventoryShoppingTrustedSession,
    response: http.ServerResponse,
    url: URL,
    statusCode = 200,
    error?: string,
  ): void => {
    const filters = pageFilters(url);
    const editItemId = url.searchParams.get('edit') ?? undefined;
    const notice = url.searchParams.get('notice') ?? undefined;
    writeHtml(response, statusCode, renderInventoryShoppingPage({
      csrfToken,
      workspace: service.getWorkspace({ householdId: session.householdId, ...filters }),
      filters,
      ...(editItemId === undefined ? {} : { editItemId }),
      ...(error !== undefined ? { error } : notice === undefined ? {} : { notice }),
    }), { 'set-cookie': csrfCookieHeader(csrfToken) });
  };

  const actionForPath = (pathname: string): InventoryShoppingAuditAction => {
    if (pathname === `${INVENTORY_SHOPPING_PATH}/inventory`) return 'inventory.create';
    if (pathname === `${INVENTORY_SHOPPING_PATH}/items`) return 'shopping.create';
    if (pathname === `${INVENTORY_SHOPPING_PATH}/items/from-inventory`) return 'shopping.select';
    if (/^\/inventory-shopping\/inventory\/[^/]+$/.test(pathname)) return 'inventory.update';
    if (/^\/inventory-shopping\/inventory\/[^/]+\/consume$/.test(pathname)) return 'inventory.consume';
    const item = pathname.match(/^\/inventory-shopping\/items\/[^/]+(?:\/(purchase|remove))?$/);
    if (item !== null) {
      return item[1] === 'purchase' ? 'shopping.purchase'
        : item[1] === 'remove' ? 'shopping.remove' : 'shopping.update';
    }
    return 'unknown';
  };

  const handlePost = async (
    session: InventoryShoppingTrustedSession,
    request: http.IncomingMessage,
    response: http.ServerResponse,
    url: URL,
  ): Promise<void> => {
    const form = await readForm(request);
    const { pathname } = url;
    const householdId = session.householdId;
    const auditAction = actionForPath(pathname);
    const requestedHouseholdId = form.get('householdId') ?? url.searchParams.get('household') ?? url.searchParams.get('householdId') ?? undefined;
    const authorization = authorizeInventoryShopping(session, 'write', requestedHouseholdId);
    if (!authorization.allowed) {
      audit(session, auditAction, 'denied', authorization.reason, requestedHouseholdId);
      throw new RequestError(403, authorization.reason === 'cross_household'
        ? '你的帳號不能使用這個家庭的資料。'
        : '你的帳號只能查看，不能修改這個家庭的資料。');
    }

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
      const expectedOrigin = `http://${requestHost}`;
      if (parsedOrigin.origin !== expectedOrigin) {
        throw new RequestError(403, '不接受這個來源送出的表單。');
      }
    }

    if (!tokenMatches(csrfToken, form.get(INVENTORY_SHOPPING_CSRF_FIELD) ?? undefined)
      || !tokenMatches(csrfToken, cookieValue(request, INVENTORY_SHOPPING_CSRF_COOKIE))) {
      throw new RequestError(403, '表單已過期或缺少安全驗證碼，請重新整理頁面再試一次。');
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/inventory`) {
      service.createInventoryItem({ householdId, ...inventoryFields(form) });
      audit(session, auditAction, 'allowed');
      redirectWithFilterContext(response, url, 'inventory-added');
      return;
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/items`) {
      service.createManualShoppingItem({
        householdId,
        name: textField(form, 'name'),
        unit: textField(form, 'unit'),
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed');
      redirectWithFilterContext(response, url, 'item-added');
      return;
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/items/from-inventory`) {
      service.selectInventoryProduct({
        householdId,
        inventoryItemId: textField(form, 'inventoryItemId'),
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed');
      redirectWithFilterContext(response, url, 'product-added');
      return;
    }

    const inventoryMatch = pathname.match(/^\/inventory-shopping\/inventory\/([^/]+)(\/consume)?$/);
    if (inventoryMatch?.[1] !== undefined) {
      const itemId = decodeURIComponent(inventoryMatch[1]);
      if (inventoryMatch[2] === undefined) {
        service.updateInventoryItem({ householdId, itemId, ...inventoryFields(form) });
        audit(session, auditAction, 'allowed');
        redirectWithFilterContext(response, url, 'inventory-updated');
        return;
      }
      const consumed = service.consumeInventoryItem({
        householdId,
        itemId,
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed');
      redirectWithFilterContext(response, url, consumed.onHand <= consumed.lowStockAt
        ? 'inventory-consumed-low'
        : 'inventory-consumed');
      return;
    }

    const itemMatch = pathname.match(/^\/inventory-shopping\/items\/([^/]+)(?:\/(purchase|remove))?$/);
    if (itemMatch?.[1] !== undefined) {
      const itemId = decodeURIComponent(itemMatch[1]);
      const action = itemMatch[2];
      let notice: string;
      if (action === 'purchase') {
        const purchased = service.purchaseShoppingItem({ householdId, itemId });
        notice = purchased.source === 'inventory'
          ? 'item-restocked'
          : purchased.inventoryItemId === undefined ? 'item-purchased' : 'product-purchased';
      } else if (action === 'remove') {
        service.removeManualShoppingItem({ householdId, itemId });
        notice = 'item-removed';
      } else {
        service.updateManualShoppingItem({
          householdId,
          itemId,
          name: textField(form, 'name'),
          unit: textField(form, 'unit'),
          quantity: numberField(form, 'quantity'),
        });
        notice = 'item-updated';
      }
      audit(session, auditAction, 'allowed');
      redirectWithFilterContext(response, url, notice);
      return;
    }

    throw new RequestError(404, '沒有這個操作。');
  };

  return {
    async handleRequest(request, response) {
      let url: URL;
      try {
        url = new URL(request.url ?? '/', 'http://127.0.0.1');
      } catch {
        writeJson(response, 400, { ok: false, error: 'invalid_request' });
        return;
      }

      if (request.method === 'GET' && url.pathname === '/healthz') {
        writeJson(response, 200, { ok: true });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/') {
        redirect(response, INVENTORY_SHOPPING_PATH);
        return;
      }
      if (request.method === 'GET' && url.pathname === INVENTORY_SHOPPING_PATH) {
        try {
          const session = await requireSession(request, url.pathname);
          const requestedHouseholdId = url.searchParams.get('household') ?? url.searchParams.get('householdId') ?? undefined;
          const authorization = authorizeInventoryShopping(session, 'read', requestedHouseholdId);
          if (!authorization.allowed) {
            audit(session, 'workspace.read', 'denied', authorization.reason, requestedHouseholdId);
            throw new RequestError(403, '你的帳號不能使用這個家庭的資料。');
          }
          renderPage(session, response, url);
        } catch (error) {
          const statusCode = errorStatus(error);
          if (statusCode === 401 || statusCode === 403) {
            writeHtml(response, statusCode, errorPage(publicErrorMessage(error)));
          } else {
            writeHtml(response, 500, errorPage('庫存與採購清單暫時無法使用。'));
          }
        }
        return;
      }
      if (request.method === 'POST') {
        let session: InventoryShoppingTrustedSession | undefined;
        try {
          session = await requireSession(request, url.pathname);
          await handlePost(session, request, response, url);
        } catch (error) {
          const statusCode = errorStatus(error);
          if (statusCode === 401 || statusCode === 403 || statusCode >= 500 || session === undefined) {
            writeHtml(response, statusCode, errorPage(publicErrorMessage(error), true));
            return;
          }
          try {
            renderPage(session, response, url, statusCode, publicErrorMessage(error));
          } catch {
            writeHtml(response, 500, errorPage('庫存與採購清單暫時無法使用。'));
          }
        }
        return;
      }
      if (request.method !== 'GET' && request.method !== 'POST') {
        response.setHeader('allow', 'GET, POST');
        writeJson(response, 405, { ok: false, error: 'method_not_allowed' });
        return;
      }
      writeJson(response, 404, { ok: false, error: 'not_found' });
    },
    close: () => repository.close(),
  };
}

export function createInventoryShoppingHttpServer(options: InventoryShoppingServerOptions = {}): {
  readonly server: http.Server;
  readonly close: () => void;
} {
  const surface = createInventoryShoppingUserSurface(options);
  const server = http.createServer((request, response) => {
    void surface.handleRequest(request, response);
  });
  return {
    server,
    close: surface.close,
  };
}

export async function startInventoryShoppingServer(
  options: InventoryShoppingServerOptions = {},
): Promise<StartedInventoryShoppingServer> {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 4174;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected port to be an integer from 0 to 65535.');
  }
  const application = createInventoryShoppingHttpServer(options);
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        application.server.off('listening', onListening);
        reject(error);
      };
      const onListening = (): void => {
        application.server.off('error', onError);
        resolve();
      };
      application.server.once('error', onError);
      application.server.once('listening', onListening);
      application.server.listen(port, host);
    });
  } catch (error) {
    application.close();
    throw error;
  }

  const address = application.server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>(resolve => application.server.close(() => resolve()));
    application.close();
    throw new Error('Inventory and shopping server did not expose a TCP address.');
  }

  return {
    server: application.server,
    baseUrl: `http://${host}:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        application.server.close(error => error === undefined ? resolve() : reject(error));
      });
      application.close();
    },
  };
}

const parsePort = (args: readonly string[]): number => {
  const portIndex = args.indexOf('--port');
  const value = portIndex >= 0 ? args[portIndex + 1] : undefined;
  const port = value === undefined ? 4174 : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected --port to be an integer from 0 to 65535.');
  }
  return port;
};

const main = async (): Promise<void> => {
  const port = parsePort(process.argv.slice(2));
  const started = await startInventoryShoppingServer({ port });
  console.log(`Inventory and Shopping List is available at ${started.baseUrl}${INVENTORY_SHOPPING_PATH}`);
  const shutdown = (): void => {
    void started.close().then(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
