import type {
  InventoryShoppingWorkspace,
  PantryExpiryAlert,
  PantryInventoryItem,
  PurchasedPeriod,
  ShoppingListItem,
} from '@family-platform/domain';
import { DELETED_ITEM_RESTORE_DAYS, RECENT_PURCHASE_DAYS, type ShoppingListFilterStatus } from './service.js';
import { formatLockoutRemaining } from './family-login.js';
import { UNDO_WINDOW_MS } from './undo.js';

/** What the visitor is currently looking at; every link and form keeps it. */
export interface InventoryShoppingPageFilters {
  readonly query: string;
  readonly inventoryQuery: string;
  readonly status: ShoppingListFilterStatus;
  /** Storage location shown in the expiry and inventory lists; empty for all. */
  readonly location: string;
  readonly purchasedPeriod: PurchasedPeriod;
  /** As asked for; the workspace says which page is really shown. */
  readonly purchasedPage: number;
}

export interface InventoryShoppingPageInput {
  readonly workspace: InventoryShoppingWorkspace;
  readonly filters: InventoryShoppingPageFilters;
  readonly editItemId?: string;
  readonly notice?: string;
  /** Offers to undo the action that `notice` is about. */
  readonly undoId?: string;
  readonly error?: string;
  /** Synchronizer token embedded in every POST form (F4 CSRF defence). */
  readonly csrfToken: string;
  /** False for viewers: every control that changes data is left out. */
  readonly canEdit: boolean;
  /** The member to show in the header, with where the sign-out form posts. */
  readonly signedIn?: { readonly displayName: string; readonly logoutPath: string };
  /** Members of this household who cannot sign in for now; only for someone who may unlock them. */
  readonly lockedMembers?: readonly LockedMember[];
}

export interface LockedMember {
  readonly memberId: string;
  readonly displayName: string;
  readonly remainingMs: number;
}

interface PageContext {
  readonly filters: InventoryShoppingPageFilters;
  readonly csrfToken: string;
  readonly canEdit: boolean;
}

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const filterParameters = (
  { query, status, inventoryQuery, location, purchasedPeriod, purchasedPage }: InventoryShoppingPageFilters,
): Record<string, string> => ({
  q: query,
  status,
  inventory_q: inventoryQuery,
  ...(location === '' ? {} : { location }),
  ...(purchasedPeriod === 'recent' ? {} : { purchased: purchasedPeriod }),
  ...(Number.isSafeInteger(purchasedPage) && purchasedPage > 1 ? { purchased_page: String(purchasedPage) } : {}),
});

/** An escaped surface URL for an href or action attribute. */
const surfaceUrl = (path: string, parameters: Readonly<Record<string, string>>): string => {
  const query = new URLSearchParams(parameters).toString();
  return escapeHtml(`/inventory-shopping${path}${query === '' ? '' : `?${query}`}`);
};

const pageUrl = (filters: InventoryShoppingPageFilters, extra: Readonly<Record<string, string>> = {}): string =>
  surfaceUrl('', { ...filterParameters(filters), ...extra });

const actionUrl = (path: string, filters: InventoryShoppingPageFilters): string =>
  surfaceUrl(path, filterParameters(filters));

/** Every parameter except the ones a search form or Clear link replaces itself. */
const otherFilters = (
  filters: InventoryShoppingPageFilters,
  replaced: readonly string[],
): Record<string, string> => Object.fromEntries(
  Object.entries(filterParameters(filters)).filter(([name]) => !replaced.includes(name)),
);

const hiddenFields = (fields: Readonly<Record<string, string>>): string => Object.entries(fields)
  .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
  .join('\n  ');

const csrfField = (csrfToken: string): string =>
  `<input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}">`;

const formatQuantity = (value: number): string => String(Number(value.toFixed(3)));

const noticeText = (notice: string | undefined): string => {
  switch (notice) {
    case 'inventory-added': return '已新增庫存品項。低庫存的品項會自動出現在採購清單。';
    case 'inventory-updated': return '庫存已更新，採購清單也同步調整。';
    case 'inventory-consumed': return '已扣掉用量。';
    case 'inventory-consumed-low': return '已扣掉用量。庫存偏低，已列入採購清單。';
    case 'inventory-deleted': return `已刪除庫存品項。${DELETED_ITEM_RESTORE_DAYS} 天內可以從「最近刪除」找回。`;
    case 'inventory-restored': return '已找回庫存品項。';
    case 'consume-undone': return '已復原，用掉的數量加回來了。';
    case 'purchase-undone': return '已復原，這個項目回到待購買，庫存也回到購買前。';
    case 'item-added': return '已加入採購清單。';
    case 'product-added': return '已把庫存品項加入採購清單。';
    case 'item-updated': return '採購項目已更新。';
    case 'item-purchased': return '已標記為買到。';
    case 'item-restocked': return '已記錄購買，庫存補到補貨目標。有新的到期日請記得更新。';
    case 'product-purchased': return '已記錄購買並加回庫存。有新的到期日請記得更新。';
    case 'item-removed': return '已移除採購項目。';
    case 'member-unlocked': return '已解除鎖定，現在就可以重新登入。';
    default: return '';
  }
};

