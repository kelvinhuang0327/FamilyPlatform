import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { backupInventoryShoppingStore, exportInventoryShoppingStore } from '../src/backup.js';
import {
  backupEncryptedInventoryShoppingStore, createInMemoryBackupKeychain, decryptBackupPayload,
  drillEncryptedRestore, encryptBackupPayload, inspectBackupBytes, inspectBackupFile,
  restoreEncryptedInventoryShoppingBackup, retirePlaintextBackups, rewrapEncryptedBackupPassphrase,
} from '../src/encrypted-backup.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';

const PASSPHRASE = 'family-platform-test-passphrase';
const workspace = (t: { after: (fn: () => void) => void }): string => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-encrypted-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};
const seed = (path: string) => {
  let counter = 0;
  const repository = new SqliteInventoryShoppingRepository(path);
  const service = createInventoryShoppingService({
    repository, clock: { now: () => 1_000 }, idGenerator: () => `item-${++counter}`,
  });
  service.createInventoryItem({
    householdId: 'home-a', name: 'SecretRiceXYZ', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3,
  });
  return { repository, service };
};
const at = (iso: string) => ({ now: () => new Date(iso) });

test('dual wrap: keychain alone and passphrase alone each decrypt; envelope is not plaintext', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const keychain = createInMemoryBackupKeychain();
  const { snapshotPath } = backupEncryptedInventoryShoppingStore(
    join(directory, 'live.sqlite'), join(directory, 'backups'),
    { passphrase: PASSPHRASE, keychain, ...at('2026-12-17T08:00:00.000Z') },
  );
  assert.match(snapshotPath, /inventory-shopping-20261217T080000000Z\.sqlite\.fpenc$/);
  // No plaintext snapshot or partial is left behind.
  assert.deepEqual(readdirSync(join(directory, 'backups')), ['inventory-shopping-20261217T080000000Z.sqlite.fpenc']);

  const bytes = readFileSync(snapshotPath);
  assert.ok(!bytes.includes(Buffer.from('SQLite format 3')));
  assert.ok(!bytes.includes(Buffer.from('SecretRiceXYZ')));
  assert.ok(!bytes.includes(Buffer.from(PASSPHRASE)));
  const info = inspectBackupFile(snapshotPath);
  assert.deepEqual(
    { encrypted: info.encrypted, kind: info.kind, wraps: info.wraps },
    { encrypted: true, kind: 'sqlite-snapshot', wraps: ['keychain', 'passphrase'] },
  );

  // Either credential alone restores an identical store (drill both paths).
  for (const [label, credentials] of [
    ['keychain', { keychain }],
    ['passphrase', { passphrase: PASSPHRASE }],
  ] as const) {
    const drill = drillEncryptedRestore(
      snapshotPath, join(directory, `drill-${label}`), credentials, at('2026-12-17T09:00:00.000Z'),
    );
    assert.equal(drill.inventoryCount, 1, label);
    assert.deepEqual(drill.households, ['home-a'], label);
    const restored = exportInventoryShoppingStore(drill.restoredPath);
    assert.equal(restored.inventory[0]?.name, 'SecretRiceXYZ', label);
  }
});

