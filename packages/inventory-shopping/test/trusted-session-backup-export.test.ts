import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  drillInventoryShoppingRestore,
  exportInventoryShoppingStore,
  inventoryShoppingExportChecksum,
  restoreInventoryShoppingExport,
  validateInventoryShoppingExport,
} from '../src/backup.js';
import { createInventoryShoppingUserSurface, startInventoryShoppingServer } from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';
import type { InventoryShoppingAuditRecord } from '../src/trusted-session.js';

// F3 + F6 (fable-method: whole class of cases, table-driven, synthetic only).
// F3: trusted session replaces the fixed household; cross-household and
// insufficient-role requests are denied and audited.
// F6: portable backup export + restore drill; unknown schema is rejected.

const sessionFor = (householdId: string, role: 'viewer' | 'editor' = 'editor') => ({
  subjectId: `user-${householdId}`,
  householdId,
  role,
  active: true,
  revoked: false,
});

interface Seeded {
  baseUrl: string;
  close(): Promise<void>;
  csrfToken: string;
  audit: InventoryShoppingAuditRecord[];
  snapshot(householdId: string): string;
}

const startSeeded = async (
  resolveTrustedSession: (info: { headers: Readonly<Record<string, unknown>> }) => unknown,
): Promise<Seeded> => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  let counter = 0;
  const service = createInventoryShoppingService({
    repository,
    clock: { now: () => 5_000 },
    idGenerator: () => `seed-${++counter}`,
  });
  for (const householdId of ['home-a', 'home-b']) {
    service.createInventoryItem({
      householdId, name: `Rice ${householdId}`, unit: 'bags', onHand: 5, lowStockAt: 1, restockTo: 6,
    });
    service.createManualShoppingItem({ householdId, name: `Soap ${householdId}`, unit: 'bars', quantity: 1 });
  }
  const audit: InventoryShoppingAuditRecord[] = [];
  const app = await startInventoryShoppingServer({
    repository,
    port: 0,
    clock: { now: () => 9_000 },
    resolveTrustedSession: resolveTrustedSession as never,
    auditLog: record => audit.push(record),
  });
  // Fetch a page as an editor of home-a to obtain the CSRF token/cookie.
  const pageResponse = await fetch(`${app.baseUrl}/inventory-shopping`, {
    headers: { 'x-test-session': 'editor-a' },
  });
  const page = await pageResponse.text();
  const csrfToken = page.match(/name="csrfToken" value="([^"]+)"/)?.[1] ?? '';
  return {
    baseUrl: app.baseUrl,
    close: () => app.close(),
    csrfToken,
    audit,
    snapshot: householdId => JSON.stringify(repository.transaction(tx => ({
      inventory: tx.listInventoryItems(householdId),
      shopping: tx.listShoppingItems(householdId),
    }))),
  };
};

// Test host resolver: header selects which synthetic session is presented.
const headerResolver = (info: { headers: Readonly<Record<string, unknown>> }): unknown => {
  switch (info.headers['x-test-session']) {
    case 'editor-a': return sessionFor('home-a');
    case 'viewer-a': return sessionFor('home-a', 'viewer');
    case 'editor-b': return sessionFor('home-b');
    default: return undefined;
  }
};

