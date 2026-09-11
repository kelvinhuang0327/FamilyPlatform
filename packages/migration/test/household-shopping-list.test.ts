import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, describe, test } from 'node:test';
import type {
  AccountingActorContext,
  AccountingRequestContext,
  Clock,
  HouseholdInventoryItemInput,
} from '@family-platform/domain';
import {
  createHouseholdInventoryService,
  createHouseholdShoppingListService,
  createOutcomeLabServer,
  HOUSEHOLD_INVENTORY_TABLE_NAME,
  HOUSEHOLD_SHOPPING_LIST_TABLE_NAME,
  SqliteHouseholdInventoryRepository,
  SqliteHouseholdShoppingListRepository,
  type HouseholdInventoryIdGenerator,
  type HouseholdShoppingListIdGenerator,
  type HouseholdShoppingListRepository,
} from '../src/index.js';
import type { AccountingTrustedContextResolver } from '../src/accounting/node-http-server.js';

const TEST_ROOT = '/private/tmp/fp2-b097-household-shopping-list-tests';
const temporaryDirectories: string[] = [];

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const createDirectory = (): string => {
  fs.mkdirSync(TEST_ROOT, { recursive: true });
  const directory = fs.mkdtempSync(path.join(TEST_ROOT, 'case-'));
  temporaryDirectories.push(directory);
  return directory;
};

const actor = (householdId: string): AccountingActorContext => ({
  subjectId: `subject-${householdId}`,
  householdId,
});

const resolverFor = (contextActor: AccountingActorContext): AccountingTrustedContextResolver =>
  (): AccountingRequestContext => ({
    actor: contextActor,
    authorizationEpoch: `epoch-${contextActor.householdId}`,
  });

const deterministicInventoryIds = (prefix: string): HouseholdInventoryIdGenerator => {
  let next = 1;
  return { generate: () => `${prefix}-${next++}` };
};

const deterministicShoppingIds = (prefix: string): HouseholdShoppingListIdGenerator => {
  let next = 1;
  return { generate: () => `${prefix}-${next++}` };
};

const inventoryInput = (
  overrides: Partial<HouseholdInventoryItemInput> = {},
): HouseholdInventoryItemInput => ({
  name: 'Rice',
  location: 'Pantry',
  quantity: 1,
  minimumQuantity: 4,
  ...overrides,
});

const dataVersion = (database: DatabaseSync): number => {
  const row = database.prepare('PRAGMA data_version').get();
  assert.ok(row && typeof row.data_version === 'number');
  return row.data_version;
};

const tableSnapshot = (database: DatabaseSync, tableName: string): string =>
  JSON.stringify(database.prepare(`SELECT * FROM ${tableName} ORDER BY 1, 2`).all());

const jsonResponse = async (response: Response): Promise<Record<string, any>> =>
  await response.json() as Record<string, any>;

