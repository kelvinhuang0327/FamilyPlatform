import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { startInventoryShoppingServer } from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';

// These tests pin the demo boundary documented in
// docs/runbooks/inventory-shopping-product-boundary.md. If one starts
// failing because the boundary moved (auth added, per-request household,
// schema policy changed), update the doc in the same change.

test('default server binds loopback and serves without authentication', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const app = await startInventoryShoppingServer({
    port: 0,
    databaseFilePath: join(directory, 'inventory-shopping.sqlite'),
  });
  try {
    assert.match(app.baseUrl, /^http:\/\/127\.0\.0\.1:\d+$/);
    const health = await fetch(`${app.baseUrl}/healthz`);
    assert.equal(health.status, 200);
    const page = await fetch(`${app.baseUrl}/inventory-shopping`);
    assert.equal(page.status, 200);
  } finally {
    await app.close();
  }
});

test('request-supplied household values are ignored; writes belong to the fixed household', async () => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  const app = await startInventoryShoppingServer({
    householdId: 'home-a',
    repository,
    port: 0,
  });
  try {
    const response = await fetch(`${app.baseUrl}/inventory-shopping/items?householdId=home-b`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        name: 'Rice',
        unit: 'bag',
        quantity: '1',
        householdId: 'home-b',
      }),
      redirect: 'manual',
    });
    assert.equal(response.status, 303);

    const service = createInventoryShoppingService({ repository });
    assert.equal(service.getWorkspace({ householdId: 'home-a' }).neededCount, 1);
    assert.equal(service.getWorkspace({ householdId: 'home-b' }).neededCount, 0);
  } finally {
    await app.close();
  }
});

test('an unknown schema version is rejected without rewriting the file', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databaseFilePath = join(directory, 'future.sqlite');
  const seeded = new DatabaseSync(databaseFilePath);
  seeded.exec('PRAGMA user_version = 99;');
  seeded.close();

  assert.throws(
    () => new SqliteInventoryShoppingRepository(databaseFilePath),
    /incompatible schema/i,
  );

  const reopened = new DatabaseSync(databaseFilePath, { readOnly: true });
  const row = reopened.prepare('PRAGMA user_version').get() as { user_version: number };
  assert.equal(row.user_version, 99);
  reopened.close();
});

test('backup/restore drill: a copied database file restores the workspace after the live file is lost', (t) => {
  // Promotion checklist item 4 (durability), minimal slice: with the store
  // closed, a plain file copy is a restorable backup. This pins that drill
  // only; it does not add automated backup, export, or encryption.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const backupPath = join(directory, 'inventory-shopping.backup.sqlite');

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `drill-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  const liveService = createInventoryShoppingService(dependencies(liveRepository));
  liveService.createInventoryItem({
    householdId: 'home-a', name: 'Rice', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3,
  });
  liveService.createManualShoppingItem({
    householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
  });
  const beforeBackup = liveService.getWorkspace({ householdId: 'home-a' });
  assert.equal(beforeBackup.lowStockCount, 1);
  assert.equal(beforeBackup.neededCount, 2);
  liveRepository.close();

  copyFileSync(livePath, backupPath);
  rmSync(livePath);
  assert.equal(existsSync(livePath), false);

  copyFileSync(backupPath, livePath);
  const restoredRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
    assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), beforeBackup);
    // The restored store is writable, not a read-only snapshot.
    restoredService.createManualShoppingItem({
      householdId: 'home-a', name: 'Tea', unit: 'boxes', quantity: 1,
    });
    assert.equal(restoredService.getWorkspace({ householdId: 'home-a' }).neededCount, 3);
  } finally {
    restoredRepository.close();
  }
});
