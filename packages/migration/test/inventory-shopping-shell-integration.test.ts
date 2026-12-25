import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createRepositoryCanonicalMigrationSink,
  planCanonicalMigration,
  rehearseCanonicalMigration,
  SqliteInventoryShoppingRepository,
  startInventoryShoppingServer,
} from '@family-platform/inventory-shopping';
import {
  createHouseholdInventoryService,
  SqliteHouseholdInventoryRepository,
} from '../src/household-inventory/index.js';
import { createOutcomeLabServer } from '../src/accounting-outcome-lab/outcome-lab-service.js';

test('Family Home mounts Inventory & Shopping and preserves the existing routes', async () => {
  const runtimeDirectory = mkdtempSync(join(tmpdir(), 'inventory-shopping-shell-'));
  const server = createOutcomeLabServer({
    port: 0,
    housekeepingDatabaseFilePath: join(runtimeDirectory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: join(runtimeDirectory, 'inventory.sqlite'),
    householdShoppingListDatabaseFilePath: join(runtimeDirectory, 'shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: join(runtimeDirectory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: join(runtimeDirectory, 'gallery.sqlite'),
    galleryObjectRootPath: join(runtimeDirectory, 'gallery-objects'),
  });

  try {
    await server.start();
    const homeResponse = await fetch(`${server.baseUrl}/`);
    const home = await homeResponse.text();
    assert.equal(homeResponse.status, 200);
    assert.match(home, /href="\/inventory-shopping" data-testid="inventory-shopping-entry"/);
    assert.match(home, /Inventory &amp; Shopping/);

    const inventoryShopping = await fetch(`${server.baseUrl}/inventory-shopping`);
    assert.equal(inventoryShopping.status, 200);
    assert.match(await inventoryShopping.text(), /<title>庫存與採購清單<\/title>/);

    const inventory = await fetch(`${server.baseUrl}/inventory`);
    assert.equal(inventory.status, 200);
    assert.match(await inventory.text(), /data-testid="household-inventory-page"/);

    const shoppingList = await fetch(`${server.baseUrl}/shopping-list`);
    assert.equal(shoppingList.status, 200);
    assert.match(await shoppingList.text(), /data-testid="household-shopping-list-page"/);

    const rootPackage = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as {
      readonly scripts: Readonly<Record<string, string>>;
    };
    assert.equal(
      rootPackage.scripts['demo:inventory-shopping'],
      'npm run demo --workspace @family-platform/inventory-shopping',
    );
    assert.equal(
      rootPackage.scripts['demo:inventory-shopping:family-home'],
      'PORT=4174 npm run demo:accounting-outcomes --workspace @family-platform/migration',
    );
  } finally {
    await server.stop();
    rmSync(runtimeDirectory, { recursive: true, force: true });
  }
});

test('rehearsal: /inventory items reach /inventory-shopping with location and expiry, and a re-run adds nothing', async () => {
  const runtimeDirectory = mkdtempSync(join(tmpdir(), 'inventory-shopping-rehearsal-'));
  const now = Date.parse('2026-12-25T12:00:00Z');
  const householdId = 'synthetic-household';
  const source = new SqliteHouseholdInventoryRepository(join(runtimeDirectory, 'inventory.sqlite'));
  const target = new SqliteInventoryShoppingRepository(join(runtimeDirectory, 'inventory-shopping.sqlite'));
  try {
    const sourceService = createHouseholdInventoryService({ repository: source, clock: { now: () => now } });
    for (const item of [
      { name: '牛奶', location: '冰箱', quantity: 2, minimumQuantity: 1, expiresOn: '2026-12-27' },
      { name: '白米', location: '儲藏室', quantity: 5, minimumQuantity: 1 },
      { name: '電池', quantity: 0, minimumQuantity: 1 },
    ]) {
      assert.equal(sourceService.createItem({ subjectId: 'parent', householdId }, item).status, 'success');
    }

    const records = source.listItems(householdId);
    const plan = planCanonicalMigration({
      direction: 'household-surfaces-to-inventory-shopping',
      householdId,
      policy: { defaultUnit: '個', deriveRestockTo: record => record.minimumQuantity + 1 },
      householdInventory: records,
    });
    assert.deepEqual(plan.issues, [], 'nothing is lost, so nothing needs acknowledging');

    const sink = createRepositoryCanonicalMigrationSink(target);
    const first = rehearseCanonicalMigration(plan, sink);
    assert.deepEqual([first.inserted, first.conflicts], [3, []]);
    const describe = (items: readonly { name: string; location?: string; expiresOn?: string }[]) =>
      items.map(({ name, location, expiresOn }) => [name, location, expiresOn])
        .sort(([a], [b]) => String(a).localeCompare(String(b)));
    const migrated = () => target.transaction(tx => tx.listInventoryItems(householdId));
    assert.deepEqual(describe(migrated()), describe(records));

    // Viewing the page adds low-stock requests; the re-run still adds nothing.
    const app = await startInventoryShoppingServer({ householdId, repository: target, clock: { now: () => now }, port: 0 });
    try {
      const page = await (await fetch(`${app.baseUrl}/inventory-shopping`)).text();
      assert.match(page, /data-testid="expiry-alert"[^>]*>[\s\S]*?<strong>牛奶<\/strong>[\s\S]*?冰箱[\s\S]*?2026-12-27/);
      const before = migrated();
      const second = rehearseCanonicalMigration(plan, sink);
      assert.deepEqual([second.inserted, second.skippedIdentical, second.conflicts], [0, 3, []]);
      assert.deepEqual(migrated(), before);
    } finally {
      await app.close();
    }
  } finally {
    source.close();
    target.close();
    rmSync(runtimeDirectory, { recursive: true, force: true });
  }
});
