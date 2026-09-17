import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import type {
  AccountingActorContext,
  AccountingHttpHeaderValue,
  Clock,
  HouseholdShoppingListItem,
} from '@family-platform/domain';
import type {
  AccountingHttpRequestInfo,
  AccountingTrustedContextResolver,
} from '../accounting/node-http-server.js';
import { SqliteHouseholdInventoryRepository } from '../household-inventory/repository.js';
import { createHouseholdInventoryService } from '../household-inventory/service.js';
import {
  DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH,
} from '../household-inventory/user-surface.js';
import {
  SqliteHouseholdShoppingListRepository,
} from './repository.js';
import {
  createHouseholdShoppingListService,
  type HouseholdShoppingListIdGenerator,
  type HouseholdShoppingListService,
  type HouseholdShoppingListServiceResult,
} from './service.js';

export const HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH = '/shopping-list';
export const HOUSEHOLD_SHOPPING_LIST_ITEMS_API_PATH = `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}/api/items`;
export const HOUSEHOLD_SHOPPING_LIST_ITEMS_PATH = `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}/items`;

export const DEFAULT_HOUSEHOLD_SHOPPING_LIST_DATABASE_FILE_PATH = path.join(
  process.cwd(),
  '.runtime',
  'fp2-b097-household-shopping-list',
  'household-shopping-list.sqlite',
);

const MAX_BODY_BYTES = 64 * 1024;

type PageNotice =
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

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

type ShoppingListAddRequest =
  | { readonly kind: 'inventory'; readonly sourceInventoryItemId: string }
  | { readonly kind: 'manual'; readonly itemName: string; readonly requestedQuantity: number };

