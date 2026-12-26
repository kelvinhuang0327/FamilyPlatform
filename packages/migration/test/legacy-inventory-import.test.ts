import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { SqliteInventoryShoppingRepository, startInventoryShoppingServer } from '@family-platform/inventory-shopping';
import { runLegacyImportCli } from '../../inventory-shopping/src/legacy-import-cli.js';
import {
  DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH,
  SqliteHouseholdInventoryRepository,
  createHouseholdInventoryService,
} from '../src/household-inventory/index.js';
import {
  DEFAULT_HOUSEHOLD_SHOPPING_LIST_DATABASE_FILE_PATH,
  SqliteHouseholdShoppingListRepository,
  createHouseholdShoppingListService,
} from '../src/household-shopping-list/index.js';

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

test('data typed into /inventory and /shopping-list is found, moved and shown on /inventory-shopping', async t => {
  const root = mkdtempSync(join(tmpdir(), 'legacy-inventory-import-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const now = Date.parse('2026-12-26T12:00:00Z');
  const clock = { now: () => now };
  // The old pages write below the directory their server runs in, which is this package.
  const inventoryPath = join(root, 'packages', 'migration', relative(process.cwd(), DEFAULT_HOUSEHOLD_INVENTORY_DATABASE_FILE_PATH));
  const shoppingPath = join(root, 'packages', 'migration', relative(process.cwd(), DEFAULT_HOUSEHOLD_SHOPPING_LIST_DATABASE_FILE_PATH));
  const targetPath = join(root, '.runtime', 'inventory-shopping', 'inventory-shopping.sqlite');
  for (const path of [inventoryPath, shoppingPath, targetPath]) mkdirSync(dirname(path), { recursive: true });

  const actor = { subjectId: 'parent', householdId: 'household-1' };
  const oldInventory = new SqliteHouseholdInventoryRepository(inventoryPath);
  const oldShopping = new SqliteHouseholdShoppingListRepository(shoppingPath, inventoryPath);
  const inventoryService = createHouseholdInventoryService({ repository: oldInventory, clock });
  const shoppingService = createHouseholdShoppingListService({ repository: oldShopping, inventoryService, clock });
  const milk = inventoryService.createItem(actor, { name: '牛奶', location: '冰箱', quantity: 1, minimumQuantity: 3, expiresOn: '2026-12-28' });
  assert.ok(milk.status === 'success');
  assert.equal(inventoryService.createItem(actor, { name: '白米', quantity: 5, minimumQuantity: 1 }).status, 'success');
  assert.equal(shoppingService.addInventoryItem(actor, milk.value.id).status, 'success');
  assert.equal(shoppingService.addManualItem(actor, '生日蛋糕', 1).status, 'success');
  oldInventory.close();
  oldShopping.close();
  new SqliteInventoryShoppingRepository(targetPath).close();

  const run = (...args: string[]): string => {
    const lines: string[] = [];
    assert.equal(runLegacyImportCli(args, line => lines.push(line), { root }), 0, lines.join('\n'));
    return lines.join('\n');
  };
  const files = [inventoryPath, shoppingPath, targetPath];
  const hashes = files.map(sha256);
  const preview = run();
  assert.match(preview, /會新增 4 筆｜會合併 0 筆｜會略過 0 筆｜要你決定 0 筆/);
  assert.deepEqual(files.map(sha256), hashes);
  assert.match(run('--apply', /--apply (\w+)/.exec(preview)![1]!), /已新增 4 筆/);
  assert.deepEqual(files.slice(0, 2).map(sha256), hashes.slice(0, 2));
  assert.match(run(), /會新增 0 筆｜會合併 0 筆｜會略過 4 筆/);

  // The standalone page opens the household the data was moved into, without any option.
  const app = await startInventoryShoppingServer({ databaseFilePath: targetPath, clock, port: 0 });
  try {
    const page = await (await fetch(`${app.baseUrl}/inventory-shopping`)).text();
    assert.match(page, /data-testid="expiry-alert"[^>]*>[\s\S]*?<strong>牛奶<\/strong>[\s\S]*?冰箱[\s\S]*?2026-12-28/);
    for (const name of ['白米', '生日蛋糕']) assert.ok(page.includes(name), `${name} is on the page`);
    assert.match(page, /待購買 2 筆/);
  } finally {
    await app.close();
  }
});
