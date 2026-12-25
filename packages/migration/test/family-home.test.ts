import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import {
  createOutcomeLabServer,
} from '../src/index.js';
import { renderFamilyHomePage } from '../src/family-home.js';

const temporaryRuntimeDirectories: string[] = [];

const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    const stats = fs.statSync(directory);
    process.stderr.write(
      `FP2_TEST_TMP_DIR=${directory} MODE=${(stats.mode & 0o777).toString(8)} UID=${stats.uid}\n`,
    );
  }
  return directory;
};

afterEach(() => {
  for (const directory of temporaryRuntimeDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Family Home exposes the current product areas and every entry reaches an existing route', async () => {
  const directory = traceTestDirectory(
    fs.mkdtempSync(path.join(tmpdir(), 'fp2-b043-family-home-')),
  );
  temporaryRuntimeDirectories.push(directory);
  const server = createOutcomeLabServer({
    port: 0,
    housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: path.join(directory, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: path.join(directory, 'shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: path.join(directory, 'gallery.sqlite'),
    galleryObjectRootPath: path.join(directory, 'gallery-objects'),
  });
  const started = await server.start();

  try {
    const homeResponse = await fetch(`${server.baseUrl}/`);
    const home = await homeResponse.text();
    assert.equal(homeResponse.status, 200);
    assert.match(homeResponse.headers.get('content-type') ?? '', /text\/html/);
    assert.match(home, /data-testid="family-home"/);
    assert.match(home, /Family Platform/);
    assert.match(home, /Housekeeping/);
    assert.match(home, /Kids Zone/);
    assert.match(home, /Mission Flow/);
    assert.match(home, /Accounting/);
    assert.match(home, /Gallery/);
    assert.match(home, /Inventory &amp; Shopping/);

    const homeLinks = [...home.matchAll(/href="([^"]+)" data-testid="[^"]+-entry"/g)]
      .map(match => match[1]!);
    assert.deepEqual(homeLinks, [
      '/housekeeping',
      '/kids-zone',
      '/mission',
      '/accounting',
      '/gallery',
      '/inventory-shopping',
      '/inventory',
      '/shopping-list',
    ]);

    for (const route of [
      ...homeLinks,
      '/kids-zone/game/story',
      '/kids-zone/game/color-match',
      '/kids-zone/game/shape-match',
    ]) {
      const response = await fetch(`${server.baseUrl}${route}`);
      assert.equal(response.status, 200, route);
      assert.match(response.headers.get('content-type') ?? '', /text\/html/, route);
    }

    const housekeeping = await fetch(`${server.baseUrl}/housekeeping`);
    assert.match(await housekeeping.text(), /href="\/"/);
    const kidsZone = await fetch(`${server.baseUrl}/kids-zone`);
    assert.match(await kidsZone.text(), /href="\/"/);
    const mission = await fetch(`${server.baseUrl}/mission`);
    assert.match(await mission.text(), /href="\/"/);
    const accounting = await fetch(`${server.baseUrl}/accounting`);
    assert.equal(accounting.status, 200);
    assert.match(await accounting.text(), /data-testid="accounting-page"/);
    const inventoryShopping = await fetch(`${server.baseUrl}/inventory-shopping`);
    assert.equal(inventoryShopping.status, 200);
    assert.match(await inventoryShopping.text(), /data-testid="inventory-create-form"/);

    const unknown = await fetch(`${server.baseUrl}/not-a-family-route`);
    assert.equal(unknown.status, 404);
    assert.match(unknown.headers.get('content-type') ?? '', /application\/json/);
  } finally {
    await server.stop();
    assert.equal(started.host, '127.0.0.1');
  }
});

test('Family Home renderer keeps the navigation contract independent of the server', () => {
  const page = renderFamilyHomePage();
  assert.match(page, /href="\/housekeeping"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.match(page, /href="\/mission"/);
  assert.match(page, /href="\/accounting"/);
  assert.match(page, /href="\/inventory-shopping"/);
  // Only the main inventory page carries the badge.
  assert.deepEqual(
    [...page.matchAll(/data-testid="([^"]+)-badge">([^<]+)</g)].map(match => [match[1], match[2]]),
    [['inventory-shopping-entry', 'Main inventory page']],
  );
  assert.doesNotMatch(page, /rewards|history|pdf|parental/i);
});
