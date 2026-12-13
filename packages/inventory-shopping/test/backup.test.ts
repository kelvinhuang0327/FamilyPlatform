import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  backupInventoryShoppingStore, restoreInventoryShoppingSnapshot, verifyInventoryShoppingSnapshot,
} from '../src/backup.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';

const workspace = (t: { after: (fn: () => void) => void }): string => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-backup-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const seed = (path: string) => {
  let counter = 0;
  const repository = new SqliteInventoryShoppingRepository(path);
  const service = createInventoryShoppingService({ repository, clock: { now: () => 1_000 }, idGenerator: () => `item-${++counter}` });
  service.createInventoryItem({ householdId: 'home-a', name: 'Rice', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3 });
  service.createManualShoppingItem({ householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1 });
  return { repository, service };
};

const at = (iso: string) => ({ now: () => new Date(iso) });

test('backup while the store is open, then restore to a new path, round-trips the workspace', (t) => {
  const directory = workspace(t);
  const live = seed(join(directory, 'live.sqlite'));
  t.after(() => live.repository.close());
  const before = live.service.getWorkspace({ householdId: 'home-a' });

  const { snapshotPath, removedSnapshots } = backupInventoryShoppingStore(
    join(directory, 'live.sqlite'), join(directory, 'backups'), at('2026-12-12T08:00:00.000Z'),
  );
  assert.equal(snapshotPath, join(directory, 'backups', 'inventory-shopping-20261212T080000000Z.sqlite'));
  assert.deepEqual(removedSnapshots, []);
  assert.deepEqual(readdirSync(join(directory, 'backups')), ['inventory-shopping-20261212T080000000Z.sqlite']);

  // Writes after the snapshot stay out of it.
  live.service.createManualShoppingItem({ householdId: 'home-a', name: 'Tea', unit: 'boxes', quantity: 1 });

  const restoredPath = join(directory, 'restored', 'store.sqlite');
  restoreInventoryShoppingSnapshot(snapshotPath, restoredPath);
  const restored = new SqliteInventoryShoppingRepository(restoredPath);
  t.after(() => restored.close());
  const restoredService = createInventoryShoppingService({ repository: restored, clock: { now: () => 1_000 }, idGenerator: () => 'new-1' });
  assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), before);
  restoredService.createManualShoppingItem({ householdId: 'home-a', name: 'Milk', unit: 'cartons', quantity: 1 });
});

test('retention keeps the newest snapshots and ignores unrelated files', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const backups = join(directory, 'backups');
  writeFileSync(join(directory, 'notes.txt'), '');
  const days = ['01', '02', '03', '04'];
  const results = days.map(day => backupInventoryShoppingStore(
    join(directory, 'live.sqlite'), backups, { keep: 2, ...at(`2026-12-${day}T00:00:00.000Z`) },
  ));
  assert.deepEqual(results.map(result => result.removedSnapshots.length), [0, 0, 1, 1]);
  assert.deepEqual(readdirSync(backups).sort(), [
    'inventory-shopping-20261203T000000000Z.sqlite',
    'inventory-shopping-20261204T000000000Z.sqlite',
  ]);
});

test('a mirror directory gets the same verified snapshot and the same retention', (t) => {
  const directory = workspace(t);
  const livePath = join(directory, 'live.sqlite');
  seed(livePath).repository.close();
  const mirror = join(directory, 'synced', 'family-backups');
  const results = ['01', '02', '03'].map(day => backupInventoryShoppingStore(
    livePath, join(directory, 'backups'), { keep: 2, mirrorDirectory: mirror, ...at(`2026-12-${day}T00:00:00.000Z`) },
  ));
  assert.equal(results[2]!.mirrorSnapshotPath, join(mirror, 'inventory-shopping-20261203T000000000Z.sqlite'));
  assert.deepEqual(readdirSync(mirror).sort(), readdirSync(join(directory, 'backups')).sort());
  assert.equal(results[2]!.removedSnapshots.length, 2);
  verifyInventoryShoppingSnapshot(results[2]!.mirrorSnapshotPath!);

  // An unwritable mirror keeps the local snapshot and says so.
  writeFileSync(join(directory, 'not-a-dir'), '');
  assert.throws(
    () => backupInventoryShoppingStore(livePath, join(directory, 'backups'), { mirrorDirectory: join(directory, 'not-a-dir'), ...at('2026-12-04T00:00:00.000Z') }),
    /local snapshot was saved/,
  );
  assert.ok(existsSync(join(directory, 'backups', 'inventory-shopping-20261204T000000000Z.sqlite')));
});

test('invalid inputs fail with a public message and leave nothing behind', async (t) => {
  const directory = workspace(t);
  const livePath = join(directory, 'live.sqlite');
  seed(livePath).repository.close();
  const backups = join(directory, 'backups');
  const cases: Array<[string, () => void, RegExp]> = [
    ['missing store', () => backupInventoryShoppingStore(join(directory, 'nope.sqlite'), backups), /does not exist/],
    ['keep 0', () => backupInventoryShoppingStore(livePath, backups, { keep: 0 }), /positive integer/],
    ['keep 1.5', () => backupInventoryShoppingStore(livePath, backups, { keep: 1.5 }), /positive integer/],
    ['not sqlite', () => { writeFileSync(join(directory, 'junk.sqlite'), 'junk'); verifyInventoryShoppingSnapshot(join(directory, 'junk.sqlite')); }, /not a valid/],
    ['restore over existing', () => {
      const { snapshotPath } = backupInventoryShoppingStore(livePath, backups, at('2026-12-12T00:00:00.000Z'));
      restoreInventoryShoppingSnapshot(snapshotPath, livePath);
    }, /already exists/],
    ['same timestamp twice', () => backupInventoryShoppingStore(livePath, backups, at('2026-12-12T00:00:00.000Z')), /already exists/],
  ];
  for (const [name, run, message] of cases) assert.throws(run, message, name);
  assert.ok(readdirSync(backups).every(name => !name.endsWith('.partial')));
  assert.ok(!existsSync(`${livePath}.partial`));
});

test('CLI backs up and restores', (t) => {
  const directory = workspace(t);
  const livePath = join(directory, 'live.sqlite');
  seed(livePath).repository.close();
  const cli = fileURLToPath(new URL('../src/backup-cli.ts', import.meta.url));
  const run = (...args: string[]) => execFileSync(process.execPath, ['--import', 'tsx', cli, ...args], { encoding: 'utf8' });
  const snapshot = /Snapshot: (.+)/.exec(run('backup', '--db', livePath, '--dir', join(directory, 'backups'), '--keep', '3'))?.[1];
  assert.ok(snapshot !== undefined && existsSync(snapshot));
  run('restore', snapshot, join(directory, 'restored.sqlite'));
  assert.ok(existsSync(join(directory, 'restored.sqlite')));
  const mirrored = /Mirror: (.+)/.exec(run('backup', '--db', livePath, '--dir', join(directory, 'backups'), '--mirror', join(directory, 'mirror')))?.[1];
  assert.ok(mirrored !== undefined && existsSync(mirrored));
});
