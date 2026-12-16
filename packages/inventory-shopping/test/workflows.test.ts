import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  startInventoryShoppingServer,
  type StartedInventoryShoppingServer,
} from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write(`FP2_TEST_TMP_DIR=${directory}\n`);
  }
  return directory;
};

interface TestServer {
  readonly app: StartedInventoryShoppingServer;
  readonly nextId: () => string;
}

const startTestServer = async (
  databaseFilePath = ':memory:',
): Promise<TestServer> => {
  let counter = 0;
  let now = 1_790_000_000_000;
  const repository = new SqliteInventoryShoppingRepository(databaseFilePath);
  const app = await startInventoryShoppingServer({
    householdId: 'test-household',
    repository,
    clock: { now: () => ++now },
    idGenerator: () => `test-item-${++counter}`,
    port: 0,
  });
  return { app, nextId: () => `test-item-${counter}` };
};

const getPage = async (app: StartedInventoryShoppingServer, query = ''): Promise<string> => {
  const response = await fetch(`${app.baseUrl}/inventory-shopping${query}`);
  assert.equal(response.status, 200);
  return response.text();
};

const getSearchForm = (page: string, testId: string): string => {
  const form = page.match(new RegExp(`<form[^>]*data-testid="${testId}"[^>]*>[\\s\\S]*?<\\/form>`))?.[0];
  assert.ok(form, `expected ${testId} form`);
  return form;
};

const getActionForm = (page: string, testId: string): string => {
  const form = [...page.matchAll(/<form\b[\s\S]*?<\/form>/g)]
    .map((match) => match[0])
    .find((candidate) => candidate.includes(`data-testid="${testId}"`));
  assert.ok(form, `expected form containing ${testId}`);
  return form;
};

const getFormAction = (page: string, testId: string): string => {
  const action = getActionForm(page, testId).match(/\baction="([^"]+)"/)?.[1];
  assert.ok(action, `expected ${testId} action`);
  return action.replaceAll('&amp;', '&');
};

const getClearUrl = (form: string): URL => {
  const href = form.match(/<a\b[^>]*href="([^"]+)"[^>]*>Clear<\/a>/)?.[1];
  assert.ok(href, 'expected Clear link');
  return new URL(href.replaceAll('&amp;', '&'), 'http://family-platform.test');
};

// F4: POSTs need the CSRF token from the rendered page plus its cookie,
// exactly as a browser submitting the form would send them.
const csrfByApp = new WeakMap<StartedInventoryShoppingServer, string>();
const csrfTokenFor = async (app: StartedInventoryShoppingServer): Promise<string> => {
  const cached = csrfByApp.get(app);
  if (cached !== undefined) return cached;
  const page = await getPage(app);
  const token = page.match(/name="csrfToken" value="([^"]+)"/)?.[1];
  assert.ok(token, 'expected a CSRF token in the rendered forms');
  csrfByApp.set(app, token);
  return token;
};