const expiryLabel = (daysUntilExpiry: number): string => daysUntilExpiry < 0
  ? `已過期 ${-daysUntilExpiry} 天`
  : daysUntilExpiry === 0 ? '今天到期' : `${daysUntilExpiry} 天後到期`;

const renderExpiryBadge = ({ state, daysUntilExpiry }: PantryExpiryAlert): string =>
  `<span class="badge ${state === 'expired' ? 'badge-danger' : 'badge-warning'}" data-testid="expiry-state">${expiryLabel(daysUntilExpiry)}</span>`;

const renderLocationFilter = (locations: readonly string[], filters: InventoryShoppingPageFilters): string => {
  // Keep a selected location visible even after its last item moved away.
  const choices = filters.location === '' || locations.includes(filters.location)
    ? locations
    : [...locations, filters.location];
  if (choices.length === 0) return '';
  const link = (location: string, label: string): string =>
    `<a href="${pageUrl({ ...filters, location })}"${location === filters.location ? ' aria-current="true"' : ''}>${escapeHtml(label)}</a>`;
  return `<nav class="location-filter" aria-label="依存放位置篩選" data-testid="location-filter"><span>存放位置</span>${link('', '全部')}${choices.map(location => link(location, location)).join('')}</nav>`;
};

const renderExpirySection = (alerts: readonly PantryExpiryAlert[]): string => {
  const expiredCount = alerts.filter(alert => alert.state === 'expired').length;
  const items = alerts.map(alert => {
    const { item } = alert;
    return `<li class="expiry-item ${alert.state === 'expired' ? 'is-expired' : ''}" data-testid="expiry-alert" data-inventory-id="${escapeHtml(item.itemId)}">${renderExpiryBadge(alert)}<strong>${escapeHtml(item.name)}</strong><span>${formatQuantity(item.onHand)} ${escapeHtml(item.unit)}</span>${item.location === undefined ? '' : `<span>${escapeHtml(item.location)}</span>`}<span>${escapeHtml(item.expiresOn ?? '')}</span></li>`;
  }).join('');
  return `<section class="section" aria-labelledby="expiry-title" data-testid="expiry-section">
      <div class="section-header"><div><h2 id="expiry-title">先用這些</h2><p>已過期和快到期、而且還有庫存的品項。</p></div><span class="count" data-testid="expiry-count">已過期 ${expiredCount} 項・快到期 ${alerts.length - expiredCount} 項</span></div>
      ${alerts.length === 0 ? '<p class="empty-state" data-testid="expiry-empty">目前沒有過期或快到期的品項。</p>' : `<ul class="expiry-list">${items}</ul>`}
    </section>`;
};

const renderStorageFields = (location: string, expiresOn: string): string =>
  `<label>存放位置（選填）<input name="location" maxlength="100" list="inventory-locations" placeholder="例如：冰箱" value="${escapeHtml(location)}"></label>
      <label>到期日（選填）<input name="expiresOn" type="date" value="${escapeHtml(expiresOn)}"></label>`;

const renderInventoryEditor = (item: PantryInventoryItem, { filters, csrfToken }: PageContext): string => `
  <details class="editor">
    <summary>編輯庫存</summary>
    <form method="post" action="${actionUrl(`/inventory/${encodeURIComponent(item.itemId)}`, filters)}" class="compact-form">${csrfField(csrfToken)}
      <label>品名<input name="name" maxlength="100" required value="${escapeHtml(item.name)}"></label>
      <label>單位<input name="unit" maxlength="24" required value="${escapeHtml(item.unit)}"></label>
      <label>現有數量<input name="onHand" type="number" min="0" step="any" required value="${formatQuantity(item.onHand)}"></label>
      <label>低庫存門檻<input name="lowStockAt" type="number" min="0" step="any" required value="${formatQuantity(item.lowStockAt)}"></label>
      <label>補貨目標<input name="restockTo" type="number" min="0.001" step="any" required value="${formatQuantity(item.restockTo)}"></label>
      ${renderStorageFields(item.location ?? '', item.expiresOn ?? '')}
      <button type="submit">儲存庫存</button>
    </form>
  </details>`;