test('wrong passphrase/key and tampering fail closed with no partial plaintext', async (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const keychain = createInMemoryBackupKeychain();
  const { snapshotPath } = backupEncryptedInventoryShoppingStore(
    join(directory, 'live.sqlite'), join(directory, 'backups'),
    { passphrase: PASSPHRASE, keychain, ...at('2026-12-17T08:00:00.000Z') },
  );
  const envelope = JSON.parse(readFileSync(snapshotPath, 'utf8')) as Record<string, unknown>;
  const flip = (value: string): string => {
    const bytes = Buffer.from(value, 'base64');
    bytes[0] = bytes[0]! ^ 0xff;
    return bytes.toString('base64');
  };
  const tampered = (mutate: (copy: Record<string, unknown>) => void): Buffer => {
    const copy = JSON.parse(JSON.stringify(envelope)) as Record<string, unknown>;
    mutate(copy);
    return Buffer.from(JSON.stringify(copy));
  };
  const wrongKeychain = createInMemoryBackupKeychain({ 'inventory-shopping-backup-v1': Buffer.alloc(32, 7) });
  const cases: ReadonlyArray<readonly [string, () => unknown]> = [
    ['wrong passphrase', () => decryptBackupPayload(readFileSync(snapshotPath), { passphrase: 'wrong-passphrase-entirely' })],
    ['wrong keychain key', () => decryptBackupPayload(readFileSync(snapshotPath), { keychain: wrongKeychain })],
    ['no credentials', () => decryptBackupPayload(readFileSync(snapshotPath), {})],
    ['empty keychain', () => decryptBackupPayload(readFileSync(snapshotPath), { keychain: createInMemoryBackupKeychain() })],
    ['tampered payload', () => decryptBackupPayload(tampered(c => { c.payload = flip(c.payload as string); }), { passphrase: PASSPHRASE })],
    ['tampered header kind', () => decryptBackupPayload(tampered(c => { c.kind = 'export-json'; }), { passphrase: PASSPHRASE })],
    ['tampered createdAt', () => decryptBackupPayload(tampered(c => { c.createdAt = '2020-01-01T00:00:00.000Z'; }), { keychain })],
    ['tampered keychain wrap', () => decryptBackupPayload(tampered(c => {
      (c.wraps as Array<Record<string, unknown>>)[0]!.wrappedDek =
        flip((c.wraps as Array<Record<string, unknown>>)[0]!.wrappedDek as string);
    }), { keychain })],
    ['hostile scrypt params', () => decryptBackupPayload(tampered(c => {
      (c.wraps as Array<Record<string, unknown>>)[1]!.N = 2 ** 30;
    }), { passphrase: PASSPHRASE })],
    ['unknown version', () => decryptBackupPayload(tampered(c => { c.version = 99; }), { passphrase: PASSPHRASE })],
    ['plaintext is not an envelope', () => decryptBackupPayload(readFileSync(join(directory, 'live.sqlite')), { passphrase: PASSPHRASE })],
  ];
  for (const [label, run] of cases) {
    await t.test(label, () => assert.throws(run, /could not be decrypted|refusing/));
  }

  // File-level: a failed restore leaves neither target nor partial behind.
  const target = join(directory, 'restored.sqlite');
  assert.throws(
    () => restoreEncryptedInventoryShoppingBackup(snapshotPath, target, { passphrase: 'wrong-passphrase-entirely' }),
    /could not be decrypted/,
  );
  assert.equal(existsSync(target), false);
  assert.deepEqual(readdirSync(directory).filter(name => name.includes('.partial')), []);
});

test('inspect classifies plaintext snapshot and export as NOT encrypted', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  assert.deepEqual(inspectBackupFile(join(directory, 'live.sqlite')),
    { encrypted: false, kind: 'plaintext-sqlite' });
  const exportBytes = Buffer.from(JSON.stringify(exportInventoryShoppingStore(join(directory, 'live.sqlite'))));
  assert.deepEqual(inspectBackupBytes(exportBytes), { encrypted: false, kind: 'plaintext-export' });
  assert.deepEqual(inspectBackupBytes(Buffer.from('hello')), { encrypted: false, kind: 'unknown' });
});

test('retention and mirror apply to encrypted snapshots', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const keychain = createInMemoryBackupKeychain();
  const options = { passphrase: PASSPHRASE, keychain, keep: 2, mirrorDirectory: join(directory, 'mirror') };
  for (const day of ['01', '02', '03']) {
    backupEncryptedInventoryShoppingStore(
      join(directory, 'live.sqlite'), join(directory, 'backups'),
      { ...options, ...at(`2026-12-${day}T08:00:00.000Z`) },
    );
  }
  const expected = [
    'inventory-shopping-20261202T080000000Z.sqlite.fpenc',
    'inventory-shopping-20261203T080000000Z.sqlite.fpenc',
  ];
  assert.deepEqual(readdirSync(join(directory, 'backups')).sort(), expected);
  assert.deepEqual(readdirSync(join(directory, 'mirror')).sort(), expected);
  // Mirror copy opens with the passphrase alone (off-site recovery).
  const mirrorBytes = readFileSync(join(directory, 'mirror', expected[1]!));
  assert.equal(decryptBackupPayload(mirrorBytes, { passphrase: PASSPHRASE }).kind, 'sqlite-snapshot');
});

test('retire-plaintext converts, verifies, then removes plaintext; failure leaves it untouched', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const backups = join(directory, 'backups');
  const { snapshotPath } = backupInventoryShoppingStore(
    join(directory, 'live.sqlite'), backups, at('2026-12-10T08:00:00.000Z'),
  );
  const exportPath = join(backups, 'inventory-shopping-export-20261210T090000000Z.json');
  writeFileSync(exportPath, `${JSON.stringify(exportInventoryShoppingStore(join(directory, 'live.sqlite')))}\n`);
  writeFileSync(join(backups, 'notes.txt'), 'keep me');

  const keychain = createInMemoryBackupKeychain();
  const result = retirePlaintextBackups(backups, { passphrase: PASSPHRASE, keychain });
  assert.equal(result.converted.length, 2);
  assert.equal(result.removedPlaintext.length, 2);
  assert.deepEqual(readdirSync(backups).sort(), [
    'inventory-shopping-20261210T080000000Z.sqlite.fpenc',
    'inventory-shopping-export-20261210T090000000Z.json.fpenc',
    'notes.txt',
  ]);
  assert.equal(existsSync(snapshotPath), false);
  // Converted snapshot drills clean with the passphrase alone.
  const drill = drillEncryptedRestore(
    join(backups, 'inventory-shopping-20261210T080000000Z.sqlite.fpenc'),
    join(directory, 'drill'), { passphrase: PASSPHRASE }, at('2026-12-17T09:00:00.000Z'),
  );
  assert.equal(drill.inventoryCount, 1);
  // Idempotent: nothing plaintext left to retire.
  assert.deepEqual(retirePlaintextBackups(backups, { passphrase: PASSPHRASE, keychain }),
    { converted: [], removedPlaintext: [] });

  // A pre-existing .fpenc that does not match its plaintext twin stops the
  // run and leaves the plaintext in place.
  const second = backupInventoryShoppingStore(
    join(directory, 'live.sqlite'), backups, at('2026-12-11T08:00:00.000Z'),
  );
  writeFileSync(`${second.snapshotPath}.fpenc`, encryptBackupPayload(Buffer.from('different bytes'), {
    kind: 'sqlite-snapshot', passphrase: PASSPHRASE, keychain,
  }));
  assert.throws(
    () => retirePlaintextBackups(backups, { passphrase: PASSPHRASE, keychain }),
    /does not match its plaintext twin/,
  );
  assert.equal(existsSync(second.snapshotPath), true);
});

