import assert from 'node:assert/strict';
import {
  createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync,
} from 'node:crypto';
import {
  chmodSync, closeSync, copyFileSync, existsSync, fsyncSync, linkSync, mkdtempSync,
  openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { exportInventoryShoppingStore, validateInventoryShoppingExport } from '../src/backup.js';
import { startInventoryShoppingServer } from '../src/http-server.js';
import {
  SCHEMA_VERSION, SqliteInventoryShoppingRepository, isSupportedSchemaVersion,
} from '../src/repository.js';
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

test('leaving loopback needs both a sign-in and TLS, and the refusal names what is missing', async () => {
  const resolveTrustedSession = (): undefined => undefined;
  const tls = { certFilePath: '/nonexistent/cert.pem', keyFilePath: '/nonexistent/key.pem' };
  const members = /--members-file/;
  const certificate = /--tls-cert/;
  const cases: Array<[string, Parameters<typeof startInventoryShoppingServer>[0], RegExp[], RegExp[]]> = [
    ['neither', {}, [members, certificate], []],
    ['TLS only', { tls }, [members], [certificate]],
    ['sign-in only', { resolveTrustedSession }, [certificate], [members]],
  ];
  // '' is how Node spells "every address".
  for (const host of ['0.0.0.0', '::', '', '192.168.1.10', 'family-mac.local']) {
    for (const [name, options, mentioned, absent] of cases) {
      const repository = new SqliteInventoryShoppingRepository(':memory:');
      await assert.rejects(startInventoryShoppingServer({ ...options, host, port: 0, repository }), (error: Error) => {
        assert.match(error.message, /拒絕啟動/, `${host} ${name}`);
        for (const pattern of mentioned) assert.match(error.message, pattern, `${host} ${name}`);
        for (const pattern of absent) assert.doesNotMatch(error.message, pattern, `${host} ${name}`);
        return true;
      }, `${host} ${name}`);
      repository.close();
    }
  }
});

test('F3: request-supplied household differing from the session is denied, nothing is written', async () => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  const app = await startInventoryShoppingServer({
    householdId: 'home-a',
    repository,
    port: 0,
  });
  try {
    const page = await (await fetch(`${app.baseUrl}/inventory-shopping`)).text();
    const csrfToken = page.match(/name="csrfToken" value="([^"]+)"/)?.[1];
    assert.ok(csrfToken, 'expected a CSRF token in the rendered forms');
    const response = await fetch(`${app.baseUrl}/inventory-shopping/items?householdId=home-b`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `inventory_shopping_csrf=${csrfToken}`,
      },
      body: new URLSearchParams({
        name: 'Rice',
        unit: 'bag',
        quantity: '1',
        householdId: 'home-b',
        csrfToken,
      }),
      redirect: 'manual',
    });
    assert.equal(response.status, 403);
    await response.text();

    const service = createInventoryShoppingService({ repository });
    assert.equal(service.getWorkspace({ householdId: 'home-a' }).neededCount, 0);
    assert.equal(service.getWorkspace({ householdId: 'home-b' }).neededCount, 0);
  } finally {
    await app.close();
  }
});

test('schema policy: versions 1 to 4 open, and any other version is rejected without rewriting the file', (t) => {
  assert.equal(SCHEMA_VERSION, 4);
  assert.deepEqual([0, 1, 2, 3, 4, 5].filter(isSupportedSchemaVersion), [1, 2, 3, 4]);

  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const version of [-1, 5, 99]) {
    const databaseFilePath = join(directory, `unknown${version}.sqlite`);
    const seeded = new DatabaseSync(databaseFilePath);
    seeded.exec(`PRAGMA user_version = ${version};`);
    seeded.close();

    assert.throws(
      () => new SqliteInventoryShoppingRepository(databaseFilePath),
      /incompatible schema/i,
    );

    const reopened = new DatabaseSync(databaseFilePath, { readOnly: true });
    const row = reopened.prepare('PRAGMA user_version').get() as { user_version: number };
    assert.equal(row.user_version, version);
    reopened.close();
  }
});

test('export policy: the store exports v3, and only v1 to v3 can be restored', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const databaseFilePath = join(directory, 'inventory-shopping.sqlite');
  new SqliteInventoryShoppingRepository(databaseFilePath).close();
  const data = exportInventoryShoppingStore(databaseFilePath);
  assert.equal(data.version, 3);
  for (const version of [1, 2, 3]) {
    assert.equal(validateInventoryShoppingExport({ ...data, version }).version, version);
  }
  for (const version of [0, 4, '1']) {
    assert.throws(() => validateInventoryShoppingExport({ ...data, version }), /unknown schema or version/);
  }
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

test('backup retention drill: timestamped snapshots prune to the newest two without touching live data', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // VACUUM INTO online-backup primitive: pin the retention half of an
  // automated backup in isolation. Sortable timestamped snapshot names
  // let a future scheduler keep the newest N and delete the rest; this
  // drill verifies that pruning the oldest snapshot leaves the live
  // store and the retained snapshots intact and restorable. The app
  // still has no scheduler, retention policy, or off-site copy — the
  // keep-count and naming here are test fixtures, not product policy.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const backupDir = mkdtempSync(join(directory, 'backups-'));

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `retention-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    const snapshot = (stamp: string) => {
      const path = join(backupDir, `inventory-shopping.${stamp}.sqlite`);
      const snapshotter = new DatabaseSync(livePath);
      try {
        snapshotter.exec(`VACUUM INTO '${path.replaceAll("'", "''")}'`);
      } finally {
        snapshotter.close();
      }
      return path;
    };

    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Rice', unit: 'bags', quantity: 1,
    });
    const firstPath = snapshot('20261211T010000Z');
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const secondPath = snapshot('20261211T020000Z');
    const atSecond = liveService.getWorkspace({ householdId: 'home-a' });
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Tea', unit: 'boxes', quantity: 1,
    });
    const thirdPath = snapshot('20261211T030000Z');
    const atThird = liveService.getWorkspace({ householdId: 'home-a' });
    assert.equal(atThird.neededCount, 3);

    // Retention: lexicographic order is chronological for these names,
    // so keeping the newest two is a sort plus a slice.
    const names = readdirSync(backupDir).sort();
    assert.deepEqual(names, [
      'inventory-shopping.20261211T010000Z.sqlite',
      'inventory-shopping.20261211T020000Z.sqlite',
      'inventory-shopping.20261211T030000Z.sqlite',
    ]);
    for (const name of names.slice(0, -2)) {
      rmSync(join(backupDir, name));
    }
    assert.equal(existsSync(firstPath), false);
    assert.deepEqual(readdirSync(backupDir).sort(), names.slice(-2));

    // Pruning did not touch the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atThird);

    // Both retained snapshots are integrity-clean and restore their
    // point-in-time workspace.
    for (const [path, expected] of [[secondPath, atSecond], [thirdPath, atThird]] as const) {
      const integrity = new DatabaseSync(path, { readOnly: true });
      try {
        const row = integrity.prepare('PRAGMA integrity_check').get() as {
          integrity_check: string;
        };
        assert.equal(row.integrity_check, 'ok');
      } finally {
        integrity.close();
      }
      const backupRepository = new SqliteInventoryShoppingRepository(path);
      try {
        const backupService = createInventoryShoppingService(dependencies(backupRepository));
        assert.deepEqual(backupService.getWorkspace({ householdId: 'home-a' }), expected);
      } finally {
        backupRepository.close();
      }
    }
  } finally {
    liveRepository.close();
  }
});

