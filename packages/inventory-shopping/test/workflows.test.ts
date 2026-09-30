import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  startInventoryShoppingServer,
  type StartedInventoryShoppingServer,
} from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';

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

const getClearUrl = (form: string): URL => {
  const href = form.match(/<a\b[^>]*href="([^"]+)"[^>]*>Clear<\/a>/)?.[1];
  assert.ok(href, 'expected Clear link');
  return new URL(href.replaceAll('&amp;', '&'), 'http://family-platform.test');
};

const postForm = async (
  app: StartedInventoryShoppingServer,
  route: string,
  values: Record<string, string>,
): Promise<Response> => fetch(`${app.baseUrl}${route}`, {
  method: 'POST',
  headers: { 'content-type': 'application/x-www-form-urlencoded' },
  body: new URLSearchParams(values),
  redirect: 'manual',
});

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

    const page = await getPage(app, '?q=oat&status=needed');
    assert.match(page, /Oat milk/);
    assert.match(page, /From low-stock inventory/);
    assert.match(page, /4 cartons/);
    assert.match(page, /Purchase &amp; restock/);

    const itemId = page.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(itemId, 'test-item-2');
    const purchased = await postForm(app, `/inventory-shopping/items/${itemId}/purchase`, {});
    assert.equal(purchased.status, 303);
    assert.equal(purchased.headers.get('location'), '/inventory-shopping?notice=item-restocked');

    const afterPurchase = await getPage(app, '?q=oat&status=all');
    assert.match(afterPurchase, /Purchased/);
    assert.match(afterPurchase, /5 cartons/);
    assert.match(afterPurchase, /In stock/);
  } finally {
    await app.close();
  }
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

    const found = await getPage(app, '?q=dish&status=needed');
    assert.match(found, /Dish soap/);
    assert.match(found, /Manual item/);
    assert.match(found, /Edit/);
    const itemId = found.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(itemId, 'test-item-1');

    const editPage = await getPage(app, `?q=dish&status=needed&edit=${itemId}`);
    assert.match(editPage, /shopping-item-edit-form/);
    const updated = await postForm(app, `/inventory-shopping/items/${itemId}`, {
      name: 'Unscented dish soap',
      quantity: '2',
      unit: 'bottles',
    });
    assert.equal(updated.status, 303);

    const searchedAfterEdit = await getPage(app, '?q=unscented&status=needed');
    assert.match(searchedAfterEdit, /Unscented dish soap/);
    assert.match(searchedAfterEdit, /2 bottles/);
    const purchased = await postForm(app, `/inventory-shopping/items/${itemId}/purchase`, {});
    assert.equal(purchased.status, 303);
    const purchasedPage = await getPage(app, '?q=unscented&status=purchased');
    assert.match(purchasedPage, /Purchased/);

    const second = await postForm(app, '/inventory-shopping/items', {
      name: 'Trash bags',
      quantity: '1',
      unit: 'boxes',
    });
    assert.equal(second.status, 303);
    const trashPage = await getPage(app, '?q=trash&status=needed');
    const trashId = trashPage.match(/data-shopping-id="([^"]+)"/)?.[1];
    assert.equal(trashId, 'test-item-2');
    const removed = await postForm(app, `/inventory-shopping/items/${trashId}/remove`, {});
    assert.equal(removed.status, 303);
    const afterRemove = await getPage(app, '?q=trash');
    assert.match(afterRemove, /No shopping items match your search/);
    assert.doesNotMatch(afterRemove, /Trash bags/);
  } finally {
    await app.close();
  }
});

test('inventory and shopping changes persist when the local server restarts', async () => {
  const runtimeRoot = join(process.cwd(), '..', '..', '.runtime');
  mkdirSync(runtimeRoot, { recursive: true });
  const runtimeDirectory = mkdtempSync(join(runtimeRoot, 'inventory-shopping-test-'));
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