/** Opening it is the question; only the button inside deletes. */
const renderDeleteForm = (
  item: PantryInventoryItem,
  hasOpenRequest: boolean,
  { filters, csrfToken }: PageContext,
): string => `
  <details class="editor delete-item" data-testid="delete-inventory-item">
    <summary>刪除品項</summary>
    <p class="item-meta">要刪除「${escapeHtml(item.name)}」嗎？${hasOpenRequest ? '<strong data-testid="delete-removes-request">它還在採購清單上，會一起移除。</strong>' : ''}${DELETED_ITEM_RESTORE_DAYS} 天內可以從「最近刪除」找回。</p>
    <form method="post" action="${actionUrl(`/inventory/${encodeURIComponent(item.itemId)}/delete`, filters)}">${csrfField(csrfToken)}${hasOpenRequest ? '<input type="hidden" name="removeOpenRequest" value="yes">' : ''}
      <button class="button-danger" type="submit" data-testid="confirm-delete-inventory-item" aria-label="確定刪除${escapeHtml(item.name)}">確定刪除</button>
    </form>
  </details>`;

const renderRecentlyDeleted = (
  items: readonly PantryInventoryItem[],
  { filters, csrfToken, canEdit }: PageContext,
): string => items.length === 0 ? '' : `<details class="editor" data-testid="recently-deleted">
        <summary>最近刪除（${items.length}）</summary>
        <p class="item-meta">刪除後 ${DELETED_ITEM_RESTORE_DAYS} 天內可以找回。</p>
        <ul class="inventory-list">${items.map(item => `<li class="inventory-card" data-testid="deleted-inventory-item" data-inventory-id="${escapeHtml(item.itemId)}">
          <div class="item-heading"><h3>${escapeHtml(item.name)}</h3></div>
          <p class="item-meta">${formatQuantity(item.onHand)} ${escapeHtml(item.unit)}・刪除時間：${escapeHtml(new Date(item.deletedAt ?? 0).toLocaleString('zh-TW'))}</p>
          ${canEdit ? `<form method="post" action="${actionUrl(`/inventory/${encodeURIComponent(item.itemId)}/restore`, filters)}" class="restore-form">${csrfField(csrfToken)}
            <button class="button-secondary" type="submit" data-testid="restore-inventory-item" aria-label="找回${escapeHtml(item.name)}">找回</button>
          </form>` : ''}
        </li>`).join('')}</ul>
      </details>`;

const renderConsumeForms = (item: PantryInventoryItem, { filters, csrfToken }: PageContext): string => {
  if (item.onHand <= 0) return '';
  const action = actionUrl(`/inventory/${encodeURIComponent(item.itemId)}/consume`, filters);
  const unit = escapeHtml(item.unit);
  const name = escapeHtml(item.name);
  return `<div class="consume">
      <form method="post" action="${action}" class="consume-form">${csrfField(csrfToken)}<input type="hidden" name="quantity" value="1">
        <button type="submit" data-testid="consume-one" aria-label="${name}：用掉 1 ${unit}"${item.onHand < 1 ? ' disabled' : ''}>用掉 1 ${unit}</button>
      </form>
      <form method="post" action="${action}" class="consume-form">${csrfField(csrfToken)}
        <label>用掉其他數量<input name="quantity" type="number" min="0" max="${item.onHand}" step="any" required></label>
        <button class="button-secondary" type="submit" data-testid="consume-other" aria-label="${name}：扣掉輸入的數量">扣掉</button>
      </form>
    </div>`;
};

const renderInventoryItem = (
  item: PantryInventoryItem,
  alert: PantryExpiryAlert | undefined,
  hasOpenRequest: boolean,
  context: PageContext,
): string => {
  const low = item.onHand <= item.lowStockAt;
  const storage = [
    ...(item.location === undefined ? [] : [`存放位置：<span data-testid="inventory-location">${escapeHtml(item.location)}</span>`]),
    ...(item.expiresOn === undefined ? [] : [`到期日：<span data-testid="inventory-expires-on">${escapeHtml(item.expiresOn)}</span>`]),
  ].join('・');
  return `<li class="inventory-card" data-testid="inventory-item" data-inventory-id="${escapeHtml(item.itemId)}">
    <div class="item-heading">
      <h3>${escapeHtml(item.name)}</h3>
      <span class="badge ${low ? 'badge-warning' : 'badge-good'}" data-testid="inventory-stock-state">${low ? '庫存偏低' : '庫存充足'}</span>
      ${alert === undefined ? '' : renderExpiryBadge(alert)}
    </div>
    <p class="item-meta">現有 <strong data-testid="inventory-on-hand">${formatQuantity(item.onHand)} ${escapeHtml(item.unit)}</strong>・低庫存門檻 ${formatQuantity(item.lowStockAt)}・補貨目標 ${formatQuantity(item.restockTo)}</p>
    ${storage === '' ? '' : `<p class="item-meta">${storage}</p>`}
    ${low ? '<p class="stock-note">已列入採購清單。</p>' : ''}
    ${context.canEdit ? renderConsumeForms(item, context) : ''}
    ${context.canEdit ? renderInventoryEditor(item, context) + renderDeleteForm(item, hasOpenRequest, context) : ''}
  </li>`;
};

