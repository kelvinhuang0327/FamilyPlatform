import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { after, afterEach, describe, test } from 'node:test';
import { tmpdir } from 'node:os';
import type {
  AccountingActorContext,
  AccountingRequestContext,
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
} from '../src/index.js';
import type { AccountingTrustedContextResolver } from '../src/accounting/node-http-server.js';

const TEST_ROOT = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b098-household-shopping-list-purchase-tests-'));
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

const valueOf = <T>(
  result: {
    readonly status: 'success';
    readonly value: T;
  } | {
    readonly status: 'error';
    readonly error: unknown;
  },
): T => {
  if (result.status !== 'success') throw new Error('Expected a successful fixture operation.');
  return result.value;
};

interface Fixture {
  readonly directory: string;
  readonly inventoryPath: string;
  readonly shoppingPath: string;
  readonly inventoryRepository: SqliteHouseholdInventoryRepository;
  readonly shoppingRepository: SqliteHouseholdShoppingListRepository;
  readonly inventoryService: ReturnType<typeof createHouseholdInventoryService>;
  readonly shoppingService: ReturnType<typeof createHouseholdShoppingListService>;
  close(): void;
}

const createFixture = (): Fixture => {
  const directory = createDirectory();
  const inventoryPath = path.join(directory, 'inventory.sqlite');
  const shoppingPath = path.join(directory, 'shopping.sqlite');
  const inventoryRepository = new SqliteHouseholdInventoryRepository(inventoryPath);
  const inventoryService = createHouseholdInventoryService({
    repository: inventoryRepository,
    clock: { now: () => 1_000 },
    idGenerator: deterministicInventoryIds('inventory'),
  });
  const shoppingRepository = new SqliteHouseholdShoppingListRepository(
    shoppingPath,
    inventoryPath,
  );
  const shoppingService = createHouseholdShoppingListService({
    repository: shoppingRepository,
    inventoryService,
    clock: { now: () => 2_000 },
    idGenerator: deterministicShoppingIds('shopping'),
  });
  return {
    directory,
    inventoryPath,
    shoppingPath,
    inventoryRepository,
    shoppingRepository,
    inventoryService,
    shoppingService,
    close() {
      shoppingRepository.close();
      inventoryRepository.close();
    },
  };
};

const createRequest = (fixture: Fixture, household: AccountingActorContext) => {
  const inventory = fixture.inventoryService.createItem(household, inventoryInput());
  assert.equal(inventory.status, 'success');
  if (inventory.status !== 'success') throw new Error('Inventory fixture creation failed.');

  const request = fixture.shoppingService.addInventoryItem(household, inventory.value.id);
  assert.equal(request.status, 'success');
  if (request.status !== 'success') throw new Error('Shopping fixture creation failed.');
  assert.equal(request.value.requestedQuantity, 3);
  return { inventory: inventory.value, request: request.value };
};