const post = (
  server: Seeded,
  session: string,
  route: string,
  values: Record<string, string>,
): Promise<Response> => fetch(`${server.baseUrl}${route}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/x-www-form-urlencoded',
    'x-test-session': session,
    cookie: `inventory_shopping_csrf=${server.csrfToken}`,
  },
  body: new URLSearchParams({ ...values, csrfToken: server.csrfToken }),
  redirect: 'manual',
});

test('F3: session household scopes reads; cross-household read/write denied and audited', async () => {
  const server = await startSeeded(headerResolver);
  try {
    assert.ok(server.csrfToken, 'editor page carries CSRF token');

    const ownPage = await (await fetch(`${server.baseUrl}/inventory-shopping`, {
      headers: { 'x-test-session': 'editor-a' },
    })).text();
    assert.match(ownPage, /Rice home-a/);
    assert.doesNotMatch(ownPage, /home-b/);

    const otherPage = await (await fetch(`${server.baseUrl}/inventory-shopping`, {
      headers: { 'x-test-session': 'editor-b' },
    })).text();
    assert.match(otherPage, /Rice home-b/);
    assert.doesNotMatch(otherPage, /Rice home-a/);

    const beforeA = server.snapshot('home-a');
    const beforeB = server.snapshot('home-b');
    const denied: Array<[string, () => Promise<Response>]> = [
      ['cross-household GET', () => fetch(`${server.baseUrl}/inventory-shopping?household=home-b`, {
        headers: { 'x-test-session': 'editor-a' },
      })],
      ['cross-household POST form field', () => post(server, 'editor-a', '/inventory-shopping/items', {
        householdId: 'home-b', name: 'Intrusion', unit: 'bars', quantity: '1',
      })],
      ['cross-household POST query', () => post(server, 'editor-a', '/inventory-shopping/items?household=home-b', {
        name: 'Intrusion', unit: 'bars', quantity: '1',
      })],
      ['viewer POST', () => post(server, 'viewer-a', '/inventory-shopping/items', {
        name: 'Viewer write', unit: 'bars', quantity: '1',
      })],
      ['viewer cross-household POST', () => post(server, 'viewer-a', '/inventory-shopping/inventory', {
        householdId: 'home-b', name: 'Viewer intrusion', unit: 'bags', onHand: '1', lowStockAt: '1', restockTo: '3',
      })],
    ];
    for (const [name, run] of denied) {
      const response = await run();
      assert.equal(response.status, 403, name);
      assert.doesNotMatch(await response.text(), /Rice home-b/, `${name} must not leak the other household`);
    }
    assert.equal(server.snapshot('home-a'), beforeA, 'denied writes must not mutate home-a');
    assert.equal(server.snapshot('home-b'), beforeB, 'denied writes must not mutate home-b');

    // Viewer may read its own household; editor write to own household works
    // even when the client repeats its own household id.
    const viewerPage = await fetch(`${server.baseUrl}/inventory-shopping`, {
      headers: { 'x-test-session': 'viewer-a' },
    });
    assert.equal(viewerPage.status, 200);
    await viewerPage.text();
    const created = await post(server, 'editor-a', '/inventory-shopping/items', {
      householdId: 'home-a', name: 'Paper towels', unit: 'rolls', quantity: '2',
    });
    assert.equal(created.status, 303);
    await created.text();
    assert.match(server.snapshot('home-a'), /Paper towels/);
    assert.equal(server.snapshot('home-b'), beforeB);

    assert.deepEqual(
      server.audit.map(({ action, outcome, reason, requestedHouseholdId }) =>
        [action, outcome, reason, requestedHouseholdId]),
      [
        ['workspace.read', 'denied', 'cross_household', 'home-b'],
        ['shopping.create', 'denied', 'cross_household', 'home-b'],
        ['shopping.create', 'denied', 'cross_household', 'home-b'],
        ['shopping.create', 'denied', 'insufficient_role', undefined],
        ['inventory.create', 'denied', 'cross_household', 'home-b'],
        ['shopping.create', 'allowed', undefined, undefined],
      ],
    );
    assert.ok(server.audit.every(record =>
      record.at === 9_000 && record.subjectId === 'user-home-a' && record.householdId === 'home-a'));
  } finally {
    await server.close();
  }
});

test('F3: missing or malformed sessions are 401 on read and write, without mutation', async () => {
  const malformed: Array<[string, unknown]> = [
    ['undefined', undefined],
    ['null', null],
    ['string', 'home-a'],
    ['array', [sessionFor('home-a')]],
    ['missing role', { subjectId: 'u', householdId: 'home-a', active: true, revoked: false }],
    ['extra key', { ...sessionFor('home-a'), isAdmin: true }],
    ['revoked', { ...sessionFor('home-a'), revoked: true }],
    ['inactive', { ...sessionFor('home-a'), active: false }],
    ['unknown role', { ...sessionFor('home-a'), role: 'admin' }],
    ['empty subject', { ...sessionFor('home-a'), subjectId: '  ' }],
    ['empty household', { ...sessionFor('home-a'), householdId: '' }],
    ['non-string household', { ...sessionFor('home-a'), householdId: 42 }],
  ];
  for (const [name, session] of malformed) {
    const server = await startSeeded(info =>
      info.headers['x-test-session'] === 'editor-a' ? sessionFor('home-a') : session);
    try {
      const before = server.snapshot('home-a');
      const read = await fetch(`${server.baseUrl}/inventory-shopping`);
      assert.equal(read.status, 401, `${name} read`);
      assert.doesNotMatch(await read.text(), /Rice home-a/, name);
      const write = await post(server, 'nobody', '/inventory-shopping/items', {
        name: 'Nope', unit: 'bars', quantity: '1',
      });
      assert.equal(write.status, 401, `${name} write`);
      await write.text();
      assert.equal(server.snapshot('home-a'), before, name);
      assert.deepEqual(server.audit, [], `${name}: no session, no audit identity`);
    } finally {
      await server.close();
    }
  }

  const throwing = await startSeeded(info => {
    if (info.headers['x-test-session'] === 'editor-a') return sessionFor('home-a');
    throw new Error('identity provider down');
  });
  try {
    const response = await fetch(`${throwing.baseUrl}/inventory-shopping`);
    assert.equal(response.status, 401, 'resolver throw fails closed');
    await response.text();
  } finally {
    await throwing.close();
  }
});

test('F3: householdId + resolver together is a configuration error; demo default still works', async () => {
  assert.throws(
    () => createInventoryShoppingUserSurface({
      householdId: 'home-a',
      resolveTrustedSession: () => sessionFor('home-a'),
      repository: new SqliteInventoryShoppingRepository(':memory:'),
    }),
    /mutually exclusive/,
  );
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  const audit: InventoryShoppingAuditRecord[] = [];
  const app = await startInventoryShoppingServer({
    householdId: 'demo-home', repository, port: 0, auditLog: record => audit.push(record),
  });
  try {
    const page = await fetch(`${app.baseUrl}/inventory-shopping`);
    assert.equal(page.status, 200, 'loopback demo session preserves standalone behaviour');
    const csrfToken = (await page.text()).match(/name="csrfToken" value="([^"]+)"/)?.[1] ?? '';
    const created = await fetch(`${app.baseUrl}/inventory-shopping/items`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `inventory_shopping_csrf=${csrfToken}`,
      },
      body: new URLSearchParams({ name: 'Tea', unit: 'boxes', quantity: '1', csrfToken }),
      redirect: 'manual',
    });
    assert.equal(created.status, 303);
    await created.text();
    assert.deepEqual(audit.map(r => [r.subjectId, r.householdId, r.action, r.outcome]),
      [['local-operator', 'demo-home', 'shopping.create', 'allowed']]);
  } finally {
    await app.close();
  }
});

// --- F6 ---

const workspaceDir = (t: { after: (fn: () => void) => void }): string => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-f6-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const seedStore = (path: string): void => {
  const repository = new SqliteInventoryShoppingRepository(path);
  let counter = 0;
  let tick = 1_000;
  const service = createInventoryShoppingService({
    repository,
    clock: { now: () => tick += 1_000 },
    idGenerator: () => `item-${++counter}`,
  });
  // Two households, low-stock linked request, selected product, purchased
  // manual item: every record shape the export must round-trip.
  service.createInventoryItem({ householdId: 'home-a', name: 'Rice', unit: 'bags', onHand: 0, lowStockAt: 1, restockTo: 3 });
  const milk = service.createInventoryItem({ householdId: 'home-a', name: 'Oat milk', unit: 'cartons', onHand: 5, lowStockAt: 1, restockTo: 6 });
  service.selectInventoryProduct({ householdId: 'home-a', inventoryItemId: milk.itemId, quantity: 2 });
  const soap = service.createManualShoppingItem({ householdId: 'home-a', name: 'Dish soap', unit: 'bottles', quantity: 1 });
  service.purchaseShoppingItem({ householdId: 'home-a', itemId: soap.itemId });
  service.createInventoryItem({ householdId: 'home-b', name: 'Coffee', unit: 'bags', onHand: 2, lowStockAt: 1, restockTo: 4 });
  service.createManualShoppingItem({ householdId: 'home-b', name: 'Filters', unit: 'packs', quantity: 1 });
  repository.close();
};

const at = (iso: string) => ({ now: () => new Date(iso) });

test('F6: export -> restore drill round-trips every household and record shape', (t) => {
  const directory = workspaceDir(t);
  const livePath = join(directory, 'live.sqlite');
  seedStore(livePath);

  const data = exportInventoryShoppingStore(livePath, at('2026-12-16T12:00:00.000Z'));
  assert.equal(data.schema, 'inventory-shopping-export');
  assert.equal(data.version, 2);
  assert.equal(data.inventory.length, 3);
  assert.equal(data.shopping.length, 4);
  assert.match(data.checksum, /^[0-9a-f]{64}$/);

  const result = drillInventoryShoppingRestore(
    livePath, join(directory, 'drill'), at('2026-12-16T12:00:00.000Z'),
  );
  assert.deepEqual(result.households, ['home-a', 'home-b']);
  assert.equal(result.inventoryCount, 3);
  assert.equal(result.shoppingCount, 4);
  assert.equal(statSync(result.exportPath).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(result.exportPath, 'utf8')), data);

  const restored = exportInventoryShoppingStore(result.restoredPath, at('2026-12-16T12:00:00.000Z'));
  assert.deepEqual(restored, data, 'restored store exports identically');

  // Restored store is live: workspace reads and new writes work per household.
  const repository = new SqliteInventoryShoppingRepository(result.restoredPath);
  t.after(() => repository.close());
  const service = createInventoryShoppingService({
    repository, clock: { now: () => 99_000 }, idGenerator: () => 'after-restore',
  });
  assert.equal(service.getWorkspace({ householdId: 'home-a' }).inventory.length, 2);
  assert.equal(service.getWorkspace({ householdId: 'home-b' }).shoppingList.length, 1);
  service.createManualShoppingItem({ householdId: 'home-b', name: 'Tea', unit: 'boxes', quantity: 1 });

  // Drill refuses to overwrite its own artifacts.
  assert.throws(
    () => drillInventoryShoppingRestore(livePath, join(directory, 'drill'), at('2026-12-16T12:00:00.000Z')),
    /already exists/,
  );
});

test('F6: unknown schema/version and tampered exports are rejected without a target file', (t) => {
  const directory = workspaceDir(t);
  const livePath = join(directory, 'live.sqlite');
  seedStore(livePath);
  const data = exportInventoryShoppingStore(livePath, at('2026-12-16T12:00:00.000Z'));
  const clone = () => JSON.parse(JSON.stringify(data)) as Record<string, unknown>;

  const cases: Array<[string, unknown, RegExp]> = [
    ['unknown schema', { ...clone(), schema: 'someone-elses-export' }, /unknown schema or version/],
    ['unknown future version', { ...clone(), version: 3 }, /unknown schema or version/],
    ['unknown version zero', { ...clone(), version: 0 }, /unknown schema or version/],
    ['version as string', { ...clone(), version: '2' }, /unknown schema or version/],
    ['missing envelope key', (() => { const c = clone(); delete c.checksum; return c; })(), /malformed/],
    ['extra envelope key', { ...clone(), note: 'hi' }, /malformed/],
    ['tampered record', (() => {
      const c = clone();
      (c.inventory as Array<Record<string, unknown>>)[0]!.name = 'Tampered';
      return c;
    })(), /checksum/],
    ['tampered checksum', { ...clone(), checksum: '0'.repeat(64) }, /checksum/],
    ['not an object', 'inventory-shopping-export', /malformed/],
    ['null', null, /malformed/],
  ];
  for (const [name, candidate, message] of cases) {
    const target = join(directory, `restore-${name.replaceAll(' ', '-')}.sqlite`);
    assert.throws(() => restoreInventoryShoppingExport(candidate, target), message, name);
    assert.equal(existsSync(target), false, `${name}: no target left behind`);
    assert.throws(() => validateInventoryShoppingExport(candidate), message, name);
  }
  assert.deepEqual(readdirSync(directory).filter(name => name.includes('.partial')), []);

  // Semantic breakage with a recomputed (valid) checksum still fails:
  // duplicate identity, orphan/cross-household links, duplicate open
  // requests, malformed records.
  const semantic: Array<[string, (c: Record<string, unknown>) => void, RegExp]> = [
    ['duplicate inventory', c => { (c.inventory as unknown[]).push((c.inventory as unknown[])[0]); }, /duplicate inventory/],
    ['duplicate shopping', c => { (c.shopping as unknown[]).push((c.shopping as unknown[])[0]); }, /duplicate shopping/],
    ['orphan link', c => {
      const linked = (c.shopping as Array<Record<string, unknown>>).find(i => i.inventoryItemId !== undefined)!;
      linked.inventoryItemId = 'missing-item';
    }, /linked to missing inventory/],
    ['cross-household link', c => {
      const linked = (c.shopping as Array<Record<string, unknown>>).find(i => i.inventoryItemId !== undefined)!;
      linked.householdId = 'home-b';
    }, /linked to missing inventory/],
    ['malformed inventory record', c => {
      (c.inventory as Array<Record<string, unknown>>)[0]!.onHand = -1;
    }, /malformed inventory/],
    ['purchased without purchasedAt', c => {
      const purchased = (c.shopping as Array<Record<string, unknown>>).find(i => i.status === 'purchased')!;
      delete purchased.purchasedAt;
    }, /malformed shopping/],
  ];
  for (const [name, mutate, message] of semantic) {
    const candidate = clone();
    mutate(candidate);
    candidate.checksum = inventoryShoppingExportChecksum(
      candidate.inventory as never, candidate.shopping as never,
    );
    const target = join(directory, `semantic-${name.replaceAll(' ', '-')}.sqlite`);
    assert.throws(() => restoreInventoryShoppingExport(candidate, target), message, name);
    assert.equal(existsSync(target), false, name);
  }

  // Restore never overwrites an existing store.
  assert.throws(() => restoreInventoryShoppingExport(data, livePath), /already exists/);
});

test('F6: CLI export, restore-export, and drill', (t) => {
  const directory = workspaceDir(t);
  const livePath = join(directory, 'live.sqlite');
  seedStore(livePath);
  const cli = fileURLToPath(new URL('../src/backup-cli.ts', import.meta.url));
  const run = (...args: string[]) => execFileSync(
    process.execPath, ['--import', 'tsx', cli, ...args], { encoding: 'utf8' },
  );

  const exportPath = join(directory, 'export.json');
  assert.match(run('export', '--db', livePath, exportPath), /Exported 3 inventory and 4 shopping/);
  assert.equal(statSync(exportPath).mode & 0o777, 0o600);
  assert.throws(() => run('export', '--db', livePath, exportPath), /EEXIST|already exists/);

  const restoredPath = join(directory, 'restored.sqlite');
  assert.match(run('restore-export', exportPath, restoredPath), /Restored to:/);
  assert.deepEqual(
    exportInventoryShoppingStore(restoredPath, at('2026-12-16T12:00:00.000Z')).checksum,
    exportInventoryShoppingStore(livePath, at('2026-12-16T12:00:00.000Z')).checksum,
  );

  const drillOut = run('drill', '--db', livePath, '--dir', join(directory, 'drills'));
  assert.match(drillOut, /Verified 3 inventory and 4 shopping records across households: home-a, home-b/);
  assert.equal(readdirSync(join(directory, 'drills')).length, 2);

  // Unknown-schema export file is rejected by the CLI too.
  const badPath = join(directory, 'bad.json');
  writeFileSync(badPath, JSON.stringify({ schema: 'nope', version: 99 }));
  assert.throws(
    () => run('restore-export', badPath, join(directory, 'bad.sqlite')),
    /malformed|unknown schema/,
  );
  assert.equal(existsSync(join(directory, 'bad.sqlite')), false);
});