const renderManualEditor = (item: ShoppingListItem, { filters, csrfToken }: PageContext): string => `
  <form method="post" action="${actionUrl(`/items/${encodeURIComponent(item.itemId)}`, filters)}" class="edit-form" data-testid="shopping-item-edit-form">${csrfField(csrfToken)}
    <label>品名<input name="name" maxlength="100" required ${item.inventoryItemId === undefined ? '' : 'readonly'} value="${escapeHtml(item.name)}"></label>
    <label>數量<input name="quantity" type="number" min="0.001" step="any" required value="${formatQuantity(item.quantity)}"></label>
    <label>單位<input name="unit" maxlength="24" required ${item.inventoryItemId === undefined ? '' : 'readonly'} value="${escapeHtml(item.unit)}"></label>
    <div class="actions"><button type="submit">儲存變更</button><a class="button button-secondary" href="${pageUrl(filters)}">取消</a></div>
  </form>`;

const renderShoppingItem = (
  item: ShoppingListItem,
  editItemId: string | undefined,
  context: PageContext,
): string => {
  const { filters, csrfToken, canEdit } = context;
  const isEditing = canEdit && item.itemId === editItemId && item.source === 'manual' && item.status === 'needed';
  const origin = item.source === 'inventory'
    ? '低庫存自動加入'
    : item.inventoryItemId === undefined ? '手動新增' : '從庫存選取';
  const statusLabel = item.status === 'needed' ? '待購買' : '已購買';
  const purchasedAt = item.purchasedAt === undefined
    ? ''
    : `<p class="item-meta">購買時間：${escapeHtml(new Date(item.purchasedAt).toLocaleString('zh-TW'))}</p>`;
  const itemForm = (action: 'purchase' | 'remove', button: string): string =>
    `<form method="post" action="${actionUrl(`/items/${encodeURIComponent(item.itemId)}/${action}`, filters)}">${csrfField(csrfToken)}
          ${button}
        </form>`;
  const removeForm = itemForm('remove', '<button class="button-danger" type="submit" data-testid="remove-shopping-item">移除</button>');
  const actions = !canEdit ? '' : item.status === 'needed'
    ? item.source === 'inventory'
      ? itemForm('purchase', '<button type="submit" data-testid="purchase-and-restock">買到了，補滿庫存</button>')
      : `<a class="button button-secondary" href="${pageUrl(filters, { edit: item.itemId })}" data-testid="edit-shopping-item">編輯</a>
         ${itemForm('purchase', item.inventoryItemId === undefined
    ? '<button type="submit" data-testid="purchase-shopping-item">買到了</button>'
    : '<button type="submit" data-testid="purchase-and-update-stock">買到了，加回庫存</button>')}
         ${removeForm}`
    : item.source === 'manual' ? removeForm : '';

  return `<li class="shopping-card ${item.status === 'purchased' ? 'is-purchased' : ''}" data-testid="shopping-item" data-shopping-id="${escapeHtml(item.itemId)}">
    <div class="shopping-card-main">
      <div class="item-heading">
        <h3>${escapeHtml(item.name)}</h3>
        <span class="badge ${item.status === 'needed' ? 'badge-warning' : 'badge-good'}" data-testid="shopping-item-status">${statusLabel}</span>
      </div>
      <p class="item-meta"><strong>${formatQuantity(item.quantity)} ${escapeHtml(item.unit)}</strong>・${origin}</p>
      ${purchasedAt}
      ${isEditing ? renderManualEditor(item, context) : ''}
    </div>
    ${isEditing ? '' : `<div class="actions">${actions}</div>`}
  </li>`;
};

const renderInventoryForm = ({ filters, csrfToken }: PageContext): string => `<form method="post" action="${actionUrl('/inventory', filters)}" class="create-form inventory-create-form" data-testid="inventory-create-form">${csrfField(csrfToken)}
  <label>品名<input name="name" maxlength="100" placeholder="例如：牛奶" required></label>
  <label>單位<input name="unit" maxlength="24" placeholder="瓶" required></label>
  <label>現有數量<input name="onHand" type="number" min="0" step="any" value="0" required></label>
  <label>低庫存門檻<input name="lowStockAt" type="number" min="0" step="any" value="1" required></label>
  <label>補貨目標<input name="restockTo" type="number" min="0.001" step="any" value="4" required></label>
  ${renderStorageFields(filters.location, '')}
  <button type="submit">新增庫存品項</button>
</form>`;

const renderManualItemForm = ({ filters, csrfToken }: PageContext): string => `<form method="post" action="${actionUrl('/items', filters)}" class="create-form manual-create-form" data-testid="manual-shopping-item-form">${csrfField(csrfToken)}
  <label>品名<input name="name" maxlength="100" placeholder="例如：洗碗精" required></label>
  <label>數量<input name="quantity" type="number" min="0.001" step="any" value="1" required></label>
  <label>單位<input name="unit" maxlength="24" placeholder="瓶" required></label>
  <button type="submit">加入採購清單</button>
</form>`;

