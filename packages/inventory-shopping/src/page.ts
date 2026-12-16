import type {
  InventoryShoppingWorkspace,
  PantryInventoryItem,
  ShoppingListItem,
} from '@family-platform/domain';
import type { ShoppingListFilterStatus } from './service.js';

export interface InventoryShoppingPageInput {
  readonly workspace: InventoryShoppingWorkspace;
  readonly query: string;
  readonly inventoryQuery: string;
  readonly status: ShoppingListFilterStatus;
  readonly editItemId?: string;
  readonly notice?: string;
  readonly error?: string;
  /** Synchronizer token embedded in every POST form (F4 CSRF defence). */
  readonly csrfToken: string;
}

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const renderQueryString = (parameters: Readonly<Record<string, string>>): string =>
  `?${escapeHtml(new URLSearchParams(parameters).toString())}`;

const csrfField = (csrfToken: string): string =>
  `<input type="hidden" name="csrfToken" value="${escapeHtml(csrfToken)}">`;

const formatQuantity = (value: number): string => String(Number(value.toFixed(3)));

const noticeText = (notice: string | undefined): string => {
  switch (notice) {
    case 'inventory-added': return 'Inventory item added. Low-stock items now appear in your shopping list.';
    case 'inventory-updated': return 'Inventory updated. The shopping list now reflects its stock level.';
    case 'item-added': return 'Shopping item added.';
    case 'product-added': return 'Tracked product added to the shopping list.';
    case 'item-updated': return 'Shopping item updated.';
    case 'item-purchased': return 'Item purchased.';
    case 'item-restocked': return 'Purchase recorded and inventory restocked to its target.';
    case 'product-purchased': return 'Purchase recorded and inventory updated.';
    case 'item-removed': return 'Shopping item removed.';
    default: return '';
  }
};