test('encrypted-snapshot primitive: AES-256-GCM encrypts a snapshot and tampering is detected', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // retention drill: pin the encryption primitive an encrypted backup or
  // export would use. Node's stdlib AES-256-GCM turns a VACUUM INTO
  // snapshot into ciphertext that reveals neither the SQLite header nor
  // stored names, rejects tampered bytes, and decrypts back to an
  // integrity-clean, restorable database. The app itself still stores
  // plaintext, has no key management, and defines no export format; the
  // key and iv|tag|ciphertext layout here are test fixtures, not a
  // product format. If real encryption lands, update the runbook in the
  // same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `encryption-item-${++counter}`,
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
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);
    assert.equal(plaintext.subarray(0, 16).toString('utf8'), 'SQLite format 3\0');

    const key = randomBytes(32);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope = Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
    writeFileSync(encryptedPath, envelope);

    // Ciphertext reveals neither the SQLite header nor stored names.
    const stored = readFileSync(encryptedPath);
    assert.notEqual(stored.subarray(0, 16).toString('utf8'), 'SQLite format 3\0');
    assert.notEqual(stored.subarray(28, 44).toString('utf8'), 'SQLite format 3\0');
    assert.equal(stored.includes('Dish soap'), false);

    const decrypt = (bytes: Buffer): Buffer => {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      decipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
    };

    // Tampering with one ciphertext byte fails authentication.
    const tampered = Buffer.from(stored);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 0xff, tampered.length - 1);
    assert.throws(() => decrypt(tampered));

    // The untampered envelope decrypts to the exact snapshot bytes.
    const decrypted = decrypt(stored);
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);

    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Encrypting a snapshot did not touch the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('key-management primitive: scrypt passphrase derivation unlocks an encrypted snapshot, wrong passphrase fails', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // AES-256-GCM encrypted-snapshot primitive: that drill used a raw random
  // key, which a product cannot ask a user to store. This pins only the
  // key-management primitive an encrypted backup/export would need next:
  // Node stdlib scrypt derives the 32-byte AES key from a passphrase plus
  // a random per-file salt, so the correct passphrase decrypts the
  // snapshot and a wrong one fails GCM authentication. The app still
  // stores plaintext, has no passphrase prompt, key storage/rotation, or
  // recovery story, and defines no encrypted file format; the salt|iv|tag|
  // ciphertext layout and scrypt parameters here are test fixtures, not
  // product policy. If real key management lands, update the runbook in
  // the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `keymgmt-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    // Fixture parameters only; a product must choose and version its own.
    const deriveKey = (passphrase: string, salt: Buffer): Buffer =>
      scryptSync(passphrase, salt, 32, { N: 16384, r: 8, p: 1 });
    const passphrase = 'correct horse battery staple (test fixture)';
    const salt = randomBytes(16);
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', deriveKey(passphrase, salt), iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    // Only salt/iv/tag travel with the ciphertext; neither the passphrase
    // nor the derived key is written anywhere.
    const envelope = Buffer.concat([salt, iv, cipher.getAuthTag(), ciphertext]);
    writeFileSync(encryptedPath, envelope);
    const stored = readFileSync(encryptedPath);
    assert.equal(stored.includes(passphrase), false);
    assert.equal(stored.includes('Dish soap'), false);

    const decryptWith = (candidate: string): Buffer => {
      const decipher = createDecipheriv(
        'aes-256-gcm',
        deriveKey(candidate, stored.subarray(0, 16)),
        stored.subarray(16, 28),
      );
      decipher.setAuthTag(stored.subarray(28, 44));
      return Buffer.concat([decipher.update(stored.subarray(44)), decipher.final()]);
    };

    // A wrong passphrase derives a different key and fails authentication
    // instead of yielding garbled plaintext.
    assert.throws(() => decryptWith('wrong passphrase (test fixture)'));

    // Same passphrase with a different salt also derives a different key,
    // so salts must be per-file and stored with the envelope.
    assert.notDeepEqual(deriveKey(passphrase, randomBytes(16)), deriveKey(passphrase, salt));

    const decrypted = decryptWith(passphrase);
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Deriving keys and encrypting a snapshot did not touch the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('export-format primitive: a versioned encrypted-envelope header is authenticated and unknown versions are rejected', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // scrypt key-management primitive: that drill stored salt|iv|tag as raw
  // byte offsets, which no future reader could identify or version. This
  // pins only the export-format primitive an encrypted backup/export
  // would need next: a self-describing JSON header (format, version,
  // exportedAt, scrypt parameters, salt, iv) travels with the base64
  // ciphertext, the header is bound to the ciphertext as AES-256-GCM
  // additional authenticated data (AAD) so metadata cannot be rewritten
  // silently, and an unknown version is rejected before any decryption
  // is attempted. The app still stores plaintext, has no passphrase
  // prompt, key storage/rotation, or recovery story, and adopts no
  // product export/import format; the format name, version, parameters,
  // and field layout here are test fixtures, not product policy. If a
  // real export format lands, update the runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const envelopePath = join(directory, 'inventory-shopping.snapshot.envelope.json');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');

  interface EncryptedSnapshotEnvelope {
    format: string;
    version: number;
    exportedAt: string;
    kdf: { name: string; N: number; r: number; p: number; keyLength: number; salt: string };
    cipher: { name: string; iv: string; tag: string };
    ciphertext: string;
  }
  const fixtureFormat = 'family-platform.inventory-shopping.encrypted-snapshot-fixture';
  // Canonical header bytes authenticated as AAD: every header field
  // except the tag itself (known only after encryption) and ciphertext.
  const headerAad = (envelope: EncryptedSnapshotEnvelope): Buffer => Buffer.from(JSON.stringify({
    format: envelope.format,
    version: envelope.version,
    exportedAt: envelope.exportedAt,
    kdf: envelope.kdf,
    cipher: { name: envelope.cipher.name, iv: envelope.cipher.iv },
  }), 'utf8');
  const parseEnvelope = (text: string): EncryptedSnapshotEnvelope => {
    const envelope = JSON.parse(text) as EncryptedSnapshotEnvelope;
    if (envelope.format !== fixtureFormat) {
      throw new Error(`unsupported encrypted snapshot format: ${envelope.format}`);
    }
    if (envelope.version !== 1) {
      throw new Error(`unsupported encrypted snapshot version: ${envelope.version}`);
    }
    return envelope;
  };
  const decryptEnvelope = (envelope: EncryptedSnapshotEnvelope, passphrase: string): Buffer => {
    const key = scryptSync(passphrase, Buffer.from(envelope.kdf.salt, 'base64'), envelope.kdf.keyLength, {
      N: envelope.kdf.N, r: envelope.kdf.r, p: envelope.kdf.p,
    });
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(envelope.cipher.iv, 'base64'));
    decipher.setAAD(headerAad(envelope));
    decipher.setAuthTag(Buffer.from(envelope.cipher.tag, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(envelope.ciphertext, 'base64')),
      decipher.final(),
    ]);
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `envelope-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    // Fixture parameters only; a product must choose and version its own.
    const passphrase = 'correct horse battery staple (test fixture)';
    const envelope: EncryptedSnapshotEnvelope = {
      format: fixtureFormat,
      version: 1,
      exportedAt: '2026-12-11T00:00:00.000Z',
      kdf: {
        name: 'scrypt', N: 16384, r: 8, p: 1, keyLength: 32,
        salt: randomBytes(16).toString('base64'),
      },
      cipher: { name: 'aes-256-gcm', iv: randomBytes(12).toString('base64'), tag: '' },
      ciphertext: '',
    };
    const key = scryptSync(passphrase, Buffer.from(envelope.kdf.salt, 'base64'), envelope.kdf.keyLength, {
      N: envelope.kdf.N, r: envelope.kdf.r, p: envelope.kdf.p,
    });
    const cipher = createCipheriv('aes-256-gcm', key, Buffer.from(envelope.cipher.iv, 'base64'));
    cipher.setAAD(headerAad(envelope));
    envelope.ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]).toString('base64');
    envelope.cipher.tag = cipher.getAuthTag().toString('base64');
    writeFileSync(envelopePath, `${JSON.stringify(envelope, null, 2)}\n`);

    // The stored envelope is self-describing JSON, yet reveals neither
    // the passphrase, stored names, nor the SQLite header.
    const storedText = readFileSync(envelopePath, 'utf8');
    assert.equal(storedText.includes(passphrase), false);
    assert.equal(storedText.includes('Dish soap'), false);
    assert.equal(storedText.includes('SQLite format 3'), false);
    const parsed = parseEnvelope(storedText);
    assert.deepEqual(parsed, envelope);
    assert.equal(parsed.version, 1);
    assert.deepEqual(
      { N: parsed.kdf.N, r: parsed.kdf.r, p: parsed.kdf.p, keyLength: parsed.kdf.keyLength },
      { N: 16384, r: 8, p: 1, keyLength: 32 },
    );

    // Unknown format/version are rejected by the reader before any
    // decryption, so a future format change fails loudly, not garbled.
    assert.throws(
      () => parseEnvelope(JSON.stringify({ ...envelope, format: 'something-else' })),
      /unsupported encrypted snapshot format/,
    );
    assert.throws(
      () => parseEnvelope(JSON.stringify({ ...envelope, version: 99 })),
      /unsupported encrypted snapshot version: 99/,
    );

    // Header metadata is authenticated: rewriting exportedAt (a field
    // decryption does not otherwise use) fails GCM authentication.
    assert.throws(() => decryptEnvelope(
      { ...envelope, exportedAt: '2026-12-12T00:00:00.000Z' },
      passphrase,
    ));

    // A wrong passphrase still fails authentication.
    assert.throws(() => decryptEnvelope(envelope, 'wrong passphrase (test fixture)'));

    const decrypted = decryptEnvelope(parsed, passphrase);
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Writing an envelope did not touch the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('backup-scheduler primitive: due-time decision coalesces missed intervals, failure does not advance last run, timer is cancellable', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // versioned encrypted-envelope header drill: the VACUUM INTO and
  // retention drills pin how a snapshot is taken and pruned, but not when
  // an automated backup would run. This pins only the scheduler decision
  // primitive such a job would need next, with an injected clock: not due
  // before the interval elapses (including a backwards clock), exactly
  // one coalesced catch-up run after many missed intervals instead of a
  // burst, the next run anchored to the completed run, a failed snapshot
  // leaving the last-run time unadvanced so the next tick retries, and a
  // one-shot timer that fires once and can be cancelled. The app itself
  // still has no scheduler, no persisted last-run state, and no chosen
  // interval/retry policy; the interval and decision shape here are test
  // fixtures, not product policy. If a real scheduler lands, update the
  // runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.scheduled-snapshot.sqlite');

  interface ScheduleDecision {
    due: boolean;
    delayMs: number;
    nextRunAtMs: number;
    elapsedIntervals: number;
  }
  // Fixture decision only; a product must choose and persist its own
  // interval, last-run state, and startup/retry policy.
  const decide = (input: {
    nowMs: number;
    lastRunAtMs: number | null;
    intervalMs: number;
  }): ScheduleDecision => {
    if (!Number.isFinite(input.nowMs)
      || (input.lastRunAtMs !== null && !Number.isFinite(input.lastRunAtMs))
      || !Number.isFinite(input.intervalMs)
      || input.intervalMs <= 0) {
      throw new Error('invalid backup schedule input');
    }
    if (input.lastRunAtMs === null) {
      return { due: true, delayMs: 0, nextRunAtMs: input.nowMs, elapsedIntervals: 0 };
    }
    const nextRunAtMs = input.lastRunAtMs + input.intervalMs;
    if (input.nowMs < nextRunAtMs) {
      return {
        due: false,
        delayMs: nextRunAtMs - input.nowMs,
        nextRunAtMs,
        elapsedIntervals: 0,
      };
    }
    return {
      due: true,
      delayMs: 0,
      // Anchored to this run, not to the missed cadence, so a long
      // downtime coalesces into one run instead of back-to-back bursts.
      nextRunAtMs: input.nowMs + input.intervalMs,
      elapsedIntervals: Math.floor((input.nowMs - input.lastRunAtMs) / input.intervalMs),
    };
  };

  const intervalMs = 60_000;
  const t0 = 1_700_000_000_000;
  // Never run: due immediately.
  assert.deepEqual(
    decide({ nowMs: t0, lastRunAtMs: null, intervalMs }),
    { due: true, delayMs: 0, nextRunAtMs: t0, elapsedIntervals: 0 },
  );
  // Before the interval elapses: not due, with the exact remaining delay.
  assert.deepEqual(
    decide({ nowMs: t0 + intervalMs - 1, lastRunAtMs: t0, intervalMs }),
    { due: false, delayMs: 1, nextRunAtMs: t0 + intervalMs, elapsedIntervals: 0 },
  );
  // A backwards clock is not due and never yields a negative delay.
  assert.deepEqual(
    decide({ nowMs: t0 - 5_000, lastRunAtMs: t0, intervalMs }),
    { due: false, delayMs: intervalMs + 5_000, nextRunAtMs: t0 + intervalMs, elapsedIntervals: 0 },
  );
  // Ten missed intervals coalesce into one due run; the next run is one
  // interval after this one, not immediately due again.
  const catchUpAtMs = t0 + 10 * intervalMs;
  assert.deepEqual(
    decide({ nowMs: catchUpAtMs, lastRunAtMs: t0, intervalMs }),
    {
      due: true,
      delayMs: 0,
      nextRunAtMs: catchUpAtMs + intervalMs,
      elapsedIntervals: 10,
    },
  );
  // Invalid schedule inputs fail closed instead of running immediately.
  assert.throws(
    () => decide({ nowMs: t0, lastRunAtMs: t0, intervalMs: 0 }),
    /invalid backup schedule input/,
  );
  assert.throws(
    () => decide({ nowMs: Number.NaN, lastRunAtMs: t0, intervalMs }),
    /invalid backup schedule input/,
  );

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `scheduler-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    let lastRunAtMs: number | null = t0;
    let snapshotCount = 0;
    const runIfDue = (nowMs: number, targetPath: string): boolean => {
      if (!decide({ nowMs, lastRunAtMs, intervalMs }).due) {
        return false;
      }
      const snapshotter = new DatabaseSync(livePath);
      try {
        snapshotter.exec(`VACUUM INTO '${targetPath.replaceAll("'", "''")}'`);
      } finally {
        snapshotter.close();
      }
      // Advance only after the snapshot succeeded, so a failure is
      // retried on the next tick instead of silently skipped.
      snapshotCount += 1;
      lastRunAtMs = nowMs;
      return true;
    };

    // Not due yet: no snapshot is taken.
    assert.equal(runIfDue(t0 + intervalMs - 1, snapshotPath), false);
    assert.equal(existsSync(snapshotPath), false);
    assert.equal(snapshotCount, 0);

    // A failed snapshot (unwritable target directory) does not advance
    // the last-run time, so the same due run can be retried.
    assert.throws(() => runIfDue(catchUpAtMs, join(directory, 'missing', 'snapshot.sqlite')));
    assert.equal(lastRunAtMs, t0);
    assert.equal(snapshotCount, 0);

    // The coalesced catch-up run takes exactly one snapshot, and an
    // immediate re-check at the same time is not due again (no burst).
    assert.equal(runIfDue(catchUpAtMs, snapshotPath), true);
    assert.equal(snapshotCount, 1);
    assert.equal(lastRunAtMs, catchUpAtMs);
    assert.equal(runIfDue(catchUpAtMs, snapshotPath), false);
    assert.equal(snapshotCount, 1);
    assert.equal(
      decide({ nowMs: catchUpAtMs, lastRunAtMs, intervalMs }).nextRunAtMs,
      catchUpAtMs + intervalMs,
    );

    // The scheduled snapshot is integrity-clean and restorable.
    const integrity = new DatabaseSync(snapshotPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const backupRepository = new SqliteInventoryShoppingRepository(snapshotPath);
    try {
      const backupService = createInventoryShoppingService(dependencies(backupRepository));
      assert.deepEqual(backupService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      backupRepository.close();
    }

    // Scheduling a snapshot did not touch the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }

  // One-shot timer primitive, with mock timers so this never waits on a
  // real clock: fires exactly once at the delay, and a cancelled timer
  // never fires (the shutdown path a real scheduler would need).
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    let fired = 0;
    setTimeout(() => { fired += 1; }, intervalMs);
    t.mock.timers.tick(intervalMs - 1);
    assert.equal(fired, 0);
    t.mock.timers.tick(1);
    assert.equal(fired, 1);
    t.mock.timers.tick(intervalMs);
    assert.equal(fired, 1);

    let cancelledFired = 0;
    const timer = setTimeout(() => { cancelledFired += 1; }, intervalMs);
    clearTimeout(timer);
    t.mock.timers.tick(intervalMs);
    assert.equal(cancelledFired, 0);
  } finally {
    t.mock.timers.reset();
  }
});

