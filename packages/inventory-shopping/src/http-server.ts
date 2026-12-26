import { randomBytes } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { fileURLToPath } from 'node:url';
import type { Clock } from '@family-platform/domain';
import { openAuditFile, type AuditFileLimits } from './audit-file.js';
import { FamilyLogin, type FamilyLoginOptions } from './family-login.js';
import { FamilyLoginConfigError } from './family-members.js';
import {
  FAMILY_LOGOUT_PATH,
  createFamilyLoginRoutes,
  familySessionToken,
  type FamilyLoginAuditRecord,
} from './family-login-routes.js';
import {
  RequestError,
  assertSameOriginForm,
  cookieValues,
  isTlsRequest,
  readForm,
  redirect,
  tokenMatches,
  writeHtml,
  writeJson,
} from './http-helpers.js';
import {
  assertSafeBinding,
  baseUrlFor,
  parseLaunchOptions,
  phoneUrls,
  readTlsFiles,
  type TlsFiles,
} from './launch-options.js';
import { startLockoutControl, type LockoutControl } from './lockout-control.js';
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
  type InventoryShoppingAuditRecord,
  type InventoryShoppingAuditSink,
  type InventoryShoppingTrustedSession,
  type ResolveInventoryShoppingTrustedSession,
} from './trusted-session.js';

export const INVENTORY_SHOPPING_PATH = '/inventory-shopping';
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
  /**
   * Family sign-in with accounts from a private members file. Mutually
   * exclusive with `householdId` and `resolveTrustedSession`: the signed-in
   * member decides the household and role.
   */
  readonly familyLogin?: FamilyLoginOptions & {
    /** Private JSON-lines file for sign-ins, writes, and denials. */
    readonly auditLogFilePath: string;
    readonly auditLogLimits?: AuditFileLimits;
  };
  /** Receives write outcomes and denied requests. Must not throw. */
  readonly auditLog?: InventoryShoppingAuditSink;
  readonly databaseFilePath?: string;
  readonly repository?: InventoryShoppingRepository;
  readonly clock?: Clock;
  readonly idGenerator?: () => string;
  /** Anything but loopback requires a session source and `tls`. */
  readonly host?: string;
  readonly port?: number;
  /** PEM certificate and private key files; serves HTTPS when set. */
  readonly tls?: TlsFiles;
}

export interface StartedInventoryShoppingServer {
  readonly server: http.Server;
  readonly baseUrl: string;
  close(): Promise<void>;
}

export type InventoryShoppingUserSurfaceOptions = Omit<InventoryShoppingServerOptions, 'host' | 'port' | 'tls'>;

export interface InventoryShoppingUserSurface {
  handleRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void>;
  /** Opens the family login's lockouts to the members command; undefined without a family login. */
  startLockoutControl?(): Promise<LockoutControl>;
  close(): void;
}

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
  purchasedPeriod: url.searchParams.get('purchased') === 'older' ? 'older' : 'recent',
  purchasedPage: Number(url.searchParams.get('purchased_page') ?? 1),
});

const errorPage = (message: string, withReturnLink = false): string =>
  `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><title>發生錯誤</title><p>${message}</p>${
    withReturnLink ? '<a href="/inventory-shopping">回到庫存與採購</a>' : ''}</html>`;