describe('Household Shopping List missing quantity and deduplicated persistence', () => {
  test('creates missing quantities and performs zero writes at equal/above-minimum boundaries', () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    const inventoryService = createHouseholdInventoryService({
      repository: inventoryRepository,
      clock: { now: () => 100 },
      idGenerator: deterministicInventoryIds('inventory'),
    });
    const shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath);
    const shoppingService = createHouseholdShoppingListService({
      repository: shoppingRepository,
      inventoryService,
      clock: { now: () => 200 },
      idGenerator: deterministicShoppingIds('shopping'),
    });
    const household = actor('household-a');

    const below = inventoryService.createItem(household, inventoryInput({ quantity: 1, minimumQuantity: 4 }));
    const justBelow = inventoryService.createItem(household, inventoryInput({
      name: 'Soap',
      quantity: 3,
      minimumQuantity: 4,
    }));
    const equal = inventoryService.createItem(household, inventoryInput({
      name: 'Tea',
      quantity: 4,
      minimumQuantity: 4,
    }));
    const above = inventoryService.createItem(household, inventoryInput({
      name: 'Coffee',
      quantity: 5,
      minimumQuantity: 4,
    }));
    assert.equal(below.status, 'success');
    assert.equal(justBelow.status, 'success');
    assert.equal(equal.status, 'success');
    assert.equal(above.status, 'success');
    if (below.status !== 'success'
      || justBelow.status !== 'success'
      || equal.status !== 'success'
      || above.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);
    try {
      assert.deepEqual(
        shoppingObserver.prepare(`PRAGMA table_info(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`)
          .all()
          .map(column => column.name),
        [
          'id',
          'household_id',
          'source_inventory_item_id',
          'item_name',
          'requested_quantity',
          'created_at',
          'updated_at',
        ],
      );
      assert.deepEqual(
        shoppingObserver.prepare(`PRAGMA foreign_key_list(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`).all(),
        [],
      );
      assert.ok(
        shoppingObserver.prepare(`PRAGMA index_list(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`)
          .all()
          .some(index => index.name === 'household_shopping_list_household_source'
            && index.unique === 1),
      );
      const inventoryVersionBeforeInvalid = dataVersion(inventoryObserver);
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);

      const first = shoppingService.addInventoryItem(household, below.value.id);
      assert.equal(first.status, 'success');
      if (first.status !== 'success') return;
      assert.equal(first.value.requestedQuantity, 3);
      assert.equal(first.value.itemName, 'Rice');
      const afterFirst = shoppingService.listItems(household);
      assert.equal(afterFirst.status, 'success');
      if (afterFirst.status !== 'success') return;
      assert.equal(afterFirst.value.length, 1);

      const boundary = shoppingService.addInventoryItem(household, justBelow.value.id);
      assert.equal(boundary.status, 'success');
      if (boundary.status === 'success') assert.equal(boundary.value.requestedQuantity, 1);

      const shoppingVersionBeforeDenied = dataVersion(shoppingObserver);
      assert.deepEqual(shoppingService.addInventoryItem(household, equal.value.id), {
        status: 'error',
        error: {
          code: 'inventory_item_not_low_stock',
          message: 'Only a low-stock inventory item can be added to the Shopping List.',
        },
      });
      assert.deepEqual(shoppingService.addInventoryItem(household, above.value.id), {
        status: 'error',
        error: {
          code: 'inventory_item_not_low_stock',
          message: 'Only a low-stock inventory item can be added to the Shopping List.',
        },
      });
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeDenied);

      const listed = shoppingService.listItems(household);
      assert.equal(listed.status, 'success');
      if (listed.status === 'success') assert.deepEqual(listed.value.map(item => item.requestedQuantity), [3, 1]);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeInvalid);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      shoppingRepository.close();
      inventoryRepository.close();
    }
  });

  test('repeated add refreshes quantity/name in one row, survives restart, and never couples deletion', () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    let now = 1_000;
    const clock: Clock = { now: () => now };
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    const inventoryService = createHouseholdInventoryService({
      repository: inventoryRepository,
      clock,
      idGenerator: deterministicInventoryIds('inventory'),
    });
    let shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath);
    let shoppingService = createHouseholdShoppingListService({
      repository: shoppingRepository,
      inventoryService,
      clock,
      idGenerator: deterministicShoppingIds('shopping'),
    });
    const household = actor('household-refresh');
    const created = inventoryService.createItem(household, inventoryInput());
    assert.equal(created.status, 'success');
    if (created.status !== 'success') return;

    const first = shoppingService.addInventoryItem(household, created.value.id);
    assert.equal(first.status, 'success');
    if (first.status !== 'success') return;
    assert.equal(first.value.requestedQuantity, 3);

    now = 2_000;
    const inventoryUpdated = inventoryService.updateItem(household, created.value.id, {
      name: 'Brown rice',
      quantity: 2,
    });
    assert.equal(inventoryUpdated.status, 'success');
    if (inventoryUpdated.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);
    try {
      const inventoryVersionBeforeShopping = dataVersion(inventoryObserver);
      const inventoryBeforeShopping = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      now = 3_000;
      const refreshed = shoppingService.addInventoryItem(household, created.value.id);
      assert.equal(refreshed.status, 'success');
      if (refreshed.status !== 'success') return;
      assert.equal(refreshed.value.id, first.value.id);
      assert.equal(refreshed.value.createdAt, first.value.createdAt);
      assert.equal(refreshed.value.updatedAt, 3_000);
      assert.equal(refreshed.value.itemName, 'Brown rice');
      assert.equal(refreshed.value.requestedQuantity, 2);

      const listed = shoppingService.listItems(household);
      assert.equal(listed.status, 'success');
      if (listed.status !== 'success') return;
      assert.equal(listed.value.length, 1);
      assert.equal(listed.value[0]?.requestedQuantity, 2);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeShopping);
      assert.equal(
        tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME),
        inventoryBeforeShopping,
      );

      shoppingRepository.close();
      shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath);
      shoppingService = createHouseholdShoppingListService({
        repository: shoppingRepository,
        inventoryService,
        clock,
      });
      const afterRestart = shoppingService.listItems(household);
      assert.equal(afterRestart.status, 'success');
      if (afterRestart.status !== 'success') return;
      assert.equal(afterRestart.value.length, 1);
      assert.equal(afterRestart.value[0]?.itemName, 'Brown rice');

      const shoppingVersionBeforeInventoryDelete = dataVersion(shoppingObserver);
      const inventoryDeleted = inventoryService.deleteItem(household, created.value.id);
      assert.equal(inventoryDeleted.status, 'success');
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeInventoryDelete);
      const retainedRequest = shoppingService.listItems(household);
      assert.equal(retainedRequest.status, 'success');
      if (retainedRequest.status === 'success') assert.equal(retainedRequest.value.length, 1);

      const inventoryVersionBeforeShoppingDelete = dataVersion(inventoryObserver);
      const deleted = shoppingService.deleteItem(household, first.value.id);
      assert.deepEqual(deleted, {
        status: 'success',
        value: { id: first.value.id, deleted: true },
      });
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeShoppingDelete);
      assert.deepEqual(shoppingService.listItems(household), { status: 'success', value: [] });
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      shoppingRepository.close();
      inventoryRepository.close();
    }
  });
});