test('key-storage primitive: a 0600 key file is created atomically without overwrite, loose permissions and truncated keys fail closed, and a reloaded key restores an encrypted snapshot', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after the
  // backup-scheduler drill: the scrypt/envelope drills derive a key from
  // a passphrase, but an automated backup cannot prompt for one, so a
  // product would need somewhere to keep a data key between runs. This
  // pins only that key-storage primitive, as a test fixture: a random
  // 32-byte key is written to a same-directory temp file with mode 0600,
  // fsynced, and hard-linked into place so creation is atomic and never
  // overwrites an existing key; loading refuses group/world-accessible
  // permissions and any length other than 32 bytes (fail closed, never
  // pad or truncate silently); and a key reloaded from disk (the
  // restart path) decrypts a snapshot encrypted before the reload,
  // while a different key file fails authentication. The app itself
  // still stores plaintext and has no key file, keychain/OS-store
  // integration, rotation, or recovery story; the raw-key file layout
  // and POSIX mode check here are fixtures, not product policy (a
  // Windows ACL story is explicitly not covered). If real key storage
  // lands, update the runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');

  // Fixture key-file writer/reader only; a product must choose and
  // version its own storage (keychain, passphrase wrap, or this shape).
  const createKeyFile = (path: string, key: Buffer): void => {
    const tempPath = `${path}.tmp-${process.pid}`;
    const fd = openSync(tempPath, 'wx', 0o600);
    try {
      writeFileSync(fd, key);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    try {
      // link(2) fails if the destination exists, so an existing key is
      // never silently replaced; the temp name is then dropped.
      linkSync(tempPath, path);
    } finally {
      unlinkSync(tempPath);
    }
  };
  const loadKeyFile = (path: string): Buffer => {
    const mode = statSync(path).mode & 0o777;
    if ((mode & 0o077) !== 0) {
      throw new Error(`key file permissions too open: ${mode.toString(8)}`);
    }
    const key = readFileSync(path);
    if (key.length !== 32) {
      throw new Error(`key file must hold exactly 32 bytes, got ${key.length}`);
    }
    return key;
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `keystore-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    // Create: owner-only mode, exact bytes round-trip, no temp left.
    const key = randomBytes(32);
    createKeyFile(keyPath, key);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.deepEqual(loadKeyFile(keyPath), key);
    assert.equal(readdirSync(directory).some((name) => name.includes('.tmp-')), false);

    // No overwrite: a second create fails and the original key survives
    // byte-for-byte, so a stray re-init cannot orphan old backups.
    assert.throws(() => createKeyFile(keyPath, randomBytes(32)));
    assert.deepEqual(loadKeyFile(keyPath), key);

    // Fail closed on loose permissions, then recover once tightened.
    chmodSync(keyPath, 0o644);
    assert.throws(() => loadKeyFile(keyPath), /permissions too open: 644/);
    chmodSync(keyPath, 0o600);
    assert.deepEqual(loadKeyFile(keyPath), key);

    // Fail closed on truncated/oversized key material instead of
    // deriving a weaker or shifted key from it.
    const truncatedPath = join(directory, 'truncated.key');
    writeFileSync(truncatedPath, key.subarray(0, 16), { mode: 0o600 });
    assert.throws(() => loadKeyFile(truncatedPath), /exactly 32 bytes, got 16/);
    const oversizedPath = join(directory, 'oversized.key');
    writeFileSync(oversizedPath, Buffer.concat([key, key]), { mode: 0o600 });
    assert.throws(() => loadKeyFile(oversizedPath), /exactly 32 bytes, got 64/);

    // Encrypt with the in-memory key; the stored ciphertext carries
    // neither the key bytes nor stored names.
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    writeFileSync(encryptedPath, Buffer.concat([iv, cipher.getAuthTag(), ciphertext]));
    const stored = readFileSync(encryptedPath);
    assert.equal(stored.includes(key), false);
    assert.equal(stored.includes('Dish soap'), false);

    const decryptWith = (candidate: Buffer): Buffer => {
      const decipher = createDecipheriv('aes-256-gcm', candidate, stored.subarray(0, 12));
      decipher.setAuthTag(stored.subarray(12, 28));
      return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
    };

    // A different (well-formed) key file fails authentication.
    const otherKeyPath = join(directory, 'other.key');
    createKeyFile(otherKeyPath, randomBytes(32));
    assert.throws(() => decryptWith(loadKeyFile(otherKeyPath)));

    // Restart path: the key reloaded from disk decrypts the snapshot,
    // and the restored database is integrity-clean and readable.
    const decrypted = decryptWith(loadKeyFile(keyPath));
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Storing/loading a key and encrypting a snapshot did not touch
    // the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('key-rotation primitive: re-encrypting a snapshot under a new key retires the old key, and a failed rotation leaves both files untouched', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the key-storage drill: a stored data key eventually has to rotate
  // (suspected exposure, staff change), and rotation must never orphan
  // the only backup. This pins only that rotation primitive, as a test
  // fixture: the snapshot is decrypted and verified under the old key
  // before anything is replaced, the re-encrypted ciphertext and the
  // new 0600 key file are each swapped in by same-directory rename, a
  // rotation attempted with the wrong old key fails authentication and
  // leaves the original ciphertext and key byte-for-byte intact, and
  // after a successful rotation the old key no longer decrypts while
  // the new key restores an integrity-clean database. The app itself
  // still stores plaintext and has no key file or rotation; ordering
  // across the two renames (crash between them) and old-key retention
  // policy are explicitly not covered. If real rotation lands, update
  // the runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');

  const writeAtomically = (path: string, bytes: Buffer, mode: number): void => {
    const tempPath = `${path}.tmp-${process.pid}`;
    const fd = openSync(tempPath, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tempPath, path);
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  // Fixture rotation only: verify-then-replace, never replace-then-hope.
  const rotate = (oldKey: Buffer, newKey: Buffer): void => {
    const plaintext = decrypt(oldKey, readFileSync(encryptedPath));
    writeAtomically(encryptedPath, encrypt(newKey, plaintext), 0o600);
    writeAtomically(keyPath, newKey, 0o600);
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `rotation-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Paper towels', unit: 'rolls', quantity: 2,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    const oldKey = randomBytes(32);
    writeAtomically(keyPath, oldKey, 0o600);
    writeAtomically(encryptedPath, encrypt(oldKey, plaintext), 0o600);
    const originalCiphertext = readFileSync(encryptedPath);

    // Failed rotation (wrong old key): authentication fails before any
    // replacement, so ciphertext and key survive byte-for-byte and the
    // backup is still readable with the real old key.
    assert.throws(() => rotate(randomBytes(32), randomBytes(32)));
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), oldKey);
    assert.deepEqual(decrypt(oldKey, readFileSync(encryptedPath)), plaintext);
    assert.equal(readdirSync(directory).some((name) => name.includes('.tmp-')), false);

    // Successful rotation: new key file stays 0600, ciphertext changes,
    // the retired key no longer decrypts, the new key restores cleanly.
    const newKey = randomBytes(32);
    rotate(oldKey, newKey);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(keyPath), newKey);
    const rotated = readFileSync(encryptedPath);
    assert.notDeepEqual(rotated, originalCiphertext);
    assert.equal(rotated.includes('Paper towels'), false);
    assert.throws(() => decrypt(oldKey, rotated));
    const decrypted = decrypt(newKey, rotated);
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Rotation never touched the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('rotation crash-recovery primitive: an interrupted key rotation either rolls back or completes, and unrecoverable state fails closed untouched', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the key-rotation drill: rotation swaps two files (ciphertext and
  // key) and no single rename swaps both, so a crash between the two
  // renames would leave a mismatched, undecryptable pair. This pins
  // only a crash-ordering fixture that makes every interruption point
  // recoverable: the re-encrypted ciphertext and the new 0600 key are
  // first staged as fsynced `.next` files beside the live pair, the
  // ciphertext rename is the commit point, and recovery verifies
  // before touching anything -- if the current pair still decrypts,
  // the rotation never committed and the staged files are discarded
  // (roll back); if it does not but the staged key decrypts, recovery
  // promotes the staged key (complete); if neither key decrypts,
  // recovery fails closed and leaves every file byte-for-byte intact
  // for manual intervention. The app itself still stores plaintext
  // and has no key file, rotation, or crash-recovery policy; directory
  // fsync (rename durability across power loss), old-key retention
  // after commit, and who runs recovery at startup are explicitly not
  // covered. If real rotation lands, update the runbook in the same
  // change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const nextEncryptedPath = `${encryptedPath}.next`;
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');
  const nextKeyPath = `${keyPath}.next`;

  const writeSynced = (path: string, bytes: Buffer, mode: number): void => {
    const fd = openSync(path, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  // Fixture rotation, split at its crash points: stage both `.next`
  // files (verifying under the old key first), then commit by renaming
  // the ciphertext, then promote the staged key.
  const stageRotation = (oldKey: Buffer, newKey: Buffer): void => {
    const plaintext = decrypt(oldKey, readFileSync(encryptedPath));
    writeSynced(nextEncryptedPath, encrypt(newKey, plaintext), 0o600);
    writeSynced(nextKeyPath, newKey, 0o600);
  };
  // Fixture recovery: verify-then-touch, never guess which side of the
  // commit point the crash happened on.
  const recover = (): 'clean' | 'rolled-back' | 'completed' => {
    const stored = readFileSync(encryptedPath);
    try {
      decrypt(readFileSync(keyPath), stored);
    } catch (currentError) {
      if (!existsSync(nextKeyPath)) {
        throw currentError;
      }
      // Throws if the staged key also fails: nothing has been touched.
      decrypt(readFileSync(nextKeyPath), stored);
      renameSync(nextKeyPath, keyPath);
      if (existsSync(nextEncryptedPath)) {
        unlinkSync(nextEncryptedPath);
      }
      return 'completed';
    }
    let discarded = false;
    for (const stagedPath of [nextEncryptedPath, nextKeyPath]) {
      if (existsSync(stagedPath)) {
        unlinkSync(stagedPath);
        discarded = true;
      }
    }
    return discarded ? 'rolled-back' : 'clean';
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `crash-recovery-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Laundry detergent', unit: 'bottles', quantity: 1,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    const oldKey = randomBytes(32);
    writeSynced(keyPath, oldKey, 0o600);
    writeSynced(encryptedPath, encrypt(oldKey, plaintext), 0o600);
    const originalCiphertext = readFileSync(encryptedPath);

    // No interruption: recovery is a no-op verification.
    assert.equal(recover(), 'clean');
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), oldKey);

    // Crash before the commit point (both `.next` files staged, no
    // rename yet): the current pair still decrypts, so recovery rolls
    // back by discarding the staged files and the old pair survives
    // byte-for-byte.
    stageRotation(oldKey, randomBytes(32));
    assert.equal(statSync(nextKeyPath).mode & 0o777, 0o600);
    assert.equal(recover(), 'rolled-back');
    assert.equal(existsSync(nextEncryptedPath), false);
    assert.equal(existsSync(nextKeyPath), false);
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), oldKey);
    assert.deepEqual(decrypt(oldKey, readFileSync(encryptedPath)), plaintext);

    // Crash after the commit point (ciphertext renamed, key not yet
    // promoted): the pair on disk is genuinely mismatched, and
    // recovery completes the rotation by promoting the staged key.
    const newKey = randomBytes(32);
    stageRotation(oldKey, newKey);
    renameSync(nextEncryptedPath, encryptedPath);
    assert.throws(() => decrypt(readFileSync(keyPath), readFileSync(encryptedPath)));
    assert.equal(recover(), 'completed');
    assert.equal(existsSync(nextKeyPath), false);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(keyPath), newKey);
    assert.throws(() => decrypt(oldKey, readFileSync(encryptedPath)));
    const decrypted = decrypt(newKey, readFileSync(encryptedPath));
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Unrecoverable state (committed ciphertext tampered after the
    // crash, so neither the current nor the staged key decrypts):
    // recovery fails closed and leaves ciphertext, key, and staged
    // key byte-for-byte intact instead of discarding evidence.
    stageRotation(newKey, randomBytes(32));
    renameSync(nextEncryptedPath, encryptedPath);
    const tampered = readFileSync(encryptedPath);
    tampered.writeUInt8(tampered.readUInt8(tampered.length - 1) ^ 0xff, tampered.length - 1);
    writeFileSync(encryptedPath, tampered);
    const keyBefore = readFileSync(keyPath);
    const stagedKeyBefore = readFileSync(nextKeyPath);
    assert.throws(() => recover());
    assert.deepEqual(readFileSync(encryptedPath), tampered);
    assert.deepEqual(readFileSync(keyPath), keyBefore);
    assert.deepEqual(readFileSync(nextKeyPath), stagedKeyBefore);

    // Staging, crashing, and recovering never touched the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('directory-fsync primitive: rotation renames are followed by a directory fsync, and a failed directory sync leaves recoverable state instead of pretending success', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the rotation crash-recovery drill: fsyncing the staged files makes
  // their contents durable, but the renames that commit a rotation are
  // directory entries -- without fsyncing the directory after each
  // rename, a power loss can resurrect the pre-rename names even though
  // every file was synced. This pins only that ordering fixture: stage
  // both `.next` files synced, rename the ciphertext (commit point),
  // fsync the directory, rename the key, fsync the directory again;
  // the rollback path likewise fsyncs the directory after discarding
  // staged files. A directory sync that fails (injected here, since a
  // test cannot cut power) must surface as a rotation failure and
  // leave the staged key in place so crash recovery can still
  // complete, never report success or discard the only new key. The
  // app itself still stores plaintext and has no key file, rotation,
  // or crash-recovery policy; old-key retention after commit, who runs
  // recovery at startup, actual power-loss behaviour, and directory
  // fsync on Windows are explicitly not covered. If real rotation
  // lands, update the runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const nextEncryptedPath = `${encryptedPath}.next`;
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');
  const nextKeyPath = `${keyPath}.next`;

  const events: string[] = [];
  const writeSynced = (path: string, bytes: Buffer, mode: number): void => {
    const fd = openSync(path, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  // Fixture directory sync: open the directory itself and fsync it so
  // rename/unlink entries, not just file contents, reach stable
  // storage. Errors propagate -- a failed sync is never swallowed.
  const syncDirectory = (path: string = directory): void => {
    const fd = openSync(path, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  const stageRotation = (oldKey: Buffer, newKey: Buffer): void => {
    const plaintext = decrypt(oldKey, readFileSync(encryptedPath));
    writeSynced(nextEncryptedPath, encrypt(newKey, plaintext), 0o600);
    events.push('stage-ciphertext');
    writeSynced(nextKeyPath, newKey, 0o600);
    events.push('stage-key');
  };
  // Fixture durable rotation: every rename is followed by a directory
  // fsync before the next step, so each crash point recovers to a
  // state the phase-16 recovery logic already handles.
  const rotateDurably = (
    oldKey: Buffer,
    newKey: Buffer,
    syncDir: () => void = () => { syncDirectory(); events.push('fsync-directory'); },
  ): void => {
    stageRotation(oldKey, newKey);
    renameSync(nextEncryptedPath, encryptedPath);
    events.push('rename-ciphertext');
    syncDir();
    renameSync(nextKeyPath, keyPath);
    events.push('rename-key');
    syncDir();
  };
  // Fixture recovery, as pinned in the crash-recovery drill, with the
  // same directory-fsync discipline after its rename/unlinks.
  const recoverDurably = (): 'clean' | 'rolled-back' | 'completed' => {
    const stored = readFileSync(encryptedPath);
    try {
      decrypt(readFileSync(keyPath), stored);
    } catch (currentError) {
      if (!existsSync(nextKeyPath)) {
        throw currentError;
      }
      decrypt(readFileSync(nextKeyPath), stored);
      renameSync(nextKeyPath, keyPath);
      events.push('rename-key');
      syncDirectory();
      events.push('fsync-directory');
      if (existsSync(nextEncryptedPath)) {
        unlinkSync(nextEncryptedPath);
        syncDirectory();
        events.push('fsync-directory');
      }
      return 'completed';
    }
    let discarded = false;
    for (const stagedPath of [nextEncryptedPath, nextKeyPath]) {
      if (existsSync(stagedPath)) {
        unlinkSync(stagedPath);
        discarded = true;
      }
    }
    if (discarded) {
      syncDirectory();
      events.push('fsync-directory');
      return 'rolled-back';
    }
    return 'clean';
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `directory-fsync-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 2,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    const firstKey = randomBytes(32);
    writeSynced(keyPath, firstKey, 0o600);
    writeSynced(encryptedPath, encrypt(firstKey, plaintext), 0o600);
    const originalCiphertext = readFileSync(encryptedPath);

    // The primitive itself: syncing the real directory succeeds, and
    // syncing a missing directory fails closed instead of being
    // treated as durable.
    syncDirectory();
    assert.throws(() => syncDirectory(join(directory, 'does-not-exist')));

    // Rollback path: discarding staged files is also a directory
    // change, so recovery fsyncs the directory after the unlinks and
    // the old pair survives byte-for-byte.
    events.length = 0;
    stageRotation(firstKey, randomBytes(32));
    assert.equal(recoverDurably(), 'rolled-back');
    assert.deepEqual(events, ['stage-ciphertext', 'stage-key', 'fsync-directory']);
    assert.equal(existsSync(nextEncryptedPath), false);
    assert.equal(existsSync(nextKeyPath), false);
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), firstKey);

    // Happy-path durable rotation: the exact ordering contract is
    // stage, stage, rename-ciphertext, fsync-directory, rename-key,
    // fsync-directory -- no rename is left without a following
    // directory sync, and no sync is wasted before its rename.
    const secondKey = randomBytes(32);
    events.length = 0;
    rotateDurably(firstKey, secondKey);
    assert.deepEqual(events, [
      'stage-ciphertext', 'stage-key',
      'rename-ciphertext', 'fsync-directory',
      'rename-key', 'fsync-directory',
    ]);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(keyPath), secondKey);
    assert.throws(() => decrypt(firstKey, readFileSync(encryptedPath)));
    assert.deepEqual(decrypt(secondKey, readFileSync(encryptedPath)), plaintext);
    assert.equal(recoverDurably(), 'clean');

    // Failed directory sync right after the commit rename: rotation
    // reports failure (it must not claim durability it did not get),
    // the staged key is left in place, and recovery completes the
    // rotation exactly as after a crash at that point.
    const thirdKey = randomBytes(32);
    assert.throws(
      () => rotateDurably(secondKey, thirdKey, () => {
        throw new Error('injected directory fsync failure');
      }),
      /injected directory fsync failure/,
    );
    assert.equal(existsSync(nextKeyPath), true);
    assert.deepEqual(readFileSync(keyPath), secondKey);
    assert.throws(() => decrypt(secondKey, readFileSync(encryptedPath)));
    events.length = 0;
    assert.equal(recoverDurably(), 'completed');
    assert.deepEqual(events, ['rename-key', 'fsync-directory']);
    assert.equal(existsSync(nextKeyPath), false);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(keyPath), thirdKey);
    const decrypted = decrypt(thirdKey, readFileSync(encryptedPath));
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Durable rotation and recovery never touched the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('old-key retention primitive: rotation retains exactly one previous key generation so pre-rotation snapshots stay restorable, and recovery never promotes or discards it wrongly', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the directory-fsync drill: rotating the key re-encrypts the
  // current snapshot, but older encrypted snapshots taken before the
  // rotation are still encrypted under the old key -- deleting that
  // key at commit would silently make those backups unrestorable,
  // while retaining every old key forever would make rotation revoke
  // nothing. This pins only a bounded-retention fixture: exactly one
  // previous generation is kept as a `0600` `.prev` key file (a
  // fixture keep-count, not product policy). The old key is staged as
  // `.prev.next` beside the other `.next` files and promoted only
  // after the ciphertext commit and key promotion, so a crash before
  // commit rolls back with the existing `.prev` untouched, and a
  // crash after commit completes the retention promotion during
  // recovery. Recovery tells the two apart without guessing: a
  // staged previous key equal to the current key means the rotation
  // never committed (discard it), while one that differs means the
  // new key is already live (promote it). A second rotation replaces
  // `.prev`, so snapshots older than one generation become
  // unrestorable unless re-encrypted or expired first -- that bound
  // is pinned explicitly rather than hidden. The app itself still
  // stores plaintext and has no key file, rotation, or retention
  // policy; who runs recovery at startup, how long a retained key is
  // kept, secure disposal of retired keys, actual power-loss
  // behaviour, and directory fsync on Windows are explicitly not
  // covered. If real rotation lands, update the runbook in the same
  // change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const nextEncryptedPath = `${encryptedPath}.next`;
  const olderBackupPath = join(directory, 'inventory-shopping.snapshot.older.sqlite.enc');
  const newerBackupPath = join(directory, 'inventory-shopping.snapshot.newer.sqlite.enc');
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');
  const nextKeyPath = `${keyPath}.next`;
  const prevKeyPath = `${keyPath}.prev`;
  const nextPrevKeyPath = `${prevKeyPath}.next`;

  const writeSynced = (path: string, bytes: Buffer, mode: number): void => {
    const fd = openSync(path, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const syncDirectory = (): void => {
    const fd = openSync(directory, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  // Fixture retained-key loading, with the same fail-closed checks as
  // the key-storage drill: a retained key is still a live secret.
  const loadPrevKey = (): Buffer => {
    if ((statSync(prevKeyPath).mode & 0o777) !== 0o600) {
      throw new Error('retained key file must have mode 0600');
    }
    const key = readFileSync(prevKeyPath);
    if (key.length !== 32) {
      throw new Error('retained key file must contain exactly 32 bytes');
    }
    return key;
  };
  // Fixture staging: verify under the old key before touching
  // anything, then stage the re-encrypted ciphertext, the new key,
  // and the old key as the next retained generation.
  const stageRotation = (oldKey: Buffer, newKey: Buffer): void => {
    const plaintext = decrypt(oldKey, readFileSync(encryptedPath));
    writeSynced(nextEncryptedPath, encrypt(newKey, plaintext), 0o600);
    writeSynced(nextKeyPath, newKey, 0o600);
    writeSynced(nextPrevKeyPath, oldKey, 0o600);
  };
  // Fixture recovery: verify-then-touch. The staged retained key is
  // promoted only once the new key is live; while the old key is
  // still current it is discarded with the other staged files.
  const recover = (): 'clean' | 'rolled-back' | 'completed' => {
    const stored = readFileSync(encryptedPath);
    try {
      decrypt(readFileSync(keyPath), stored);
    } catch (currentError) {
      if (!existsSync(nextKeyPath)) {
        throw currentError;
      }
      // Throws if the staged key also fails: nothing has been touched.
      decrypt(readFileSync(nextKeyPath), stored);
      renameSync(nextKeyPath, keyPath);
      syncDirectory();
      if (existsSync(nextEncryptedPath)) {
        unlinkSync(nextEncryptedPath);
      }
      if (existsSync(nextPrevKeyPath)) {
        renameSync(nextPrevKeyPath, prevKeyPath);
        syncDirectory();
      }
      return 'completed';
    }
    if (existsSync(nextPrevKeyPath)
      && !readFileSync(nextPrevKeyPath).equals(readFileSync(keyPath))) {
      // The new key is already live but retention was not promoted
      // before the crash: complete it instead of losing the old key.
      renameSync(nextPrevKeyPath, prevKeyPath);
      syncDirectory();
      return 'completed';
    }
    let discarded = false;
    for (const stagedPath of [nextEncryptedPath, nextKeyPath, nextPrevKeyPath]) {
      if (existsSync(stagedPath)) {
        unlinkSync(stagedPath);
        discarded = true;
      }
    }
    if (discarded) {
      syncDirectory();
      return 'rolled-back';
    }
    return 'clean';
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `old-key-retention-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Paper towels', unit: 'rolls', quantity: 3,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    const firstKey = randomBytes(32);
    writeSynced(keyPath, firstKey, 0o600);
    writeSynced(encryptedPath, encrypt(firstKey, plaintext), 0o600);
    // A backup taken before any rotation: only the first key opens it.
    writeSynced(olderBackupPath, encrypt(firstKey, plaintext), 0o600);
    const originalCiphertext = readFileSync(encryptedPath);
    assert.equal(existsSync(prevKeyPath), false);
    assert.equal(recover(), 'clean');

    // A rotation attempted with the wrong old key fails verification
    // before staging, so no retained key is created or replaced.
    assert.throws(() => stageRotation(randomBytes(32), randomBytes(32)));
    assert.equal(existsSync(nextEncryptedPath), false);
    assert.equal(existsSync(nextKeyPath), false);
    assert.equal(existsSync(nextPrevKeyPath), false);
    assert.equal(existsSync(prevKeyPath), false);
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), firstKey);

    // Crash before the commit point: the staged retained key equals
    // the still-current key, so recovery discards every staged file
    // and no `.prev` appears.
    stageRotation(firstKey, randomBytes(32));
    assert.equal(statSync(nextPrevKeyPath).mode & 0o777, 0o600);
    assert.equal(recover(), 'rolled-back');
    assert.equal(existsSync(nextPrevKeyPath), false);
    assert.equal(existsSync(prevKeyPath), false);
    assert.deepEqual(readFileSync(encryptedPath), originalCiphertext);
    assert.deepEqual(readFileSync(keyPath), firstKey);

    // Crash after the ciphertext commit but before key promotion:
    // recovery promotes the new key and the retained old key, so the
    // pre-rotation backup stays restorable while the current
    // snapshot needs the new key.
    const secondKey = randomBytes(32);
    stageRotation(firstKey, secondKey);
    renameSync(nextEncryptedPath, encryptedPath);
    syncDirectory();
    assert.equal(recover(), 'completed');
    assert.equal(existsSync(nextKeyPath), false);
    assert.equal(existsSync(nextPrevKeyPath), false);
    assert.equal(statSync(keyPath).mode & 0o777, 0o600);
    assert.equal(statSync(prevKeyPath).mode & 0o777, 0o600);
    assert.deepEqual(readFileSync(keyPath), secondKey);
    assert.deepEqual(loadPrevKey(), firstKey);
    assert.deepEqual(decrypt(secondKey, readFileSync(encryptedPath)), plaintext);
    assert.throws(() => decrypt(firstKey, readFileSync(encryptedPath)));
    assert.deepEqual(decrypt(loadPrevKey(), readFileSync(olderBackupPath)), plaintext);
    assert.throws(() => decrypt(secondKey, readFileSync(olderBackupPath)));
    assert.equal(recover(), 'clean');

    // A backup taken under the second key, then a second rotation
    // that crashes after key promotion but before retention
    // promotion: recovery completes retention, `.prev` now holds the
    // second key, and the first key is retained nowhere -- the
    // one-generation bound means the oldest backup is no longer
    // openable by either remaining key.
    writeSynced(newerBackupPath, encrypt(secondKey, plaintext), 0o600);
    const thirdKey = randomBytes(32);
    stageRotation(secondKey, thirdKey);
    renameSync(nextEncryptedPath, encryptedPath);
    syncDirectory();
    renameSync(nextKeyPath, keyPath);
    syncDirectory();
    assert.deepEqual(loadPrevKey(), firstKey);
    assert.equal(recover(), 'completed');
    assert.equal(existsSync(nextPrevKeyPath), false);
    assert.deepEqual(readFileSync(keyPath), thirdKey);
    assert.deepEqual(loadPrevKey(), secondKey);
    assert.deepEqual(decrypt(loadPrevKey(), readFileSync(newerBackupPath)), plaintext);
    assert.throws(() => decrypt(thirdKey, readFileSync(newerBackupPath)));
    assert.throws(() => decrypt(thirdKey, readFileSync(olderBackupPath)));
    assert.throws(() => decrypt(loadPrevKey(), readFileSync(olderBackupPath)));
    assert.throws(() => decrypt(loadPrevKey(), readFileSync(encryptedPath)));
    const decrypted = decrypt(thirdKey, readFileSync(encryptedPath));
    assert.deepEqual(decrypted, plaintext);
    writeFileSync(restoredPath, decrypted);
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // The retained key is still a secret: loosening its permissions
    // makes loading fail closed until they are restored.
    chmodSync(prevKeyPath, 0o644);
    assert.throws(() => loadPrevKey(), /mode 0600/);
    chmodSync(prevKeyPath, 0o600);
    assert.deepEqual(loadPrevKey(), secondKey);

    // Retention staging, crashing, and recovering never touched the
    // live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('retained-key expiry primitive: a retained previous key is disposed only after its deadline and only once no snapshot still depends on it', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the old-key retention drill: retaining the previous key forever
  // would make rotation revoke nothing, but deleting it on a timer
  // alone could silently orphan a pre-rotation snapshot that still
  // needs it. This pins only an expiry/disposal fixture: with an
  // injected clock the retained key is kept before its deadline
  // (including under a backwards clock) and due at it, invalid
  // schedule inputs fail closed, and disposal at the deadline is
  // blocked while any inventoried snapshot still decrypts under the
  // retained key -- it proceeds only after that snapshot is
  // re-encrypted under the current key (expiring the snapshot would
  // be the other way to clear the block). Disposal overwrites the
  // key file in place, fsyncs it, unlinks it, and fsyncs the
  // directory, in that order; a failure mid-disposal surfaces with
  // the file still present so disposal can be retried, and a second
  // disposal is an idempotent no-op. A retained file that turns out
  // to hold the current key is refused untouched, since that means
  // the key state is confused. The retention duration here is a
  // fixture, not product policy. The app itself still stores
  // plaintext and has no key file, rotation, retention, or disposal
  // policy; who runs disposal at startup, the real retention
  // duration, actual power-loss behaviour, directory fsync on
  // Windows, and whether overwrite actually erases the key on
  // SSD/copy-on-write/journaling filesystems or in filesystem
  // snapshots are explicitly not covered. If real rotation lands,
  // update the runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const olderBackupPath = join(directory, 'inventory-shopping.snapshot.older.sqlite.enc');
  const olderBackupNextPath = `${olderBackupPath}.next`;
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');
  const prevKeyPath = `${keyPath}.prev`;

  const writeSynced = (path: string, bytes: Buffer, mode: number): void => {
    const fd = openSync(path, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const syncDirectory = (): void => {
    const fd = openSync(directory, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  // Fixture expiry decision, injected clock like the scheduler drill:
  // never dispose early, including when the clock moves backwards.
  const disposalDecision = (input: {
    retainedAt: number;
    retentionMs: number;
    now: number;
  }): 'kept' | 'due' => {
    const { retainedAt, retentionMs, now } = input;
    if (!Number.isFinite(retainedAt) || !Number.isFinite(now)
      || !Number.isFinite(retentionMs) || retentionMs <= 0) {
      throw new Error('retained-key expiry inputs must be finite with a positive retention');
    }
    if (now < retainedAt) {
      return 'kept';
    }
    return now - retainedAt >= retentionMs ? 'due' : 'kept';
  };
  // Fixture disposal: verify-then-touch. Blocked while an inventoried
  // snapshot still opens under the retained key; otherwise overwrite,
  // fsync, unlink, and directory-fsync, in that order.
  const disposeRetainedKey = (
    dependentSnapshotPaths: string[],
    hooks: {
      onEvent?: (event: string) => void;
      afterOverwrite?: () => void;
    } = {},
  ): 'disposed' | 'absent' | 'blocked-dependent-snapshot' => {
    if (!existsSync(prevKeyPath)) {
      return 'absent';
    }
    const retainedKey = readFileSync(prevKeyPath);
    if (retainedKey.equals(readFileSync(keyPath))) {
      throw new Error('retained key file holds the current key; refusing disposal');
    }
    for (const snapshot of dependentSnapshotPaths) {
      if (!existsSync(snapshot)) {
        continue;
      }
      try {
        decrypt(retainedKey, readFileSync(snapshot));
      } catch {
        continue;
      }
      return 'blocked-dependent-snapshot';
    }
    const fd = openSync(prevKeyPath, 'r+');
    try {
      writeSync(fd, randomBytes(retainedKey.length), 0, retainedKey.length, 0);
      hooks.onEvent?.('overwrite');
      hooks.afterOverwrite?.();
      fsyncSync(fd);
      hooks.onEvent?.('file-fsync');
    } finally {
      closeSync(fd);
    }
    unlinkSync(prevKeyPath);
    hooks.onEvent?.('unlink');
    syncDirectory();
    hooks.onEvent?.('directory-fsync');
    return 'disposed';
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `retained-key-expiry-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Paper towels', unit: 'rolls', quantity: 3,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    // Post-rotation state from the retention drill: the current
    // snapshot needs the current key, the older backup still needs
    // the retained previous key.
    const retainedKey = randomBytes(32);
    const currentKey = randomBytes(32);
    writeSynced(keyPath, currentKey, 0o600);
    writeSynced(prevKeyPath, retainedKey, 0o600);
    writeSynced(encryptedPath, encrypt(currentKey, plaintext), 0o600);
    writeSynced(olderBackupPath, encrypt(retainedKey, plaintext), 0o600);
    const currentCiphertext = readFileSync(encryptedPath);

    // Expiry decision: kept before the deadline and under a
    // backwards clock, due exactly at it, invalid inputs fail closed
    // without disposing anything.
    const retainedAt = 1_000_000;
    const retentionMs = 7 * 24 * 60 * 60 * 1_000;
    assert.equal(disposalDecision({ retainedAt, retentionMs, now: retainedAt }), 'kept');
    assert.equal(
      disposalDecision({ retainedAt, retentionMs, now: retainedAt + retentionMs - 1 }),
      'kept',
    );
    assert.equal(disposalDecision({ retainedAt, retentionMs, now: retainedAt - 1 }), 'kept');
    assert.equal(
      disposalDecision({ retainedAt, retentionMs, now: retainedAt + retentionMs }),
      'due',
    );
    for (const invalid of [
      { retainedAt: Number.NaN, retentionMs, now: retainedAt },
      { retainedAt, retentionMs: 0, now: retainedAt },
      { retainedAt, retentionMs: -1, now: retainedAt },
      { retainedAt, retentionMs, now: Number.POSITIVE_INFINITY },
    ]) {
      assert.throws(() => disposalDecision(invalid), /positive retention/);
    }
    assert.deepEqual(readFileSync(prevKeyPath), retainedKey);

    // Due, but the older backup still depends on the retained key:
    // disposal is blocked and the retained key stays usable.
    assert.equal(
      disposeRetainedKey([encryptedPath, olderBackupPath]),
      'blocked-dependent-snapshot',
    );
    assert.deepEqual(readFileSync(prevKeyPath), retainedKey);
    assert.deepEqual(decrypt(retainedKey, readFileSync(olderBackupPath)), plaintext);
    assert.deepEqual(readFileSync(encryptedPath), currentCiphertext);
    assert.deepEqual(readFileSync(keyPath), currentKey);

    // Re-encrypting the dependent backup under the current key
    // clears the block; expiring that backup would too.
    writeSynced(
      olderBackupNextPath,
      encrypt(currentKey, decrypt(retainedKey, readFileSync(olderBackupPath))),
      0o600,
    );
    renameSync(olderBackupNextPath, olderBackupPath);
    syncDirectory();
    assert.throws(() => decrypt(retainedKey, readFileSync(olderBackupPath)));
    assert.deepEqual(decrypt(currentKey, readFileSync(olderBackupPath)), plaintext);

    // A failure after the overwrite surfaces instead of pretending
    // disposal finished: the file is still present (its contents are
    // already overwritten, which is safe only because no snapshot
    // depends on it any more) and disposal can simply be retried.
    assert.throws(
      () => disposeRetainedKey([encryptedPath, olderBackupPath], {
        afterOverwrite: () => {
          throw new Error('injected disposal failure');
        },
      }),
      /injected disposal failure/,
    );
    assert.equal(existsSync(prevKeyPath), true);
    assert.notDeepEqual(readFileSync(prevKeyPath), retainedKey);
    assert.deepEqual(readFileSync(keyPath), currentKey);
    assert.deepEqual(readFileSync(encryptedPath), currentCiphertext);

    // Retry completes in overwrite -> file-fsync -> unlink ->
    // directory-fsync order, and repeating disposal is a no-op.
    const events: string[] = [];
    assert.equal(
      disposeRetainedKey([encryptedPath, olderBackupPath], {
        onEvent: (event) => events.push(event),
      }),
      'disposed',
    );
    assert.deepEqual(events, ['overwrite', 'file-fsync', 'unlink', 'directory-fsync']);
    assert.equal(existsSync(prevKeyPath), false);
    assert.equal(disposeRetainedKey([encryptedPath, olderBackupPath]), 'absent');
    assert.deepEqual(readFileSync(keyPath), currentKey);
    assert.deepEqual(readFileSync(encryptedPath), currentCiphertext);
    assert.deepEqual(decrypt(currentKey, readFileSync(encryptedPath)), plaintext);
    assert.deepEqual(decrypt(currentKey, readFileSync(olderBackupPath)), plaintext);

    // The restored current snapshot is integrity-clean and matches
    // the workspace at snapshot time.
    writeFileSync(restoredPath, decrypt(currentKey, readFileSync(encryptedPath)));
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }

    // Confused key state fails closed: a retained file holding the
    // current key is refused untouched, while a genuinely retired
    // key in its place disposes normally.
    writeSynced(prevKeyPath, currentKey, 0o600);
    assert.throws(
      () => disposeRetainedKey([encryptedPath, olderBackupPath]),
      /holds the current key/,
    );
    assert.deepEqual(readFileSync(prevKeyPath), currentKey);
    unlinkSync(prevKeyPath);
    writeSynced(prevKeyPath, randomBytes(32), 0o600);
    assert.equal(disposeRetainedKey([encryptedPath, olderBackupPath]), 'disposed');
    assert.equal(existsSync(prevKeyPath), false);

    // Expiry and disposal never touched the live store.
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});

test('retained-key expiry-state primitive: persisted retention metadata drives a startup disposal check, and unknown or corrupt state fails closed', (t) => {
  // Promotion checklist item 4 (durability), next minimal slice after
  // the retained-key expiry/disposal drill: that drill's injected
  // clock assumed the caller knew when the previous key was retained,
  // but a restart loses that, and guessing the age could dispose a
  // key a pre-rotation snapshot still needs. This pins only the
  // persisted expiry-state fixture a startup check would need: a
  // 0600 sidecar metadata file (version, retainedAt, and a SHA-256
  // fingerprint of the retained key -- never key material) written
  // by same-directory rename plus directory fsync. At startup, a
  // retained key with no metadata is of unknown age and is never
  // disposed; corrupt metadata, an unknown version, loose
  // permissions, or a fingerprint that does not match the retained
  // key all fail closed untouched; before the deadline (including
  // under a backwards clock) the key is kept; due but still needed
  // by an inventoried snapshot it stays blocked; due and unneeded
  // it is disposed (overwrite, fsync, unlink, directory fsync) and
  // only then is the metadata removed, so a crash in between leaves
  // orphan metadata the next startup removes idempotently instead
  // of erroring. The retention duration here is a fixture, not
  // product policy. The app itself still stores plaintext and has
  // no key file, rotation, retention, disposal, or startup check;
  // who runs the check at startup, the real retention duration,
  // actual power-loss behaviour, directory fsync on Windows, and
  // whether overwrite erases the key on SSD/copy-on-write/
  // journaling filesystems or in filesystem snapshots are
  // explicitly not covered. If real rotation lands, update the
  // runbook in the same change.
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-boundary-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const livePath = join(directory, 'inventory-shopping.sqlite');
  const snapshotPath = join(directory, 'inventory-shopping.snapshot.sqlite');
  const encryptedPath = join(directory, 'inventory-shopping.snapshot.sqlite.enc');
  const olderBackupPath = join(directory, 'inventory-shopping.snapshot.older.sqlite.enc');
  const olderBackupNextPath = `${olderBackupPath}.next`;
  const restoredPath = join(directory, 'inventory-shopping.restored.sqlite');
  const keyPath = join(directory, 'inventory-shopping.key');
  const prevKeyPath = `${keyPath}.prev`;
  const metaPath = `${prevKeyPath}.meta.json`;
  const metaNextPath = `${metaPath}.next`;

  const writeSynced = (path: string, bytes: Buffer, mode: number): void => {
    const fd = openSync(path, 'wx', mode);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const syncDirectory = (): void => {
    const fd = openSync(directory, 'r');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  };
  const encrypt = (key: Buffer, plaintext: Buffer): Buffer => {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), ciphertext]);
  };
  const decrypt = (key: Buffer, stored: Buffer): Buffer => {
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(12, 28));
    return Buffer.concat([decipher.update(stored.subarray(28)), decipher.final()]);
  };
  const fingerprint = (key: Buffer): string => createHash('sha256').update(key).digest('hex');

  // Fixture expiry-state write: staged, fsynced, renamed into place,
  // directory fsynced. The fingerprint binds the metadata to one
  // specific retained key without storing key material.
  const writeMetadata = (retainedKey: Buffer, retainedAt: number): void => {
    const metadata = Buffer.from(JSON.stringify({
      version: 1,
      retainedAt,
      fingerprint: fingerprint(retainedKey),
    }));
    writeSynced(metaNextPath, metadata, 0o600);
    renameSync(metaNextPath, metaPath);
    syncDirectory();
  };
  const loadMetadata = (): { retainedAt: number; fingerprint: string } => {
    if ((statSync(metaPath).mode & 0o077) !== 0) {
      throw new Error('retained-key metadata permissions are too open');
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(metaPath, 'utf8'));
    } catch {
      throw new Error('retained-key metadata is corrupt');
    }
    const candidate = parsed as {
      version?: unknown; retainedAt?: unknown; fingerprint?: unknown;
    };
    if (candidate.version !== 1
      || typeof candidate.retainedAt !== 'number'
      || !Number.isFinite(candidate.retainedAt)
      || candidate.retainedAt < 0
      || typeof candidate.fingerprint !== 'string'
      || !/^[0-9a-f]{64}$/.test(candidate.fingerprint)) {
      throw new Error('retained-key metadata is corrupt or an unknown version');
    }
    return { retainedAt: candidate.retainedAt, fingerprint: candidate.fingerprint };
  };

  // Fixture startup check: verify-then-touch, unknown age never
  // disposes, metadata is removed only after the key is gone.
  const startupCheck = (
    input: { now: number; retentionMs: number; snapshotPaths: string[] },
    hooks: { onEvent?: (event: string) => void } = {},
  ): 'absent' | 'unknown-age' | 'kept' | 'blocked-dependent-snapshot'
    | 'disposed' | 'orphan-metadata-removed' => {
    const { now, retentionMs, snapshotPaths } = input;
    if (!Number.isFinite(now) || !Number.isFinite(retentionMs) || retentionMs <= 0) {
      throw new Error('retained-key startup-check inputs must be finite with a positive retention');
    }
    if (!existsSync(prevKeyPath)) {
      if (!existsSync(metaPath)) {
        return 'absent';
      }
      unlinkSync(metaPath);
      syncDirectory();
      return 'orphan-metadata-removed';
    }
    const retainedKey = readFileSync(prevKeyPath);
    if (retainedKey.equals(readFileSync(keyPath))) {
      throw new Error('retained key file holds the current key; refusing disposal');
    }
    if (!existsSync(metaPath)) {
      return 'unknown-age';
    }
    const metadata = loadMetadata();
    if (metadata.fingerprint !== fingerprint(retainedKey)) {
      throw new Error('retained-key metadata fingerprint does not match the retained key');
    }
    if (now < metadata.retainedAt || now - metadata.retainedAt < retentionMs) {
      return 'kept';
    }
    for (const snapshot of snapshotPaths) {
      if (!existsSync(snapshot)) {
        continue;
      }
      try {
        decrypt(retainedKey, readFileSync(snapshot));
      } catch {
        continue;
      }
      return 'blocked-dependent-snapshot';
    }
    const fd = openSync(prevKeyPath, 'r+');
    try {
      writeSync(fd, randomBytes(retainedKey.length), 0, retainedKey.length, 0);
      hooks.onEvent?.('overwrite');
      fsyncSync(fd);
      hooks.onEvent?.('file-fsync');
    } finally {
      closeSync(fd);
    }
    unlinkSync(prevKeyPath);
    hooks.onEvent?.('key-unlink');
    syncDirectory();
    hooks.onEvent?.('directory-fsync');
    unlinkSync(metaPath);
    hooks.onEvent?.('metadata-unlink');
    syncDirectory();
    hooks.onEvent?.('directory-fsync');
    return 'disposed';
  };

  let counter = 0;
  const dependencies = (repository: SqliteInventoryShoppingRepository) => ({
    repository,
    clock: { now: () => 1_000 },
    idGenerator: () => `retained-key-expiry-state-item-${++counter}`,
  });

  const liveRepository = new SqliteInventoryShoppingRepository(livePath);
  try {
    const liveService = createInventoryShoppingService(dependencies(liveRepository));
    liveService.createManualShoppingItem({
      householdId: 'home-a', name: 'Paper towels', unit: 'rolls', quantity: 3,
    });
    const atSnapshot = liveService.getWorkspace({ householdId: 'home-a' });

    const snapshotter = new DatabaseSync(livePath);
    try {
      snapshotter.exec(`VACUUM INTO '${snapshotPath.replaceAll("'", "''")}'`);
    } finally {
      snapshotter.close();
    }
    const plaintext = readFileSync(snapshotPath);

    // Post-rotation state from the retention drill: the current
    // snapshot needs the current key, the older backup still needs
    // the retained previous key.
    const retainedKey = randomBytes(32);
    const currentKey = randomBytes(32);
    writeSynced(keyPath, currentKey, 0o600);
    writeSynced(prevKeyPath, retainedKey, 0o600);
    writeSynced(encryptedPath, encrypt(currentKey, plaintext), 0o600);
    writeSynced(olderBackupPath, encrypt(retainedKey, plaintext), 0o600);
    const currentCiphertext = readFileSync(encryptedPath);
    const snapshots = [encryptedPath, olderBackupPath];
    const retainedAt = 1_000_000;
    const retentionMs = 7 * 24 * 60 * 60 * 1_000;
    const dueAt = retainedAt + retentionMs;

    // No metadata: the retained key's age is unknown after a
    // restart, so even far past any plausible deadline the startup
    // check disposes nothing.
    assert.equal(
      startupCheck({ now: dueAt + retentionMs, retentionMs, snapshotPaths: snapshots }),
      'unknown-age',
    );
    assert.deepEqual(readFileSync(prevKeyPath), retainedKey);
    assert.deepEqual(decrypt(retainedKey, readFileSync(olderBackupPath)), plaintext);

    // Persisted metadata is 0600, staged file is gone, and it holds
    // a fingerprint, never the key itself in hex or base64.
    writeMetadata(retainedKey, retainedAt);
    assert.equal(existsSync(metaNextPath), false);
    assert.equal(statSync(metaPath).mode & 0o777, 0o600);
    const metadataText = readFileSync(metaPath, 'utf8');
    assert.equal(metadataText.includes(retainedKey.toString('hex')), false);
    assert.equal(metadataText.includes(retainedKey.toString('base64')), false);
    assert.deepEqual(loadMetadata(), { retainedAt, fingerprint: fingerprint(retainedKey) });

    // Before the deadline, and under a backwards clock, the startup
    // check keeps the retained key and its metadata.
    assert.equal(
      startupCheck({ now: retainedAt, retentionMs, snapshotPaths: snapshots }),
      'kept',
    );
    assert.equal(
      startupCheck({ now: dueAt - 1, retentionMs, snapshotPaths: snapshots }),
      'kept',
    );
    assert.equal(
      startupCheck({ now: retainedAt - 1, retentionMs, snapshotPaths: snapshots }),
      'kept',
    );

    // Corrupt, unknown-version, mismatched, and loosely-permissioned
    // metadata all fail closed at the deadline, key untouched;
    // invalid schedule inputs do too.
    writeFileSync(metaPath, 'not json');
    assert.throws(
      () => startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      /metadata is corrupt/,
    );
    writeFileSync(metaPath, JSON.stringify({
      version: 2, retainedAt, fingerprint: fingerprint(retainedKey),
    }));
    assert.throws(
      () => startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      /unknown version/,
    );
    writeFileSync(metaPath, JSON.stringify({
      version: 1, retainedAt, fingerprint: fingerprint(randomBytes(32)),
    }));
    assert.throws(
      () => startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      /fingerprint does not match/,
    );
    writeMetadata(retainedKey, retainedAt);
    chmodSync(metaPath, 0o644);
    assert.throws(
      () => startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      /permissions are too open/,
    );
    chmodSync(metaPath, 0o600);
    assert.throws(
      () => startupCheck({ now: Number.NaN, retentionMs, snapshotPaths: snapshots }),
      /positive retention/,
    );
    assert.throws(
      () => startupCheck({ now: dueAt, retentionMs: 0, snapshotPaths: snapshots }),
      /positive retention/,
    );
    assert.deepEqual(readFileSync(prevKeyPath), retainedKey);
    assert.deepEqual(loadMetadata(), { retainedAt, fingerprint: fingerprint(retainedKey) });

    // Due, but the older backup still depends on the retained key:
    // blocked, and both key and metadata survive for the next start.
    assert.equal(
      startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      'blocked-dependent-snapshot',
    );
    assert.deepEqual(readFileSync(prevKeyPath), retainedKey);
    assert.equal(existsSync(metaPath), true);
    assert.deepEqual(decrypt(retainedKey, readFileSync(olderBackupPath)), plaintext);

    // Re-encrypting the dependent backup under the current key
    // clears the block; the next startup check disposes the key
    // before removing the metadata, in pinned order, and repeating
    // the check is an idempotent no-op.
    writeSynced(
      olderBackupNextPath,
      encrypt(currentKey, decrypt(retainedKey, readFileSync(olderBackupPath))),
      0o600,
    );
    renameSync(olderBackupNextPath, olderBackupPath);
    syncDirectory();
    const events: string[] = [];
    assert.equal(
      startupCheck(
        { now: dueAt, retentionMs, snapshotPaths: snapshots },
        { onEvent: (event) => events.push(event) },
      ),
      'disposed',
    );
    assert.deepEqual(events, [
      'overwrite', 'file-fsync', 'key-unlink', 'directory-fsync',
      'metadata-unlink', 'directory-fsync',
    ]);
    assert.equal(existsSync(prevKeyPath), false);
    assert.equal(existsSync(metaPath), false);
    assert.equal(
      startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      'absent',
    );
    assert.deepEqual(readFileSync(keyPath), currentKey);
    assert.deepEqual(readFileSync(encryptedPath), currentCiphertext);
    assert.deepEqual(decrypt(currentKey, readFileSync(olderBackupPath)), plaintext);

    // A crash between key unlink and metadata unlink leaves orphan
    // metadata; the next startup removes it instead of erroring,
    // and the check after that is a plain no-op.
    writeMetadata(randomBytes(32), retainedAt);
    assert.equal(
      startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      'orphan-metadata-removed',
    );
    assert.equal(existsSync(metaPath), false);
    assert.equal(
      startupCheck({ now: dueAt, retentionMs, snapshotPaths: snapshots }),
      'absent',
    );

    // The restored current snapshot is integrity-clean and matches
    // the workspace at snapshot time; the live store was untouched.
    writeFileSync(restoredPath, decrypt(currentKey, readFileSync(encryptedPath)));
    const integrity = new DatabaseSync(restoredPath, { readOnly: true });
    try {
      const row = integrity.prepare('PRAGMA integrity_check').get() as {
        integrity_check: string;
      };
      assert.equal(row.integrity_check, 'ok');
    } finally {
      integrity.close();
    }
    const restoredRepository = new SqliteInventoryShoppingRepository(restoredPath);
    try {
      const restoredService = createInventoryShoppingService(dependencies(restoredRepository));
      assert.deepEqual(restoredService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
    } finally {
      restoredRepository.close();
    }
    assert.deepEqual(liveService.getWorkspace({ householdId: 'home-a' }), atSnapshot);
  } finally {
    liveRepository.close();
  }
});