const postForm = async (
  app: StartedInventoryShoppingServer,
  route: string,
  values: Record<string, string>,
): Promise<Response> => {
  const csrfToken = await csrfTokenFor(app);
  return fetch(`${app.baseUrl}${route}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      cookie: `inventory_shopping_csrf=${csrfToken}`,
    },
    body: new URLSearchParams({ ...values, csrfToken }),
    redirect: 'manual',
  });
};

test('low-stock inventory appears in search and purchase restocks to its target', async () => {
  const { app } = await startTestServer();
  try {
    const added = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Oat milk',
      unit: 'cartons',
      onHand: '1',
      lowStockAt: '2',
      restockTo: '5',
    });
    assert.equal(added.status, 303);
    assert.equal(added.headers.get('location'), '/inventory-shopping?notice=inventory-added');

    const page = await getPage(app, '?q=oat&status=needed&inventory_q=carton');
    assert.match(page, /Oat milk/);
    assert.match(page, /From low-stock inventory/);
    assert.match(page, /4 cartons/);
    assert.match(page, /Purchase &amp; restock/);

    const itemId = page.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(itemId, 'test-item-2');
    const purchaseForm = getActionForm(page, 'purchase-and-restock');
    const purchaseAction = purchaseForm.match(/\baction="([^"]+)"/)?.[1];
    assert.ok(purchaseAction, 'expected inventory purchase action');
    assert.match(purchaseAction, /\?q=oat&amp;status=needed&amp;inventory_q=carton$/);
    const purchased = await postForm(app, purchaseAction.replaceAll('&amp;', '&'), {});
    assert.equal(purchased.status, 303);
    const purchasedUrl = new URL(purchased.headers.get('location') ?? '', app.baseUrl);
    assert.equal(purchasedUrl.searchParams.get('q'), 'oat');
    assert.equal(purchasedUrl.searchParams.get('status'), 'needed');
    assert.equal(purchasedUrl.searchParams.get('inventory_q'), 'carton');
    assert.equal(purchasedUrl.searchParams.get('notice'), 'item-restocked');

    const afterPurchaseContext = await getPage(app, purchasedUrl.search);
    assert.match(afterPurchaseContext, /Purchase recorded and inventory restocked to its target\./);
    assert.match(getSearchForm(afterPurchaseContext, 'inventory-search-form'), /name="inventory_q" type="search" value="carton"/);
    const shoppingSearch = getSearchForm(afterPurchaseContext, 'shopping-list-search-form');
    assert.match(shoppingSearch, /name="q" type="search" value="oat"/);
    assert.match(shoppingSearch, /<option value="needed" selected>/);
    const afterPurchase = await getPage(app, '?q=oat&status=all&inventory_q=carton');
    assert.match(afterPurchase, /Purchased/);
    assert.match(afterPurchase, /5 cartons/);
    assert.match(afterPurchase, /In stock/);
  } finally {
    await app.close();
  }
});

test('a selected inventory product joins the list and purchase adds the requested quantity to stock', async () => {
  const { app } = await startTestServer();
  try {
    const added = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(added.status, 303);

    const initialPage = await getPage(app);
    const selectionForm = getSearchForm(initialPage, 'product-selection-form');
    assert.ok(selectionForm.includes('name="inventoryItemId"'));
    assert.ok(selectionForm.includes('<option value="test-item-1">Rice'));

    const selected = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'test-item-1',
      quantity: '2',
    });
    assert.equal(selected.status, 303);
    assert.equal(selected.headers.get('location'), '/inventory-shopping?notice=product-added');

    const renamed = await postForm(app, '/inventory-shopping/inventory/test-item-1', {
      name: 'Long grain rice',
      unit: 'sacks',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(renamed.status, 303);

    const neededPage = await getPage(app, '?q=rice&status=needed');
    assert.match(neededPage, /Selected inventory product/);
    assert.match(neededPage, /Long grain rice/);
    assert.match(neededPage, /2 sacks/);
    assert.match(neededPage, /Purchase &amp; update stock/);
    const shoppingItemId = neededPage.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(shoppingItemId, 'test-item-2');

    const purchased = await postForm(app, `/inventory-shopping/items/${shoppingItemId}/purchase`, {});
    assert.equal(purchased.status, 303);
    assert.equal(purchased.headers.get('location'), '/inventory-shopping?notice=product-purchased');

    const purchasedPage = await getPage(app, '?q=rice&status=purchased');
    assert.match(purchasedPage, /Purchased/);
    assert.match(purchasedPage, /data-testid="inventory-on-hand">7 sacks/);
    const reorderForm = getSearchForm(purchasedPage, 'product-selection-form');
    assert.ok(reorderForm.includes('<option value="test-item-1">Long grain rice'));
  } finally {
    await app.close();
  }
});

test('product selection excludes open requests and does not duplicate a selected request when stock drops', async () => {
  const { app } = await startTestServer();
  try {
    const lowStockProduct = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Oat milk',
      unit: 'cartons',
      onHand: '0',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(lowStockProduct.status, 303);
    const stockedProduct = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(stockedProduct.status, 303);

    const initialPage = await getPage(app);
    const selectionForm = getSearchForm(initialPage, 'product-selection-form');
    assert.ok(selectionForm.includes('<option value="test-item-3">Rice'));
    assert.ok(!selectionForm.includes('value="test-item-1"'));

    const lowStockSelection = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'test-item-1',
      quantity: '1',
    });
    assert.equal(lowStockSelection.status, 409);

    const selected = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'test-item-3',
      quantity: '2',
    });
    assert.equal(selected.status, 303);

    const stockDropped = await postForm(app, '/inventory-shopping/inventory/test-item-3', {
      name: 'Rice',
      unit: 'bags',
      onHand: '0',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(stockDropped.status, 303);

    const neededPage = await getPage(app, '?status=needed');
    assert.equal((neededPage.match(/data-testid="shopping-item"/g) ?? []).length, 2);
    assert.equal((neededPage.match(/Selected inventory product/g) ?? []).length, 1);
    assert.equal((neededPage.match(/From low-stock inventory/g) ?? []).length, 1);

    const duplicateSelection = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'test-item-3',
      quantity: '1',
    });
    assert.equal(duplicateSelection.status, 409);
    const afterDuplicate = await getPage(app, '?status=needed');
    assert.equal((afterDuplicate.match(/data-testid="shopping-item"/g) ?? []).length, 2);
  } finally {
    await app.close();
  }
});

test('product selection validates quantity and household-scoped inventory identity', async () => {
  const { app } = await startTestServer();
  try {
    const product = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Tea',
      unit: 'boxes',
      onHand: '3',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(product.status, 303);

    const invalidQuantity = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'test-item-1',
      quantity: '0',
    });
    assert.equal(invalidQuantity.status, 400);

    const otherHouseholdProduct = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'not-in-test-household',
      quantity: '1',
    });
    assert.equal(otherHouseholdProduct.status, 404);
  } finally {
    await app.close();
  }
});

test('household isolation rejects a real foreign product and request without database writes', async (t) => {
  const runtimeDirectory = traceTestDirectory(
    mkdtempSync(join(tmpdir(), 'fp2-inventory-shopping-household-isolation-')),
  );
  t.after(() => rmSync(runtimeDirectory, { recursive: true, force: true }));
  const databaseFilePath = join(runtimeDirectory, 'inventory.sqlite');
  const repository = new SqliteInventoryShoppingRepository(databaseFilePath);
  const householdAItem = {
    householdId: 'household-A',
    itemId: 'a-rice',
    name: 'Household A rice',
    unit: 'bags',
    onHand: 5,
    lowStockAt: 1,
    restockTo: 4,
    createdAt: 1,
    updatedAt: 1,
  };
  const householdBItem = {
    householdId: 'household-B',
    itemId: 'b-rice',
    name: 'Household B rice',
    unit: 'bags',
    onHand: 5,
    lowStockAt: 1,
    restockTo: 4,
    createdAt: 1,
    updatedAt: 1,
  };
  const householdBRequest = {
    householdId: 'household-B',
    itemId: 'b-request',
    name: 'Household B rice',
    unit: 'bags',
    quantity: 2,
    source: 'manual' as const,
    inventoryItemId: 'b-rice',
    status: 'needed' as const,
    createdAt: 2,
    updatedAt: 2,
  };
  repository.transaction(transaction => {
    transaction.saveInventoryItem(householdAItem);
    transaction.saveInventoryItem(householdBItem);
    transaction.saveShoppingItem(householdBRequest);
  });
  repository.close();

  const readDatabaseRows = () => {
    const database = new DatabaseSync(databaseFilePath, { readOnly: true });
    try {
      return {
        inventory: database.prepare([
          'SELECT household_id, item_id, payload FROM pantry_inventory_items',
          'ORDER BY household_id, item_id',
        ].join(' ')).all(),
        shopping: database.prepare([
          'SELECT household_id, item_id, source, inventory_item_id, status, payload FROM shopping_list_items',
          'ORDER BY household_id, item_id',
        ].join(' ')).all(),
      };
    } finally {
      database.close();
    }
  };
  const before = readDatabaseRows();
  const app = await startInventoryShoppingServer({
    householdId: 'household-A',
    repository: new SqliteInventoryShoppingRepository(databaseFilePath),
    clock: { now: () => 10 },
    idGenerator: () => 'unexpected-request',
    port: 0,
  });
  try {
    const page = await getPage(app);
    assert.match(page, /Household A rice/);
    assert.doesNotMatch(page, /Household B rice|b-rice|b-request/);

    const deniedSelection = await postForm(app, '/inventory-shopping/items/from-inventory', {
      inventoryItemId: 'b-rice',
      quantity: '1',
    });
    assert.equal(deniedSelection.status, 404);

    const deniedPurchase = await postForm(app, '/inventory-shopping/items/b-request/purchase', {});
    assert.equal(deniedPurchase.status, 404);
  } finally {
    await app.close();
  }

  assert.deepEqual(readDatabaseRows(), before);
});

test('inventory_q filters inventory independently from the shopping query and status', async () => {
  const { app } = await startTestServer();
  try {
    const lowStockInventory = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Oat milk',
      unit: 'cartons',
      onHand: '0',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(lowStockInventory.status, 303);
    const otherInventory = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(otherInventory.status, 303);
    const manualItem = await postForm(app, '/inventory-shopping/items', {
      name: 'Dish soap',
      quantity: '1',
      unit: 'bottles',
    });
    assert.equal(manualItem.status, 303);

    const page = await getPage(app, '?inventory_q=%20RICE%20&q=oat&status=needed');
    const inventorySection = page.split('data-testid="inventory-section">')[1]?.split('</section>')[0] ?? '';
    const shoppingSection = page.split('data-testid="shopping-list-section">')[1]?.split('</section>')[0] ?? '';
    assert.match(inventorySection, /name="inventory_q" type="search" value=" RICE "/);
    assert.match(inventorySection, /<h3>Rice<\/h3>/);
    assert.doesNotMatch(inventorySection, /<h3>Oat milk<\/h3>/);
    assert.match(shoppingSection, /name="q" type="search" value="oat"/);
    assert.match(shoppingSection, /<h3>Oat milk<\/h3>/);
    assert.doesNotMatch(shoppingSection, /<h3>Dish soap<\/h3>/);

    const swappedQueries = await getPage(app, '?inventory_q=oat&q=dish&status=needed');
    const swappedInventorySection = swappedQueries.split('data-testid="inventory-section">')[1]?.split('</section>')[0] ?? '';
    const swappedShoppingSection = swappedQueries.split('data-testid="shopping-list-section">')[1]?.split('</section>')[0] ?? '';
    assert.match(swappedInventorySection, /<h3>Oat milk<\/h3>/);
    assert.doesNotMatch(swappedInventorySection, /<h3>Rice<\/h3>/);
    assert.match(swappedShoppingSection, /<h3>Dish soap<\/h3>/);
    assert.doesNotMatch(swappedShoppingSection, /<h3>Oat milk<\/h3>/);
  } finally {
    await app.close();
  }
});

test('inventory creation retains active filters and shows the matching low-stock item', async () => {
  const { app } = await startTestServer();
  try {
    const filters = new URLSearchParams({ q: 'oat', status: 'needed', inventory_q: ' oat ' });
    const page = await getPage(app, `?${filters}`);
    const action = getFormAction(page, 'inventory-create-form');
    const actionUrl = new URL(action, app.baseUrl);
    assert.equal(actionUrl.searchParams.get('q'), 'oat');
    assert.equal(actionUrl.searchParams.get('status'), 'needed');
    assert.equal(actionUrl.searchParams.get('inventory_q'), ' oat ');

    const created = await postForm(app, `${actionUrl.pathname}${actionUrl.search}`, {
      name: 'Oat milk',
      unit: 'cartons',
      onHand: '0',
      lowStockAt: '1',
      restockTo: '4',
    });
    assert.equal(created.status, 303);
    const createdUrl = new URL(created.headers.get('location') ?? '', app.baseUrl);
    assert.equal(createdUrl.searchParams.get('q'), 'oat');
    assert.equal(createdUrl.searchParams.get('status'), 'needed');
    assert.equal(createdUrl.searchParams.get('inventory_q'), ' oat ');
    assert.equal(createdUrl.searchParams.get('notice'), 'inventory-added');

    const createdPage = await getPage(app, createdUrl.search);
    assert.match(createdPage, /Inventory item added\./);
    assert.match(createdPage, /<h3>Oat milk<\/h3>/);
    assert.match(createdPage, /From low-stock inventory/);
  } finally {
    await app.close();
  }
});

test('manual shopping creation retains active filters and shows the matching request', async () => {
  const { app } = await startTestServer();
  try {
    const inventory = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(inventory.status, 303);

    const filters = new URLSearchParams({ q: 'dish', status: 'needed', inventory_q: ' rice ' });
    const page = await getPage(app, `?${filters}`);
    const action = getFormAction(page, 'manual-shopping-item-form');
    const actionUrl = new URL(action, app.baseUrl);
    assert.equal(actionUrl.searchParams.get('q'), 'dish');
    assert.equal(actionUrl.searchParams.get('status'), 'needed');
    assert.equal(actionUrl.searchParams.get('inventory_q'), ' rice ');

    const created = await postForm(app, `${actionUrl.pathname}${actionUrl.search}`, {
      name: 'Dish soap',
      quantity: '1',
      unit: 'bottles',
    });
    assert.equal(created.status, 303);
    const createdUrl = new URL(created.headers.get('location') ?? '', app.baseUrl);
    assert.equal(createdUrl.searchParams.get('q'), 'dish');
    assert.equal(createdUrl.searchParams.get('status'), 'needed');
    assert.equal(createdUrl.searchParams.get('inventory_q'), ' rice ');
    assert.equal(createdUrl.searchParams.get('notice'), 'item-added');

    const createdPage = await getPage(app, createdUrl.search);
    assert.match(createdPage, /Shopping item added\./);
    assert.match(createdPage, /<h3>Dish soap<\/h3>/);
    assert.match(createdPage, /name="inventory_q" type="search" value=" rice "/);
  } finally {
    await app.close();
  }
});

test('tracked-product shopping creation retains active filters and shows the matching request', async () => {
  const { app } = await startTestServer();
  try {
    const inventory = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Tea',
      unit: 'boxes',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(inventory.status, 303);

    const filters = new URLSearchParams({ q: 'tea', status: 'needed', inventory_q: 'tea' });
    const page = await getPage(app, `?${filters}`);
    const form = getActionForm(page, 'product-selection-form');
    const action = getFormAction(page, 'product-selection-form');
    const actionUrl = new URL(action, app.baseUrl);
    assert.equal(actionUrl.searchParams.get('q'), 'tea');
    assert.equal(actionUrl.searchParams.get('status'), 'needed');
    assert.equal(actionUrl.searchParams.get('inventory_q'), 'tea');
    const inventoryItemId = form.match(/<option value="([^"]+)">Tea/)?.[1];
    assert.ok(inventoryItemId, 'expected Tea in the tracked product choices');

    const created = await postForm(app, `${actionUrl.pathname}${actionUrl.search}`, {
      inventoryItemId,
      quantity: '2',
    });
    assert.equal(created.status, 303);
    const createdUrl = new URL(created.headers.get('location') ?? '', app.baseUrl);
    assert.equal(createdUrl.searchParams.get('q'), 'tea');
    assert.equal(createdUrl.searchParams.get('status'), 'needed');
    assert.equal(createdUrl.searchParams.get('inventory_q'), 'tea');
    assert.equal(createdUrl.searchParams.get('notice'), 'product-added');

    const createdPage = await getPage(app, createdUrl.search);
    assert.match(createdPage, /Tracked product added to the shopping list\./);
    assert.match(createdPage, /Selected inventory product/);
    assert.match(createdPage, /<h3>Tea<\/h3>/);
  } finally {
    await app.close();
  }
});

test('invalid create submission retains active filter context on the error response', async () => {
  const { app } = await startTestServer();
  try {
    const filters = new URLSearchParams({ q: 'dish', status: 'needed', inventory_q: 'rice' });
    const page = await getPage(app, `?${filters}`);
    const action = getFormAction(page, 'manual-shopping-item-form');
    const invalid = await postForm(app, action, {
      name: 'Dish soap',
      quantity: '0',
      unit: 'bottles',
    });
    assert.equal(invalid.status, 400);
    const errorPage = await invalid.text();
    assert.match(errorPage, /Enter a valid quantity greater than zero\./);
    assert.match(getSearchForm(errorPage, 'inventory-search-form'), /name="inventory_q" type="search" value="rice"/);
    const shoppingSearch = getSearchForm(errorPage, 'shopping-list-search-form');
    assert.match(shoppingSearch, /name="q" type="search" value="dish"/);
    assert.match(shoppingSearch, /<option value="needed" selected>/);
  } finally {
    await app.close();
  }
});

test('inventory edits preserve both section filters after saves and validation errors', async () => {
  const { app } = await startTestServer();
  try {
    const inventoryItem = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(inventoryItem.status, 303);
    const shoppingItem = await postForm(app, '/inventory-shopping/items', {
      name: 'Tea',
      quantity: '1',
      unit: 'boxes',
    });
    assert.equal(shoppingItem.status, 303);

    const filters = new URLSearchParams({ q: 'tea', status: 'needed', inventory_q: ' rice ' });
    const page = await getPage(app, `?${filters}`);
    const inventorySection = page.split('data-testid="inventory-section">')[1]?.split('</section>')[0] ?? '';
    const editAction = inventorySection.match(/<form method="post" action="([^"]+)" class="compact-form">/)?.[1];
    assert.ok(editAction, 'expected inventory editor form');

    const editUrl = new URL(editAction.replaceAll('&amp;', '&'), app.baseUrl);
    assert.equal(editUrl.searchParams.get('q'), 'tea');
    assert.equal(editUrl.searchParams.get('status'), 'needed');
    assert.equal(editUrl.searchParams.get('inventory_q'), ' rice ');

    const updated = await postForm(app, `${editUrl.pathname}${editUrl.search}`, {
      name: 'Rice',
      unit: 'bags',
      onHand: '4',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(updated.status, 303);
    const updatedUrl = new URL(updated.headers.get('location') ?? '', app.baseUrl);
    assert.equal(updatedUrl.searchParams.get('q'), 'tea');
    assert.equal(updatedUrl.searchParams.get('status'), 'needed');
    assert.equal(updatedUrl.searchParams.get('inventory_q'), ' rice ');
    assert.equal(updatedUrl.searchParams.get('notice'), 'inventory-updated');

    const updatedPage = await getPage(app, updatedUrl.search);
    assert.match(updatedPage, /Inventory updated\./);
    assert.match(getSearchForm(updatedPage, 'inventory-search-form'), /name="inventory_q" type="search" value=" rice "/);
    const shoppingSearch = getSearchForm(updatedPage, 'shopping-list-search-form');
    assert.match(shoppingSearch, /name="q" type="search" value="tea"/);
    assert.match(shoppingSearch, /<option value="needed" selected>/);
    const updatedInventorySection = updatedPage.split('data-testid="inventory-section">')[1]?.split('</section>')[0] ?? '';
    assert.match(updatedInventorySection, /<strong data-testid="inventory-on-hand">4 bags<\/strong>/);

    const invalidUpdate = await postForm(app, `${editUrl.pathname}${editUrl.search}`, {
      name: 'Rice',
      unit: 'bags',
      onHand: '4',
      lowStockAt: '5',
      restockTo: '3',
    });
    assert.equal(invalidUpdate.status, 400);
    const errorPage = await invalidUpdate.text();
    assert.match(errorPage, /The restock target must be greater than the low-stock threshold\./);
    assert.match(getSearchForm(errorPage, 'inventory-search-form'), /name="inventory_q" type="search" value=" rice "/);
    const errorShoppingSearch = getSearchForm(errorPage, 'shopping-list-search-form');
    assert.match(errorShoppingSearch, /name="q" type="search" value="tea"/);
    assert.match(errorShoppingSearch, /<option value="needed" selected>/);
  } finally {
    await app.close();
  }
});

test('search forms and Clear links preserve only the other section filters', async () => {
  const { app } = await startTestServer();
  try {
    const inventoryQuery = 'fruit & <fresh> "+?/#';
    const shoppingQuery = 'tea & <milk> "+?/#';
    const params = new URLSearchParams({ inventory_q: inventoryQuery, q: shoppingQuery, status: 'purchased' });
    const page = await getPage(app, `?${params}`);
    const inventoryForm = getSearchForm(page, 'inventory-search-form');
    const shoppingForm = getSearchForm(page, 'shopping-list-search-form');

    assert.ok(inventoryForm.includes('name="inventory_q" type="search" value="fruit &amp; &lt;fresh&gt; &quot;+?/#"'));
    assert.ok(inventoryForm.includes('type="hidden" name="q" value="tea &amp; &lt;milk&gt; &quot;+?/#"'));
    assert.ok(inventoryForm.includes('type="hidden" name="status" value="purchased"'));
    assert.ok(shoppingForm.includes('name="q" type="search" value="tea &amp; &lt;milk&gt; &quot;+?/#"'));
    assert.ok(shoppingForm.includes('type="hidden" name="inventory_q" value="fruit &amp; &lt;fresh&gt; &quot;+?/#"'));
    assert.match(shoppingForm, /<option value="purchased" selected>/);

    const inventoryClearUrl = getClearUrl(inventoryForm);
    assert.equal(inventoryClearUrl.pathname, '/inventory-shopping');
    assert.equal(inventoryClearUrl.searchParams.get('q'), shoppingQuery);
    assert.equal(inventoryClearUrl.searchParams.get('status'), 'purchased');
    assert.equal(inventoryClearUrl.searchParams.has('inventory_q'), false);
    const afterInventoryClear = await getPage(app, inventoryClearUrl.search);
    const clearedInventoryForm = getSearchForm(afterInventoryClear, 'inventory-search-form');
    const retainedShoppingForm = getSearchForm(afterInventoryClear, 'shopping-list-search-form');
    assert.ok(clearedInventoryForm.includes('name="inventory_q" type="search" value=""'));
    assert.ok(retainedShoppingForm.includes('name="q" type="search" value="tea &amp; &lt;milk&gt; &quot;+?/#"'));
    assert.match(retainedShoppingForm, /<option value="purchased" selected>/);

    const shoppingClearUrl = getClearUrl(shoppingForm);
    assert.equal(shoppingClearUrl.pathname, '/inventory-shopping');
    assert.equal(shoppingClearUrl.searchParams.has('q'), false);
    assert.equal(shoppingClearUrl.searchParams.has('status'), false);
    assert.equal(shoppingClearUrl.searchParams.get('inventory_q'), inventoryQuery);
    const afterShoppingClear = await getPage(app, shoppingClearUrl.search);
    const retainedInventoryForm = getSearchForm(afterShoppingClear, 'inventory-search-form');
    const clearedShoppingForm = getSearchForm(afterShoppingClear, 'shopping-list-search-form');
    assert.ok(retainedInventoryForm.includes('name="inventory_q" type="search" value="fruit &amp; &lt;fresh&gt; &quot;+?/#"'));
    assert.ok(clearedShoppingForm.includes('name="q" type="search" value=""'));
    assert.match(clearedShoppingForm, /<option value="all" selected>/);
  } finally {
    await app.close();
  }
});

test('blank inventory and shopping search values remain unfiltered', async () => {
  const { app } = await startTestServer();
  try {
    const inventory = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'bags',
      onHand: '5',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(inventory.status, 303);
    const shoppingItem = await postForm(app, '/inventory-shopping/items', {
      name: 'Dish soap',
      quantity: '1',
      unit: 'bottles',
    });
    assert.equal(shoppingItem.status, 303);

    const page = await getPage(app, '?inventory_q=&q=&status=all');
    const inventorySection = page.split('data-testid="inventory-section">')[1]?.split('</section>')[0] ?? '';
    const shoppingSection = page.split('data-testid="shopping-list-section">')[1]?.split('</section>')[0] ?? '';
    assert.match(inventorySection, /<h3>Rice<\/h3>/);
    assert.match(shoppingSection, /<h3>Dish soap<\/h3>/);
  } finally {
    await app.close();
  }
});

test('manual items can be created, searched, edited, purchased, and removed', async () => {
  const { app } = await startTestServer();
  try {
    const created = await postForm(app, '/inventory-shopping/items', {
      name: 'Dish soap',
      quantity: '1',
      unit: 'bottles',
    });
    assert.equal(created.status, 303);

    const found = await getPage(app, '?q=dish&status=needed&inventory_q=rice');
    assert.match(found, /Dish soap/);
    assert.match(found, /Manual item/);
    assert.match(found, /Edit/);
    const itemId = found.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(itemId, 'test-item-1');

    const editHref = found.match(/<a\b[^>]*href="([^"]+)"[^>]*data-testid="edit-shopping-item"/)?.[1];
    assert.ok(editHref, 'expected Edit link');
    const editUrl = new URL(editHref.replaceAll('&amp;', '&'), app.baseUrl);
    assert.equal(editUrl.pathname, '/inventory-shopping');
    assert.equal(editUrl.searchParams.get('q'), 'dish');
    assert.equal(editUrl.searchParams.get('status'), 'needed');
    assert.equal(editUrl.searchParams.get('inventory_q'), 'rice');
    assert.equal(editUrl.searchParams.get('edit'), itemId);

    const editPage = await getPage(app, editUrl.search);
    assert.match(editPage, /shopping-item-edit-form/);
    const editForm = editPage.match(/<form\b[^>]*data-testid="shopping-item-edit-form"[^>]*>[\s\S]*?<\/form>/)?.[0];
    assert.ok(editForm, 'expected manual item edit form');
    const cancelHref = editForm.match(/<a\b[^>]*href="([^"]+)"[^>]*>Cancel<\/a>/)?.[1];
    assert.ok(cancelHref, 'expected Cancel link');
    const cancelUrl = new URL(cancelHref.replaceAll('&amp;', '&'), app.baseUrl);
    assert.equal(cancelUrl.searchParams.get('q'), 'dish');
    assert.equal(cancelUrl.searchParams.get('status'), 'needed');
    assert.equal(cancelUrl.searchParams.get('inventory_q'), 'rice');
    assert.equal(cancelUrl.searchParams.has('edit'), false);
    const canceledPage = await getPage(app, cancelUrl.search);
    assert.doesNotMatch(canceledPage, /shopping-item-edit-form/);
    assert.match(getSearchForm(canceledPage, 'inventory-search-form'), /name="inventory_q" type="search" value="rice"/);
    const canceledShoppingSearch = getSearchForm(canceledPage, 'shopping-list-search-form');
    assert.match(canceledShoppingSearch, /name="q" type="search" value="dish"/);
    assert.match(canceledShoppingSearch, /<option value="needed" selected>/);

    const editAction = editForm.match(/\baction="([^"]+)"/)?.[1];
    assert.ok(editAction, 'expected edit form action');
    const editActionUrl = new URL(editAction.replaceAll('&amp;', '&'), app.baseUrl);
    assert.equal(editActionUrl.searchParams.get('q'), 'dish');
    assert.equal(editActionUrl.searchParams.get('status'), 'needed');
    assert.equal(editActionUrl.searchParams.get('inventory_q'), 'rice');
    const updated = await postForm(app, `${editActionUrl.pathname}${editActionUrl.search}`, {
      name: 'Dish soap',
      quantity: '2',
      unit: 'bottles',
    });
    assert.equal(updated.status, 303);
    const updatedUrl = new URL(updated.headers.get('location') ?? '', app.baseUrl);
    assert.equal(updatedUrl.pathname, '/inventory-shopping');
    assert.equal(updatedUrl.searchParams.get('q'), 'dish');
    assert.equal(updatedUrl.searchParams.get('status'), 'needed');
    assert.equal(updatedUrl.searchParams.get('inventory_q'), 'rice');
    assert.equal(updatedUrl.searchParams.get('notice'), 'item-updated');

    const searchedAfterEdit = await getPage(app, updatedUrl.search);
    assert.match(searchedAfterEdit, /Shopping item updated\./);
    assert.match(getSearchForm(searchedAfterEdit, 'inventory-search-form'), /name="inventory_q" type="search" value="rice"/);
    const shoppingSearch = getSearchForm(searchedAfterEdit, 'shopping-list-search-form');
    assert.match(shoppingSearch, /name="q" type="search" value="dish"/);
    assert.match(shoppingSearch, /<option value="needed" selected>/);
    const updatedShoppingSection = searchedAfterEdit.split('data-testid="shopping-list-section">')[1]?.split('</section>')[0] ?? '';
    assert.match(updatedShoppingSection, new RegExp(`data-shopping-id="${itemId}"`));
    assert.match(updatedShoppingSection, /<h3>Dish soap<\/h3>/);
    assert.match(updatedShoppingSection, /2 bottles/);
    const purchaseForm = getActionForm(searchedAfterEdit, 'purchase-shopping-item');
    const purchaseAction = purchaseForm.match(/\baction="([^"]+)"/)?.[1];
    assert.ok(purchaseAction, 'expected manual item purchase action');
    const purchased = await postForm(app, purchaseAction.replaceAll('&amp;', '&'), {});
    assert.equal(purchased.status, 303);
    const purchasedUrl = new URL(purchased.headers.get('location') ?? '', app.baseUrl);
    assert.equal(purchasedUrl.searchParams.get('q'), 'dish');
    assert.equal(purchasedUrl.searchParams.get('status'), 'needed');
    assert.equal(purchasedUrl.searchParams.get('inventory_q'), 'rice');
    assert.equal(purchasedUrl.searchParams.get('notice'), 'item-purchased');
    const noticedPurchasePage = await getPage(app, purchasedUrl.search);
    assert.match(noticedPurchasePage, /Item purchased\./);
    assert.match(getSearchForm(noticedPurchasePage, 'inventory-search-form'), /name="inventory_q" type="search" value="rice"/);
    const noticedShoppingSearch = getSearchForm(noticedPurchasePage, 'shopping-list-search-form');
    assert.match(noticedShoppingSearch, /name="q" type="search" value="dish"/);
    assert.match(noticedShoppingSearch, /<option value="needed" selected>/);
    const purchasedPage = await getPage(app, '?q=dish&status=purchased&inventory_q=rice');
    assert.match(purchasedPage, /Purchased/);

    const second = await postForm(app, '/inventory-shopping/items', {
      name: 'Trash bags',
      quantity: '1',
      unit: 'boxes',
    });
    assert.equal(second.status, 303);
    const trashPage = await getPage(app, '?q=trash&status=needed&inventory_q=rice');
    const trashId = trashPage.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(trashId, 'test-item-2');
    const removeForm = getActionForm(trashPage, 'remove-shopping-item');
    const removeAction = removeForm.match(/\baction="([^"]+)"/)?.[1];
    assert.ok(removeAction, 'expected manual item remove action');
    const removed = await postForm(app, removeAction.replaceAll('&amp;', '&'), {});
    assert.equal(removed.status, 303);
    const removedUrl = new URL(removed.headers.get('location') ?? '', app.baseUrl);
    assert.equal(removedUrl.searchParams.get('q'), 'trash');
    assert.equal(removedUrl.searchParams.get('status'), 'needed');
    assert.equal(removedUrl.searchParams.get('inventory_q'), 'rice');
    assert.equal(removedUrl.searchParams.get('notice'), 'item-removed');
    const afterRemove = await getPage(app, removedUrl.search);
    assert.match(afterRemove, /Shopping item removed\./);
    assert.match(getSearchForm(afterRemove, 'inventory-search-form'), /name="inventory_q" type="search" value="rice"/);
    const removedShoppingSearch = getSearchForm(afterRemove, 'shopping-list-search-form');
    assert.match(removedShoppingSearch, /name="q" type="search" value="trash"/);
    assert.match(removedShoppingSearch, /<option value="needed" selected>/);
    assert.match(afterRemove, /No shopping items match your search/);
    assert.doesNotMatch(afterRemove, /Trash bags/);
  } finally {
    await app.close();
  }
});

test('inventory and shopping changes persist when the local server restarts', async () => {
  const runtimeDirectory = traceTestDirectory(
    mkdtempSync(join(tmpdir(), 'fp2-inventory-shopping-test-')),
  );
  const databaseFilePath = join(runtimeDirectory, 'inventory.sqlite');
  let firstApp: StartedInventoryShoppingServer | undefined;
  let secondApp: StartedInventoryShoppingServer | undefined;
  try {
    firstApp = (await startTestServer(databaseFilePath)).app;
    const added = await postForm(firstApp, '/inventory-shopping/inventory', {
      name: 'Rice',
      unit: 'kg',
      onHand: '0',
      lowStockAt: '1',
      restockTo: '3',
    });
    assert.equal(added.status, 303);
    const firstItemId = (await getPage(firstApp)).match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(firstItemId, 'test-item-2');
    const purchased = await postForm(firstApp, `/inventory-shopping/items/${firstItemId}/purchase`, {});
    assert.equal(purchased.status, 303);
    await firstApp.close();
    firstApp = undefined;

    secondApp = (await startTestServer(databaseFilePath)).app;
    const restored = await getPage(secondApp, '?q=rice&status=purchased');
    assert.match(restored, /Rice/);
    assert.match(restored, /3 kg/);
    assert.match(restored, /Purchased/);
    assert.match(restored, /In stock/);
  } finally {
    if (firstApp !== undefined) await firstApp.close();
    if (secondApp !== undefined) await secondApp.close();
    rmSync(runtimeDirectory, { recursive: true, force: true });
  }
});

test('schema v1 migrates stored inventory and shopping requests to linked-product uniqueness', async () => {
  const runtimeDirectory = traceTestDirectory(
    mkdtempSync(join(tmpdir(), 'fp2-inventory-shopping-v1-migration-')),
  );
  const databaseFilePath = join(runtimeDirectory, 'inventory.sqlite');
  let app: StartedInventoryShoppingServer | undefined;
  try {
    const legacy = new DatabaseSync(databaseFilePath);
    legacy.exec([
      'CREATE TABLE pantry_inventory_items (',
      '  entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL, payload TEXT NOT NULL',
      ') STRICT;',
      'CREATE UNIQUE INDEX pantry_inventory_items_identity ON pantry_inventory_items (household_id, item_id);',
      'CREATE TABLE shopping_list_items (',
      "  entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('inventory', 'manual')), inventory_item_id TEXT, status TEXT NOT NULL CHECK (status IN ('needed', 'purchased')), payload TEXT NOT NULL",
      ') STRICT;',
      'CREATE UNIQUE INDEX shopping_list_items_identity ON shopping_list_items (household_id, item_id);',
      'CREATE UNIQUE INDEX shopping_list_one_open_inventory_item ON shopping_list_items (household_id, inventory_item_id) WHERE source = \'inventory\' AND status = \'needed\';',
      'CREATE INDEX shopping_list_household_status ON shopping_list_items (household_id, status, entry_order);',
      'PRAGMA user_version = 1;',
    ].join('\n'));
    const inventoryItem = {
      householdId: 'test-household',
      itemId: 'legacy-rice',
      name: 'Rice',
      unit: 'bags',
      onHand: 0,
      lowStockAt: 1,
      restockTo: 4,
      createdAt: 1,
      updatedAt: 1,
    };
    const shoppingItem = {
      householdId: 'test-household',
      itemId: 'legacy-rice-request',
      name: 'Rice',
      unit: 'bags',
      quantity: 4,
      source: 'inventory',
      inventoryItemId: 'legacy-rice',
      status: 'needed',
      createdAt: 2,
      updatedAt: 2,
    };
    legacy.prepare('INSERT INTO pantry_inventory_items (household_id, item_id, payload) VALUES (?, ?, ?)')
      .run(inventoryItem.householdId, inventoryItem.itemId, JSON.stringify(inventoryItem));
    legacy.prepare('INSERT INTO shopping_list_items (household_id, item_id, source, inventory_item_id, status, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run(shoppingItem.householdId, shoppingItem.itemId, shoppingItem.source, shoppingItem.inventoryItemId, shoppingItem.status, JSON.stringify(shoppingItem));
    legacy.close();

    app = (await startTestServer(databaseFilePath)).app;

    const migratedAtStartup = new DatabaseSync(databaseFilePath, { readOnly: true });
    try {
      const version = migratedAtStartup.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.equal(version.user_version, 2);
      const inventoryRows = migratedAtStartup.prepare(
        'SELECT household_id, item_id, payload FROM pantry_inventory_items ORDER BY entry_order',
      ).all() as Array<{ household_id: string; item_id: string; payload: string }>;
      assert.deepEqual(
        inventoryRows.map(row => [row.household_id, row.item_id, row.payload]),
        [['test-household', 'legacy-rice', JSON.stringify(inventoryItem)]],
      );
      const shoppingRows = migratedAtStartup.prepare(
        'SELECT household_id, item_id, source, inventory_item_id, status, payload FROM shopping_list_items ORDER BY entry_order',
      ).all() as Array<{
        household_id: string;
        item_id: string;
        source: string;
        inventory_item_id: string;
        status: string;
        payload: string;
      }>;
      assert.deepEqual(
        shoppingRows.map(row => [
          row.household_id,
          row.item_id,
          row.source,
          row.inventory_item_id,
          row.status,
          row.payload,
        ]),
        [[
          'test-household',
          'legacy-rice-request',
          'inventory',
          'legacy-rice',
          'needed',
          JSON.stringify(shoppingItem),
        ]],
      );
      const indexes = migratedAtStartup.prepare('PRAGMA index_list(shopping_list_items)').all() as Array<{ name: string }>;
      assert.ok(indexes.some(index => index.name === 'shopping_list_one_open_linked_product'));
      assert.ok(!indexes.some(index => index.name === 'shopping_list_one_open_inventory_item'));
    } finally {
      migratedAtStartup.close();
    }

    const page = await getPage(app, '?status=needed');
    assert.match(page, /Rice/);
    assert.match(page, /4 bags/);
    assert.match(page, /From low-stock inventory/);
    assert.match(page, /data-testid="product-selection-empty"/);
    assert.doesNotMatch(page, /value="legacy-rice"/);
    await app.close();
    app = (await startTestServer(databaseFilePath)).app;
    const restoredPage = await getPage(app, '?status=needed');
    assert.match(restoredPage, /Rice/);
    assert.match(restoredPage, /4 bags/);
    assert.match(restoredPage, /From low-stock inventory/);
    await app.close();
    app = undefined;

    const durable = new DatabaseSync(databaseFilePath, { readOnly: true });
    try {
      const version = durable.prepare('PRAGMA user_version').get() as { user_version: number };
      assert.equal(version.user_version, 2);
      const inventoryRows = durable.prepare(
        'SELECT payload FROM pantry_inventory_items WHERE household_id = ? AND item_id = ?',
      ).all('test-household', 'legacy-rice') as Array<{ payload: string }>;
      assert.equal(inventoryRows.length, 1);
      assert.equal(JSON.parse(inventoryRows[0]!.payload).onHand, 0);
      const shoppingRows = durable.prepare(
        'SELECT payload FROM shopping_list_items WHERE household_id = ? AND item_id = ?',
      ).all('test-household', 'legacy-rice-request') as Array<{ payload: string }>;
      assert.equal(shoppingRows.length, 1);
      const durableRequest = JSON.parse(shoppingRows[0]!.payload) as typeof shoppingItem;
      assert.equal(durableRequest.quantity, 4);
      assert.equal(durableRequest.inventoryItemId, 'legacy-rice');
      assert.equal(durableRequest.status, 'needed');
      const indexes = durable.prepare('PRAGMA index_list(shopping_list_items)').all() as Array<{ name: string }>;
      assert.ok(indexes.some(index => index.name === 'shopping_list_one_open_linked_product'));
      assert.ok(!indexes.some(index => index.name === 'shopping_list_one_open_inventory_item'));
    } finally {
      durable.close();
    }
  } finally {
    if (app !== undefined) await app.close();
    rmSync(runtimeDirectory, { recursive: true, force: true });
  }
});

test('invalid inventory thresholds are rejected without adding stock', async () => {
  const { app } = await startTestServer();
  try {
    const invalid = await postForm(app, '/inventory-shopping/inventory', {
      name: 'Coffee',
      unit: 'bags',
      onHand: '1',
      lowStockAt: '3',
      restockTo: '3',
    });
    assert.equal(invalid.status, 400);
    const page = await invalid.text();
    assert.match(page, /restock target must be greater than the low-stock threshold/);
    assert.doesNotMatch(page, /Coffee/);
  } finally {
    await app.close();
  }
});

test('cross-site form writes are rejected', async () => {
  const { app } = await startTestServer();
  try {
    const response = await fetch(`${app.baseUrl}/inventory-shopping/items`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'http://untrusted.example',
      },
      body: new URLSearchParams({ name: 'Unwanted item', quantity: '1', unit: 'units' }),
    });
    assert.equal(response.status, 403);
    assert.match(await response.text(), /form origin is not allowed/);
    assert.doesNotMatch(await getPage(app), /Unwanted item/);
  } finally {
    await app.close();
  }
});