describe('Household Shopping List authorization and zero-write denial', () => {
  test('scopes add/list/delete by household and never invokes a denied shopping mutation', () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    const inventoryService = createHouseholdInventoryService({
      repository: inventoryRepository,
      clock: { now: () => 100 },
      idGenerator: deterministicInventoryIds('private-inventory'),
    });
    const actualShoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath);
    let upsertCalls = 0;
    let deleteCalls = 0;
    const trackedShoppingRepository: HouseholdShoppingListRepository = {
      findItem: (householdId, itemId) => actualShoppingRepository.findItem(householdId, itemId),
      listItems: householdId => actualShoppingRepository.listItems(householdId),
      upsertItem: item => {
        upsertCalls += 1;
        return actualShoppingRepository.upsertItem(item);
      },
      deleteItem: (householdId, itemId) => {
        deleteCalls += 1;
        return actualShoppingRepository.deleteItem(householdId, itemId);
      },
      close: () => actualShoppingRepository.close(),
    };
    const shoppingService = createHouseholdShoppingListService({
      repository: trackedShoppingRepository,
      inventoryService,
      clock: { now: () => 200 },
      idGenerator: deterministicShoppingIds('private-shopping'),
    });
    const householdA = actor('household-a');
    const householdB = actor('household-b');
    const privateInventory = inventoryService.createItem(householdB, inventoryInput({ name: 'Private rice' }));
    assert.equal(privateInventory.status, 'success');
    if (privateInventory.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);
    try {
      const inventoryVersionBeforeShopping = dataVersion(inventoryObserver);
      const shoppingVersionBeforeDeniedAdd = dataVersion(shoppingObserver);
      assert.deepEqual(shoppingService.addInventoryItem(householdA, privateInventory.value.id), {
        status: 'error',
        error: { code: 'inventory_item_not_found', message: 'Household inventory item not found.' },
      });
      assert.equal(upsertCalls, 0);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeDeniedAdd);
      assert.deepEqual(shoppingService.listItems(householdA), { status: 'success', value: [] });

      const addedForOwner = shoppingService.addInventoryItem(householdB, privateInventory.value.id);
      assert.equal(addedForOwner.status, 'success');
      if (addedForOwner.status !== 'success') return;
      assert.equal(upsertCalls, 1);
      assert.deepEqual(shoppingService.listItems(householdA), { status: 'success', value: [] });
      const listedForOwner = shoppingService.listItems(householdB);
      assert.equal(listedForOwner.status, 'success');
      if (listedForOwner.status === 'success') assert.equal(listedForOwner.value.length, 1);

      const shoppingVersionBeforeDeniedDelete = dataVersion(shoppingObserver);
      const deniedDelete = shoppingService.deleteItem(householdA, addedForOwner.value.id);
      const nonexistentDelete = shoppingService.deleteItem(householdA, 'not-present');
      assert.deepEqual(deniedDelete, nonexistentDelete);
      assert.deepEqual(deniedDelete, {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(deleteCalls, 0);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeDeniedDelete);
      assert.equal(actualShoppingRepository.listItems(householdB.householdId).length, 1);

      const ownerDelete = shoppingService.deleteItem(householdB, addedForOwner.value.id);
      assert.equal(ownerDelete.status, 'success');
      assert.equal(deleteCalls, 1);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeShopping);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      trackedShoppingRepository.close();
      inventoryRepository.close();
    }
  });
});

