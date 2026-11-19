import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, afterEach, describe, test } from 'node:test';
import { tmpdir } from 'node:os';
import type {
  AccountingActorContext,
  AccountingRequestContext,
  Clock,
  HouseholdInventoryItemInput,
  HouseholdInventoryItemRecord,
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

const TEST_ROOT = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b097-household-shopping-list-tests-'));
const temporaryDirectories: string[] = [];

after(() => {
  fs.rmSync(TEST_ROOT, { recursive: true, force: true });
});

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

const shoppingListItemNames = (page: string): string[] => [...page.matchAll(
  /data-testid="household-shopping-list-item-name">([^<]*)<\/h2>/g,
)].map(match => match[1] ?? '');

type LegacyShoppingListRow = {
  readonly id: string;
  readonly householdId: string;
  readonly sourceInventoryItemId: string;
  readonly itemName: string;
  readonly requestedQuantity: number;
  readonly createdAt: number;
  readonly updatedAt: number;
};

const testRecord = (value: unknown): Record<string, unknown> => {
  assert.ok(value !== null && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
};

const openDefensiveDatabase = (databasePath: string): DatabaseSync => new DatabaseSync(databasePath, {
  allowExtension: false,
  defensive: true,
  enableForeignKeyConstraints: true,
});

const persistedShoppingRows = (database: DatabaseSync): Record<string, unknown>[] =>
  database.prepare(`
    SELECT id, household_id, source_inventory_item_id, item_name,
           requested_quantity, created_at, updated_at
    FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
    ORDER BY household_id, id
  `).all().map(testRecord);

const shoppingSchemaSnapshot = (database: DatabaseSync): {
  readonly table: Record<string, unknown>;
  readonly tableInfo: Record<string, unknown>[];
  readonly tableList: Record<string, unknown>[];
  readonly indexObjects: Record<string, unknown>[];
  readonly indexList: Record<string, unknown>[];
  readonly indexInfo: Record<string, Record<string, unknown>[]>;
  readonly triggers: Record<string, unknown>[];
} => {
  const table = testRecord(database.prepare(
    "SELECT type, name, tbl_name, rootpage, sql FROM sqlite_schema WHERE type = 'table' AND name = ?",
  ).get(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME));
  const tableInfo = database.prepare(`PRAGMA table_info(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`)
    .all().map(testRecord);
  const tableList = database.prepare('PRAGMA table_list').all().map(testRecord)
    .filter(row => row.schema === 'main' && row.name === HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
  const indexObjects = database.prepare(
    "SELECT type, name, tbl_name, rootpage, sql FROM sqlite_schema WHERE type = 'index' AND tbl_name = ? ORDER BY name",
  ).all(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME).map(testRecord);
  const indexList = database.prepare(`PRAGMA index_list(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`)
    .all().map(testRecord);
  const primaryKeyIndex = indexList.find(index => index.origin === 'pk');
  assert.ok(primaryKeyIndex && typeof primaryKeyIndex.name === 'string');
  const indexInfo = {
    source: database.prepare('PRAGMA index_info(household_shopping_list_household_source)').all()
      .map(testRecord),
    household: database.prepare('PRAGMA index_info(household_shopping_list_household)').all()
      .map(testRecord),
    primary: database.prepare(`PRAGMA index_info(${primaryKeyIndex.name})`).all().map(testRecord),
  };
  const triggers = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ? ORDER BY name",
  ).all(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME).map(testRecord);
  return { table, tableInfo, tableList, indexObjects, indexList, indexInfo, triggers };
};

const comparableShoppingColumns = (columns: readonly Record<string, unknown>[]) =>
  columns.map(column => ({
    cid: column.cid,
    name: column.name,
    type: column.type,
    notnull: column.name === 'source_inventory_item_id' ? 0 : column.notnull,
    dflt_value: column.dflt_value,
    pk: column.pk,
  }));

const createLegacyShoppingListDatabase = (
  shoppingPath: string,
  rows: readonly LegacyShoppingListRow[],
): {
  readonly rows: Record<string, unknown>[];
  readonly schema: ReturnType<typeof shoppingSchemaSnapshot>;
} => {
  const legacy = openDefensiveDatabase(shoppingPath);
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
    `);
    const insert = legacy.prepare(`
      INSERT INTO ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
        (id, household_id, source_inventory_item_id, item_name,
         requested_quantity, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of rows) {
      insert.run(
        row.id,
        row.householdId,
        row.sourceInventoryItemId,
        row.itemName,
        row.requestedQuantity,
        row.createdAt,
        row.updatedAt,
      );
    }
    legacy.exec('PRAGMA user_version = 1');
    return {
      rows: persistedShoppingRows(legacy),
      schema: shoppingSchemaSnapshot(legacy),
    };
  } finally {
    legacy.close();
  }
};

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
      updateManualItem: (householdId, itemId, itemName, requestedQuantity, updatedAt) =>
        actualShoppingRepository.updateManualItem(
          householdId,
          itemId,
          itemName,
          requestedQuantity,
          updatedAt,
        ),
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
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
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

  test('migrates a real on-disk v1 database with exact data and schema preservation', () => {
    const directory = createDirectory();
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const legacyRows: LegacyShoppingListRow[] = [
      {
        id: 'legacy-rice',
        householdId: 'household-a',
        sourceInventoryItemId: 'inventory-a-rice',
        itemName: 'Rice',
        requestedQuantity: 3,
        createdAt: 100,
        updatedAt: 101,
      },
      {
        id: 'legacy-soap',
        householdId: 'household-a',
        sourceInventoryItemId: 'inventory-a-soap',
        itemName: 'Dish soap',
        requestedQuantity: 2,
        createdAt: 110,
        updatedAt: 111,
      },
      {
        id: 'legacy-flour',
        householdId: 'household-b',
        sourceInventoryItemId: 'inventory-b-flour',
        itemName: 'Flour',
        requestedQuantity: 1,
        createdAt: 120,
        updatedAt: 121,
      },
    ];
    const legacy = createLegacyShoppingListDatabase(shoppingPath, legacyRows);
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    inventoryRepository.insertItem({
      id: 'inventory-a-rice',
      householdId: 'household-a',
      name: 'Rice',
      location: 'Pantry',
      quantity: 1,
      minimumQuantity: 4,
      createdAt: 50,
      updatedAt: 50,
    } satisfies HouseholdInventoryItemRecord);
    inventoryRepository.insertItem({
      id: 'inventory-b-flour',
      householdId: 'household-b',
      name: 'Flour',
      location: 'Pantry',
      quantity: 1,
      minimumQuantity: 2,
      createdAt: 51,
      updatedAt: 51,
    } satisfies HouseholdInventoryItemRecord);
    inventoryRepository.close();

    const inventoryObserver = openDefensiveDatabase(inventoryPath);
    const inventoryRowsBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
    const inventoryVersionBefore = dataVersion(inventoryObserver);
    let repository: SqliteHouseholdShoppingListRepository | undefined;
    try {
      repository = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
      const observer = openDefensiveDatabase(shoppingPath);
      try {
        const migrated = shoppingSchemaSnapshot(observer);
        assert.equal(observer.prepare('PRAGMA user_version').get()?.user_version, 2);
        assert.equal(migrated.table.rootpage, legacy.schema.table.rootpage);
        assert.deepEqual(migrated.indexObjects, legacy.schema.indexObjects);
        assert.deepEqual(migrated.indexList, legacy.schema.indexList);
        assert.deepEqual(migrated.indexInfo, legacy.schema.indexInfo);
        assert.deepEqual(migrated.tableList, legacy.schema.tableList);
        assert.deepEqual(
          comparableShoppingColumns(migrated.tableInfo),
          comparableShoppingColumns(legacy.schema.tableInfo),
        );
        assert.deepEqual(migrated.triggers, []);
        assert.equal(migrated.table.name, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
        assert.equal(migrated.table.tbl_name, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
        assert.match(String(migrated.table.sql), /source_inventory_item_id TEXT,\n/);
        assert.doesNotMatch(String(migrated.table.sql), /source_inventory_item_id TEXT NOT NULL/);
        assert.match(String(migrated.table.sql), /CHECK \(requested_quantity > 0\)/);
        assert.match(String(migrated.table.sql), /PRIMARY KEY \(household_id, id\)/);
        assert.match(String(migrated.table.sql), /\) STRICT$/);
        assert.equal(migrated.tableInfo[2]?.notnull, 0);
        assert.equal(persistedShoppingRows(observer).length, legacyRows.length);
        assert.deepEqual(persistedShoppingRows(observer), legacy.rows);
      } finally {
        observer.close();
      }

      assert.deepEqual(repository.listItems('household-a'), [
        {
          id: 'legacy-rice',
          householdId: 'household-a',
          sourceInventoryItemId: 'inventory-a-rice',
          itemName: 'Rice',
          requestedQuantity: 3,
          createdAt: 100,
          updatedAt: 101,
        },
        {
          id: 'legacy-soap',
          householdId: 'household-a',
          sourceInventoryItemId: 'inventory-a-soap',
          itemName: 'Dish soap',
          requestedQuantity: 2,
          createdAt: 110,
          updatedAt: 111,
        },
      ]);
      assert.deepEqual(repository.listItems('household-b').map(item => item.sourceInventoryItemId), [
        'inventory-b-flour',
      ]);

      const manual = repository.upsertItem({
        id: 'manual-row',
        householdId: 'household-a',
        sourceInventoryItemId: null,
        itemName: 'Garbage bags',
        requestedQuantity: 2,
        createdAt: 200,
        updatedAt: 201,
      });
      assert.equal(manual.sourceInventoryItemId, null);
      const afterManual = openDefensiveDatabase(shoppingPath);
      try {
        const rowsAfterManual = persistedShoppingRows(afterManual);
        assert.equal(rowsAfterManual.length, legacyRows.length + 1);
        assert.deepEqual(rowsAfterManual.filter(row => row.id !== 'manual-row'), legacy.rows);
        assert.equal(afterManual.prepare('PRAGMA user_version').get()?.user_version, 2);
      } finally {
        afterManual.close();
      }

      repository.close();
      repository = undefined;
      const reopened = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
      try {
        assert.deepEqual(reopened.listItems('household-a').map(item => item.sourceInventoryItemId), [
          'inventory-a-rice',
          'inventory-a-soap',
          null,
        ]);
        assert.deepEqual(reopened.listItems('household-b').map(item => item.sourceInventoryItemId), [
          'inventory-b-flour',
        ]);
      } finally {
        reopened.close();
      }
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryRowsBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
    } finally {
      repository?.close();
      inventoryObserver.close();
    }
  });

  test('rolls back a late migration failure without leaving partial v2 state', () => {
    const directory = createDirectory();
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const legacy = createLegacyShoppingListDatabase(shoppingPath, [{
      id: 'legacy-row',
      householdId: 'household-rollback',
      sourceInventoryItemId: 'inventory-rollback',
      itemName: 'Rice',
      requestedQuantity: 3,
      createdAt: 100,
      updatedAt: 101,
    }]);
    const originalExec = DatabaseSync.prototype.exec;
    let ddlCompleted = false;
    DatabaseSync.prototype.exec = function (this: DatabaseSync, sql: string): void {
      if (sql.includes('ALTER TABLE household_shopping_list_items')
        && sql.includes('ALTER COLUMN source_inventory_item_id DROP NOT NULL')) {
        originalExec.call(this, sql);
        ddlCompleted = true;
        return;
      }
      if (ddlCompleted && sql === 'PRAGMA user_version = 2') {
        throw new Error('forced late migration failure');
      }
      originalExec.call(this, sql);
    };

    try {
      assert.throws(
        () => new SqliteHouseholdShoppingListRepository(shoppingPath),
        /Failed to initialize Household Shopping List SQLite repository/,
      );
    } finally {
      DatabaseSync.prototype.exec = originalExec;
    }
    assert.equal(ddlCompleted, true);

    const reopened = openDefensiveDatabase(shoppingPath);
    try {
      assert.equal(reopened.prepare('PRAGMA user_version').get()?.user_version, 1);
      assert.deepEqual(shoppingSchemaSnapshot(reopened), legacy.schema);
      assert.deepEqual(persistedShoppingRows(reopened), legacy.rows);
      assert.equal(shoppingSchemaSnapshot(reopened).tableInfo[2]?.notnull, 1);
      assert.throws(() => reopened.prepare(`
        INSERT INTO ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
          (id, household_id, source_inventory_item_id, item_name,
           requested_quantity, created_at, updated_at)
        VALUES ('manual-row', 'household-rollback', NULL, 'Garbage bags', 2, 200, 201)
      `).run(), /NOT NULL/);
    } finally {
      reopened.close();
    }
  });
});