test('passphrase rotation re-wraps the DEK without touching the payload', () => {
  const keychain = createInMemoryBackupKeychain();
  const envelope = encryptBackupPayload(Buffer.from('payload-bytes'), {
    kind: 'export-json', passphrase: PASSPHRASE, keychain,
  });
  const rotated = rewrapEncryptedBackupPassphrase(
    envelope, { passphrase: PASSPHRASE }, 'rotated-family-passphrase',
  );
  const before = JSON.parse(envelope.toString('utf8')) as Record<string, unknown>;
  const after = JSON.parse(rotated.toString('utf8')) as Record<string, unknown>;
  assert.equal(after.payload, before.payload);
  assert.deepEqual((after.wraps as unknown[])[0], (before.wraps as unknown[])[0]);
  assert.throws(() => decryptBackupPayload(rotated, { passphrase: PASSPHRASE }), /could not be decrypted/);
  assert.equal(
    decryptBackupPayload(rotated, { passphrase: 'rotated-family-passphrase' }).plaintext.toString(),
    'payload-bytes',
  );
  assert.equal(decryptBackupPayload(rotated, { keychain }).plaintext.toString(), 'payload-bytes');
  assert.throws(
    () => rewrapEncryptedBackupPassphrase(envelope, { passphrase: 'wrong-passphrase-entirely' }, 'rotated-family-passphrase'),
    /could not be decrypted/,
  );
});

test('short passphrase is refused at creation', () => {
  assert.throws(
    () => encryptBackupPayload(Buffer.from('x'), {
      kind: 'export-json', passphrase: 'short', keychain: createInMemoryBackupKeychain(),
    }),
    /at least 12 characters/,
  );
});

test('CLI inspect and restore-encrypted via passphrase prompt (stdin)', (t) => {
  const directory = workspace(t);
  seed(join(directory, 'live.sqlite')).repository.close();
  const keychain = createInMemoryBackupKeychain();
  const { snapshotPath } = backupEncryptedInventoryShoppingStore(
    join(directory, 'live.sqlite'), join(directory, 'backups'),
    { passphrase: PASSPHRASE, keychain, ...at('2026-12-17T08:00:00.000Z') },
  );
  const cli = fileURLToPath(new URL('../src/backup-cli.ts', import.meta.url));
  const tsx = fileURLToPath(new URL('../../../node_modules/.bin/tsx', import.meta.url));

  const inspected = execFileSync(tsx, [cli, 'inspect', snapshotPath], { encoding: 'utf8' });
  assert.match(inspected, /^Encrypted backup \(sqlite-snapshot/);
  const plain = spawnSync(tsx, [cli, 'inspect', join(directory, 'live.sqlite')], { encoding: 'utf8' });
  assert.equal(plain.status, 3);
  assert.match(plain.stdout, /^NOT encrypted \(plaintext-sqlite\)/);

  const target = join(directory, 'cli-restored.sqlite');
  const restored = spawnSync(tsx, [cli, 'restore-encrypted', '--passphrase', snapshotPath, target], {
    encoding: 'utf8', input: `${PASSPHRASE}\n`,
  });
  assert.equal(restored.status, 0, restored.stderr);
  assert.equal(exportInventoryShoppingStore(target).inventory[0]?.name, 'SecretRiceXYZ');

  const wrongTarget = join(directory, 'cli-wrong.sqlite');
  const wrong = spawnSync(tsx, [cli, 'restore-encrypted', '--passphrase', snapshotPath, wrongTarget], {
    encoding: 'utf8', input: 'wrong-passphrase-entirely\n',
  });
  assert.equal(wrong.status, 1);
  assert.equal(existsSync(wrongTarget), false);
});
