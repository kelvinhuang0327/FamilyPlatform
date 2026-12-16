import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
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

test('scheduler clock edges: fake-clock runs across day boundaries keep retention order, and duplicate or backwards ticks fail closed', (t) => {
  // A scheduler (promotion checklist item 4) would call the backup
  // command with whatever the wall clock says when it wakes: just
  // before and after midnight, after missed days, twice for the same
  // tick, or with the clock set backwards. Snapshot names are UTC
  // timestamps, so retention ordering must survive every boundary,
  // and a tick that is not strictly newer than the newest snapshot
  // must fail closed instead of pruning newer snapshots or returning
  // a path retention already deleted.
  const directory = workspace(t);
  const livePath = join(directory, 'live.sqlite');
  seed(livePath).repository.close();

  const boundaries: Array<{ name: string; ticks: string[]; kept: string[] }> = [
    {
      name: 'cross-midnight and cross-year',
      ticks: ['2026-12-31T23:59:59.999Z', '2027-01-01T00:00:00.000Z', '2027-01-01T00:00:00.001Z'],
      kept: ['inventory-shopping-20270101T000000000Z.sqlite', 'inventory-shopping-20270101T000000001Z.sqlite'],
    },
    {
      name: 'leap day',
      ticks: ['2028-02-28T23:59:59.999Z', '2028-02-29T00:00:00.000Z', '2028-03-01T00:00:00.000Z'],
      kept: ['inventory-shopping-20280229T000000000Z.sqlite', 'inventory-shopping-20280301T000000000Z.sqlite'],
    },
    {
      name: 'missed days coalesce into one newer snapshot',
      ticks: ['2026-12-31T23:00:00.000Z', '2027-01-03T00:00:00.000Z', '2027-01-04T00:00:00.000Z'],
      kept: ['inventory-shopping-20270103T000000000Z.sqlite', 'inventory-shopping-20270104T000000000Z.sqlite'],
    },
  ];
  for (const { name, ticks, kept } of boundaries) {
    const backups = join(directory, name.replaceAll(' ', '-'));
    const results = ticks.map(iso => backupInventoryShoppingStore(livePath, backups, { keep: 2, ...at(iso) }));
    assert.deepEqual(readdirSync(backups).sort(), kept, name);
    // The path handed back to the scheduler always exists afterwards.
    assert.ok(existsSync(results.at(-1)!.snapshotPath), name);
    verifyInventoryShoppingSnapshot(results.at(-1)!.snapshotPath);
  }

  // Duplicate and backwards ticks against an existing newest snapshot:
  // every attempt throws, the directory is byte-for-byte the same set
  // of snapshots afterwards, and no partial file is left behind.
  const backups = join(directory, 'backwards');
  for (const iso of ['2026-12-01T00:00:00.000Z', '2026-12-04T00:00:00.000Z']) {
    backupInventoryShoppingStore(livePath, backups, { keep: 2, ...at(iso) });
  }
  const before = readdirSync(backups).sort();
  const rejected: Array<{ name: string; iso: string; message: RegExp }> = [
    { name: 'duplicate tick', iso: '2026-12-04T00:00:00.000Z', message: /already exists/ },
    { name: 'one millisecond backwards', iso: '2026-12-03T23:59:59.999Z', message: /backwards clock/ },
    { name: 'between existing snapshots', iso: '2026-12-02T00:00:00.000Z', message: /backwards clock/ },
    { name: 'far past', iso: '2025-01-01T00:00:00.000Z', message: /backwards clock/ },
  ];
  for (const { name, iso, message } of rejected) {
    assert.throws(
      () => backupInventoryShoppingStore(livePath, backups, { keep: 2, ...at(iso) }),
      message,
      name,
    );
    assert.deepEqual(readdirSync(backups).sort(), before, name);
  }
  // The next strictly-newer tick still works and prunes normally.
  const recovered = backupInventoryShoppingStore(livePath, backups, { keep: 2, ...at('2026-12-05T00:00:00.000Z') });
  assert.ok(existsSync(recovered.snapshotPath));
  assert.deepEqual(readdirSync(backups).sort(), [
    'inventory-shopping-20261204T000000000Z.sqlite',
    'inventory-shopping-20261205T000000000Z.sqlite',
  ]);
});

test('overlapping runs: an in-flight partial file is never clobbered or deleted by backup, mirror, or restore', (t) => {
  // Two scheduler invocations can overlap (a slow run plus the next
  // tick, or a manual run during a scheduled one). Each run stages
  // through its own partial file and publishes without overwriting,
  // so a partial left by another in-flight run survives untouched
  // instead of failing this run or being deleted by its cleanup.
  const directory = workspace(t);
  const livePath = join(directory, 'live.sqlite');
  seed(livePath).repository.close();
  const backups = join(directory, 'backups');
  const mirror = join(directory, 'mirror');
  const iso = '2026-12-12T08:00:00.000Z';
  const snapshotName = 'inventory-shopping-20261212T080000000Z.sqlite';

  // Simulate another run mid-flight in both target directories.
  for (const dir of [backups, mirror]) {
    backupInventoryShoppingStore(livePath, dir, at('2026-12-11T08:00:00.000Z'));
    writeFileSync(join(dir, `${snapshotName}.partial`), 'other run in flight');
  }
  const result = backupInventoryShoppingStore(livePath, backups, { keep: 7, mirrorDirectory: mirror, ...at(iso) });
  assert.equal(result.snapshotPath, join(backups, snapshotName));
  verifyInventoryShoppingSnapshot(result.snapshotPath);
  verifyInventoryShoppingSnapshot(result.mirrorSnapshotPath!);
  for (const dir of [backups, mirror]) {
    // The other run's staging file is exactly as it was left.
    assert.deepEqual(readdirSync(dir).filter(name => name.endsWith('.partial')), [`${snapshotName}.partial`]);
    assert.equal(readFileSync(join(dir, `${snapshotName}.partial`), 'utf8'), 'other run in flight');
  }

  // A mirror that already holds this timestamp is never overwritten:
  // the local snapshot is kept and the failure says so.
  const laterName = 'inventory-shopping-20261213T080000000Z.sqlite';
  writeFileSync(join(mirror, laterName), 'mirror sentinel');
  assert.throws(
    () => backupInventoryShoppingStore(livePath, backups, { keep: 7, mirrorDirectory: mirror, ...at('2026-12-13T08:00:00.000Z') }),
    /local snapshot was saved/,
  );
  assert.ok(existsSync(join(backups, laterName)));
  assert.equal(readFileSync(join(mirror, laterName), 'utf8'), 'mirror sentinel');

  // Restore likewise stages privately and never overwrites its target.
  const restoredPath = join(directory, 'restored.sqlite');
  writeFileSync(`${restoredPath}.partial`, 'other restore in flight');
  restoreInventoryShoppingSnapshot(result.snapshotPath, restoredPath);
  verifyInventoryShoppingSnapshot(restoredPath);
  assert.equal(readFileSync(`${restoredPath}.partial`, 'utf8'), 'other restore in flight');
});
