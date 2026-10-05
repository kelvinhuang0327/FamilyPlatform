import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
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
    assert.match(await inventoryShopping.text(), /<title>Inventory &amp; Shopping List<\/title>/);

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