describe('Household Shopping List user surface and launcher route', () => {
  test('exposes only low-stock replenishment actions and a persisted deduplicated route workflow', async () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const contextActor = actor('household-surface');
    const server = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: inventoryPath,
      householdShoppingListDatabaseFilePath: shoppingPath,
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
      resolveHouseholdInventoryTrustedContext: resolverFor(contextActor),
      householdInventoryClock: { now: () => Date.UTC(2026, 7, 27, 12) },
    });
    await server.start();

    try {
      const home = await (await fetch(`${server.baseUrl}/`)).text();
      assert.match(home, /href="\/shopping-list" data-testid="household-shopping-list-entry"/);

      const lowStockResponse = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Rice', quantity: 1, minimumQuantity: 4 }),
      });
      assert.equal(lowStockResponse.status, 201);
      const lowStock = (await jsonResponse(lowStockResponse)).item as Record<string, any>;

      const stockOkResponse = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Tea', quantity: 4, minimumQuantity: 4 }),
      });
      assert.equal(stockOkResponse.status, 201);
      const stockOk = (await jsonResponse(stockOkResponse)).item as Record<string, any>;

      const inventoryPageResponse = await fetch(`${server.baseUrl}/inventory`);
      const inventoryPage = await inventoryPageResponse.text();
      assert.equal(inventoryPageResponse.status, 200);
      assert.match(inventoryPage, /data-testid="household-inventory-page"/);
      const replenishmentForms = [...inventoryPage.matchAll(
        /data-testid="household-inventory-add-to-shopping-list-form">([\s\S]*?)<\/form>/g,
      )];
      assert.equal(replenishmentForms.length, 1);
      assert.match(replenishmentForms[0]?.[1] ?? '', new RegExp(String(lowStock.id)));
      assert.doesNotMatch(replenishmentForms[0]?.[1] ?? '', new RegExp(String(stockOk.id)));

      const forgedAdd = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sourceInventoryItemId: lowStock.id,
          householdId: 'attacker-household',
        }),
      });
      assert.equal(forgedAdd.status, 400);
      assert.equal((await jsonResponse(forgedAdd)).error.code, 'invalid_request');

      const add = await fetch(`${server.baseUrl}/shopping-list/items`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ sourceInventoryItemId: String(lowStock.id) }),
      });
      assert.equal(add.status, 303);
      assert.equal(add.headers.get('location'), '/shopping-list?added=1');

      const shoppingPageResponse = await fetch(`${server.baseUrl}/shopping-list`);
      const shoppingPage = await shoppingPageResponse.text();
      assert.equal(shoppingPageResponse.status, 200);
      assert.match(shoppingPage, /data-testid="household-shopping-list-page"/);
      assert.match(shoppingPage, /data-testid="household-shopping-list-item-name">Rice</);
      assert.match(shoppingPage, /data-testid="household-shopping-list-requested-quantity">3</);

      const repeated = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: lowStock.id }),
      });
      assert.equal(repeated.status, 200);
      let listed = await jsonResponse(await fetch(`${server.baseUrl}/shopping-list/api/items`));
      assert.equal(listed.items.length, 1);

      const inventoryUpdate = await fetch(`${server.baseUrl}/inventory/api/items/${lowStock.id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Brown rice', quantity: 2 }),
      });
      assert.equal(inventoryUpdate.status, 200);
      const refreshed = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: lowStock.id }),
      });
      assert.equal(refreshed.status, 200);
      listed = await jsonResponse(await fetch(`${server.baseUrl}/shopping-list/api/items`));
      assert.equal(listed.items.length, 1);
      assert.equal(listed.items[0].itemName, 'Brown rice');
      assert.equal(listed.items[0].requestedQuantity, 2);

      const notLowStock = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: stockOk.id }),
      });
      assert.equal(notLowStock.status, 409);
      assert.equal((await jsonResponse(notLowStock)).error.code, 'inventory_item_not_low_stock');
      listed = await jsonResponse(await fetch(`${server.baseUrl}/shopping-list/api/items`));
      assert.equal(listed.items.length, 1);

      const inventoryAfterShopping = await jsonResponse(
        await fetch(`${server.baseUrl}/inventory/api/items/${lowStock.id}`),
      );
      assert.equal(inventoryAfterShopping.item.quantity, 2);
      assert.equal(inventoryAfterShopping.item.minimumQuantity, 4);

      const shoppingItemId = String(listed.items[0].id);
      const deleted = await fetch(`${server.baseUrl}/shopping-list/items/${shoppingItemId}/delete`, {
        method: 'POST',
        redirect: 'manual',
      });
      assert.equal(deleted.status, 303);
      assert.equal(deleted.headers.get('location'), '/shopping-list?deleted=1');
      const emptyReload = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(emptyReload, /data-testid="household-shopping-list-empty"/);
      assert.doesNotMatch(emptyReload, /data-testid="household-shopping-list-item"/);

      const inventoryAfterDelete = await jsonResponse(
        await fetch(`${server.baseUrl}/inventory/api/items/${lowStock.id}`),
      );
      assert.equal(inventoryAfterDelete.item.quantity, 2);
      assert.equal(inventoryAfterDelete.item.minimumQuantity, 4);
    } finally {
      await server.stop();
    }
  });
});

describe('FP2-B102 Manual Household Shopping List items', () => {
  test('validates manual inputs, keeps same-name rows distinct, and survives restart', () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const household = actor('household-manual');
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    const inventoryService = createHouseholdInventoryService({
      repository: inventoryRepository,
      clock: { now: () => 100 },
      idGenerator: deterministicInventoryIds('manual-inventory'),
    });
    let shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
    let shoppingService = createHouseholdShoppingListService({
      repository: shoppingRepository,
      inventoryService,
      clock: { now: () => 200 },
      idGenerator: deterministicShoppingIds('manual-shopping'),
    });
    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);

    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBeforeInvalid = dataVersion(shoppingObserver);
      for (const [itemName, requestedQuantity] of [
        ['', 1],
        ['   ', 1],
        ['Garbage bags', 0],
        ['Garbage bags', -1],
        ['Garbage bags', Number.NaN],
        ['Garbage bags', Number.POSITIVE_INFINITY],
      ] as const) {
        assert.deepEqual(shoppingService.addManualItem(household, itemName, requestedQuantity), {
          status: 'error',
          error: {
            code: 'invalid_shopping_list_item',
            message: 'A non-empty item name and a positive quantity are required.',
          },
        });
      }
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeInvalid);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      const first = shoppingService.addManualItem(household, '  Garbage bags  ', 2);
      const second = shoppingService.addManualItem(household, 'Garbage bags', 3);
      assert.equal(first.status, 'success');
      assert.equal(second.status, 'success');
      if (first.status !== 'success' || second.status !== 'success') return;
      assert.equal(first.value.itemName, 'Garbage bags');
      assert.equal(first.value.requestedQuantity, 2);
      assert.equal(first.value.sourceInventoryItemId, null);
      assert.equal(second.value.sourceInventoryItemId, null);
      assert.notEqual(first.value.id, second.value.id);

      const inventory = inventoryService.createItem(household, inventoryInput({
        name: 'Garbage bags',
        quantity: 1,
        minimumQuantity: 4,
      }));
      assert.equal(inventory.status, 'success');
      if (inventory.status !== 'success') return;
      const inventoryVersionBeforeShopping = dataVersion(inventoryObserver);
      const replenishment = shoppingService.addInventoryItem(household, inventory.value.id);
      assert.equal(replenishment.status, 'success');
      if (replenishment.status !== 'success') return;

      const listed = shoppingService.listItems(household);
      assert.equal(listed.status, 'success');
      if (listed.status !== 'success') return;
      assert.equal(listed.value.length, 3);
      assert.deepEqual(listed.value.slice(0, 2).map(item => ({
        id: item.id,
        itemName: item.itemName,
        requestedQuantity: item.requestedQuantity,
        sourceInventoryItemId: item.sourceInventoryItemId,
      })), [
        { id: first.value.id, itemName: 'Garbage bags', requestedQuantity: 2, sourceInventoryItemId: null },
        { id: second.value.id, itemName: 'Garbage bags', requestedQuantity: 3, sourceInventoryItemId: null },
      ]);
      assert.equal(listed.value[2]?.sourceInventoryItemId, inventory.value.id);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeShopping);

      shoppingRepository.close();
      shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
      shoppingService = createHouseholdShoppingListService({
        repository: shoppingRepository,
        inventoryService,
        clock: { now: () => 300 },
      });
      const afterRestart = shoppingService.listItems(household);
      assert.equal(afterRestart.status, 'success');
      if (afterRestart.status !== 'success') return;
      assert.deepEqual(afterRestart.value.map(item => item.sourceInventoryItemId), [null, null, inventory.value.id]);

      const inventoryVersionBeforeDelete = dataVersion(inventoryObserver);
      assert.deepEqual(shoppingService.deleteItem(household, first.value.id), {
        status: 'success',
        value: { id: first.value.id, deleted: true },
      });
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeDelete);
      assert.equal(shoppingService.listItems(household).status, 'success');
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      shoppingRepository.close();
      inventoryRepository.close();
    }
  });

  test('upgrades a version 1 Shopping List without losing Inventory-derived rows', () => {
    const directory = createDirectory();
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const legacy = new DatabaseSync(shoppingPath);
    let legacyRootPage: number | undefined;
    try {
      legacy.exec(`
        CREATE TABLE ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (
          id TEXT NOT NULL,
          household_id TEXT NOT NULL,
          source_inventory_item_id TEXT NOT NULL,
          item_name TEXT NOT NULL,
          requested_quantity REAL NOT NULL CHECK (requested_quantity > 0),
          created_at INTEGER NOT NULL,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (household_id, id)
        ) STRICT;
        CREATE UNIQUE INDEX household_shopping_list_household_source
          ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, source_inventory_item_id);
        CREATE INDEX household_shopping_list_household
          ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, created_at, id);
        PRAGMA user_version = 1;
      `);
      legacyRootPage = legacy.prepare(
        `SELECT rootpage FROM sqlite_schema WHERE type = 'table' AND name = ?`,
      ).get(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME)?.rootpage as number | undefined;
      legacy.prepare(`
        INSERT INTO ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
          (id, household_id, source_inventory_item_id, item_name,
           requested_quantity, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run('legacy-row', 'household-legacy', 'inventory-legacy', 'Rice', 3, 100, 100);
    } finally {
      legacy.close();
    }

    const repository = new SqliteHouseholdShoppingListRepository(shoppingPath);
    try {
      const observer = new DatabaseSync(shoppingPath);
      try {
        assert.equal(observer.prepare('PRAGMA user_version').get()?.user_version, 2);
        assert.equal(
          observer.prepare(`
            SELECT rootpage FROM sqlite_schema WHERE type = 'table' AND name = ?
          `).get(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME)?.rootpage,
          legacyRootPage,
        );
        assert.deepEqual(observer.prepare(`
          SELECT name FROM sqlite_schema
          WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
          ORDER BY name
        `).all().map(row => row.name), [HOUSEHOLD_SHOPPING_LIST_TABLE_NAME]);
        const sourceColumn = observer.prepare(
          `PRAGMA table_info(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`,
        ).all()[2];
        assert.equal(sourceColumn?.name, 'source_inventory_item_id');
        assert.equal(sourceColumn?.notnull, 0);
      } finally {
        observer.close();
      }

      assert.deepEqual(repository.listItems('household-legacy'), [{
        id: 'legacy-row',
        householdId: 'household-legacy',
        sourceInventoryItemId: 'inventory-legacy',
        itemName: 'Rice',
        requestedQuantity: 3,
        createdAt: 100,
        updatedAt: 100,
      }]);
      const manual = repository.upsertItem({
        id: 'manual-row',
        householdId: 'household-legacy',
        sourceInventoryItemId: null,
        itemName: 'Garbage bags',
        requestedQuantity: 2,
        createdAt: 200,
        updatedAt: 200,
      });
      assert.equal(manual.sourceInventoryItemId, null);
    } finally {
      repository.close();
    }

    const reopened = new SqliteHouseholdShoppingListRepository(shoppingPath);
    try {
      assert.deepEqual(reopened.listItems('household-legacy').map(item => item.sourceInventoryItemId), [
        'inventory-legacy',
        null,
      ]);
    } finally {
      reopened.close();
    }
  });
});

