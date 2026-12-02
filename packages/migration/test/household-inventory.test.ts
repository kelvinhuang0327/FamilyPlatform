import assert from 'node:assert/strict';
import * as http from 'node:http';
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
} from '@family-platform/domain';
import {
  calculateHouseholdInventoryExpiryState,
  createHouseholdInventoryService,
  createHouseholdInventoryUserSurface,
  createOutcomeLabServer,
  HouseholdInventoryValidationError,
  isValidHouseholdInventoryDate,
  normalizeHouseholdInventoryItemInput,
  SqliteHouseholdInventoryRepository,
  type HouseholdInventoryIdGenerator,
  type HouseholdInventoryUserSurface,
} from '../src/index.js';
import type { AccountingTrustedContextResolver } from '../src/accounting/node-http-server.js';

const TEST_ROOT = fs.mkdtempSync(path.join(tmpdir(), 'fp2-b096-household-inventory-tests-'));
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

const fixedClock = (now: number): Clock => ({ now: () => now });

const actor = (householdId: string): AccountingActorContext => ({
  subjectId: `subject-${householdId}`,
  householdId,
});

const resolverFor = (contextActor: AccountingActorContext): AccountingTrustedContextResolver =>
  (): AccountingRequestContext => ({
    actor: contextActor,
    authorizationEpoch: `epoch-${contextActor.householdId}`,
  });

const deterministicIdGenerator = (prefix: string): HouseholdInventoryIdGenerator => {
  let next = 1;
  return { generate: () => `${prefix}-${next++}` };
};

const validInput = (overrides: Partial<HouseholdInventoryItemInput> = {}): HouseholdInventoryItemInput => ({
  name: '  Dish soap  ',
  location: '  Kitchen  ',
  quantity: 3,
  minimumQuantity: 2,
  expiresOn: '2026-09-01',
  ...overrides,
});