const renderInventoryEditor = (
  item: PantryInventoryItem,
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => `
  <details class="editor">
    <summary>Edit inventory</summary>
    <form method="post" action="/inventory-shopping/inventory/${encodeURIComponent(item.itemId)}${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}" class="compact-form">${csrfField(csrfToken)}
      <label>Item name<input name="name" maxlength="100" required value="${escapeHtml(item.name)}"></label>
      <label>Unit<input name="unit" maxlength="24" required value="${escapeHtml(item.unit)}"></label>
      <label>On hand<input name="onHand" type="number" min="0" step="any" required value="${formatQuantity(item.onHand)}"></label>
      <label>Low stock at<input name="lowStockAt" type="number" min="0" step="any" required value="${formatQuantity(item.lowStockAt)}"></label>
      <label>Restock target<input name="restockTo" type="number" min="0.001" step="any" required value="${formatQuantity(item.restockTo)}"></label>
      <button type="submit">Save inventory</button>
    </form>
  </details>`;

const renderInventoryItem = (
  item: PantryInventoryItem,
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => {
  const low = item.onHand <= item.lowStockAt;
  return `<li class="inventory-card" data-testid="inventory-item" data-inventory-id="${escapeHtml(item.itemId)}">
    <div class="item-heading">
      <h3>${escapeHtml(item.name)}</h3>
      <span class="badge ${low ? 'badge-warning' : 'badge-good'}" data-testid="inventory-stock-state">${low ? 'Low stock' : 'In stock'}</span>
    </div>
    <p class="item-meta"><strong data-testid="inventory-on-hand">${formatQuantity(item.onHand)} ${escapeHtml(item.unit)}</strong> on hand · low at ${formatQuantity(item.lowStockAt)} · restock target ${formatQuantity(item.restockTo)}</p>
    ${low ? '<p class="stock-note">This item is on your shopping list.</p>' : ''}
    ${renderInventoryEditor(item, query, status, inventoryQuery, csrfToken)}
  </li>`;
};

const renderManualEditor = (
  item: ShoppingListItem,
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => `
  <form method="post" action="/inventory-shopping/items/${encodeURIComponent(item.itemId)}${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}" class="edit-form" data-testid="shopping-item-edit-form">${csrfField(csrfToken)}
    <label>Item name<input name="name" maxlength="100" required ${item.inventoryItemId === undefined ? '' : 'readonly'} value="${escapeHtml(item.name)}"></label>
    <label>Quantity<input name="quantity" type="number" min="0.001" step="any" required value="${formatQuantity(item.quantity)}"></label>
    <label>Unit<input name="unit" maxlength="24" required ${item.inventoryItemId === undefined ? '' : 'readonly'} value="${escapeHtml(item.unit)}"></label>
    <div class="actions"><button type="submit">Save changes</button><a class="button button-secondary" href="/inventory-shopping${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}">Cancel</a></div>
  </form>`;

const renderShoppingItem = (
  item: ShoppingListItem,
  editItemId: string | undefined,
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => {
  const isEditing = item.itemId === editItemId && item.source === 'manual' && item.status === 'needed';
  const origin = item.source === 'inventory'
    ? 'From low-stock inventory'
    : item.inventoryItemId === undefined ? 'Manual item' : 'Selected inventory product';
  const statusLabel = item.status === 'needed' ? 'Needed' : 'Purchased';
  const purchasedAt = item.purchasedAt === undefined
    ? ''
    : `<p class="item-meta">Purchased ${escapeHtml(new Date(item.purchasedAt).toLocaleString())}</p>`;
  const actions = item.status === 'needed'
    ? item.source === 'inventory'
      ? `<form method="post" action="/inventory-shopping/items/${encodeURIComponent(item.itemId)}/purchase${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}">${csrfField(csrfToken)}
          <button type="submit" data-testid="purchase-and-restock">Purchase &amp; restock</button>
        </form>`
      : `<a class="button button-secondary" href="/inventory-shopping${renderQueryString({ q: query, status, inventory_q: inventoryQuery, edit: item.itemId })}" data-testid="edit-shopping-item">Edit</a>
         <form method="post" action="/inventory-shopping/items/${encodeURIComponent(item.itemId)}/purchase${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}">${csrfField(csrfToken)}
           <button type="submit" data-testid="${item.inventoryItemId === undefined ? 'purchase-shopping-item' : 'purchase-and-update-stock'}">${item.inventoryItemId === undefined ? 'Purchase' : 'Purchase &amp; update stock'}</button>
         </form>
         <form method="post" action="/inventory-shopping/items/${encodeURIComponent(item.itemId)}/remove${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}">${csrfField(csrfToken)}
           <button class="button-danger" type="submit" data-testid="remove-shopping-item">Remove</button>
         </form>`
    : item.source === 'manual'
      ? `<form method="post" action="/inventory-shopping/items/${encodeURIComponent(item.itemId)}/remove${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}">${csrfField(csrfToken)}
           <button class="button-danger" type="submit" data-testid="remove-shopping-item">Remove</button>
         </form>`
      : '';

  return `<li class="shopping-card ${item.status === 'purchased' ? 'is-purchased' : ''}" data-testid="shopping-item" data-shopping-id="${escapeHtml(item.itemId)}">
    <div class="shopping-card-main">
      <div class="item-heading">
        <h3>${escapeHtml(item.name)}</h3>
        <span class="badge ${item.status === 'needed' ? 'badge-warning' : 'badge-good'}" data-testid="shopping-item-status">${statusLabel}</span>
      </div>
      <p class="item-meta"><strong>${formatQuantity(item.quantity)} ${escapeHtml(item.unit)}</strong> · ${origin}</p>
      ${purchasedAt}
      ${isEditing ? renderManualEditor(item, query, status, inventoryQuery, csrfToken) : ''}
    </div>
    ${isEditing ? '' : `<div class="actions">${actions}</div>`}
  </li>`;
};

const renderInventoryForm = (
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => `<form method="post" action="/inventory-shopping/inventory${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}" class="create-form" data-testid="inventory-create-form">${csrfField(csrfToken)}
  <label>Item name<input name="name" maxlength="100" placeholder="e.g. Oat milk" required></label>
  <label>Unit<input name="unit" maxlength="24" placeholder="cartons" required></label>
  <label>On hand<input name="onHand" type="number" min="0" step="any" value="0" required></label>
  <label>Low stock at<input name="lowStockAt" type="number" min="0" step="any" value="1" required></label>
  <label>Restock target<input name="restockTo" type="number" min="0.001" step="any" value="4" required></label>
  <button type="submit">Add inventory item</button>
</form>`;

const renderManualItemForm = (
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => `<form method="post" action="/inventory-shopping/items${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}" class="create-form manual-create-form" data-testid="manual-shopping-item-form">${csrfField(csrfToken)}
  <label>Item name<input name="name" maxlength="100" placeholder="e.g. Dish soap" required></label>
  <label>Quantity<input name="quantity" type="number" min="0.001" step="any" value="1" required></label>
  <label>Unit<input name="unit" maxlength="24" placeholder="bottles" required></label>
  <button type="submit">Add to shopping list</button>
</form>`;

const renderProductSelectionForm = (
  products: readonly PantryInventoryItem[],
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
  csrfToken: string,
): string => products.length === 0
  ? '<p class="empty-state" data-testid="product-selection-empty">No tracked products are available to add right now.</p>'
  : `<form method="post" action="/inventory-shopping/items/from-inventory${renderQueryString({ q: query, status, inventory_q: inventoryQuery })}" class="create-form product-selection-form" data-testid="product-selection-form">${csrfField(csrfToken)}
      <label>Tracked product<select name="inventoryItemId" required>
        <option value="">Choose a product</option>
        ${products.map(item => `<option value="${escapeHtml(item.itemId)}">${escapeHtml(item.name)} — ${formatQuantity(item.onHand)} ${escapeHtml(item.unit)} on hand</option>`).join('')}
      </select></label>
      <label>Quantity to buy<input name="quantity" type="number" min="0.001" step="any" value="1" required></label>
      <button type="submit">Add selected product</button>
    </form>`;

const renderInventorySearch = (
  inventoryQuery: string,
  query: string,
  status: ShoppingListFilterStatus,
): string => `<form method="get" action="/inventory-shopping" class="search-form" role="search" data-testid="inventory-search-form">
  <label for="inventory-search">Search inventory</label>
  <div class="search-controls">
    <input id="inventory-search" name="inventory_q" type="search" value="${escapeHtml(inventoryQuery)}" placeholder="Search item or unit" data-testid="inventory-search">
    <button type="submit">Search</button>
    <a class="button button-secondary" href="/inventory-shopping${renderQueryString({ q: query, status })}">Clear</a>
  </div>
  <input type="hidden" name="q" value="${escapeHtml(query)}">
  <input type="hidden" name="status" value="${escapeHtml(status)}">
</form>`;

const renderSearch = (
  query: string,
  status: ShoppingListFilterStatus,
  inventoryQuery: string,
): string => `<form method="get" action="/inventory-shopping" class="search-form" role="search" data-testid="shopping-list-search-form">
  <label for="shopping-search">Search shopping list</label>
  <div class="search-controls">
    <input id="shopping-search" name="q" type="search" value="${escapeHtml(query)}" placeholder="Search item or unit" data-testid="shopping-list-search">
    <label for="shopping-status">Show</label>
    <select id="shopping-status" name="status" data-testid="shopping-list-status-filter">
      <option value="all" ${status === 'all' ? 'selected' : ''}>All items</option>
      <option value="needed" ${status === 'needed' ? 'selected' : ''}>Needed</option>
      <option value="purchased" ${status === 'purchased' ? 'selected' : ''}>Purchased</option>
    </select>
    <button type="submit">Search</button>
    <a class="button button-secondary" href="/inventory-shopping${renderQueryString({ inventory_q: inventoryQuery })}">Clear</a>
  </div>
  <input type="hidden" name="inventory_q" value="${escapeHtml(inventoryQuery)}">
</form>`;

export function renderInventoryShoppingPage({
  workspace,
  query,
  inventoryQuery,
  status,
  editItemId,
  notice,
  error,
  csrfToken,
}: InventoryShoppingPageInput): string {
  const lowStockText = workspace.lowStockCount === 1
    ? '1 low-stock item'
    : `${workspace.lowStockCount} low-stock items`;
  const notification = error !== undefined
    ? `<p class="notice notice-error" role="alert" data-testid="operation-error">${escapeHtml(error)}</p>`
    : noticeText(notice) === ''
      ? ''
      : `<p class="notice" role="status" data-testid="operation-notice">${escapeHtml(noticeText(notice))}</p>`;
  const inventoryItems = workspace.inventory.length === 0
    ? `<li class="empty-state" data-testid="inventory-empty">${inventoryQuery.trim().length > 0 ? 'No inventory items match your search.' : 'No inventory items yet. Add one to track its stock.'}</li>`
    : workspace.inventory.map(item => renderInventoryItem(item, query, status, inventoryQuery, csrfToken)).join('');
  const shoppingItems = workspace.shoppingList.length === 0
    ? `<li class="empty-state" data-testid="shopping-list-empty">${query.length > 0 ? 'No shopping items match your search.' : 'No shopping items match this filter yet.'}</li>`
    : workspace.shoppingList.map(item => renderShoppingItem(item, editItemId, query, status, inventoryQuery, csrfToken)).join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>Inventory &amp; Shopping List</title>
  <style>
    :root{font-family:Inter,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#21302d;background:#f5f7f4;font-synthesis:none;text-rendering:optimizeLegibility;--green:#176b55;--green-dark:#10503f;--line:#dce5de;--muted:#66756f;--paper:#fff;--wash:#edf3ee;--amber:#9c5a06;--amber-bg:#fff1d6;--red:#a43730}
    *{box-sizing:border-box}body{margin:0}button,input,select{font:inherit}button,.button{border:0;border-radius:9px;background:var(--green);color:#fff;padding:10px 15px;font-weight:650;text-decoration:none;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;min-height:42px}button:hover,.button:hover{background:var(--green-dark)}button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:3px solid #edb24e;outline-offset:2px}.button-secondary{background:#e9f0eb;color:var(--green-dark)}.button-secondary:hover{background:#dce8df}.button-danger{background:#fff0ed;color:var(--red)}.button-danger:hover{background:#ffe0db}
    .page{max-width:1120px;margin:0 auto;padding:36px 22px 64px}.eyebrow{color:var(--green);font-size:.76rem;letter-spacing:.14em;font-weight:750;text-transform:uppercase}.page-header{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;margin-bottom:25px}.page-header h1{font-size:clamp(2rem,4vw,3rem);letter-spacing:-.045em;margin:7px 0}.page-header p{margin:0;color:var(--muted)}.summary-pill{background:var(--wash);color:var(--green-dark);border-radius:999px;padding:10px 15px;font-weight:700;white-space:nowrap}
    .notice{border-radius:10px;padding:13px 16px;background:#e5f4ec;color:#14563f;margin:0 0 18px}.notice-error{background:#fff0ed;color:#912f28}.section{background:var(--paper);border:1px solid var(--line);border-radius:16px;padding:22px;margin:18px 0;box-shadow:0 6px 22px #20362c08}.section-header{display:flex;justify-content:space-between;align-items:flex-start;gap:18px;margin-bottom:18px}.section-header h2{font-size:1.35rem;letter-spacing:-.025em;margin:0 0 5px}.section-header p{margin:0;color:var(--muted);line-height:1.5}.count{color:var(--muted);font-size:.9rem}.two-column{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(280px,.85fr);gap:18px}.inventory-list,.shopping-list{list-style:none;padding:0;margin:0;display:grid;gap:10px}.inventory-card,.shopping-card{border:1px solid var(--line);border-radius:12px;padding:15px 16px;background:#fff}.item-heading{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.item-heading h3{margin:0;font-size:1.04rem}.badge{font-size:.72rem;letter-spacing:.015em;font-weight:750;border-radius:999px;padding:5px 9px}.badge-warning{background:var(--amber-bg);color:var(--amber)}.badge-good{background:#e5f4ec;color:#14563f}.item-meta{font-size:.88rem;color:var(--muted);margin:7px 0 0;line-height:1.5}.stock-note{font-size:.84rem;color:var(--green);font-weight:650;margin:7px 0 0}.editor{margin-top:11px;font-size:.85rem}.editor summary{cursor:pointer;color:var(--green);font-weight:650}.compact-form,.create-form,.edit-form{display:grid;gap:11px;margin-top:12px}.create-form{grid-template-columns:repeat(5,minmax(90px,1fr));align-items:end}.manual-create-form{grid-template-columns:2fr 1fr 1fr auto}.compact-form{grid-template-columns:repeat(2,minmax(110px,1fr));max-width:560px}.edit-form{grid-template-columns:2fr 1fr 1fr;max-width:640px}.create-form button{grid-column:auto}
    label{font-size:.82rem;color:#45564f;font-weight:650;display:grid;gap:6px}input,select{width:100%;border:1px solid #c9d5cd;border-radius:8px;background:#fff;color:#21302d;min-height:42px;padding:9px 11px}input::placeholder{color:#9aa8a0}.search-form{background:var(--wash);border-radius:12px;padding:14px;margin-bottom:15px}.search-form>label{margin:0 0 8px}.search-controls{display:grid;grid-template-columns:minmax(150px,1fr) auto minmax(120px,.45fr) auto auto;align-items:center;gap:9px}.search-controls label{display:block;white-space:nowrap}.search-controls .button,.search-controls button{white-space:nowrap}.list-heading{font-weight:700;margin:22px 0 11px}.shopping-card{display:flex;align-items:center;justify-content:space-between;gap:18px}.shopping-card-main{min-width:0;flex:1}.shopping-card.is-purchased{background:#fafcf9}.actions{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px}.actions form{margin:0}.actions button,.actions .button{min-height:38px;padding:8px 12px;font-size:.86rem}.empty-state{background:#f8faf8;border:1px dashed #cdd9d0;color:var(--muted);border-radius:11px;padding:18px;text-align:center}.manual-entry{border-bottom:1px solid var(--line);padding-bottom:20px;margin-bottom:20px}.manual-entry h3{font-size:1rem;margin:0 0 4px}.manual-entry p{font-size:.87rem;color:var(--muted);margin:0}.footer-note{color:var(--muted);font-size:.84rem;margin:12px 3px}
    .product-selection-form{grid-template-columns:minmax(220px,2fr) minmax(130px,.75fr) auto}
    @media(max-width:760px){.page{padding:24px 14px 40px}.page-header{align-items:flex-start;flex-direction:column}.two-column{grid-template-columns:1fr}.create-form{grid-template-columns:repeat(2,minmax(0,1fr))}.create-form button{grid-column:1/-1}.manual-create-form{grid-template-columns:1fr 1fr}.manual-create-form label:first-child{grid-column:1/-1}.search-controls{grid-template-columns:1fr 1fr}.search-controls input{grid-column:1/-1}.shopping-card{align-items:flex-start;flex-direction:column}.actions{justify-content:flex-start}.edit-form{grid-template-columns:1fr 1fr}.edit-form label:first-child{grid-column:1/-1}}
    @media(max-width:420px){.section{padding:17px}.create-form,.manual-create-form,.compact-form,.edit-form{grid-template-columns:1fr}.create-form button,.manual-create-form label:first-child,.edit-form label:first-child{grid-column:auto}.search-controls{grid-template-columns:1fr}.search-controls input{grid-column:auto}.summary-pill{white-space:normal}}
  </style>
</head>
<body>
  <main class="page">
    <header class="page-header">
      <div><span class="eyebrow">Family Platform</span><h1>Inventory &amp; Shopping List</h1><p>Keep household stock visible and turn low stock into a shopping reminder.</p></div>
      <span class="summary-pill" data-testid="low-stock-summary">${escapeHtml(lowStockText)}</span>
    </header>
    ${notification}
    <section class="section" aria-labelledby="inventory-title" data-testid="inventory-section">
      <div class="section-header"><div><h2 id="inventory-title">Inventory</h2><p>Items at or below their threshold are added to the shopping list automatically.</p></div><span class="count">${workspace.inventory.length} ${inventoryQuery.trim().length > 0 ? 'results' : 'tracked'}</span></div>
      ${renderInventorySearch(inventoryQuery, query, status)}
      <div class="two-column">
        <div><ul class="inventory-list">${inventoryItems}</ul></div>
        <div><h3 class="list-heading" style="margin-top:0">Track an item</h3>${renderInventoryForm(query, status, inventoryQuery, csrfToken)}<p class="footer-note">Set a restock target above the low-stock threshold. A purchase raises on-hand stock to that target.</p></div>
      </div>
    </section>
    <section class="section" aria-labelledby="shopping-title" data-testid="shopping-list-section">
      <div class="section-header"><div><h2 id="shopping-title">Shopping List</h2><p>Search, edit, purchase, or remove items. Inventory-linked purchases update stock.</p></div><span class="count" data-testid="needed-count">${workspace.neededCount} needed</span></div>
      ${renderSearch(query, status, inventoryQuery)}
      <div class="manual-entry" data-testid="product-selection-section"><h3>Add a tracked product</h3><p>Choose a product from inventory without retyping it. Purchasing adds the requested quantity back to stock.</p>${renderProductSelectionForm(workspace.selectableProducts, query, status, inventoryQuery, csrfToken)}</div>
      <div class="manual-entry"><h3>Add a manual shopping item</h3><p>Use this for anything that is not tracked in inventory.</p>${renderManualItemForm(query, status, inventoryQuery, csrfToken)}</div>
      <p class="list-heading">${workspace.shoppingList.length} ${workspace.shoppingList.length === 1 ? 'result' : 'results'}</p>
      <ul class="shopping-list">${shoppingItems}</ul>
    </section>
  </main>
</body>
</html>`;
}