describe('FP2-B102 Manual Shopping List HTTP surface', () => {
  test('adds manual items through API and form while keeping source labels visible', async () => {
    const directory = createDirectory();
    const contextActor = actor('household-manual-surface');
    const server = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: path.join(directory, 'inventory.sqlite'),
      householdShoppingListDatabaseFilePath: path.join(directory, 'shopping.sqlite'),
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
      resolveHouseholdInventoryTrustedContext: resolverFor(contextActor),
      householdInventoryClock: { now: () => 1_000 },
    });
    await server.start();

    try {
      const initialPage = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(initialPage, /data-testid="household-shopping-list-manual-create-form"/);
      assert.match(initialPage, /name="itemName"/);
      assert.match(initialPage, /name="requestedQuantity"/);

      const invalid = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemName: '  ', requestedQuantity: 0 }),
      });
      assert.equal(invalid.status, 400);
      assert.equal((await jsonResponse(invalid)).error.code, 'invalid_shopping_list_item');

      const created = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemName: '  Garbage bags  ', requestedQuantity: 2 }),
      });
      assert.equal(created.status, 200);
      const createdBody = await jsonResponse(created);
      assert.equal(createdBody.item.itemName, 'Garbage bags');
      assert.equal(createdBody.item.requestedQuantity, 2);
      assert.equal(createdBody.item.sourceInventoryItemId, null);

      const formCreated = await fetch(`${server.baseUrl}/shopping-list/items`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ itemName: 'Dish soap', requestedQuantity: '1' }),
      });
      assert.equal(formCreated.status, 303);
      assert.equal(formCreated.headers.get('location'), '/shopping-list?added=1');

      const listed = await jsonResponse(await fetch(`${server.baseUrl}/shopping-list/api/items`));
      assert.equal(listed.items.length, 2);
      assert.deepEqual(listed.items.map((item: Record<string, any>) => item.sourceInventoryItemId), [null, null]);

      const page = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(page, /data-source-type="manual"/);
      assert.match(page, /Manual shopping item/);
      assert.match(page, /data-testid="household-shopping-list-item-name">Garbage bags</);
      assert.match(page, /data-testid="household-shopping-list-requested-quantity">2</);
    } finally {
      await server.stop();
    }
  });
});
