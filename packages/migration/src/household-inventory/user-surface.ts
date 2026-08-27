import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type {
  AccountingHttpHeaderValue,
  AccountingHttpRequest,
  AccountingActorContext,
  Clock,
  HouseholdInventoryItem,
  HouseholdInventoryItemChanges,
  HouseholdInventoryItemInput,
} from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from '../accounting/node-http-server.js';
import {
  SqliteHouseholdInventoryRepository,
} from './repository.js';
import {
  createHouseholdInventoryService,
  type HouseholdInventoryIdGenerator,
  type HouseholdInventoryService,
  type HouseholdInventoryServiceResult,
} from './service.js';

export const HOUSEHOLD_INVENTORY_USER_SURFACE_PATH = '/inventory';
export const HOUSEHOLD_INVENTORY_ALIAS_PATH = '/household-inventory';
export const HOUSEHOLD_INVENTORY_ITEMS_API_PATH = `${HOUSEHOLD_INVENTORY_USER_SURFACE_PATH}/api/items`;
export const HOUSEHOLD_INVENTORY_ITEMS_PATH = `${HOUSEHOLD_INVENTORY_USER_SURFACE_PATH}/items`;

const INVENTORY_PATH_PREFIXES = [
  HOUSEHOLD_INVENTORY_USER_SURFACE_PATH,
  HOUSEHOLD_INVENTORY_ALIAS_PATH,
] as const;
export const DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH = path.join(
  process.cwd(),
  '.runtime',
  'fp2-b096-household-inventory',
  'household-inventory.sqlite',
);
const MAX_BODY_BYTES = 256 * 1024;

type PageNotice =
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const isInventoryPath = (pathname: string): boolean => INVENTORY_PATH_PREFIXES.some(prefix =>
  pathname === prefix || pathname.startsWith(`${prefix}/`));