describe('FP2-B103 Manual Shopping List edits', () => {
  test('edits manual fields with validation, isolation, and durable metadata', () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    let now = 100;
    const household = actor('household-edit-owner');
    const attacker = actor('household-edit-attacker');
    const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
    const inventoryService = createHouseholdInventoryService({
      repository: inventoryRepository,
      clock: { now: () => now },
      idGenerator: deterministicInventoryIds('edit-inventory'),
    });
    let shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
    let shoppingService = createHouseholdShoppingListService({
      repository: shoppingRepository,
      inventoryService,
      clock: { now: () => now },
      idGenerator: deterministicShoppingIds('edit-shopping'),
    });
    const manual = shoppingService.addManualItem(household, '  Garbage bags  ', 2);
    assert.equal(manual.status, 'success');
    if (manual.status !== 'success') return;
    const inventory = inventoryService.createItem(household, inventoryInput({
      name: 'Rice',
      quantity: 1,
      minimumQuantity: 4,
    }));
    assert.equal(inventory.status, 'success');
    if (inventory.status !== 'success') return;
    const replenishment = shoppingService.addInventoryItem(household, inventory.value.id);
    assert.equal(replenishment.status, 'success');
    if (replenishment.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBeforeEdit = dataVersion(shoppingObserver);
      now = 300;
      const edited = shoppingService.updateManualItem(
        household,
        manual.value.id,
        '  Large garbage bags  ',
        3,
      );
      assert.equal(edited.status, 'success');
      if (edited.status !== 'success') return;
      assert.deepEqual(edited.value, {
        id: manual.value.id,
        householdId: household.householdId,
        sourceInventoryItemId: null,
        itemName: 'Large garbage bags',
        requestedQuantity: 3,
        createdAt: manual.value.createdAt,
        updatedAt: 300,
      });
      assert.notEqual(dataVersion(shoppingObserver), shoppingVersionBeforeEdit);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      const shoppingBeforeInvalid = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const shoppingVersionBeforeInvalid = dataVersion(shoppingObserver);
      for (const [itemName, requestedQuantity] of [
        ['', 3],
        ['   ', 3],
        ['Still valid', 0],
        ['Still valid', -1],
        ['Still valid', Number.NaN],
        ['Still valid', Number.POSITIVE_INFINITY],
      ] as const) {
        assert.deepEqual(shoppingService.updateManualItem(
          household,
          manual.value.id,
          itemName,
          requestedQuantity,
        ), {
          status: 'error',
          error: {
            code: 'invalid_shopping_list_item',
            message: 'A non-empty item name and a positive quantity are required.',
          },
        });
      }
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBeforeInvalid);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeInvalid);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      const shoppingBeforeDenied = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const shoppingVersionBeforeDenied = dataVersion(shoppingObserver);
      assert.deepEqual(shoppingService.updateManualItem(
        attacker,
        manual.value.id,
        'Attacker edit',
        99,
      ), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBeforeDenied);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeDenied);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      const derivedBefore = shoppingService.listItems(household);
      assert.equal(derivedBefore.status, 'success');
      if (derivedBefore.status !== 'success') return;
      const derived = derivedBefore.value.find(item => item.id === replenishment.value.id);
      assert.ok(derived);
      const shoppingBeforeDerived = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const shoppingVersionBeforeDerived = dataVersion(shoppingObserver);
      assert.deepEqual(shoppingService.updateManualItem(
        household,
        replenishment.value.id,
        'Do not edit replenishment',
        99,
      ), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBeforeDerived);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeDerived);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      shoppingRepository.close();
      shoppingRepository = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
      shoppingService = createHouseholdShoppingListService({
        repository: shoppingRepository,
        inventoryService,
        clock: { now: () => now },
      });
      const afterRestart = shoppingService.listItems(household);
      assert.equal(afterRestart.status, 'success');
      if (afterRestart.status !== 'success') return;
      assert.deepEqual(afterRestart.value.find(item => item.id === manual.value.id), {
        id: manual.value.id,
        householdId: household.householdId,
        sourceInventoryItemId: null,
        itemName: 'Large garbage bags',
        requestedQuantity: 3,
        createdAt: manual.value.createdAt,
        updatedAt: 300,
      });
      assert.deepEqual(afterRestart.value.find(item => item.id === replenishment.value.id), derived);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      shoppingRepository.close();
      inventoryRepository.close();
    }
  });

  test('exposes edit controls only for manual rows and persists API/form updates', async () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const contextActor = actor('household-edit-surface');
    const server = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: inventoryPath,
      householdShoppingListDatabaseFilePath: shoppingPath,
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
      resolveHouseholdInventoryTrustedContext: resolverFor(contextActor),
      householdInventoryClock: { now: () => 1_000 },
    });
    await server.start();
    const inventoryObserver = new DatabaseSync(inventoryPath);
    const shoppingObserver = new DatabaseSync(shoppingPath);

    try {
      const created = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemName: '  Garbage bags  ', requestedQuantity: 2 }),
      });
      assert.equal(created.status, 200);
      const createdBody = await jsonResponse(created);
      const manualId = String(createdBody.item.id);

      const inventoryCreated = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Rice', quantity: 1, minimumQuantity: 4 }),
      });
      assert.equal(inventoryCreated.status, 201);
      const inventoryBody = await jsonResponse(inventoryCreated);
      const inventoryId = String(inventoryBody.item.id);
      const replenishment = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: inventoryId }),
      });
      assert.equal(replenishment.status, 200);
      const replenishmentBody = await jsonResponse(replenishment);
      const replenishmentId = String(replenishmentBody.item.id);

      const initialPage = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(initialPage, /data-testid="household-shopping-list-edit-form"/);
      assert.match(initialPage, /data-testid="household-shopping-list-edit-cancel"/);
      const inventoryCard = initialPage.match(
        /<article[^>]*data-source-type="inventory"[\s\S]*?<\/article>/,
      )?.[0];
      assert.ok(inventoryCard);
      assert.doesNotMatch(inventoryCard, /household-shopping-list-edit/);

      const formEdit = await fetch(`${server.baseUrl}/shopping-list/items/${manualId}/edit`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ itemName: '  Large garbage bags  ', requestedQuantity: '3' }),
      });
      assert.equal(formEdit.status, 303);
      assert.equal(formEdit.headers.get('location'), '/shopping-list?updated=1');

      const listedAfterEdit = await jsonResponse(
        await fetch(`${server.baseUrl}/shopping-list/api/items`),
      );
      const editedItem = listedAfterEdit.items.find((item: Record<string, any>) => item.id === manualId);
      assert.deepEqual({
        itemName: editedItem.itemName,
        requestedQuantity: editedItem.requestedQuantity,
        sourceInventoryItemId: editedItem.sourceInventoryItemId,
      }, {
        itemName: 'Large garbage bags',
        requestedQuantity: 3,
        sourceInventoryItemId: null,
      });

      const shoppingBeforeInvalid = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const shoppingVersionBeforeInvalid = dataVersion(shoppingObserver);
      const invalidForm = await fetch(`${server.baseUrl}/shopping-list/items/${manualId}/edit`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ itemName: '   ', requestedQuantity: '0' }),
      });
      assert.equal(invalidForm.status, 400);
      assert.match(await invalidForm.text(), /data-testid="household-shopping-list-error"/);
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBeforeInvalid);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBeforeInvalid);

      const invalidJson = await fetch(`${server.baseUrl}/shopping-list/api/items/${manualId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemName: 'Still valid', requestedQuantity: -1 }),
      });
      assert.equal(invalidJson.status, 400);
      assert.equal((await jsonResponse(invalidJson)).error.code, 'invalid_shopping_list_item');

      const inventoryBeforeDenied = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const inventoryVersionBeforeDenied = dataVersion(inventoryObserver);
      const shoppingBeforeDerived = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const derivedEdit = await fetch(`${server.baseUrl}/shopping-list/api/items/${replenishmentId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ itemName: 'Do not edit replenishment', requestedQuantity: 99 }),
      });
      assert.equal(derivedEdit.status, 404);
      assert.equal((await jsonResponse(derivedEdit)).error.code, 'shopping_list_item_not_found');
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBeforeDerived);
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBeforeDenied);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeDenied);

      const finalPage = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(finalPage, /Large garbage bags/);
      assert.match(finalPage, /data-source-type="inventory"/);
      assert.ok(finalPage.includes(`data-item-id="${replenishmentId}"`));
      assert.equal((finalPage.match(/data-testid="household-shopping-list-edit-form"/g) ?? []).length, 1);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      await server.stop();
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
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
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