type ShoppingListEditRequest = {
  readonly itemName: string;
  readonly requestedQuantity: number;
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

const parseAddRequest = (body: string, contentType: string): ShoppingListAddRequest | undefined => {
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (!isPlainObject(parsed)) return undefined;
      if (Object.keys(parsed).length === 1 && typeof parsed.sourceInventoryItemId === 'string') {
        return { kind: 'inventory', sourceInventoryItemId: parsed.sourceInventoryItemId };
      }
      if (Object.keys(parsed).length === 2
        && typeof parsed.itemName === 'string'
        && typeof parsed.requestedQuantity === 'number') {
        return {
          kind: 'manual',
          itemName: parsed.itemName,
          requestedQuantity: parsed.requestedQuantity,
        };
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  const params = new URLSearchParams(body);
  if (parseFormKeys(params, ['sourceInventoryItemId'])) {
    return { kind: 'inventory', sourceInventoryItemId: params.get('sourceInventoryItemId') ?? '' };
  }
  if (parseFormKeys(params, ['itemName', 'requestedQuantity'])) {
    return {
      kind: 'manual',
      itemName: params.get('itemName') ?? '',
      requestedQuantity: formNumber(params, 'requestedQuantity'),
    };
  }
  return undefined;
};

const parseEditRequest = (body: string, contentType: string): ShoppingListEditRequest | undefined => {
  if (contentType.toLowerCase().includes('application/json')) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (!isPlainObject(parsed)
        || Object.keys(parsed).length !== 2
        || typeof parsed.itemName !== 'string'
        || typeof parsed.requestedQuantity !== 'number') {
        return undefined;
      }
      return {
        itemName: parsed.itemName,
        requestedQuantity: parsed.requestedQuantity,
      };
    } catch {
      return undefined;
    }
  }

  const params = new URLSearchParams(body);
  if (!parseFormKeys(params, ['itemName', 'requestedQuantity'])) return undefined;
  return {
    itemName: params.get('itemName') ?? '',
    requestedQuantity: formNumber(params, 'requestedQuantity'),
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

const itemIdFromRelativePath = (
  relativePath: string,
  suffix: '' | '/delete' | '/purchase' | '/edit' = '',
): string | undefined => {
  const prefix = 'items/';
  if (!relativePath.startsWith(prefix) || !relativePath.endsWith(suffix)) return undefined;
  const encodedId = relativePath.slice(prefix.length, relativePath.length - suffix.length);
  if (encodedId.includes('/')) return undefined;
  return decodeItemId(encodedId);
};

const resultError = <T>(
  result: HouseholdShoppingListServiceResult<T>,
): result is Extract<HouseholdShoppingListServiceResult<T>, { readonly status: 'error' }> =>
  result.status === 'error';

const statusForError = (code: string): number => {
  if (code === 'inventory_item_not_found' || code === 'shopping_list_item_not_found') return 404;
  if (code === 'inventory_item_not_low_stock') return 409;
  if (code === 'shopping_list_operation_failed') return 503;
  if (code === 'invalid_actor_context') return 500;
  return 400;
};

const errorMessage = (code: string): string => {
  if (code === 'invalid_shopping_list_item') {
    return 'Enter a non-empty item name and a positive quantity.';
  }
  if (code === 'inventory_item_not_found') return 'Household inventory item not found.';
  if (code === 'inventory_item_not_low_stock') {
    return 'Only a low-stock inventory item can be added to the Shopping List.';
  }
  if (code === 'shopping_list_item_not_found') return 'Household Shopping List item not found.';
  if (code === 'invalid_actor_context') return 'A trusted household session is required.';
  return 'Household Shopping List is temporarily unavailable.';
};

const noticeFromUrl = (url: URL): PageNotice | undefined => {
  if (url.searchParams.get('added') === '1') {
    return { kind: 'success', message: 'Shopping request added or refreshed.' };
  }
  if (url.searchParams.get('purchased') === '1') {
    return { kind: 'success', message: 'Shopping request purchased.' };
  }
  if (url.searchParams.get('deleted') === '1') {
    return { kind: 'success', message: 'Shopping request removed.' };
  }
  if (url.searchParams.get('updated') === '1') {
    return { kind: 'success', message: 'Shopping request updated.' };
  }
  return undefined;
};

const normalizeSearchQuery = (query: string | null | undefined): string => query?.trim() ?? '';

const renderItem = (item: HouseholdShoppingListItem): string => {
  const isManual = item.sourceInventoryItemId === null;
  const encodedItemId = encodeURIComponent(item.id);
  const editMarkup = isManual
    ? `<details class="edit-panel" data-testid="household-shopping-list-edit">
              <summary>Edit</summary>
              <form method="post" action="${HOUSEHOLD_SHOPPING_LIST_ITEMS_PATH}/${encodedItemId}/edit" data-testid="household-shopping-list-edit-form">
                <div class="form-grid">
                  <label>Item name<input name="itemName" type="text" value="${escapeHtml(item.itemName)}" required data-testid="household-shopping-list-edit-name"></label>
                  <label>Quantity<input name="requestedQuantity" type="number" min="0" step="any" value="${escapeHtml(String(item.requestedQuantity))}" required data-testid="household-shopping-list-edit-quantity"></label>
                </div>
                <div class="edit-actions">
                  <button class="add-button" type="submit" data-testid="household-shopping-list-edit-save">Save</button>
                  <button class="secondary-button" type="button" data-testid="household-shopping-list-edit-cancel" onclick="this.form.reset(); this.closest('details').open = false">Cancel</button>
                </div>
              </form>
            </details>`
    : '';

  return `
        <article class="shopping-item" data-testid="household-shopping-list-item" data-item-id="${escapeHtml(item.id)}" data-source-type="${item.sourceInventoryItemId === null ? 'manual' : 'inventory'}" data-source-inventory-item-id="${escapeHtml(item.sourceInventoryItemId ?? '')}">
          <div class="item-copy">
            <p class="item-meta">${item.sourceInventoryItemId === null ? 'Manual shopping item' : 'Inventory replenishment'}</p>
            <h2 data-testid="household-shopping-list-item-name">${escapeHtml(item.itemName)}</h2>
            ${editMarkup}
          </div>
          <div class="item-actions">
            <p class="quantity"><span>${item.sourceInventoryItemId === null ? 'Quantity requested' : 'Quantity needed'}</span><strong data-testid="household-shopping-list-requested-quantity">${escapeHtml(String(item.requestedQuantity))}</strong></p>
            <div class="item-buttons">
              <form method="post" action="${HOUSEHOLD_SHOPPING_LIST_ITEMS_PATH}/${encodedItemId}/purchase" data-testid="household-shopping-list-purchase-form">
                <button class="purchase-button" type="submit" data-testid="household-shopping-list-purchase">Mark Purchased</button>
              </form>
              <form method="post" action="${HOUSEHOLD_SHOPPING_LIST_ITEMS_PATH}/${encodedItemId}/delete" data-testid="household-shopping-list-delete-form" onsubmit="return window.confirm('Remove this shopping request?');">
                <button class="danger-button" type="submit" data-testid="household-shopping-list-delete">Remove</button>
              </form>
            </div>
          </div>
        </article>`;
};

export function renderHouseholdShoppingListPage(
  items: readonly HouseholdShoppingListItem[] = [],
  notice?: PageNotice,
  searchQuery?: string | null,
): string {
  const normalizedSearchQuery = normalizeSearchQuery(searchQuery);
  const normalizedSearchQueryLower = normalizedSearchQuery.toLowerCase();
  const visibleItems = normalizedSearchQueryLower.length === 0
    ? items
    : items.filter(item => item.itemName.toLowerCase().includes(normalizedSearchQueryLower));
  const noticeMarkup = notice === undefined
    ? ''
    : `<p class="notice ${notice.kind}" data-testid="household-shopping-list-${notice.kind}">${escapeHtml(notice.message)}</p>`;
  const searchMarkup = `
      <section class="panel search-panel" aria-labelledby="household-shopping-list-search-title">
        <div class="panel-heading"><h2 id="household-shopping-list-search-title">Find an item</h2><span class="record-meta">Search active requests by name</span></div>
        <form class="search-form" method="get" action="${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}" data-testid="household-shopping-list-search-form">
          <label for="household-shopping-list-search-input">Search by item name<input id="household-shopping-list-search-input" name="q" type="search" value="${escapeHtml(normalizedSearchQuery)}" placeholder="e.g. Garbage bags" data-testid="household-shopping-list-search-input"></label>
          <div class="search-actions">
            <button class="add-button" type="submit" data-testid="household-shopping-list-search-submit">Search</button>
            ${normalizedSearchQuery.length === 0 ? '' : `<a class="clear-link" href="${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}" data-testid="household-shopping-list-search-clear">Clear</a>`}
          </div>
        </form>
      </section>`;
  const itemsMarkup = visibleItems.length > 0
    ? `<div class="shopping-items" data-testid="household-shopping-list-items">${visibleItems.map(renderItem).join('')}</div>`
    : normalizedSearchQuery.length > 0 && items.length > 0
      ? `<p class="empty-state" data-testid="household-shopping-list-no-match">No active shopping requests match &quot;${escapeHtml(normalizedSearchQuery)}&quot;.</p>`
      : '<p class="empty-state" data-testid="household-shopping-list-empty">Your household shopping list is empty.</p>';

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Household Shopping List</title>
    <style>
      :root { color-scheme: light; font-family: ui-rounded, "Avenir Next", system-ui, sans-serif; color: #243247; background: #f4f8fb; }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f8fb 0%, #eaf3f7 100%); }
      a { color: inherit; }
      .page { width: min(calc(100% - 2rem), 64rem); margin: 0 auto; padding: clamp(1.25rem, 4vw, 3.5rem) 0; }
      .topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 2rem; }
      .back-link { color: #3e8dad; font-weight: 800; text-decoration: none; }
      .eyebrow, .item-meta { color: #3e8dad; font-size: .78rem; font-weight: 900; letter-spacing: .12em; }
      .eyebrow { margin: 0 0 .65rem; }
      h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: .65rem; font-size: clamp(2.25rem, 7vw, 4.8rem); letter-spacing: -.05em; line-height: .98; }
      h2 { margin-bottom: 0; font-size: 1.35rem; overflow-wrap: anywhere; }
      .lede { max-width: 42rem; margin-bottom: 2rem; color: #60738a; font-size: 1.05rem; line-height: 1.6; }
      .notice, .empty-state { padding: 1rem 1.1rem; border-radius: .85rem; }
      .notice { margin-bottom: 1.25rem; font-weight: 800; }
      .notice.success { color: #1d6b52; background: #dff5e9; }
      .notice.error { color: #a33737; background: #ffe0e0; }
      .empty-state { color: #60738a; background: rgba(255, 255, 255, .9); border: 1px solid #d3e1e8; }
      .panel { padding: clamp(1rem, 3vw, 1.5rem); border: 1px solid #d3e1e8; border-radius: 1.15rem; background: rgba(255, 255, 255, .9); box-shadow: 0 .65rem 1.4rem rgba(41, 76, 99, .06); }
      .create-panel, .search-panel { margin-bottom: 1.25rem; }
      .panel-heading { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
      .panel-heading h2 { margin: 0; font-size: 1.35rem; }
      .record-meta { color: #71859a; font-size: .85rem; }
      .form-grid { display: grid; grid-template-columns: minmax(0, 2fr) minmax(8rem, 1fr); gap: .8rem; }
      .search-form { display: flex; align-items: flex-end; gap: .8rem; }
      .search-form label { flex: 1; }
      .search-actions { display: flex; align-items: center; gap: .6rem; }
      .clear-link { color: #3e8dad; font-weight: 900; text-decoration: none; }
      label { display: grid; gap: .35rem; color: #52677d; font-size: .82rem; font-weight: 800; }
      input { width: 100%; min-height: 2.65rem; padding: .6rem .7rem; border: 1px solid #c6d7e0; border-radius: .7rem; color: #243247; background: #fff; font: inherit; }
      input:focus-visible, button:focus-visible, a:focus-visible { outline: 3px solid rgba(62, 141, 173, .35); outline-offset: 2px; }
      .form-actions { display: flex; justify-content: flex-end; margin-top: 1rem; }
      .add-button { border: 0; color: #fff; background: #3e8dad; }
      .add-button:hover { background: #2e708d; }
      .shopping-items { display: grid; gap: 1rem; }
      .shopping-item { display: flex; align-items: center; justify-content: space-between; gap: 1rem; min-width: 0; padding: 1.15rem; border: 1px solid #d3e1e8; border-radius: 1.15rem; background: rgba(255, 255, 255, .94); box-shadow: 0 .65rem 1.4rem rgba(41, 76, 99, .07); }
      .item-copy { flex: 1; min-width: 0; }
      .item-meta { margin-bottom: .35rem; }
      .item-actions { display: flex; align-items: center; gap: 1rem; min-width: 0; }
      .item-buttons { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: .6rem; }
      .edit-panel { margin-top: 1rem; }
      .edit-panel summary { width: fit-content; padding: .45rem .75rem; border: 1px solid #c6d7e0; border-radius: .65rem; color: #3e8dad; background: #f7fbfd; font-weight: 900; cursor: pointer; }
      .edit-panel summary:hover { background: #eaf3f7; }
      .edit-panel form { margin-top: .8rem; padding: .9rem; border: 1px solid #d3e1e8; border-radius: .85rem; background: #f7fbfd; }
      .edit-actions { display: flex; justify-content: flex-end; gap: .6rem; margin-top: 1rem; }
      .secondary-button { border-color: #c6d7e0; color: #52677d; background: #fff; }
      .secondary-button:hover { background: #eaf3f7; }
      .quantity { display: grid; gap: .2rem; margin-bottom: 0; color: #71859a; font-size: .8rem; text-align: right; white-space: nowrap; }
      .quantity strong { color: #243247; font-size: 1.45rem; }
      button { min-height: 2.65rem; padding: .6rem 1rem; border: 1px solid #efb8b8; border-radius: .7rem; color: #a33737; background: transparent; font: inherit; font-weight: 900; cursor: pointer; }
      button:hover { background: #fff0f0; }
      .purchase-button { border-color: #a7d8b9; color: #1d6b52; background: #f4fff8; }
      .purchase-button:hover { background: #dff5e9; }
      button:focus-visible, a:focus-visible { outline: 3px solid rgba(62, 141, 173, .35); outline-offset: 2px; }
      @media (max-width: 600px) { .page { width: min(calc(100% - 1rem), 64rem); } .topbar, .shopping-item, .search-form { align-items: flex-start; flex-direction: column; } .search-form label { width: 100%; } .search-actions { justify-content: flex-start; } .item-actions { justify-content: space-between; width: 100%; } .item-buttons { justify-content: flex-start; width: 100%; } .quantity { text-align: left; } }
      @media (max-width: 430px) { .form-grid { grid-template-columns: 1fr; } .panel-heading { align-items: flex-start; flex-direction: column; gap: .35rem; } }
    </style>
  </head>
  <body>
    <main class="page" data-testid="household-shopping-list-page">
      <div class="topbar"><a class="back-link" href="/">← Family Platform home</a><a class="back-link" href="/inventory" data-testid="household-shopping-list-inventory-link">Inventory →</a></div>
      <header>
        <p class="eyebrow">HOUSEHOLD SHOPPING LIST</p>
        <h1>Keep a clear list of things to buy.</h1>
        <p class="lede">Add everyday items directly, or bring in a replenishment request when household Inventory is running low.</p>
      </header>
      ${noticeMarkup}
      ${searchMarkup}
      <section class="panel create-panel" aria-labelledby="household-shopping-list-create-title">
        <div class="panel-heading"><h2 id="household-shopping-list-create-title">Add a shopping item</h2><span class="record-meta">Saved to this household</span></div>
        <form method="post" action="${HOUSEHOLD_SHOPPING_LIST_ITEMS_PATH}" data-testid="household-shopping-list-manual-create-form">
          <div class="form-grid">
            <label>Item name<input name="itemName" type="text" required placeholder="e.g. Garbage bags"></label>
            <label>Quantity<input name="requestedQuantity" type="number" min="0" step="any" value="1" required></label>
          </div>
          <div class="form-actions"><button class="add-button" type="submit" data-testid="household-shopping-list-manual-create-submit">Add item</button></div>
        </form>
      </section>
      <section aria-label="Current household shopping requests">
        ${itemsMarkup}
      </section>
    </main>
  </body>
</html>`;
}

export interface HouseholdShoppingListUserSurfaceOptions {
  readonly databaseFilePath?: string | undefined;
  readonly inventoryDatabaseFilePath?: string | undefined;
  readonly resolveTrustedContext: AccountingTrustedContextResolver;
  readonly clock?: Clock | undefined;
  readonly idGenerator?: HouseholdShoppingListIdGenerator | undefined;
}

export interface HouseholdShoppingListUserSurface {
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  close(): void;
}

export function createHouseholdShoppingListUserSurface(
  options: HouseholdShoppingListUserSurfaceOptions,
): HouseholdShoppingListUserSurface {
  if (typeof options?.resolveTrustedContext !== 'function') {
    throw new TypeError('Household Shopping List trusted household context is required.');
  }

  const databaseFilePath = options.databaseFilePath ?? DEFAULT_HOUSEHOLD_SHOPPING_LIST_DATABASE_FILE_PATH;
  const inventoryDatabaseFilePath = options.inventoryDatabaseFilePath
    ?? DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH;
  fs.mkdirSync(path.dirname(databaseFilePath), { recursive: true });
  fs.mkdirSync(path.dirname(inventoryDatabaseFilePath), { recursive: true });

  const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryDatabaseFilePath);
  let repository: SqliteHouseholdShoppingListRepository;
  try {
    repository = new SqliteHouseholdShoppingListRepository(databaseFilePath, inventoryDatabaseFilePath);
  } catch (error) {
    inventoryRepository.close();
    throw error;
  }
  const clock: Clock = options.clock ?? { now: () => Date.now() };
  const inventoryService = createHouseholdInventoryService({ repository: inventoryRepository, clock });
  const service: HouseholdShoppingListService = createHouseholdShoppingListService({
    repository,
    inventoryService,
    clock,
    idGenerator: options.idGenerator,
  });

  const renderCurrentPage = (
    actor: AccountingActorContext,
    res: http.ServerResponse,
    status: number,
    notice?: PageNotice,
  ): void => {
    const result = service.listItems(actor);
    if (resultError(result)) {
      sendHtml(res, statusForError(result.error.code), renderHouseholdShoppingListPage([], {
        kind: 'error',
        message: errorMessage(result.error.code),
      }));
      return;
    }
    sendHtml(res, status, renderHouseholdShoppingListPage(result.value, notice));
  };

  const sendServiceError = <T>(
    res: http.ServerResponse,
    result: HouseholdShoppingListServiceResult<T>,
  ): void => {
    if (!resultError(result)) return;
    sendJsonError(res, statusForError(result.error.code), result.error.code, errorMessage(result.error.code));
  };

  const addFromRequest = async (
    req: http.IncomingMessage,
    actor: AccountingActorContext,
  ): Promise<HouseholdShoppingListServiceResult<HouseholdShoppingListItem> | undefined> => {
    let body: string;
    try {
      body = await readRequestBody(req);
    } catch {
      return undefined;
    }
    const addRequest = parseAddRequest(
      body,
      String(req.headers['content-type'] ?? ''),
    );
    if (addRequest === undefined) return undefined;
    return addRequest.kind === 'inventory'
      ? service.addInventoryItem(actor, addRequest.sourceInventoryItemId)
      : service.addManualItem(actor, addRequest.itemName, addRequest.requestedQuantity);
  };

  const updateFromRequest = async (
    req: http.IncomingMessage,
    actor: AccountingActorContext,
    itemId: string,
  ): Promise<HouseholdShoppingListServiceResult<HouseholdShoppingListItem> | undefined> => {
    let body: string;
    try {
      body = await readRequestBody(req);
    } catch {
      return undefined;
    }
    const updateRequest = parseEditRequest(
      body,
      String(req.headers['content-type'] ?? ''),
    );
    if (updateRequest === undefined) return undefined;
    return service.updateManualItem(
      actor,
      itemId,
      updateRequest.itemName,
      updateRequest.requestedQuantity,
    );
  };

  return {
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (url.pathname !== HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH
        && !url.pathname.startsWith(`${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}/`)) {
        sendJsonError(res, 404, 'not_found', 'Shopping List route not found.');
        return;
      }
      const relativePath = url.pathname
        .slice(HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH.length)
        .replace(/^\/+/, '')
        .replace(/\/+$/, '');

      let context: Awaited<ReturnType<AccountingTrustedContextResolver>>;
      try {
        context = await options.resolveTrustedContext(requestInfoFrom(req));
      } catch {
        sendHtml(res, 503, renderHouseholdShoppingListPage([], {
          kind: 'error',
          message: 'A trusted household session is required to view the Shopping List.',
        }));
        return;
      }

      if (relativePath === '' && req.method === 'GET') {
        const result = service.listItems(context.actor);
        if (resultError(result)) {
          sendHtml(res, statusForError(result.error.code), renderHouseholdShoppingListPage([], {
            kind: 'error',
            message: errorMessage(result.error.code),
          }));
          return;
        }
        const searchQuery = url.searchParams.get('q')?.trim() ?? '';
        sendHtml(res, 200, renderHouseholdShoppingListPage(result.value, noticeFromUrl(url), searchQuery));
        return;
      }
      if (relativePath === '') {
        sendMethodNotAllowed(res, 'GET');
        return;
      }

      if (relativePath === 'api/items') {
        if (req.method === 'GET') {
          const result = service.listItems(context.actor);
          if (resultError(result)) {
            sendServiceError(res, result);
            return;
          }
          sendJson(res, 200, { ok: true, items: result.value });
          return;
        }
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'GET, POST');
          return;
        }
        const result = await addFromRequest(req, context.actor);
        if (result === undefined) {
          sendJsonError(res, 400, 'invalid_request', 'A valid Shopping List item is required.');
          return;
        }
        if (resultError(result)) {
          sendServiceError(res, result);
          return;
        }
        sendJson(res, 200, { ok: true, item: result.value });
        return;
      }

      if (relativePath.startsWith('api/items/')) {
        const purchaseItemId = itemIdFromRelativePath(
          relativePath.slice('api/'.length),
          '/purchase',
        );
        if (purchaseItemId !== undefined) {
          if (req.method !== 'POST') {
            sendMethodNotAllowed(res, 'POST');
            return;
          }
          const result = service.purchaseItem(context.actor, purchaseItemId);
          if (resultError(result)) {
            sendServiceError(res, result);
            return;
          }
          sendJson(res, 200, { ok: true, ...result.value });
          return;
        }

        const itemId = itemIdFromRelativePath(relativePath.slice('api/'.length));
        if (itemId === undefined) {
          sendJsonError(res, 404, 'not_found', 'Shopping List route not found.');
          return;
        }
        if (req.method === 'PATCH') {
          const result = await updateFromRequest(req, context.actor, itemId);
          if (result === undefined) {
            sendJsonError(res, 400, 'invalid_request', 'A valid manual Shopping List update is required.');
            return;
          }
          if (resultError(result)) {
            sendServiceError(res, result);
            return;
          }
          sendJson(res, 200, { ok: true, item: result.value });
          return;
        }
        if (req.method !== 'DELETE') {
          sendMethodNotAllowed(res, 'PATCH, DELETE');
          return;
        }
        const result = service.deleteItem(context.actor, itemId);
        if (resultError(result)) {
          sendServiceError(res, result);
          return;
        }
        sendJson(res, 200, { ok: true, ...result.value });
        return;
      }

      if (relativePath === 'items') {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        const result = await addFromRequest(req, context.actor);
        if (result === undefined) {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'Provide an item name and positive quantity, or choose a low-stock Inventory item.',
          });
          return;
        }
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          });
          return;
        }
        sendRedirect(res, `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}?added=1`);
        return;
      }

      const editItemId = itemIdFromRelativePath(relativePath, '/edit');
      if (editItemId !== undefined) {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        const result = await updateFromRequest(req, context.actor, editItemId);
        if (result === undefined) {
          renderCurrentPage(context.actor, res, 400, {
            kind: 'error',
            message: 'Provide an item name and positive quantity.',
          });
          return;
        }
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          });
          return;
        }
        sendRedirect(res, `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}?updated=1`);
        return;
      }

      const purchaseItemId = itemIdFromRelativePath(relativePath, '/purchase');
      if (purchaseItemId !== undefined) {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        const result = service.purchaseItem(context.actor, purchaseItemId);
        if (resultError(result)) {
          renderCurrentPage(context.actor, res, statusForError(result.error.code), {
            kind: 'error',
            message: errorMessage(result.error.code),
          });
          return;
        }
        sendRedirect(res, `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}?purchased=1`);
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
          });
          return;
        }
        sendRedirect(res, `${HOUSEHOLD_SHOPPING_LIST_USER_SURFACE_PATH}?deleted=1`);
        return;
      }

      sendJsonError(res, 404, 'not_found', 'Shopping List route not found.');
    },
    close() {
      repository.close();
      inventoryRepository.close();
    },
  };
}