const renderProductSelectionForm = (
  products: readonly PantryInventoryItem[],
  { filters, csrfToken }: PageContext,
): string => products.length === 0
  ? '<p class="empty-state" data-testid="product-selection-empty">目前沒有可以加入的庫存品項。</p>'
  : `<form method="post" action="${actionUrl('/items/from-inventory', filters)}" class="create-form product-selection-form" data-testid="product-selection-form">${csrfField(csrfToken)}
      <label>庫存品項<select name="inventoryItemId" required>
        <option value="">請選擇品項</option>
        ${products.map(item => `<option value="${escapeHtml(item.itemId)}">${escapeHtml(item.name)}（現有 ${formatQuantity(item.onHand)} ${escapeHtml(item.unit)}）</option>`).join('')}
      </select></label>
      <label>要買的數量<input name="quantity" type="number" min="0.001" step="any" value="1" required></label>
      <button type="submit">加入選取的品項</button>
    </form>`;

const renderInventorySearch = (filters: InventoryShoppingPageFilters): string => `<form method="get" action="/inventory-shopping" class="search-form" role="search" data-testid="inventory-search-form">
  <label for="inventory-search">搜尋庫存</label>
  <div class="search-controls">
    <input id="inventory-search" name="inventory_q" type="search" value="${escapeHtml(filters.inventoryQuery)}" placeholder="輸入品名或單位" data-testid="inventory-search">
    <button type="submit">搜尋</button>
    <a class="button button-secondary" href="${surfaceUrl('', otherFilters(filters, ['inventory_q']))}">清除</a>
  </div>
  ${hiddenFields(otherFilters(filters, ['inventory_q']))}
</form>`;

const renderSearch = (filters: InventoryShoppingPageFilters): string => `<form method="get" action="/inventory-shopping" class="search-form" role="search" data-testid="shopping-list-search-form">
  <label for="shopping-search">搜尋採購清單</label>
  <div class="search-controls">
    <input id="shopping-search" name="q" type="search" value="${escapeHtml(filters.query)}" placeholder="輸入品名或單位" data-testid="shopping-list-search">
    <label for="shopping-status">顯示</label>
    <select id="shopping-status" name="status" data-testid="shopping-list-status-filter">
      <option value="all" ${filters.status === 'all' ? 'selected' : ''}>全部</option>
      <option value="needed" ${filters.status === 'needed' ? 'selected' : ''}>待購買</option>
      <option value="purchased" ${filters.status === 'purchased' ? 'selected' : ''}>已購買</option>
    </select>
    <button type="submit">搜尋</button>
    <a class="button button-secondary" href="${surfaceUrl('', otherFilters(filters, ['q', 'status', 'purchased_page']))}">清除</a>
  </div>
  ${hiddenFields(otherFilters(filters, ['q', 'status', 'purchased_page']))}
</form>`;

const renderPurchases = (
  items: readonly ShoppingListItem[],
  { period, page, pageCount, recentCount, olderCount }: InventoryShoppingWorkspace['purchased'],
  context: PageContext,
): string => {
  if (recentCount + olderCount === 0) return '';
  const link = (purchasedPeriod: PurchasedPeriod, purchasedPage: number, label: string, attributes = ''): string =>
    `<a href="${pageUrl({ ...context.filters, purchasedPeriod, purchasedPage })}#purchased"${attributes}>${label}</a>`;
  const current = (candidate: PurchasedPeriod): string => candidate === period ? ' aria-current="true"' : '';
  return `<h3 class="list-heading" id="purchased">已購買</h3>
      <nav class="location-filter" aria-label="已購買的時間範圍" data-testid="purchased-period">${link('recent', 1, `最近 ${RECENT_PURCHASE_DAYS} 天（${recentCount}）`, current('recent'))}${link('older', 1, `更早（${olderCount}）`, current('older'))}</nav>
      ${items.length === 0 ? '<p class="empty-state" data-testid="purchased-empty">這段時間沒有已購買的項目。</p>' : `<ul class="shopping-list" data-testid="purchased-list">${items.map(item => renderShoppingItem(item, undefined, context)).join('')}</ul>`}
      ${pageCount === 1 ? '' : `<nav class="location-filter pager" aria-label="已購買的分頁" data-testid="purchased-pager">${page > 1 ? link(period, page - 1, '上一頁', ' rel="prev"') : ''}<span>第 ${page} 頁，共 ${pageCount} 頁</span>${page < pageCount ? link(period, page + 1, '下一頁', ' rel="next"') : ''}</nav>`}`;
};

const renderSignedIn = (
  { displayName, logoutPath }: NonNullable<InventoryShoppingPageInput['signedIn']>,
  { csrfToken, canEdit }: PageContext,
): string => `<form method="post" action="${escapeHtml(logoutPath)}" class="signed-in" data-testid="signed-in">${csrfField(csrfToken)}
      <span>目前登入：<strong data-testid="signed-in-name">${escapeHtml(displayName)}</strong>${canEdit ? '' : '（只能查看）'}</span>
      <button class="button-secondary" type="submit" data-testid="sign-out">登出</button>
    </form>`;