describe('FP2-B104 Shopping List name search', () => {
  test('filters active rows by normalized name without changing row semantics or API behavior', async () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const contextActor = actor('household-search-surface');
    const server = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: inventoryPath,
      householdShoppingListDatabaseFilePath: shoppingPath,
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
      resolveHouseholdInventoryTrustedContext: resolverFor(contextActor),
      householdInventoryClock: { now: () => 1_000 },
    });
    await server.start();

    const fetchPage = async (query = ''): Promise<{ readonly response: Response; readonly html: string }> => {
      const response = await fetch(`${server.baseUrl}/shopping-list${query}`);
      return { response, html: await response.text() };
    };

    try {
      const emptySearch = await fetchPage('?q=anything');
      assert.equal(emptySearch.response.status, 200);
      assert.match(emptySearch.html, /data-testid="household-shopping-list-search-form"/);
      assert.match(emptySearch.html, /data-testid="household-shopping-list-search-input"/);
      assert.match(emptySearch.html, /data-testid="household-shopping-list-empty"/);
      assert.doesNotMatch(emptySearch.html, /data-testid="household-shopping-list-no-match"/);

      for (const itemName of ['Manual Rice', 'Rice cereal']) {
        const created = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ itemName, requestedQuantity: 2 }),
        });
        assert.equal(created.status, 200);
      }

      const inventoryCreated = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Inventory Flour', quantity: 1, minimumQuantity: 4 }),
      });
      assert.equal(inventoryCreated.status, 201);
      const inventoryBody = await jsonResponse(inventoryCreated);
      const replenishment = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: String(inventoryBody.item.id) }),
      });
      assert.equal(replenishment.status, 200);

      const fullPage = await fetchPage();
      assert.equal(fullPage.response.status, 200);
      const fullNames = shoppingListItemNames(fullPage.html);
      assert.equal(fullNames.length, 3);
      assert.deepEqual(new Set(fullNames), new Set(['Manual Rice', 'Rice cereal', 'Inventory Flour']));
      assert.match(fullPage.html, /Manual shopping item/);
      assert.match(fullPage.html, /Inventory replenishment/);
      assert.match(fullPage.html, /Quantity requested/);
      assert.match(fullPage.html, /Quantity needed/);

      for (const query of ['?q=', '?q=%20%20']) {
        const blankSearch = await fetchPage(query);
        assert.deepEqual(shoppingListItemNames(blankSearch.html), fullNames);
        assert.match(blankSearch.html, /name="q" type="search" value=""/);
        assert.doesNotMatch(blankSearch.html, /data-testid="household-shopping-list-no-match"/);
      }

      const manualSearch = await fetchPage(`?q=${encodeURIComponent('  Manual Rice  ')}`);
      assert.deepEqual(shoppingListItemNames(manualSearch.html), ['Manual Rice']);
      assert.match(manualSearch.html, /name="q" type="search" value="Manual Rice"/);
      assert.match(manualSearch.html, /data-source-type="manual"/);
      assert.match(manualSearch.html, /data-testid="household-shopping-list-edit-form"/);
      assert.match(manualSearch.html, /data-testid="household-shopping-list-purchase-form"/);
      assert.match(manualSearch.html, /data-testid="household-shopping-list-delete-form"/);
      assert.doesNotMatch(manualSearch.html, /Inventory Flour/);

      const inventorySearch = await fetchPage(`?q=${encodeURIComponent('  inVEnTory  ')}`);
      assert.deepEqual(shoppingListItemNames(inventorySearch.html), ['Inventory Flour']);
      assert.match(inventorySearch.html, /name="q" type="search" value="inVEnTory"/);
      assert.match(inventorySearch.html, /data-source-type="inventory"/);
      assert.match(inventorySearch.html, /Inventory replenishment/);
      assert.match(inventorySearch.html, /data-testid="household-shopping-list-purchase-form"/);
      assert.match(inventorySearch.html, /data-testid="household-shopping-list-delete-form"/);
      assert.doesNotMatch(inventorySearch.html, /data-testid="household-shopping-list-edit-form"/);
      assert.doesNotMatch(inventorySearch.html, /Manual Rice|Rice cereal/);

      const substringSearch = await fetchPage('?q=rice');
      assert.deepEqual(
        shoppingListItemNames(substringSearch.html),
        fullNames.filter(itemName => itemName.toLowerCase().includes('rice')),
      );
      assert.doesNotMatch(substringSearch.html, /Inventory Flour/);

      const noMatchSearch = await fetchPage(`?q=${encodeURIComponent('  Oat milk  ')}`);
      assert.match(noMatchSearch.html, /data-testid="household-shopping-list-no-match"/);
      assert.doesNotMatch(noMatchSearch.html, /data-testid="household-shopping-list-items"/);
      assert.doesNotMatch(noMatchSearch.html, /data-testid="household-shopping-list-empty"/);
      assert.match(noMatchSearch.html, /No active shopping requests match &quot;Oat milk&quot;\./);
      assert.match(noMatchSearch.html, /data-testid="household-shopping-list-search-clear"/);

      const sensitiveQuery = '"><script>alert(1)</script>&';
      const escapedSensitiveQuery = '&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;';
      const escapedSearch = await fetchPage(`?q=${encodeURIComponent(sensitiveQuery)}`);
      assert.ok(escapedSearch.html.includes(`value="${escapedSensitiveQuery}"`));
      assert.doesNotMatch(escapedSearch.html, /<script>alert\(1\)<\/script>/);

      const apiResponse = await fetch(`${server.baseUrl}/shopping-list/api/items?q=inventory`);
      assert.equal(apiResponse.status, 200);
      const apiBody = await jsonResponse(apiResponse);
      assert.deepEqual(apiBody.items.map((item: Record<string, any>) => item.itemName), fullNames);
    } finally {
      await server.stop();
    }
  });
});