const inventoryPrefixFromPath = (pathname: string): typeof INVENTORY_PATH_PREFIXES[number] | undefined =>
  INVENTORY_PATH_PREFIXES.find(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`));

const requestInfoFrom = (req: http.IncomingMessage): AccountingHttpRequestInfo => ({
  method: req.method ?? '',
  path: req.url ?? '/',
  headers: req.headers as Readonly<Record<string, AccountingHttpHeaderValue>>,
});

const sendHtml = (res: http.ServerResponse, status: number, body: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(JSON.stringify(payload));
};

const sendJsonError = (
  res: http.ServerResponse,
  status: number,
  code: string,
  message: string,
): void => sendJson(res, status, { ok: false, error: { code, message } });

const sendMethodNotAllowed = (res: http.ServerResponse, allowed: string): void => {
  res.setHeader('Allow', allowed);
  sendJsonError(res, 405, 'method_not_allowed', 'The requested method is not supported.');
};

const sendRedirect = (res: http.ServerResponse, location: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(303, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
};

const readRequestBody = (req: http.IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
  let totalBytes = 0;
  const chunks: Buffer[] = [];
  const declaredLength = req.headers['content-length'];
  if (typeof declaredLength === 'string') {
    const length = Number(declaredLength);
    if (Number.isFinite(length) && length > MAX_BODY_BYTES) {
      reject(new Error('Request body is too large.'));
      req.resume();
      return;
    }
  }
  req.on('data', (chunk: Buffer) => {
    totalBytes += chunk.length;
    if (totalBytes > MAX_BODY_BYTES) {
      reject(new Error('Request body is too large.'));
      req.resume();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  req.on('error', reject);
});

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
};

const hasOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean =>
  Object.keys(value).every(key => allowed.includes(key));

const parseJsonObject = (body: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(body);
    return isPlainObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const parseJsonInput = (body: string): HouseholdInventoryItemInput | undefined => {
  const value = parseJsonObject(body);
  if (value === undefined
    || !hasOnlyKeys(value, ['name', 'location', 'quantity', 'minimumQuantity', 'expiresOn'])
    || !Object.hasOwn(value, 'name')
    || !Object.hasOwn(value, 'quantity')
    || !Object.hasOwn(value, 'minimumQuantity')) return undefined;
  return value as unknown as HouseholdInventoryItemInput;
};

const parseJsonChanges = (body: string): HouseholdInventoryItemChanges | undefined => {
  const value = parseJsonObject(body);
  if (value === undefined
    || !hasOnlyKeys(value, ['name', 'location', 'quantity', 'minimumQuantity', 'expiresOn'])
    || Object.keys(value).length === 0) return undefined;
  return value as unknown as HouseholdInventoryItemChanges;
};

const parseFormKeys = (
  params: URLSearchParams,
  expectedKeys: readonly string[],
): boolean => {
  const entries = [...params.entries()];
  const keys = entries.map(([key]) => key);
  return keys.length === expectedKeys.length
    && new Set(keys).size === expectedKeys.length
    && keys.every(key => expectedKeys.includes(key));
};

const formNumber = (params: URLSearchParams, key: string): number => {
  const value = params.get(key) ?? '';
  return value.trim().length === 0 ? Number.NaN : Number(value);
};

const formOptionalText = (params: URLSearchParams, key: string): string | undefined => {
  const value = params.get(key) ?? '';
  return value.trim().length === 0 ? undefined : value;
};

const CREATE_FORM_KEYS = ['name', 'location', 'quantity', 'minimumQuantity', 'expiresOn'] as const;
const UPDATE_FORM_KEYS = ['quantity', 'minimumQuantity', 'location', 'expiresOn'] as const;

const parseCreateForm = (body: string): HouseholdInventoryItemInput | undefined => {
  const params = new URLSearchParams(body);
  if (!parseFormKeys(params, CREATE_FORM_KEYS)) return undefined;
  return {
    name: params.get('name') ?? '',
    location: formOptionalText(params, 'location'),
    quantity: formNumber(params, 'quantity'),
    minimumQuantity: formNumber(params, 'minimumQuantity'),
    expiresOn: formOptionalText(params, 'expiresOn'),
  };
};

const parseUpdateForm = (body: string): HouseholdInventoryItemChanges | undefined => {
  const params = new URLSearchParams(body);
  if (!parseFormKeys(params, UPDATE_FORM_KEYS)) return undefined;
  return {
    quantity: formNumber(params, 'quantity'),
    minimumQuantity: formNumber(params, 'minimumQuantity'),
    location: formOptionalText(params, 'location'),
    expiresOn: formOptionalText(params, 'expiresOn'),
  };
};

const decodeItemId = (encoded: string): string | undefined => {
  try {
    const itemId = decodeURIComponent(encoded);
    return itemId.length > 0 && !itemId.includes('/') ? itemId : undefined;
  } catch {
    return undefined;
  }
};

const itemIdFromRelativePath = (relativePath: string, suffix: '' | '/delete' = ''): string | undefined => {
  const prefix = 'items/';
  if (!relativePath.startsWith(prefix) || !relativePath.endsWith(suffix)) return undefined;
  const encodedId = relativePath.slice(prefix.length, relativePath.length - suffix.length);
  if (encodedId.includes('/')) return undefined;
  return decodeItemId(encodedId);
};

const statusForError = (code: string): number => {
  if (code === 'inventory_item_not_found') return 404;
  if (code === 'inventory_operation_failed') return 503;
  if (code === 'invalid_actor_context') return 500;
  return 400;
};

const errorMessage = (code: string): string => {
  if (code === 'invalid_inventory_item') {
    return 'Enter a name, non-negative quantity and minimum, and a valid YYYY-MM-DD expiry date.';
  }
  if (code === 'inventory_item_not_found') return 'Household inventory item not found.';
  if (code === 'invalid_actor_context') return 'A trusted household session is required.';
  return 'Household Inventory is temporarily unavailable.';
};

const noticeFromUrl = (url: URL): PageNotice | undefined => {
  if (url.searchParams.get('created') === '1') return { kind: 'success', message: 'Item added to household inventory.' };
  if (url.searchParams.get('updated') === '1') return { kind: 'success', message: 'Inventory item updated.' };
  if (url.searchParams.get('deleted') === '1') return { kind: 'success', message: 'Inventory item deleted.' };
  return undefined;
};

const expiryLabel = (state: HouseholdInventoryItem['expiryState']): string => {
  if (state === 'none') return 'No expiry';
  if (state === 'normal') return 'Normal';
  if (state === 'due_soon') return 'Expiring soon';
  return 'Expired';
};

const renderItem = (item: HouseholdInventoryItem, prefix: string): string => `
        <article class="inventory-item" data-testid="household-inventory-item" data-item-id="${escapeHtml(item.id)}">
          <div class="item-heading">
            <div>
              <p class="item-location">${escapeHtml(item.location ?? 'Unassigned location')}</p>
              <h2>${escapeHtml(item.name)}</h2>
            </div>
            <div class="status-stack" aria-label="Inventory status">
              <span class="status-badge ${item.lowStock ? 'status-warning' : 'status-ok'}" data-testid="${item.lowStock ? 'household-inventory-low-stock' : 'household-inventory-stock-ok'}">${item.lowStock ? 'Low stock' : 'Stock OK'}</span>
              <span class="status-badge ${item.expiryState === 'expired' ? 'status-danger' : item.expiryState === 'due_soon' ? 'status-warning' : 'status-neutral'}" data-testid="household-inventory-expiry-status" data-expiry-state="${escapeHtml(item.expiryState)}">${expiryLabel(item.expiryState)}</span>
            </div>
          </div>
          <div class="item-summary">
            <div><span class="summary-label">Quantity</span><strong data-testid="household-inventory-quantity">${escapeHtml(String(item.quantity))}</strong></div>
            <div><span class="summary-label">Minimum</span><strong data-testid="household-inventory-minimum">${escapeHtml(String(item.minimumQuantity))}</strong></div>
            <div><span class="summary-label">Expires</span><strong data-testid="household-inventory-expires-on">${escapeHtml(item.expiresOn ?? '—')}</strong></div>
          </div>
          ${item.lowStock ? `<form class="shopping-list-form" method="post" action="/shopping-list/items" data-testid="household-inventory-add-to-shopping-list-form">
            <input name="sourceInventoryItemId" type="hidden" value="${escapeHtml(item.id)}">
            <button type="submit" data-testid="household-inventory-add-to-shopping-list">Add to shopping list</button>
          </form>` : ''}
          <details class="edit-panel">
            <summary data-testid="household-inventory-edit-toggle">Edit item</summary>
            <form method="post" action="${prefix}/items/${encodeURIComponent(item.id)}" data-testid="household-inventory-edit-form">
              <div class="form-grid compact-grid">
                <label>Quantity<input name="quantity" type="number" min="0" step="any" required value="${escapeHtml(String(item.quantity))}"></label>
                <label>Minimum quantity<input name="minimumQuantity" type="number" min="0" step="any" required value="${escapeHtml(String(item.minimumQuantity))}"></label>
                <label>Location<input name="location" type="text" value="${escapeHtml(item.location ?? '')}"></label>
                <label>Expires on<input name="expiresOn" type="date" value="${escapeHtml(item.expiresOn ?? '')}"></label>
              </div>
              <div class="form-actions"><button type="submit">Save changes</button></div>
            </form>
            <form method="post" action="${prefix}/items/${encodeURIComponent(item.id)}/delete" data-testid="household-inventory-delete-form" onsubmit="return window.confirm('Delete this inventory item?');">
              <button class="danger-button" type="submit">Delete item</button>
            </form>
          </details>
        </article>`;

export function renderHouseholdInventoryPage(
  items: readonly HouseholdInventoryItem[] = [],
  notice?: PageNotice,
  prefix = HOUSEHOLD_INVENTORY_USER_SURFACE_PATH,
): string {
  const statusMarkup = notice === undefined
    ? ''
    : `<p class="notice ${notice.kind}" data-testid="household-inventory-${notice.kind}">${escapeHtml(notice.message)}</p>`;
  const itemsMarkup = items.length === 0
    ? '<p class="empty-state" data-testid="household-inventory-empty">No household supplies have been added yet.</p>'
    : `<div class="inventory-grid" data-testid="household-inventory-items">${items.map(item => renderItem(item, prefix)).join('')}</div>`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Household Inventory</title>
    <style>
      :root { color-scheme: light; font-family: ui-rounded, "Avenir Next", system-ui, sans-serif; color: #243247; background: #f4f8fb; }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f8fb 0%, #eaf3f7 100%); }
      a { color: inherit; }
      .page { width: min(calc(100% - 2rem), 76rem); margin: 0 auto; padding: clamp(1.25rem, 4vw, 3.5rem) 0; }
      .topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 2rem; }
      .back-link { color: #3e8dad; font-weight: 800; text-decoration: none; }
      .eyebrow { margin: 0 0 .65rem; color: #3e8dad; font-size: .78rem; font-weight: 900; letter-spacing: .13em; }
      h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: .65rem; font-size: clamp(2.25rem, 7vw, 4.8rem); letter-spacing: -.05em; line-height: .98; }
      h2 { margin-bottom: .4rem; font-size: 1.35rem; }
      .lede { max-width: 42rem; margin-bottom: 0; color: #60738a; font-size: 1.05rem; line-height: 1.6; }
      .panel { padding: clamp(1rem, 3vw, 1.5rem); border: 1px solid #d3e1e8; border-radius: 1.25rem; background: rgba(255, 255, 255, .9); box-shadow: 0 .75rem 1.8rem rgba(41, 76, 99, .08); }
      .create-panel { margin-bottom: 1.25rem; }
      .panel-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
      .panel-heading h2 { margin-bottom: 0; }
      .record-meta, .item-location, .summary-label { color: #71859a; font-size: .85rem; }
      .record-meta { margin-bottom: 1rem; }
      .form-grid { display: grid; grid-template-columns: repeat(5, minmax(0, 1fr)); gap: .8rem; }
      .compact-grid { grid-template-columns: repeat(4, minmax(0, 1fr)); }
      label { display: grid; gap: .35rem; color: #52677d; font-size: .82rem; font-weight: 800; }
      input { width: 100%; min-height: 2.65rem; padding: .6rem .7rem; border: 1px solid #c6d7e0; border-radius: .7rem; color: #243247; background: #fff; font: inherit; }
      input:focus-visible, button:focus-visible, summary:focus-visible, a:focus-visible { outline: 3px solid rgba(62, 141, 173, .35); outline-offset: 2px; }
      button { min-height: 2.65rem; padding: .6rem 1rem; border: 0; border-radius: .7rem; color: #fff; background: #3e8dad; font: inherit; font-weight: 900; cursor: pointer; }
      button:hover { background: #2e708d; }
      .form-actions { display: flex; justify-content: flex-end; margin-top: 1rem; }
      .inventory-header { display: flex; align-items: end; justify-content: space-between; gap: 1rem; margin: 2rem 0 1rem; }
      .inventory-header h2 { margin: 0; font-size: 1.55rem; }
      .inventory-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
      .inventory-item { min-width: 0; padding: 1.15rem; border: 1px solid #d3e1e8; border-radius: 1.15rem; background: rgba(255, 255, 255, .94); box-shadow: 0 .65rem 1.4rem rgba(41, 76, 99, .07); }
      .item-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
      .item-location { margin-bottom: .35rem; }
      .status-stack { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .4rem; }
      .status-badge { display: inline-flex; align-items: center; min-height: 1.85rem; padding: .25rem .6rem; border-radius: 999px; font-size: .76rem; font-weight: 900; white-space: nowrap; }
      .status-ok { color: #1d6b52; background: #dff5e9; }
      .status-neutral { color: #52677d; background: #edf3f6; }
      .status-warning { color: #8a5c08; background: #fff0c2; }
      .status-danger { color: #a33737; background: #ffe0e0; }
      .item-summary { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .7rem; margin: 1.2rem 0; padding: .85rem 0; border-top: 1px solid #e4edf1; border-bottom: 1px solid #e4edf1; }
      .item-summary > div { display: grid; gap: .25rem; min-width: 0; }
      .item-summary strong { overflow-wrap: anywhere; }
      .shopping-list-form { display: flex; justify-content: flex-end; margin: 0 0 1rem; }
      .edit-panel summary { color: #3e8dad; font-weight: 900; cursor: pointer; }
      .edit-panel form { margin-top: 1rem; }
      .edit-panel .danger-button { color: #a33737; background: transparent; border: 1px solid #efb8b8; }
      .edit-panel .danger-button:hover { background: #fff0f0; }
      .notice, .empty-state { padding: .85rem 1rem; border-radius: .8rem; }
      .notice { margin: 0 0 1.25rem; font-weight: 800; }
      .notice.success { color: #1d6b52; background: #dff5e9; }
      .notice.error { color: #a33737; background: #ffe0e0; }
      .empty-state { color: #60738a; background: #edf3f6; }
      @media (max-width: 900px) { .form-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .form-grid button { grid-column: 1 / -1; } }
      @media (max-width: 680px) { .page { width: min(calc(100% - 1rem), 76rem); } .topbar, .inventory-header, .item-heading { align-items: flex-start; flex-direction: column; } .inventory-grid { grid-template-columns: 1fr; } .status-stack { justify-content: flex-start; } .item-summary { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
      @media (max-width: 430px) { .form-grid, .compact-grid { grid-template-columns: 1fr; } .item-summary { gap: .45rem; font-size: .9rem; } }
    </style>
  </head>
  <body>
    <main class="page" data-testid="household-inventory-page">
      <div class="topbar"><a class="back-link" href="/">← Family Platform home</a><a class="back-link" href="/shopping-list" data-testid="household-inventory-shopping-list-link">Shopping List →</a></div>
      <header>
        <p class="eyebrow">HOUSEHOLD INVENTORY</p>
        <h1>Keep the home stocked.</h1>
        <p class="lede">Track everyday supplies by location, see low-stock items at a glance, and get a clear expiry signal before something is forgotten.</p>
      </header>
      ${statusMarkup}
      <section class="panel create-panel" aria-labelledby="household-inventory-create-title">
        <div class="panel-heading"><h2 id="household-inventory-create-title">Add a supply</h2><span class="record-meta">Saved to this household</span></div>
        <form method="post" action="${prefix}/items" data-testid="household-inventory-create-form">
          <div class="form-grid">
            <label>Name<input name="name" type="text" required placeholder="e.g. Dish soap"></label>
            <label>Location<input name="location" type="text" placeholder="e.g. Kitchen"></label>
            <label>Quantity<input name="quantity" type="number" min="0" step="any" required placeholder="0"></label>
            <label>Minimum quantity<input name="minimumQuantity" type="number" min="0" step="any" required placeholder="0"></label>
            <label>Expires on<input name="expiresOn" type="date"></label>
          </div>
          <div class="form-actions"><button type="submit" data-testid="household-inventory-create-submit">Add item</button></div>
        </form>
      </section>
      <div class="inventory-header"><div><p class="eyebrow">CURRENT STOCK</p><h2>Household supplies</h2></div><span class="record-meta" data-testid="household-inventory-count">${items.length} item${items.length === 1 ? '' : 's'}</span></div>
      ${itemsMarkup}
    </main>
  </body>
</html>`;
}

