import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

test('export/encryption status: stored payloads are plaintext JSON in an unencrypted SQLite file', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // backup/restore drill: pin the current export/encryption status. There is
  // still no defined export format and no encryption at rest; what is
  // verified is only that a future export can read the stored payloads as
  // plain JSON. If encryption or a real export format lands, this test
  // should fail and the runbook must be updated in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databaseFilePath = join(directory, 'inventory-shopping.sqlite');

  let counter = 0;
  const repository = new SqliteInventoryShoppingRepository(databaseFilePath);
  const service = createInventoryShoppingService({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `export-item-${++counter}`,
  });
  service.createInventoryItem({
    householdId: 'home-a', name: 'Rice', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3,
  });
  service.createManualShoppingItem({
    householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
  });
  const workspace = service.getWorkspace({ householdId: 'home-a' });
  repository.close();

  // No encryption at rest: the closed file is a plain SQLite database.
  const header = readFileSync(databaseFilePath).subarray(0, 16).toString('utf8');
  assert.equal(header, 'SQLite format 3\0');

  // Export-readiness only: every stored payload parses as a JSON object
  // carrying its household and name, so an export reader needs no key or
  // proprietary decoder. This does not define an export format.
  const readOnly = new DatabaseSync(databaseFilePath, { readOnly: true });
  try {
    const payloadNames = (table: string): string[] => readOnly
      .prepare(`SELECT payload FROM ${table} ORDER BY entry_order`)
      .all()
      .map((row) => {
        const payload = JSON.parse((row as { payload: string }).payload) as {
          householdId?: unknown;
          name?: unknown;
        };
        assert.equal(payload.householdId, 'home-a');
        assert.equal(typeof payload.name, 'string');
        return payload.name as string;
      });
    assert.deepEqual(payloadNames('pantry_inventory_items'), ['Rice']);
    assert.deepEqual(payloadNames('shopping_list_items'), ['Rice', 'Dish soap']);
  } finally {
    readOnly.close();
  }

  // The workspace view itself is JSON round-trippable without loss.
  assert.deepEqual(JSON.parse(JSON.stringify(workspace)), workspace);
});

test('automated-backup primitive: VACUUM INTO snapshots a restorable copy while the store stays open', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // closed-file backup/restore drill and the plaintext-JSON pin: an
  // automated backup job would need a consistent copy without stopping
  // the server. This pins only that SQLite's VACUUM INTO provides one
  // while the repository connection is open; the app still has no
  // scheduler, retention, or off-site copy.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const backupPath = join(directory, 'inventory-shopping.online-backup.sqlite');

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `online-backup-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createInventoryItem({
      householdId: 'home-a', name: 'Rice', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3,
    });
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const atBackup = liveService.getWorkspace({ householdId: 'home-a' });

    // Snapshot from a second connection; the live store is never closed.
    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${backupPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }

    const integrity = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }

    const backupRepository = new SqliteInventoryShoppingRepository(backupPath);
    try {
      const backupService = createInventoryShoppingService(dependencies(backupRepository));
      assert.deepEqual(backupService.getWorkspace({ householdId: 'home-a' }), atBackup);
    } finally {
      backupRepository.close();
    }

    // Point-in-time, not a live view: later live writes do not leak in.
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Tea', unit: 'boxes', quantity: 1,
    });
    assert.equal(liveService.getWorkspace({ householdId: 'home-a' }).neededCount, 3);
    const reopenedBackup = new SqliteInventoryShoppingRepository(backupPath);
    try {
      const reopenedService = createInventoryShoppingService(dependencies(reopenedBackup));
      assert.deepEqual(reopenedService.getWorkspace({ householdId: 'home-a' }), atBackup);
    } finally {
      reopenedBackup.close();
    }
  } finally {
    liveRepository.close();
  }
});