const startSurfaceServer = async (
  surface: HouseholdInventoryUserSurface,
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> => {
  const server = http.createServer((req, res) => {
    void surface.handleRequest(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      surface.close();
    },
  };
};

const jsonResponse = async (response: Response): Promise<Record<string, any>> =>
  await response.json() as Record<string, any>;

describe('Household Inventory domain validation and expiry projection', () => {
  test('trims names and optional locations, and rejects invalid product fields', () => {
    assert.equal(isValidHouseholdInventoryDate('2026-02-28'), true);
    assert.equal(isValidHouseholdInventoryDate('2026-02-29'), false);
    assert.equal(isValidHouseholdInventoryDate('2026-13-01'), false);
    assert.equal(isValidHouseholdInventoryDate('2026-1-01'), false);

    assert.deepEqual(normalizeHouseholdInventoryItemInput(validInput()), {
      name: 'Dish soap',
      location: 'Kitchen',
      quantity: 3,
      minimumQuantity: 2,
      expiresOn: '2026-09-01',
    });
    assert.deepEqual(normalizeHouseholdInventoryItemInput(validInput({ location: '  ', expiresOn: '' })), {
      name: 'Dish soap',
      quantity: 3,
      minimumQuantity: 2,
    });

    for (const input of [
      validInput({ name: '   ' }),
      validInput({ quantity: -1 }),
      validInput({ quantity: Number.NaN }),
      validInput({ quantity: Number.POSITIVE_INFINITY }),
      validInput({ minimumQuantity: -1 }),
      validInput({ expiresOn: '2026-02-29' }),
    ]) {
      assert.throws(
        () => normalizeHouseholdInventoryItemInput(input),
        HouseholdInventoryValidationError,
      );
    }
  });

  test('uses an injected clock for no-expiry, normal, due-soon, and expired boundaries', () => {
    const now = Date.UTC(2026, 7, 27, 12);
    const clock = fixedClock(now);
    assert.equal(calculateHouseholdInventoryExpiryState(undefined, clock), 'none');
    assert.equal(calculateHouseholdInventoryExpiryState('2026-08-26', clock), 'expired');
    assert.equal(calculateHouseholdInventoryExpiryState('2026-08-27', clock), 'due_soon');
    assert.equal(calculateHouseholdInventoryExpiryState('2026-09-01', clock), 'due_soon');
    assert.equal(calculateHouseholdInventoryExpiryState('2026-09-02', clock), 'normal');
  });
});

describe('Household Inventory SQLite persistence and household isolation', () => {
  test('supports CRUD, low-stock boundary, restart persistence, and read-only listing', () => {
    const directory = createDirectory();
    const databasePath = path.join(directory, 'inventory.sqlite');
    const repository = new SqliteHouseholdInventoryRepository(databasePath);
    const clock = fixedClock(Date.UTC(2026, 7, 27, 12));
    const service = createHouseholdInventoryService({
      repository,
      clock,
      idGenerator: deterministicIdGenerator('item'),
    });
    const householdA = actor('household-a');
    const householdB = actor('household-b');

    const created = service.createItem(householdA, validInput({ quantity: 2, minimumQuantity: 2 }));
    assert.equal(created.status, 'success');
    if (created.status !== 'success') return;
    assert.equal(created.value.name, 'Dish soap');
    assert.equal(created.value.lowStock, false);
    assert.equal(created.value.expiryState, 'due_soon');

    const observer = new DatabaseSync(databasePath);
    try {
      const dataVersionBeforeRead = observer.prepare('PRAGMA data_version').get()?.data_version;
      const listedA = service.listItems(householdA);
      const dataVersionAfterRead = observer.prepare('PRAGMA data_version').get()?.data_version;
      assert.deepEqual(listedA.status, 'success');
      assert.equal(listedA.value.length, 1);
      assert.equal(dataVersionAfterRead, dataVersionBeforeRead);

      const listedB = service.listItems(householdB);
      assert.deepEqual(listedB, { status: 'success', value: [] });

      const updated = service.updateItem(householdA, created.value.id, { quantity: 1 });
      assert.equal(updated.status, 'success');
      if (updated.status !== 'success') return;
      assert.equal(updated.value.lowStock, true);

      const deleted = service.deleteItem(householdA, created.value.id);
      assert.deepEqual(deleted, {
        status: 'success',
        value: { id: created.value.id, deleted: true },
      });
      assert.deepEqual(service.listItems(householdA), { status: 'success', value: [] });
    } finally {
      observer.close();
    }
    repository.close();

    const reopenedRepository = new SqliteHouseholdInventoryRepository(databasePath);
    try {
      assert.deepEqual(reopenedRepository.listItems('household-a'), []);
    } finally {
      reopenedRepository.close();
    }
  });

  test('denies cross-household update/delete with zero writes and preserves the other household record', () => {
    const directory = createDirectory();
    const databasePath = path.join(directory, 'inventory.sqlite');
    const repository = new SqliteHouseholdInventoryRepository(databasePath);
    const service = createHouseholdInventoryService({
      repository,
      clock: fixedClock(Date.UTC(2026, 7, 27, 12)),
      idGenerator: deterministicIdGenerator('isolated'),
    });
    const householdA = actor('household-a');
    const householdB = actor('household-b');
    const created = service.createItem(householdB, validInput({ name: 'Private flour' }));
    assert.equal(created.status, 'success');
    if (created.status !== 'success') return;

    const observer = new DatabaseSync(databasePath);
    try {
      const before = observer.prepare('PRAGMA data_version').get()?.data_version;
      assert.deepEqual(service.updateItem(householdA, created.value.id, { quantity: 0 }), {
        status: 'error',
        error: { code: 'inventory_item_not_found', message: 'Household inventory item not found.' },
      });
      assert.deepEqual(service.deleteItem(householdA, created.value.id), {
        status: 'error',
        error: { code: 'inventory_item_not_found', message: 'Household inventory item not found.' },
      });
      const after = observer.prepare('PRAGMA data_version').get()?.data_version;
      assert.equal(after, before);
      const stillPrivate = service.getItem(householdB, created.value.id);
      assert.equal(stillPrivate.status, 'success');
      if (stillPrivate.status === 'success') assert.equal(stillPrivate.value.quantity, 3);
    } finally {
      observer.close();
      repository.close();
    }
  });

  test('retains a household record after closing and reopening the SQLite repository', () => {
    const directory = createDirectory();
    const databasePath = path.join(directory, 'inventory.sqlite');
    const clock = fixedClock(Date.UTC(2026, 7, 27, 12));
    const household = actor('household-restart');
    const firstRepository = new SqliteHouseholdInventoryRepository(databasePath);
    const firstService = createHouseholdInventoryService({
      repository: firstRepository,
      clock,
      idGenerator: deterministicIdGenerator('restart'),
    });
    const created = firstService.createItem(household, validInput({
      name: 'Rice',
      quantity: 1,
      minimumQuantity: 4,
      expiresOn: '2026-09-02',
    }));
    assert.equal(created.status, 'success');
    if (created.status !== 'success') return;
    firstRepository.close();

    const reopenedRepository = new SqliteHouseholdInventoryRepository(databasePath);
    try {
      const reopenedService = createHouseholdInventoryService({
        repository: reopenedRepository,
        clock,
      });
      const reopened = reopenedService.listItems(household);
      assert.equal(reopened.status, 'success');
      if (reopened.status !== 'success') return;
      assert.equal(reopened.value.length, 1);
      assert.equal(reopened.value[0]?.id, created.value.id);
      assert.equal(reopened.value[0]?.lowStock, true);
      assert.equal(reopened.value[0]?.expiryState, 'normal');
    } finally {
      reopenedRepository.close();
    }
  });
});

describe('Household Inventory user surface and launcher route', () => {
  test('exposes authenticated CRUD API and visible status badges without trusting client household input', async () => {
    const directory = createDirectory();
    const databasePath = path.join(directory, 'inventory.sqlite');
    const contextActor = actor('household-surface');
    const surface = createHouseholdInventoryUserSurface({
      databaseFilePath: databasePath,
      resolveTrustedContext: resolverFor(contextActor),
      clock: fixedClock(Date.UTC(2026, 7, 27, 12)),
      idGenerator: deterministicIdGenerator('surface'),
    });
    const server = await startSurfaceServer(surface);

    try {
      const forgedCreate = await fetch(`${server.baseUrl}/inventory/api/items`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          householdId: 'attacker-household',
          name: 'Should be rejected',
          quantity: 1,
          minimumQuantity: 1,
        }),
      });
      assert.equal(forgedCreate.status, 400);
      assert.equal((await jsonResponse(forgedCreate)).error.code, 'invalid_request');

      const created = await fetch(`${server.baseUrl}/inventory/api/items?householdId=attacker-household`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name: 'Milk',
          location: 'Fridge',
          quantity: 2,
          minimumQuantity: 2,
          expiresOn: '2026-09-01',
        }),
      });
      assert.equal(created.status, 201);
      const createdBody = await jsonResponse(created);
      const itemId = createdBody.item.id as string;
      assert.equal(createdBody.item.householdId, 'household-surface');
      assert.equal(createdBody.item.lowStock, false);
      assert.equal(createdBody.item.expiryState, 'due_soon');

      const updated = await fetch(`${server.baseUrl}/inventory/api/items/${itemId}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ quantity: 1 }),
      });
      assert.equal(updated.status, 200);
      const updatedBody = await jsonResponse(updated);
      assert.equal(updatedBody.item.lowStock, true);

      const page = await fetch(`${server.baseUrl}/inventory?householdId=attacker-household`);
      const pageText = await page.text();
      assert.equal(page.status, 200);
      assert.match(pageText, /data-testid="household-inventory-page"/);
      assert.match(pageText, /data-testid="household-inventory-low-stock"[^>]*>Low stock</);
      assert.match(pageText, /data-testid="household-inventory-expiry-status"[^>]*>Expiring soon</);
      assert.match(pageText, /Milk/);

      const formUpdate = await fetch(`${server.baseUrl}/inventory/items/${itemId}`, {
        method: 'POST',
        redirect: 'manual',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ quantity: '0', minimumQuantity: '0', location: 'Pantry', expiresOn: '' }),
      });
      assert.equal(formUpdate.status, 303);
      assert.equal(formUpdate.headers.get('location'), '/inventory?updated=1');

      const deleted = await fetch(`${server.baseUrl}/inventory/api/items/${itemId}`, {
        method: 'DELETE',
      });
      assert.equal(deleted.status, 200);
      assert.equal((await jsonResponse(deleted)).deleted, true);
    } finally {
      await server.close();
    }

    const restartedSurface = createHouseholdInventoryUserSurface({
      databaseFilePath: databasePath,
      resolveTrustedContext: resolverFor(contextActor),
      clock: fixedClock(Date.UTC(2026, 7, 27, 12)),
    });
    const restartedServer = await startSurfaceServer(restartedSurface);
    try {
      const response = await fetch(`${restartedServer.baseUrl}/inventory/api/items`);
      assert.equal(response.status, 200);
      assert.deepEqual((await jsonResponse(response)).items, []);
      const aliasResponse = await fetch(`${restartedServer.baseUrl}/household-inventory`);
      assert.equal(aliasResponse.status, 200);
    } finally {
      await restartedServer.close();
    }
  });

  test('registers the Household Inventory card and route in the existing launcher', async () => {
    const directory = createDirectory();
    const server = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: path.join(directory, 'inventory.sqlite'),
      householdShoppingListDatabaseFilePath: path.join(directory, 'shopping-list.sqlite'),
      inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
      galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
      galleryObjectRootPath: path.join(directory, 'gallery-objects'),
      resolveHouseholdInventoryTrustedContext: resolverFor(actor('household-launcher')),
      householdInventoryClock: fixedClock(Date.UTC(2026, 7, 27, 12)),
    });
    await server.start();
    try {
      const home = await (await fetch(`${server.baseUrl}/`)).text();
      assert.match(home, /href="\/inventory" data-testid="household-inventory-entry"/);
      const inventory = await fetch(`${server.baseUrl}/inventory`);
      assert.equal(inventory.status, 200);
      assert.match(await inventory.text(), /data-testid="household-inventory-page"/);
    } finally {
      await server.stop();
    }
  });
});