describe('FP2-B098 Purchased to Inventory restock', () => {
  test('increments by persisted requestedQuantity, removes exactly one request, and is terminal', () => {
    const fixture = createFixture();
    const household = actor('household-a');
    const { inventory, request } = createRequest(fixture, household);
    const updated = fixture.inventoryService.updateItem(household, inventory.id, { quantity: 2 });
    assert.equal(updated.status, 'success');

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      const purchased = fixture.shoppingService.purchaseItem(household, request.id);
      assert.deepEqual(purchased, {
        status: 'success',
        value: {
          id: request.id,
          purchased: true,
          sourceInventoryItemId: inventory.id,
          requestedQuantity: 3,
          inventoryQuantity: 5,
        },
      });
      assert.equal(valueOf(fixture.inventoryService.getItem(household, inventory.id)).quantity, 5);
      assert.deepEqual(fixture.shoppingService.listItems(household), { status: 'success', value: [] });
      assert.notEqual(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.notEqual(dataVersion(shoppingObserver), shoppingVersionBefore);

      const duplicate = fixture.shoppingService.purchaseItem(household, request.id);
      assert.deepEqual(duplicate, {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(valueOf(fixture.inventoryService.getItem(household, inventory.id)).quantity, 5);
      assert.deepEqual(fixture.shoppingService.listItems(household), { status: 'success', value: [] });
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });

  test('rolls back both databases when the Inventory mutation fails', () => {
    const fixture = createFixture();
    const household = actor('household-inventory-failure');
    const { inventory, request } = createRequest(fixture, household);
    const triggerDatabase = new DatabaseSync(fixture.inventoryPath);
    try {
      triggerDatabase.exec(`
        CREATE TRIGGER fail_b098_inventory_restock
        BEFORE UPDATE OF quantity ON ${HOUSEHOLD_INVENTORY_TABLE_NAME}
        WHEN OLD.household_id = '${household.householdId}' AND OLD.id = '${inventory.id}'
        BEGIN
          SELECT RAISE(ABORT, 'forced Inventory restock failure');
        END;
      `);
    } finally {
      triggerDatabase.close();
    }

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const shoppingBefore = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      assert.deepEqual(fixture.shoppingService.purchaseItem(household, request.id), {
        status: 'error',
        error: {
          code: 'shopping_list_operation_failed',
          message: 'Household Shopping List is temporarily unavailable.',
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBefore);
      assert.equal(valueOf(fixture.shoppingService.listItems(household)).length, 1);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });

  test('rolls back the Inventory increment when Shopping List deletion fails', () => {
    const fixture = createFixture();
    const household = actor('household-shopping-failure');
    const { inventory, request } = createRequest(fixture, household);
    const triggerDatabase = new DatabaseSync(fixture.shoppingPath);
    try {
      triggerDatabase.exec(`
        CREATE TRIGGER fail_b098_shopping_purchase
        BEFORE DELETE ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
        WHEN OLD.household_id = '${household.householdId}' AND OLD.id = '${request.id}'
        BEGIN
          SELECT RAISE(ABORT, 'forced Shopping List deletion failure');
        END;
      `);
    } finally {
      triggerDatabase.close();
    }

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const shoppingBefore = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      assert.deepEqual(fixture.shoppingService.purchaseItem(household, request.id), {
        status: 'error',
        error: {
          code: 'shopping_list_operation_failed',
          message: 'Household Shopping List is temporarily unavailable.',
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBefore);
      assert.equal(valueOf(fixture.inventoryService.getItem(household, inventory.id)).quantity, 1);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });

  test('denies cross-household purchases with zero writes', () => {
    const fixture = createFixture();
    const owner = actor('household-owner');
    const attacker = actor('household-attacker');
    const { inventory, request } = createRequest(fixture, owner);
    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const shoppingBefore = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      assert.deepEqual(fixture.shoppingService.purchaseItem(attacker, request.id), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBefore);
      assert.deepEqual(fixture.shoppingService.listItems(attacker), { status: 'success', value: [] });
      assert.equal(valueOf(fixture.inventoryService.getItem(owner, inventory.id)).quantity, 1);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });

  test('preserves the Shopping List request when its source Inventory item is missing', () => {
    const fixture = createFixture();
    const household = actor('household-missing-source');
    const { inventory, request } = createRequest(fixture, household);
    assert.deepEqual(fixture.inventoryService.deleteItem(household, inventory.id).status, 'success');

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const shoppingBefore = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      assert.deepEqual(fixture.shoppingService.purchaseItem(household, request.id), {
        status: 'error',
        error: {
          code: 'inventory_item_not_found',
          message: 'Household inventory item not found.',
        },
      });
      assert.deepEqual(fixture.inventoryService.listItems(household), { status: 'success', value: [] });
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBefore);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBefore);
      const retained = fixture.shoppingService.listItems(household);
      assert.equal(retained.status, 'success');
      if (retained.status === 'success') assert.deepEqual(retained.value, [request]);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });
});

describe('FP2-B102 Manual Shopping List purchase and isolation', () => {
  test('purchases exactly one manual row, performs zero Inventory writes, and is terminal', () => {
    const fixture = createFixture();
    const household = actor('household-manual-purchase');
    const first = fixture.shoppingService.addManualItem(household, '  Garbage bags  ', 2);
    const second = fixture.shoppingService.addManualItem(household, 'Garbage bags', 3);
    assert.equal(first.status, 'success');
    assert.equal(second.status, 'success');
    if (first.status !== 'success' || second.status !== 'success') return;
    const inventory = fixture.inventoryService.createItem(household, inventoryInput({
      name: 'Garbage bags',
      quantity: 1,
      minimumQuantity: 4,
    }));
    assert.equal(inventory.status, 'success');
    if (inventory.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      const purchased = fixture.shoppingService.purchaseItem(household, first.value.id);
      assert.deepEqual(purchased, {
        status: 'success',
        value: {
          id: first.value.id,
          purchased: true,
          sourceInventoryItemId: null,
          requestedQuantity: 2,
          inventoryQuantity: null,
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.notEqual(dataVersion(shoppingObserver), shoppingVersionBefore);
      assert.deepEqual(fixture.shoppingService.listItems(household), {
        status: 'success',
        value: [second.value],
      });

      assert.deepEqual(fixture.shoppingService.purchaseItem(household, first.value.id), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);

      const inventoryVersionBeforeDelete = dataVersion(inventoryObserver);
      assert.deepEqual(fixture.shoppingService.deleteItem(household, second.value.id), {
        status: 'success',
        value: { id: second.value.id, deleted: true },
      });
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBeforeDelete);
      assert.deepEqual(fixture.shoppingService.listItems(household), { status: 'success', value: [] });
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });

  test('denies cross-household manual purchase and delete with zero writes', () => {
    const fixture = createFixture();
    const owner = actor('household-manual-owner');
    const attacker = actor('household-manual-attacker');
    const manual = fixture.shoppingService.addManualItem(owner, 'Garbage bags', 2);
    assert.equal(manual.status, 'success');
    if (manual.status !== 'success') return;

    const inventoryObserver = new DatabaseSync(fixture.inventoryPath);
    const shoppingObserver = new DatabaseSync(fixture.shoppingPath);
    try {
      const inventoryBefore = tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME);
      const shoppingBefore = tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
      const inventoryVersionBefore = dataVersion(inventoryObserver);
      const shoppingVersionBefore = dataVersion(shoppingObserver);
      assert.deepEqual(fixture.shoppingService.purchaseItem(attacker, manual.value.id), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.deepEqual(fixture.shoppingService.deleteItem(attacker, manual.value.id), {
        status: 'error',
        error: {
          code: 'shopping_list_item_not_found',
          message: 'Household Shopping List item not found.',
        },
      });
      assert.equal(tableSnapshot(inventoryObserver, HOUSEHOLD_INVENTORY_TABLE_NAME), inventoryBefore);
      assert.equal(tableSnapshot(shoppingObserver, HOUSEHOLD_SHOPPING_LIST_TABLE_NAME), shoppingBefore);
      assert.equal(dataVersion(inventoryObserver), inventoryVersionBefore);
      assert.equal(dataVersion(shoppingObserver), shoppingVersionBefore);
      assert.deepEqual(fixture.shoppingService.listItems(owner), {
        status: 'success',
        value: [manual.value],
      });
    } finally {
      shoppingObserver.close();
      inventoryObserver.close();
      fixture.close();
    }
  });
});

describe('FP2-B098 Purchased user surface', () => {
  test('marks a request Purchased, restocks exact quantity, survives restart, and prevents repeats', async () => {
    const directory = createDirectory();
    const inventoryPath = path.join(directory, 'inventory.sqlite');
    const shoppingPath = path.join(directory, 'shopping.sqlite');
    const contextActor = actor('household-surface-b098');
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

    try {
      const created = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Rice', quantity: 1, minimumQuantity: 4 }),
      });
      assert.equal(created.status, 201);
      const createdBody = await created.json() as { item: { id: string } };

      const added = await fetch(`${server.baseUrl}/shopping-list/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sourceInventoryItemId: createdBody.item.id }),
      });
      assert.equal(added.status, 200);
      const addedBody = await added.json() as { item: { id: string; requestedQuantity: number } };
      assert.equal(addedBody.item.requestedQuantity, 3);

      const page = await (await fetch(`${server.baseUrl}/shopping-list`)).text();
      assert.match(page, /data-testid="household-shopping-list-purchase-form"/);
      assert.match(page, /data-testid="household-shopping-list-purchase">Mark Purchased</);
      assert.match(page, /data-testid="household-shopping-list-requested-quantity">3</);

      const purchased = await fetch(
        `${server.baseUrl}/shopping-list/items/${encodeURIComponent(addedBody.item.id)}/purchase`,
        { method: 'POST', redirect: 'manual' },
      );
      assert.equal(purchased.status, 303);
      assert.equal(purchased.headers.get('location'), '/shopping-list?purchased=1');
      assert.match(await (await fetch(`${server.baseUrl}/shopping-list`)).text(), /data-testid="household-shopping-list-empty"/);

      const inventory = await fetch(`${server.baseUrl}/inventory/api/items/${createdBody.item.id}`);
      assert.equal(inventory.status, 200);
      const inventoryBody = await inventory.json() as { item: { quantity: number } };
      assert.equal(inventoryBody.item.quantity, 4);

      const repeated = await fetch(
        `${server.baseUrl}/shopping-list/api/items/${encodeURIComponent(addedBody.item.id)}/purchase`,
        { method: 'POST' },
      );
      assert.equal(repeated.status, 404);
      const repeatedBody = await repeated.json() as { error: { code: string } };
      assert.equal(repeatedBody.error.code, 'shopping_list_item_not_found');
      const inventoryAfterRepeat = await fetch(`${server.baseUrl}/inventory/api/items/${createdBody.item.id}`);
      assert.equal((await inventoryAfterRepeat.json() as { item: { quantity: number } }).item.quantity, 4);
    } finally {
      await server.stop();
    }

    const restarted = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: inventoryPath,
      householdShoppingListDatabaseFilePath: shoppingPath,
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
      resolveHouseholdInventoryTrustedContext: resolverFor(contextActor),
      householdInventoryClock: { now: () => 1_000 },
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
    });
    await restarted.start();
    try {
      const restartedBaseUrl = restarted.baseUrl;
      assert.ok(restartedBaseUrl);
      const inventory = await fetch(`${restartedBaseUrl}/inventory/api/items`);
      const inventoryBody = await inventory.json() as { items: Array<{ quantity: number }> };
      assert.deepEqual(inventoryBody.items.map(item => item.quantity), [4]);
      const shopping = await fetch(`${restartedBaseUrl}/shopping-list/api/items`);
      assert.deepEqual((await shopping.json() as { items: unknown[] }).items, []);
    } finally {
      await restarted.stop();
    }
  });
});