const renderLockedMembers = (
  members: readonly LockedMember[],
  { filters, csrfToken }: PageContext,
): string => members.length === 0 ? '' : `<section class="section" aria-labelledby="locked-title" data-testid="locked-members">
      <div class="section-header"><div><h2 id="locked-title">登入被鎖住的家人</h2><p>密碼錯太多次就會暫時鎖住。確認是本人後再解除，密碼不會改變。</p></div></div>
      <ul class="inventory-list">${members.map(({ memberId, displayName, remainingMs }) => `<li class="inventory-card" data-testid="locked-member" data-member-id="${escapeHtml(memberId)}">
          <div class="item-heading"><h3>${escapeHtml(displayName)}</h3><span class="badge badge-warning" data-testid="locked-remaining">${formatLockoutRemaining(remainingMs)}</span></div>
          <p class="item-meta">帳號：${escapeHtml(memberId)}</p>
          <form method="post" action="${actionUrl(`/members/${encodeURIComponent(memberId)}/unlock`, filters)}">${csrfField(csrfToken)}
            <button type="submit" data-testid="unlock-member" aria-label="解除${escapeHtml(displayName)}的鎖定">解除鎖定</button>
          </form>
        </li>`).join('')}</ul>
    </section>`;

export function renderInventoryShoppingPage({
  workspace,
  filters,
  editItemId,
  notice,
  undoId,
  error,
  csrfToken,
  canEdit,
  signedIn,
  lockedMembers = [],
}: InventoryShoppingPageInput): string {
  const context: PageContext = { filters, csrfToken, canEdit };
  const inventoryIsFiltered = filters.inventoryQuery.trim() !== '' || filters.location !== '';
  const alertByItemId = new Map(workspace.expiryAlerts.map(alert => [alert.item.itemId, alert]));
  const notification = error !== undefined
    ? `<p class="notice notice-error" role="alert" data-testid="operation-error">${escapeHtml(error)}</p>`
    : noticeText(notice) === ''
      ? ''
      : `<div class="notice-row"><p class="notice" role="status" data-testid="operation-notice">${escapeHtml(noticeText(notice))}</p>${undoId === undefined ? '' : `<form method="post" action="${actionUrl(`/undo/${encodeURIComponent(undoId)}`, filters)}" data-testid="undo-form">${csrfField(csrfToken)}
        <button class="button-secondary" type="submit" data-testid="undo">復原</button><span class="item-meta">${UNDO_WINDOW_MS / 60_000} 分鐘內有效</span>
      </form>`}</div>`;
  // Every item that is not selectable already has an open request.
  const selectableIds = new Set(workspace.selectableProducts.map(item => item.itemId));
  const inventoryItems = workspace.inventory.length === 0
    ? `<li class="empty-state" data-testid="inventory-empty">${inventoryIsFiltered ? '沒有符合條件的庫存品項。' : canEdit ? '還沒有庫存品項，先新增一個吧。' : '還沒有庫存品項。'}</li>`
    : workspace.inventory.map(item => renderInventoryItem(item, alertByItemId.get(item.itemId), !selectableIds.has(item.itemId), context)).join('');
  const requests = workspace.shoppingList.filter(item => item.status === 'needed');
  const purchases = workspace.shoppingList.filter(item => item.status === 'purchased');
  const purchaseSection = filters.status === 'needed' ? '' : renderPurchases(purchases, workspace.purchased, context);
  const requestItems = requests.length === 0 && purchaseSection === ''
    ? `<li class="empty-state" data-testid="shopping-list-empty">${filters.query.length > 0 ? '沒有符合搜尋的採購項目。' : '這個分類目前沒有採購項目。'}</li>`
    : requests.map(item => renderShoppingItem(item, editItemId, context)).join('');

  return `<!doctype html>
<html lang="zh-Hant">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>庫存與採購清單</title>
  <style>
    :root{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#21302d;background:#f5f7f4;font-synthesis:none;text-rendering:optimizeLegibility;--green:#176b55;--green-dark:#10503f;--line:#dce5de;--muted:#66756f;--paper:#fff;--wash:#edf3ee;--amber:#9c5a06;--amber-bg:#fff1d6;--red:#a43730}
    *{box-sizing:border-box}body{margin:0}button,input,select{font:inherit}button,.button{border:0;border-radius:9px;background:var(--green);color:#fff;padding:10px 15px;font-weight:650;text-decoration:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;min-height:42px}button:hover,.button:hover{background:var(--green-dark)}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #edb24e;outline-offset:2px}.button-secondary{background:#e9f0eb;color:var(--green-dark)}.button-secondary:hover{background:#dce8df}.button-danger{background:#fff0ed;color:var(--red)}.button-danger:hover{background:#ffe0db}
    .page{max-width:1120px;margin:0 auto;padding:36px 22px 64px}.eyebrow{color:var(--green);font-size:.76rem;letter-spacing:.14em;font-weight:750;text-transform:uppercase}.page-header{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:25px}.page-header h1{font-size:clamp(2rem,4vw,3rem);letter-spacing:-.045em;margin:7px 0}.page-header p{margin:0;color:var(--muted)}.summary-pill{background:var(--wash);color:var(--green-dark);border-radius:999px;padding:10px 15px;font-weight:700;white-space:nowrap}
    .notice{border-radius:10px;padding:13px 16px;background:#e5f4ec;color:#14563f;margin:0 0 18px}.notice-error{background:#fff0ed;color:#912f28}.section{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:22px;margin:18px 0;box-shadow:0 6px 22px #20362c08}.section-header{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;margin-bottom:18px}.section-header h2{font-size:1.35rem;letter-spacing:-.025em;margin:0 0 5px}.section-header p{margin:0;color:var(--muted);line-height:1.5}.count{color:var(--muted);font-size:.9rem}.two-column{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(280px,.85fr);gap:18px}.inventory-list,.shopping-list{list-style:none;padding:0;margin:0;display:grid;gap:10px}.inventory-card,.shopping-card{border:1px solid var(--line);border-radius:12px;padding:15px 16px;background:#fff}.item-heading{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.item-heading h3{margin:0;font-size:1.04rem}.badge{font-size:.72rem;letter-spacing:.015em;font-weight:750;border-radius:999px;padding:5px 9px}.badge-warning{background:var(--amber-bg);color:var(--amber)}.badge-good{background:#e5f4ec;color:#14563f}.item-meta{font-size:.88rem;color:var(--muted);margin:7px 0 0;line-height:1.5}.stock-note{font-size:.84rem;color:var(--green);font-weight:650;margin:7px 0 0}.editor{margin-top:11px;font-size:.85rem}.editor summary{cursor:pointer;color:var(--green);font-weight:650}.compact-form,.create-form,.edit-form{display:grid;gap:11px;margin-top:12px}.create-form{grid-template-columns:repeat(5,minmax(90px,1fr));align-items:end}.manual-create-form{grid-template-columns:2fr 1fr 1fr auto}.compact-form{grid-template-columns:repeat(2,minmax(110px,1fr));max-width:560px}.edit-form{grid-template-columns:2fr 1fr 1fr;max-width:640px}.create-form button{grid-column:auto}
    label{font-size:.82rem;color:#45564f;font-weight:650;display:grid;gap:6px}input,select{width:100%;border:1px solid #c9d5cd;border-radius:8px;background:#fff;color:#21302d;min-height:42px;padding:9px 11px}input::placeholder{color:#9aa8a0}.search-form{background:var(--wash);border-radius:12px;padding:14px;margin-bottom:15px}.search-form>label{margin:0 0 8px}.search-controls{display:grid;grid-template-columns:minmax(150px,1fr) auto minmax(120px,.45fr) auto auto;align-items:center;gap:9px}.search-controls label{display:block;white-space:nowrap}.search-controls .button,.search-controls button{white-space:nowrap}.list-heading{font-weight:700;margin:22px 0 11px}.shopping-card{display:flex;align-items:center;justify-content:space-between;gap:18px}.shopping-card-main{min-width:0;flex:1}.shopping-card.is-purchased{background:#fafcf9}.actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px}.actions form{margin:0}.actions button,.actions .button{min-height:38px;padding:8px 12px;font-size:.86rem}.empty-state{background:#f8faf8;border:1px dashed #cdd9d0;color:var(--muted);border-radius:11px;padding:18px;text-align:center}.manual-entry{border-bottom:1px solid var(--line);padding-bottom:20px;margin-bottom:20px}.manual-entry h3{font-size:1rem;margin:0 0 4px}.manual-entry p{font-size:.87rem;color:var(--muted);margin:0}.footer-note{color:var(--muted);font-size:.84rem;margin:12px 3px}
    .inventory-create-form{grid-template-columns:repeat(2,minmax(0,1fr))}.inventory-create-form button{grid-column:1/-1}.location-filter{display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin:0 0 18px;font-size:.9rem}.location-filter a{border:1px solid var(--line);border-radius:999px;background:#fff;color:var(--green-dark);padding:9px 15px;text-decoration:none;font-weight:650}.location-filter a[aria-current]{background:var(--green);border-color:var(--green);color:#fff}.expiry-list{list-style:none;padding:0;margin:0;display:grid;gap:8px}.expiry-item{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;border:1px solid #f0d9b0;border-radius:11px;background:#fffaf0;padding:11px 14px}.expiry-item.is-expired{border-color:#f0c4bd;background:#fff6f4}.badge-danger{background:#ffe0db;color:var(--red)}.consume{display:flex;flex-wrap:wrap;align-items:flex-end;gap:10px;margin-top:12px}.consume-form{display:flex;align-items:flex-end;gap:8px;margin:0}.consume-form input[type=number]{width:120px}.notice-row{display:flex;flex-wrap:wrap;align-items:center;gap:10px;margin:0 0 18px}.notice-row .notice{flex:1 1 260px;margin:0}.notice-row form{display:flex;align-items:center;gap:10px;margin:0}.notice-row .item-meta{margin:0}.delete-item summary{color:var(--red)}.delete-item form,.restore-form{margin:10px 0 0}.pager{margin:14px 0 0}.signed-in{display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:12px;margin:0 0 18px}button:disabled{background:#c9d5cd;cursor:not-allowed}
    .product-selection-form{grid-template-columns:minmax(220px,2fr) minmax(130px,.75fr) auto}
    @media(max-width:760px){.page{padding:24px 14px 40px}.page-header{align-items:flex-start;flex-direction:column}.two-column{grid-template-columns:1fr}.create-form{grid-template-columns:repeat(2,minmax(0,1fr))}.create-form button{grid-column:1/-1}.manual-create-form{grid-template-columns:1fr 1fr}.manual-create-form label:first-child{grid-column:1/-1}.search-controls{grid-template-columns:1fr 1fr}.search-controls input{grid-column:1/-1}.shopping-card{align-items:flex-start;flex-direction:column}.actions{justify-content:flex-start}.edit-form{grid-template-columns:1fr 1fr}.edit-form label:first-child{grid-column:1/-1}}
    @media(max-width:420px){.section{padding:17px}.create-form,.manual-create-form,.compact-form,.edit-form{grid-template-columns:1fr}.create-form button,.manual-create-form label:first-child,.edit-form label:first-child{grid-column:auto}.search-controls{grid-template-columns:1fr}.search-controls input{grid-column:auto}.summary-pill{white-space:normal}}
  </style>
</head>
<body>
  <main class="page">
    <header class="page-header">
      <div><span class="eyebrow">Family Platform</span><h1>庫存與採購清單</h1><p>家裡有什麼、什麼快過期、該買什麼，都在這一頁。</p></div>
      <span class="summary-pill" data-testid="low-stock-summary">低庫存 ${workspace.lowStockCount} 項</span>
    </header>
    ${signedIn === undefined ? '' : renderSignedIn(signedIn, context)}
    ${notification}
    ${renderLockedMembers(lockedMembers, context)}
    ${renderLocationFilter(workspace.locations, filters)}
    ${renderExpirySection(workspace.expiryAlerts)}
    <section class="section" aria-labelledby="inventory-title" data-testid="inventory-section">
      <div class="section-header"><div><h2 id="inventory-title">庫存</h2><p>數量降到低庫存門檻時，會自動加入採購清單。</p></div><span class="count">${inventoryIsFiltered ? '符合' : '共'} ${workspace.inventory.length} 項</span></div>
      ${renderInventorySearch(filters)}
      <datalist id="inventory-locations">${workspace.locations.map(location => `<option value="${escapeHtml(location)}"></option>`).join('')}</datalist>
      ${!canEdit ? `<ul class="inventory-list">${inventoryItems}</ul>` : `<div class="two-column">
        <div><ul class="inventory-list">${inventoryItems}</ul></div>
        <div><h3 class="list-heading" style="margin-top:0">新增庫存品項</h3>${renderInventoryForm(context)}<p class="footer-note">補貨目標要大於低庫存門檻。低庫存項目買到後，庫存會補到這個目標。</p></div>
      </div>`}
      ${renderRecentlyDeleted(workspace.recentlyDeleted, context)}
    </section>
    <section class="section" aria-labelledby="shopping-title" data-testid="shopping-list-section">
      <div class="section-header"><div><h2 id="shopping-title">採購清單</h2><p>${canEdit ? '可以搜尋、編輯、標記買到或移除。和庫存有關的項目買到後會更新庫存。' : '可以搜尋和查看。你的帳號不能修改。'}</p></div><span class="count" data-testid="needed-count">待購買 ${workspace.neededCount} 項</span></div>
      ${renderSearch(filters)}
      ${!canEdit ? '' : `<div class="manual-entry" data-testid="product-selection-section"><h3>從庫存加入</h3><p>直接選庫存裡的品項，不用重新輸入。買到後，數量會加回庫存。</p>${renderProductSelectionForm(workspace.selectableProducts, context)}</div>
      <div class="manual-entry"><h3>手動加入</h3><p>沒有列在庫存裡的東西，用這裡加入。</p>${renderManualItemForm(context)}</div>`}
      ${filters.status === 'purchased' ? '' : `<p class="list-heading">待購買 ${requests.length} 筆</p>`}
      ${requestItems === '' ? '' : `<ul class="shopping-list">${requestItems}</ul>`}
      ${purchaseSection}
    </section>
  </main>
</body>
</html>`;
}