const resultError = <T>(
  result: HouseholdInventoryServiceResult<T>,
): result is Extract<HouseholdInventoryServiceResult<T>, { readonly status: 'error' }> =>
  result.status === 'error';

export interface HouseholdInventoryUserSurfaceOptions {
  readonly databaseFilePath?: string | undefined;
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: HouseholdInventoryIdGenerator | undefined;
  readonly dueSoonDays?: number | undefined;
}

export interface HouseholdInventoryUserSurface {
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  close(): void;
}

export function createHouseholdInventoryUserSurface(
  options: HouseholdInventoryUserSurfaceOptions,
): HouseholdInventoryUserSurface {
  if (typeof options?.resolveTrustedContext !== 'function') {
    throw new TypeError('Household Inventory trusted household context is required.');
  }

  const databaseFilePath = options.databaseFilePath ?? DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH;
  fs.mkdirSync(path.dirname(databaseFilePath), { recursive: true });
  const repository = new SqliteHouseholdInventoryRepository(databaseFilePath);
  const clock: Clock = options.clock ?? { now: () => Date.now() };
  const service: HouseholdInventoryService = createHouseholdInventoryService({
    repository,
    clock,
    idGenerator: options.idGenerator,
    dueSoonDays: options.dueSoonDays,
  });

  const renderCurrentPage = (
    actor: AccountingActorContext,
    res: http.ServerResponse,
    status: number,
    notice?: PageNotice,
    prefix = HOUSEHOLD_INVENTORY_USER_SURFACE_PATH,
  ): void => {
    const result = service.listItems(actor);
    if (resultError(result)) {
      sendHtml(res, statusForError(result.error.code), renderHouseholdInventoryPage([], {
        kind: 'error',
        message: errorMessage(result.error.code),
      }, prefix));
      return;
    }
    sendHtml(res, status, renderHouseholdInventoryPage(result.value, notice, prefix));
  };

  const sendServiceError = <T>(
    res: http.ServerResponse,
    result: HouseholdInventoryServiceResult<T>,
  ): void => {
    if (!resultError(result)) return;
    sendJsonError(res, statusForError(result.error.code), result.error.code, errorMessage(result.error.code));
  };

  const handleApiRequest = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    actor: AccountingActorContext,
    relativePath: string,
  ): Promise<void> => {
    if (relativePath === 'api/items') {
      if (req.method === 'GET') {
        sendServiceResult(res, service.listItems(actor), value => ({ ok: true, items: value }));
        return;
      }
      if (req.method !== 'POST') {
        sendMethodNotAllowed(res, 'GET, POST');
        return;
      }
      let body: string;
      try {
        body = await readRequestBody(req);
      } catch {
        sendJsonError(res, 400, 'invalid_request', 'The request body could not be read.');
        return;
      }
      const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
      const input = contentType.includes('application/json')
        ? parseJsonInput(body)
        : parseCreateForm(body);
      if (input === undefined) {
        sendJsonError(res, 400, 'invalid_request', 'A valid inventory item is required.');
        return;
      }
      const result = service.createItem(actor, input);
      if (resultError(result)) {
        sendServiceError(res, result);
        return;
      }
      sendJson(res, 201, { ok: true, item: result.value });
      return;
    }

    const itemPath = relativePath.startsWith('api/')
      ? relativePath.slice('api/'.length)
      : relativePath;
    const itemId = itemIdFromRelativePath(itemPath);
    if (itemId === undefined) {
      const deleteItemId = itemIdFromRelativePath(itemPath, '/delete');
      if (deleteItemId === undefined) {
        sendJsonError(res, 404, 'not_found', 'Inventory route not found.');
        return;
      }
      if (req.method !== 'DELETE' && req.method !== 'POST') {
        sendMethodNotAllowed(res, 'DELETE');
        return;
      }
      const result = service.deleteItem(actor, deleteItemId);
      if (resultError(result)) {
        sendServiceError(res, result);
        return;
      }
      sendJson(res, 200, { ok: true, ...result.value });
      return;
    }

    if (req.method === 'GET') {
      sendServiceResult(res, service.getItem(actor, itemId), value => ({ ok: true, item: value }));
      return;
    }
    if (req.method === 'DELETE') {
      const result = service.deleteItem(actor, itemId);
      if (resultError(result)) {
        sendServiceError(res, result);
        return;
      }
      sendJson(res, 200, { ok: true, ...result.value });
      return;
    }
    if (req.method !== 'PATCH' && req.method !== 'PUT') {
      sendMethodNotAllowed(res, 'GET, PATCH, DELETE');
      return;
    }
    let body: string;
    try {
      body = await readRequestBody(req);
    } catch {
      sendJsonError(res, 400, 'invalid_request', 'The request body could not be read.');
      return;
    }
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    const changes = contentType.includes('application/json')
      ? parseJsonChanges(body)
      : parseUpdateForm(body);
    if (changes === undefined) {
      sendJsonError(res, 400, 'invalid_request', 'At least one inventory field must be updated.');
      return;
    }
    const result = service.updateItem(actor, itemId, changes);
    if (resultError(result)) {
      sendServiceError(res, result);
      return;
    }
    sendJson(res, 200, { ok: true, item: result.value });
  };

  return {
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const prefix = inventoryPrefixFromPath(url.pathname);
      if (prefix === undefined || !isInventoryPath(url.pathname)) {
        sendJsonError(res, 404, 'not_found', 'Inventory route not found.');
        return;
      }
      const relativePath = url.pathname.slice(prefix.length).replace(/^\/+/, '').replace(/\/+$/, '');

      let context: Awaited<ReturnType<AccountingTrustedContextResolver>>;
      try {
        context = await options.resolveTrustedContext(requestInfoFrom(req));
      } catch {
        sendHtml(res, 503, renderHouseholdInventoryPage([], {
          kind: 'error',
          message: 'A trusted household session is required to view Inventory.',
        }, prefix));
        return;
      }

      if (relativePath === '' && req.method === 'GET') {
        const result = service.listItems(context.actor);
        if (resultError(result)) {
          sendHtml(res, statusForError(result.error.code), renderHouseholdInventoryPage([], {
            kind: 'error',
            message: errorMessage(result.error.code),
          }, prefix));
          return;
        }
        sendHtml(res, 200, renderHouseholdInventoryPage(result.value, noticeFromUrl(url), prefix));
        return;
      }
      if (relativePath === '') {
        sendMethodNotAllowed(res, 'GET');
        return;
      }

      if (relativePath === 'api/items' || relativePath.startsWith('api/items/')) {
        await handleApiRequest(req, res, context.actor, relativePath);
        return;
      }

      if (relativePath === 'items') {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        let body: string;
        try {
          body = await readRequestBody(req);
        } catch {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'The item form could not be read.',
          }, prefix);
          return;
        }
        const parsed = parseCreateForm(body);
        if (parsed === undefined) {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'Complete all item fields before saving.',
          }, prefix);
          return;
        }
        const result = service.createItem(context.actor, parsed);
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          }, prefix);
          return;
        }
        sendRedirect(res, `${prefix}?created=1`);
        return;
      }

      const deleteItemId = itemIdFromRelativePath(relativePath, '/delete');
      if (deleteItemId !== undefined) {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        const result = service.deleteItem(context.actor, deleteItemId);
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          }, prefix);
          return;
        }
        sendRedirect(res, `${prefix}?deleted=1`);
        return;
      }

      const itemId = itemIdFromRelativePath(relativePath);
      if (itemId !== undefined) {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        let body: string;
        try {
          body = await readRequestBody(req);
        } catch {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'The item form could not be read.',
          }, prefix);
          return;
        }
        const parsed = parseUpdateForm(body);
        if (parsed === undefined) {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'Complete the quantity, minimum, location, and expiry fields before saving.',
          }, prefix);
          return;
        }
        const result = service.updateItem(context.actor, itemId, parsed);
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          }, prefix);
          return;
        }
        sendRedirect(res, `${prefix}?updated=1`);
        return;
      }

      sendJsonError(res, 404, 'not_found', 'Inventory route not found.');
    },
    close() {
      repository.close();
    },
  };
}

const sendServiceResult = <T>(
  res: http.ServerResponse,
  result: HouseholdInventoryServiceResult<T>,
  project: (value: T) => unknown,
): void => {
  if (resultError(result)) {
    sendJsonError(res, statusForError(result.error.code), result.error.code, errorMessage(result.error.code));
    return;
  }
  sendJson(res, 200, project(result.value));
};

export type HouseholdInventoryHttpRequest = AccountingHttpRequest;