const redirectWithFilterContext = (
  response: http.ServerResponse,
  url: URL,
  notice: string,
  undoId?: string,
): void => {
  const parameters = new URLSearchParams();
  for (const key of ['q', 'status', 'inventory_q', 'location', 'purchased', 'purchased_page'] as const) {
    const value = url.searchParams.get(key);
    if (value !== null) parameters.set(key, value);
  }
  parameters.set('notice', notice);
  if (undoId !== undefined) parameters.set('undo', undoId);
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

const csrfCookieHeader = (token: string, secure: boolean): string =>
  `${INVENTORY_SHOPPING_CSRF_COOKIE}=${token}; Path=${INVENTORY_SHOPPING_PATH}; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`;

/** Who is making this request, and the CSRF token their forms must carry. */
interface RequestIdentity {
  readonly session: InventoryShoppingTrustedSession;
  readonly csrfToken: string;
  /** Set only with the family login; the demo and injected resolvers have no names. */
  readonly displayName?: string;
}

export function createInventoryShoppingUserSurface(
  options: InventoryShoppingUserSurfaceOptions = {},
): InventoryShoppingUserSurface {
  if (options.resolveTrustedSession !== undefined && options.householdId !== undefined) {
    throw new TypeError(
      'householdId and resolveTrustedSession are mutually exclusive: the session decides the household.',
    );
  }
  if (options.familyLogin !== undefined
    && (options.resolveTrustedSession !== undefined || options.householdId !== undefined)) {
    throw new TypeError(
      'familyLogin is mutually exclusive with householdId and resolveTrustedSession: the signed-in member decides the household.',
    );
  }
  const now = (): number => options.clock?.now() ?? Date.now();
  const familyLogin = options.familyLogin === undefined
    ? undefined
    : new FamilyLogin(options.familyLogin, now);
  const auditFile = options.familyLogin === undefined
    ? undefined
    : openAuditFile(options.familyLogin.auditLogFilePath, options.familyLogin.auditLogLimits);
  let auditFileFailed = false;
  const writeAuditFile = (record: InventoryShoppingAuditRecord | FamilyLoginAuditRecord): void => {
    try {
      auditFile?.append({ ...record });
      auditFileFailed = false;
    } catch {
      if (!auditFileFailed) console.error('無法寫入操作紀錄檔，請檢查磁碟空間。');
      auditFileFailed = true;
    }
  };
  const familyLoginRoutes = familyLogin === undefined
    ? undefined
    : createFamilyLoginRoutes({ login: familyLogin, audit: writeAuditFile, now });
  const resolveSession = options.resolveTrustedSession
    ?? createLoopbackDemoSessionResolver(options.householdId ?? DEFAULT_HOUSEHOLD_ID);
  const audit = (
    session: InventoryShoppingTrustedSession,
    action: InventoryShoppingAuditAction,
    outcome: 'allowed' | 'denied',
    details: Pick<InventoryShoppingAuditRecord, 'reason' | 'requestedHouseholdId' | 'itemId' | 'targetMemberId'> = {},
  ): void => {
    const record: InventoryShoppingAuditRecord = {
      at: now(),
      subjectId: session.subjectId,
      householdId: session.householdId,
      role: session.role,
      action,
      outcome,
      ...details,
    };
    writeAuditFile(record);
    try {
      options.auditLog?.(record);
    } catch {
      // The sink contract is must-not-throw; a broken sink must not turn a
      // completed write into a 500 or mask an authorization denial.
    }
  };
  // One synchronizer token per surface instance: embedded in POST forms,
  // mirrored in a SameSite=Strict cookie, and required to match both on
  // every POST before any mutation is dispatched.
  // The family login replaces it with one token per signed-in session, so
  // members never share a token.
  const surfaceCsrfToken = randomBytes(32).toString('base64url');
  const requireIdentity = async (
    request: http.IncomingMessage,
    pathname: string,
  ): Promise<RequestIdentity> => {
    const member = familyLogin?.authenticate(familySessionToken(request));
    const session = await resolveTrustedSession(
      familyLogin === undefined ? resolveSession : () => member?.session,
      { method: request.method ?? '', pathname, headers: request.headers },
    );
    if (session === undefined) {
      throw new RequestError(401, '需要先登入才能使用，請登入後再試一次。');
    }
    return member === undefined
      ? { session, csrfToken: surfaceCsrfToken }
      : { session, csrfToken: member.csrfToken, displayName: member.displayName };
  };
  const repository = options.repository
    ?? new SqliteInventoryShoppingRepository(options.databaseFilePath ?? DEFAULT_DATABASE_FILE_PATH);
  const service: InventoryShoppingService = createInventoryShoppingService({
    repository,
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.idGenerator === undefined ? {} : { idGenerator: options.idGenerator }),
  });

  const startLockoutControlFor = (login: FamilyLogin, membersFilePath: string) => (): Promise<LockoutControl> =>
    startLockoutControl({ membersFilePath, login, audit: writeAuditFile, now });

  const renderPage = (
    { session, csrfToken, displayName }: RequestIdentity,
    request: http.IncomingMessage,
    response: http.ServerResponse,
    url: URL,
    statusCode = 200,
    error?: string,
  ): void => {
    const filters = pageFilters(url);
    const editItemId = url.searchParams.get('edit') ?? undefined;
    const notice = url.searchParams.get('notice') ?? undefined;
    const undoId = url.searchParams.get('undo');
    const canEdit = session.role === 'editor';
    writeHtml(response, statusCode, renderInventoryShoppingPage({
      csrfToken,
      workspace: service.getWorkspace({ householdId: session.householdId, ...filters }),
      filters,
      canEdit,
      ...(displayName === undefined ? {} : { signedIn: { displayName, logoutPath: FAMILY_LOGOUT_PATH } }),
      ...(familyLogin === undefined || !canEdit ? {} : {
        lockedMembers: familyLogin.lockouts(session.householdId).map(({ member, blockedUntil }) => ({
          memberId: member.memberId, displayName: member.displayName, remainingMs: blockedUntil - now(),
        })),
      }),
      ...(editItemId === undefined ? {} : { editItemId }),
      ...(error !== undefined ? { error } : notice === undefined ? {} : { notice }),
      ...(canEdit && undoId !== null && service.canUndo({ householdId: session.householdId, undoId })
        ? { undoId }
        : {}),
    }), { 'set-cookie': csrfCookieHeader(csrfToken, isTlsRequest(request)) });
  };

  const actionForPath = (pathname: string): InventoryShoppingAuditAction => {
    if (pathname === `${INVENTORY_SHOPPING_PATH}/inventory`) return 'inventory.create';
    if (pathname === `${INVENTORY_SHOPPING_PATH}/items`) return 'shopping.create';
    if (pathname === `${INVENTORY_SHOPPING_PATH}/items/from-inventory`) return 'shopping.select';
    if (/^\/inventory-shopping\/undo\/[^/]+$/.test(pathname)) return 'workspace.undo';
    if (/^\/inventory-shopping\/members\/[^/]+\/unlock$/.test(pathname)) return 'member.unlock';
    const inventory = pathname.match(/^\/inventory-shopping\/inventory\/[^/]+(?:\/(consume|delete|restore))?$/);
    if (inventory !== null) {
      return inventory[1] === 'consume' ? 'inventory.consume'
        : inventory[1] === 'delete' ? 'inventory.delete'
          : inventory[1] === 'restore' ? 'inventory.restore' : 'inventory.update';
    }
    const item = pathname.match(/^\/inventory-shopping\/items\/[^/]+(?:\/(purchase|remove))?$/);
    if (item !== null) {
      return item[1] === 'purchase' ? 'shopping.purchase'
        : item[1] === 'remove' ? 'shopping.remove' : 'shopping.update';
    }
    return 'unknown';
  };

  const handlePost = async (
    form: URLSearchParams,
    { session, csrfToken }: RequestIdentity,
    request: http.IncomingMessage,
    response: http.ServerResponse,
    url: URL,
  ): Promise<void> => {
    const { pathname } = url;
    const householdId = session.householdId;
    const auditAction = actionForPath(pathname);
    const requestedHouseholdId = form.get('householdId') ?? url.searchParams.get('household') ?? url.searchParams.get('householdId') ?? undefined;
    const authorization = authorizeInventoryShopping(session, 'write', requestedHouseholdId);
    if (!authorization.allowed) {
      audit(session, auditAction, 'denied', {
        reason: authorization.reason,
        ...(requestedHouseholdId === undefined ? {} : { requestedHouseholdId }),
      });
      throw new RequestError(403, authorization.reason === 'cross_household'
        ? '你的帳號不能使用這個家庭的資料。'
        : '你的帳號只能查看，不能修改這個家庭的資料。');
    }

    try {
      assertSameOriginForm(request);
      if (!tokenMatches(csrfToken, form.get(INVENTORY_SHOPPING_CSRF_FIELD) ?? undefined)
        || !tokenMatches(csrfToken, cookieValues(request, INVENTORY_SHOPPING_CSRF_COOKIE)[0])) {
        throw new RequestError(403, '表單已過期或缺少安全驗證碼，請重新整理頁面再試一次。');
      }
    } catch (error) {
      audit(session, auditAction, 'denied', { reason: 'csrf' });
      throw error;
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/inventory`) {
      const { itemId } = service.createInventoryItem({ householdId, ...inventoryFields(form) });
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, 'inventory-added');
      return;
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/items`) {
      const { itemId } = service.createManualShoppingItem({
        householdId,
        name: textField(form, 'name'),
        unit: textField(form, 'unit'),
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, 'item-added');
      return;
    }

    if (pathname === `${INVENTORY_SHOPPING_PATH}/items/from-inventory`) {
      const { itemId } = service.selectInventoryProduct({
        householdId,
        inventoryItemId: textField(form, 'inventoryItemId'),
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, 'product-added');
      return;
    }

    const undoMatch = pathname.match(/^\/inventory-shopping\/undo\/([^/]+)$/);
    if (undoMatch?.[1] !== undefined) {
      const { kind, itemId } = service.undo({ householdId, undoId: decodeURIComponent(undoMatch[1]) });
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, kind === 'purchase' ? 'purchase-undone' : 'consume-undone');
      return;
    }

    const unlockMatch = pathname.match(/^\/inventory-shopping\/members\/([^/]+)\/unlock$/);
    if (familyLogin !== undefined && unlockMatch?.[1] !== undefined) {
      const result = await familyLogin.unlock(decodeURIComponent(unlockMatch[1]), householdId);
      audit(session, auditAction, result.ok ? 'allowed' : 'denied', {
        ...(result.ok ? {} : { reason: result.reason }),
        ...(result.member === undefined ? {} : { targetMemberId: result.member.memberId }),
      });
      if (!result.ok) {
        // An account in another household gets the same answer as one that does not exist.
        throw result.reason === 'not_locked'
          ? new RequestError(409, '這個帳號現在沒有被鎖住，可以直接登入。')
          : new RequestError(404, '沒有這個帳號。');
      }
      redirectWithFilterContext(response, url, 'member-unlocked');
      return;
    }

    const inventoryMatch = pathname.match(/^\/inventory-shopping\/inventory\/([^/]+)(?:\/(consume|delete|restore))?$/);
    if (inventoryMatch?.[1] !== undefined) {
      const itemId = decodeURIComponent(inventoryMatch[1]);
      if (inventoryMatch[2] === 'delete' || inventoryMatch[2] === 'restore') {
        if (inventoryMatch[2] === 'delete') {
          service.deleteInventoryItem({
            householdId,
            itemId,
            removeOpenRequest: form.get('removeOpenRequest') === 'yes',
          });
        } else {
          service.restoreInventoryItem({ householdId, itemId });
        }
        audit(session, auditAction, 'allowed', { itemId });
        redirectWithFilterContext(response, url, `inventory-${inventoryMatch[2]}d`);
        return;
      }
      if (inventoryMatch[2] === undefined) {
        service.updateInventoryItem({ householdId, itemId, ...inventoryFields(form) });
        audit(session, auditAction, 'allowed', { itemId });
        redirectWithFilterContext(response, url, 'inventory-updated');
        return;
      }
      const consumed = service.consumeInventoryItem({
        householdId,
        itemId,
        quantity: numberField(form, 'quantity'),
      });
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, consumed.onHand <= consumed.lowStockAt
        ? 'inventory-consumed-low'
        : 'inventory-consumed', consumed.undoId);
      return;
    }

    const itemMatch = pathname.match(/^\/inventory-shopping\/items\/([^/]+)(?:\/(purchase|remove))?$/);
    if (itemMatch?.[1] !== undefined) {
      const itemId = decodeURIComponent(itemMatch[1]);
      const action = itemMatch[2];
      let notice: string;
      let undoId: string | undefined;
      if (action === 'purchase') {
        const purchased = service.purchaseShoppingItem({ householdId, itemId });
        undoId = purchased.undoId;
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
      audit(session, auditAction, 'allowed', { itemId });
      redirectWithFilterContext(response, url, notice, undoId);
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
      if (familyLoginRoutes !== undefined) {
        try {
          if (await familyLoginRoutes.handle(request, response, url)) return;
        } catch {
          writeHtml(response, 500, errorPage('登入功能暫時無法使用。'));
          return;
        }
      }
      if (request.method === 'GET' && url.pathname === INVENTORY_SHOPPING_PATH) {
        try {
          const identity = await requireIdentity(request, url.pathname);
          const { session } = identity;
          const requestedHouseholdId = url.searchParams.get('household') ?? url.searchParams.get('householdId') ?? undefined;
          const authorization = authorizeInventoryShopping(session, 'read', requestedHouseholdId);
          if (!authorization.allowed) {
            audit(session, 'workspace.read', 'denied', {
              reason: authorization.reason,
              ...(requestedHouseholdId === undefined ? {} : { requestedHouseholdId }),
            });
            throw new RequestError(403, '你的帳號不能使用這個家庭的資料。');
          }
          renderPage(identity, request, response, url);
        } catch (error) {
          const statusCode = errorStatus(error);
          if (statusCode === 401 && familyLoginRoutes !== undefined) {
            familyLoginRoutes.redirectToLogin(request, response);
          } else if (statusCode === 401 || statusCode === 403) {
            writeHtml(response, statusCode, errorPage(publicErrorMessage(error)));
          } else {
            writeHtml(response, 500, errorPage('庫存與採購清單暫時無法使用。'));
          }
        }
        return;
      }
      if (request.method === 'POST') {
        let identity: RequestIdentity | undefined;
        try {
          identity = await requireIdentity(request, url.pathname);
          const form = await readForm(request);
          // A body can arrive slowly; a member disabled meanwhile must not get this write in.
          if (familyLogin !== undefined) identity = await requireIdentity(request, url.pathname);
          await handlePost(form, identity, request, response, url);
        } catch (error) {
          const statusCode = errorStatus(error);
          if (statusCode === 401) familyLoginRoutes?.recordUnauthenticatedWrite(request, actionForPath(url.pathname));
          if (statusCode === 401 || statusCode === 403 || statusCode >= 500 || identity === undefined) {
            writeHtml(response, statusCode, errorPage(publicErrorMessage(error), true));
            return;
          }
          try {
            renderPage(identity, request, response, url, statusCode, publicErrorMessage(error));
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
    ...(familyLogin === undefined || options.familyLogin === undefined ? {} : {
      startLockoutControl: startLockoutControlFor(familyLogin, options.familyLogin.membersFilePath),
    }),
    close: () => {
      auditFile?.close();
      repository.close();
    },
  };
}

export function createInventoryShoppingHttpServer(options: InventoryShoppingServerOptions = {}): {
  readonly server: http.Server;
  readonly startLockoutControl?: () => Promise<LockoutControl>;
  readonly close: () => void;
} {
  // Read first: a bad certificate must not leave an opened store behind.
  const tls = options.tls === undefined ? undefined : readTlsFiles(options.tls);
  const surface = createInventoryShoppingUserSurface(options);
  const listener: http.RequestListener = (request, response) => {
    void surface.handleRequest(request, response);
  };
  const server = tls === undefined ? http.createServer(listener) : https.createServer(tls, listener);
  return {
    server,
    ...(surface.startLockoutControl === undefined ? {} : { startLockoutControl: surface.startLockoutControl }),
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
  assertSafeBinding(host, {
    hasSessionSource: options.familyLogin !== undefined || options.resolveTrustedSession !== undefined,
    hasTls: options.tls !== undefined,
  });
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

  let lockoutControl: LockoutControl | undefined;
  try {
    lockoutControl = await application.startLockoutControl?.();
  } catch {
    // Signing in and unlocking on the page still work, so this does not stop the server.
    console.error('members 指令這次不能查看或解除鎖定，請檢查成員設定檔的資料夾能不能寫入。網頁上仍然可以解除。');
  }

  return {
    server: application.server,
    baseUrl: baseUrlFor(host, address.port, options.tls !== undefined),
    close: async () => {
      await lockoutControl?.close();
      await new Promise<void>((resolve, reject) => {
        application.server.close(error => error === undefined ? resolve() : reject(error));
      });
      application.close();
    },
  };
}

const main = async (): Promise<void> => {
  const options = parseLaunchOptions(process.argv.slice(2));
  const started = await startInventoryShoppingServer(options);
  console.log(`Inventory and Shopping List is available at ${started.baseUrl}${INVENTORY_SHOPPING_PATH}`);
  for (const url of phoneUrls(started.server)) {
    console.log(`手機（同一個 Wi-Fi）：${url}${INVENTORY_SHOPPING_PATH}`);
  }
  const shutdown = (): void => {
    void started.close().then(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error: unknown) => {
    console.error(error instanceof FamilyLoginConfigError ? error.message : error);
    process.exitCode = 1;
  });
}
