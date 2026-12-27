import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { PantryInventoryItem } from '@family-platform/domain';
import {
  backupInventoryShoppingStore,
  drillInventoryShoppingRestore,
  exportInventoryShoppingStore,
  inventoryShoppingExportChecksum,
  restoreInventoryShoppingExport,
  restoreInventoryShoppingSnapshot,
  validateInventoryShoppingExport,
} from '../src/backup.js';
import {
  backupEncryptedInventoryShoppingStore, createInMemoryBackupKeychain, drillEncryptedRestore,
} from '../src/encrypted-backup.js';
import { startInventoryShoppingServer } from '../src/http-server.js';
import { SCHEMA_VERSION, SqliteInventoryShoppingRepository } from '../src/repository.js';
import { InventoryShoppingError, createInventoryShoppingService } from '../src/service.js';
import type { InventoryShoppingAuditRecord } from '../src/trusted-session.js';

const workspaceDirectory = (t: TestContext): string => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-one-page-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const at = (iso: string) => ({ now: () => new Date(iso) });

const rice: PantryInventoryItem = {
  householdId: 'home-a', itemId: 'rice', name: 'Rice', unit: 'bags',
  onHand: 0, lowStockAt: 1, restockTo: 3, createdAt: 1_000, updatedAt: 2_000,
};
const riceRequest = {
  householdId: 'home-a', itemId: 'rice-request', name: 'Rice', unit: 'bags', quantity: 3,
  source: 'inventory', inventoryItemId: 'rice', status: 'needed', createdAt: 2_000, updatedAt: 2_000,
} as const;

const OPEN_REQUEST_INDEX = {
  1: "CREATE UNIQUE INDEX shopping_list_one_open_inventory_item ON shopping_list_items (household_id, inventory_item_id) WHERE source = 'inventory' AND status = 'needed';",
  2: "CREATE UNIQUE INDEX shopping_list_one_open_linked_product ON shopping_list_items (household_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL AND status = 'needed';",
  3: "CREATE UNIQUE INDEX shopping_list_one_open_linked_product ON shopping_list_items (household_id, inventory_item_id) WHERE inventory_item_id IS NOT NULL AND status = 'needed';",
} as const;

/** A store exactly as schema v1, v2 or v3 builds left it on disk. */
const writeLegacyStore = (
  path: string,
  version: 1 | 2 | 3,
  requests: readonly { readonly itemId: string; readonly source: string }[] = [riceRequest],
): void => {
  const database = new DatabaseSync(path);
  database.exec([
    'CREATE TABLE pantry_inventory_items (entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL, payload TEXT NOT NULL) STRICT;',
    'CREATE UNIQUE INDEX pantry_inventory_items_identity ON pantry_inventory_items (household_id, item_id);',
    "CREATE TABLE shopping_list_items (entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL, source TEXT NOT NULL CHECK (source IN ('inventory', 'manual')), inventory_item_id TEXT, status TEXT NOT NULL CHECK (status IN ('needed', 'purchased')), payload TEXT NOT NULL) STRICT;",
    'CREATE UNIQUE INDEX shopping_list_items_identity ON shopping_list_items (household_id, item_id);',
    OPEN_REQUEST_INDEX[version],
    'CREATE INDEX shopping_list_household_status ON shopping_list_items (household_id, status, entry_order);',
    `PRAGMA user_version = ${version};`,
  ].join('\n'));
  database.prepare('INSERT INTO pantry_inventory_items (household_id, item_id, payload) VALUES (?, ?, ?)')
    .run(rice.householdId, rice.itemId, JSON.stringify(rice));
  for (const request of requests) {
    database.prepare('INSERT INTO shopping_list_items (household_id, item_id, source, inventory_item_id, status, payload) VALUES (?, ?, ?, ?, ?, ?)')
      .run('home-a', request.itemId, request.source, 'rice', 'needed', JSON.stringify({ ...riceRequest, ...request }));
  }
  database.close();
};

const inspectStore = (path: string) => {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      version: (database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      inventory: database.prepare('SELECT payload FROM pantry_inventory_items ORDER BY entry_order').all()
        .map(row => (row as { payload: string }).payload),
      shopping: database.prepare('SELECT payload FROM shopping_list_items ORDER BY entry_order').all()
        .map(row => (row as { payload: string }).payload),
      indexes: database.prepare('PRAGMA index_list(shopping_list_items)').all()
        .map(row => (row as { name: string }).name)
        .filter(name => name.startsWith('shopping_list_one_open')),
    };
  } finally {
    database.close();
  }
};

// --- Schema ---

test('schema v1 to v4 stores open at v4 with their records untouched; unknown versions are refused', (t) => {
  const directory = workspaceDirectory(t);
  assert.equal(SCHEMA_VERSION, 4);
  for (const version of [1, 2, 3, 4] as const) {
    const path = join(directory, `v${version}.sqlite`);
    if (version === 4) {
      const repository = new SqliteInventoryShoppingRepository(path);
      repository.transaction(tx => {
        tx.saveInventoryItem(rice);
        tx.saveShoppingItem(riceRequest);
      });
      repository.close();
    } else {
      writeLegacyStore(path, version);
    }

    const repository = new SqliteInventoryShoppingRepository(path);
    assert.deepEqual(inspectStore(path), {
      version: 4,
      inventory: [JSON.stringify(rice)],
      shopping: [JSON.stringify(riceRequest)],
      indexes: ['shopping_list_one_open_linked_product'],
    }, `v${version}`);

    // The upgraded store takes the new fields and keeps them across a reopen.
    createInventoryShoppingService({ repository }).updateInventoryItem({
      ...rice, location: '儲藏室', expiresOn: '2027-01-31',
    });
    repository.close();
    const reopened = new SqliteInventoryShoppingRepository(path);
    const stored = reopened.transaction(tx => tx.findInventoryItem('home-a', 'rice'));
    reopened.close();
    assert.deepEqual([stored?.location, stored?.expiresOn], ['儲藏室', '2027-01-31'], `v${version}`);
  }

  for (const version of [-1, 5, 99]) {
    const path = join(directory, `unknown${version}.sqlite`);
    writeLegacyStore(path, 2);
    const database = new DatabaseSync(path);
    database.exec(`PRAGMA user_version = ${version}`);
    database.close();
    const before = readFileSync(path);
    assert.throws(() => new SqliteInventoryShoppingRepository(path), /incompatible schema/, `v${version}`);
    assert.throws(() => backupInventoryShoppingStore(path, join(directory, 'backups')), /not a valid/, `v${version}`);
    assert.ok(readFileSync(path).equals(before), `v${version}: the file is not rewritten`);
  }
});

test('a schema upgrade that fails part-way leaves the old store exactly as it was', (t) => {
  const directory = workspaceDirectory(t);

  // v1 allowed a manual and a low-stock request for one product; the v2 index does not.
  const conflicting = join(directory, 'v1-conflict.sqlite');
  writeLegacyStore(conflicting, 1, [riceRequest, { itemId: 'rice-by-hand', source: 'manual' }]);
  const before = inspectStore(conflicting);
  assert.equal(before.version, 1);
  assert.throws(() => new SqliteInventoryShoppingRepository(conflicting), /Failed to initialize/);
  assert.deepEqual(inspectStore(conflicting), before);

  // Another process holding the write lock: refused now, upgraded on the next open.
  const locked = join(directory, 'v2-locked.sqlite');
  writeLegacyStore(locked, 2);
  const lockedBytes = readFileSync(locked);
  const other = new DatabaseSync(locked);
  other.exec('BEGIN IMMEDIATE');
  assert.throws(() => new SqliteInventoryShoppingRepository(locked), /Failed to initialize/);
  other.exec('ROLLBACK');
  other.close();
  assert.ok(readFileSync(locked).equals(lockedBytes));
  new SqliteInventoryShoppingRepository(locked).close();
  assert.equal(inspectStore(locked).version, 4);
});

// --- Using stock up ---

test('consuming stock: normal, exactly to zero, over stock, and unusable amounts', () => {
  const cases: readonly {
    readonly name: string;
    readonly onHand: number;
    readonly uses: readonly number[];
    readonly left: number;
    readonly error?: { readonly code: string; readonly message: RegExp };
  }[] = [
    { name: 'use one', onHand: 5, uses: [1], left: 4 },
    { name: 'use a fraction', onHand: 5, uses: [1.25], left: 3.75 },
    { name: 'down to the low-stock threshold', onHand: 5, uses: [3], left: 2 },
    { name: 'exactly to zero', onHand: 5, uses: [5], left: 0 },
    { name: 'exactly to zero in tenths', onHand: 0.3, uses: [0.1, 0.1, 0.1], left: 0 },
    { name: 'more than is left', onHand: 5, uses: [5.001], left: 5, error: { code: 'conflict', message: /只剩 5 盒/ } },
    { name: 'one when only half is left', onHand: 0.5, uses: [1], left: 0.5, error: { code: 'conflict', message: /只剩 0.5 盒/ } },
    { name: 'anything from an empty shelf', onHand: 0, uses: [1], left: 0, error: { code: 'conflict', message: /只剩 0 盒/ } },
    ...[Number.NaN, Number.POSITIVE_INFINITY, 0, -1, '2' as unknown as number].map(amount => ({
      name: `unusable amount ${JSON.stringify(amount)} ${String(amount)}`,
      onHand: 5,
      uses: [amount],
      left: 5,
      error: { code: 'invalid_input', message: /用量必須是大於 0 的數字/ },
    })),
  ];

  for (const { name, onHand, uses, left, error } of cases) {
    const repository = new SqliteInventoryShoppingRepository(':memory:');
    try {
      let counter = 0;
      const service = createInventoryShoppingService({ repository, idGenerator: () => `id-${++counter}` });
      const created = service.createInventoryItem({
        householdId: 'home-a', name: '雞蛋', unit: '盒', onHand, lowStockAt: 2, restockTo: 6,
        location: '冰箱', expiresOn: '2027-01-31',
      });
      const use = () => uses.forEach(quantity =>
        service.consumeInventoryItem({ householdId: 'home-a', itemId: created.itemId, quantity }));
      if (error === undefined) {
        use();
      } else {
        assert.throws(use, (thrown: unknown) => thrown instanceof InventoryShoppingError
          && thrown.code === error.code && error.message.test(thrown.message), name);
      }

      // Reading the store directly: the shopping list must already be right
      // when the use is committed, not only after the next page view.
      const stored = repository.transaction(tx => ({
        inventory: tx.listInventoryItems('home-a'),
        shopping: tx.listShoppingItems('home-a'),
      }));
      assert.equal(stored.inventory.length, 1, name);
      assert.equal(stored.inventory[0]!.onHand, left, name);
      assert.deepEqual([stored.inventory[0]!.location, stored.inventory[0]!.expiresOn], ['冰箱', '2027-01-31'], name);
      assert.deepEqual(
        stored.shopping.map(item => [item.source, item.inventoryItemId, item.status, item.quantity]),
        left <= 2 ? [['inventory', created.itemId, 'needed', 6 - left]] : [],
        name,
      );
    } finally {
      repository.close();
    }
  }
});

// --- Expiry ---

test('expiry alerts: yesterday, today, 5 and 6 days out, no date, and nothing left on the shelf', (t) => {
  const timezone = process.env.TZ;
  t.after(() => {
    if (timezone === undefined) delete process.env.TZ;
    else process.env.TZ = timezone;
  });
  const cases = [
    { name: '昨天', expiresOn: '2026-12-24', onHand: 1, alert: ['expired', -1], label: '已過期 1 天' },
    { name: '今天', expiresOn: '2026-12-25', onHand: 1, alert: ['due_soon', 0], label: '今天到期' },
    { name: '五天後', expiresOn: '2026-12-30', onHand: 1, alert: ['due_soon', 5], label: '5 天後到期' },
    { name: '六天後', expiresOn: '2026-12-31', onHand: 1, alert: undefined },
    { name: '未填', expiresOn: undefined, onHand: 1, alert: undefined },
    { name: '過期但用完', expiresOn: '2026-12-24', onHand: 0, alert: undefined },
  ] as const;

  // All of these instants are 25 December on the family's own clock.
  for (const [zone, instant] of [
    ['UTC', '2026-12-25T12:00:00Z'],
    ['Asia/Taipei', '2026-12-24T16:30:00Z'],
    ['Asia/Taipei', '2026-12-25T15:30:00Z'],
    ['America/Los_Angeles', '2026-12-26T07:30:00Z'],
  ] as const) {
    process.env.TZ = zone;
    for (const { name, expiresOn, onHand, alert } of cases) {
      const repository = new SqliteInventoryShoppingRepository(':memory:');
      const service = createInventoryShoppingService({ repository, clock: { now: () => Date.parse(instant) } });
      service.createInventoryItem({
        householdId: 'home-a', name, unit: '個', onHand, lowStockAt: 0, restockTo: 2, expiresOn,
      });
      const { expiryAlerts } = service.getWorkspace({ householdId: 'home-a' });
      repository.close();
      assert.deepEqual(
        expiryAlerts.map(entry => [entry.item.name, entry.state, entry.daysUntilExpiry]),
        alert === undefined ? [] : [[name, ...alert]],
        `${name} at ${instant} in ${zone}`,
      );
    }
  }
});

test('storage details: set, left alone when omitted, cleared when blank, and rejected when invalid', () => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  try {
    const service = createInventoryShoppingService({ repository });
    const base = { householdId: 'home-a', name: '牛奶', unit: '瓶', onHand: 2, lowStockAt: 1, restockTo: 3 };
    const { itemId } = service.createInventoryItem({ ...base, location: ' 冰箱 ', expiresOn: '2028-02-29' });
    const steps = [
      { change: {}, expected: ['冰箱', '2028-02-29'] },
      { change: { location: '儲藏室' }, expected: ['儲藏室', '2028-02-29'] },
      { change: { expiresOn: '' }, expected: ['儲藏室', undefined] },
      { change: { location: null }, expected: [undefined, undefined] },
    ];
    for (const { change, expected } of steps) {
      const updated = service.updateInventoryItem({ ...base, itemId, ...change });
      assert.deepEqual([updated.location, updated.expiresOn], expected, JSON.stringify(change));
    }
    for (const invalid of [
      { expiresOn: '2027-02-29' }, { expiresOn: '2027/01/31' }, { expiresOn: '明天' }, { location: 'x'.repeat(101) },
    ]) {
      assert.throws(() => service.updateInventoryItem({ ...base, itemId, ...invalid }), InventoryShoppingError);
      assert.throws(() => service.createInventoryItem({ ...base, ...invalid }), InventoryShoppingError);
    }
    assert.equal(service.getWorkspace({ householdId: 'home-a' }).inventory.length, 1);
  } finally {
    repository.close();
  }
});

// --- The page ---

const startHousehold = async () => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  const clock = { now: () => Date.parse('2026-12-25T12:00:00Z') };
  let counter = 0;
  const service = createInventoryShoppingService({ repository, clock, idGenerator: () => `id-${++counter}` });
  const today = new Date(clock.now());
  const daysFromToday = (days: number): string =>
    new Date(Date.UTC(today.getFullYear(), today.getMonth(), today.getDate() + days)).toISOString().slice(0, 10);
  const add = (householdId: string, name: string, location: string | undefined, days: number | undefined): string =>
    service.createInventoryItem({
      householdId, name, unit: '盒', onHand: 3, lowStockAt: 1, restockTo: 4, location,
      expiresOn: days === undefined ? undefined : daysFromToday(days),
    }).itemId;
  const milk = add('home-a', '牛奶', '冰箱', 2);
  add('home-a', '餅乾', '儲藏室', -3);
  add('home-a', '白米', '儲藏室', undefined);
  const foreign = add('home-b', '鄰居的蛋', '鄰居的冰箱', 1);

  const audit: InventoryShoppingAuditRecord[] = [];
  const app = await startInventoryShoppingServer({
    repository, clock, port: 0,
    auditLog: record => audit.push(record),
    resolveTrustedSession: ({ headers }) => ({
      subjectId: 'someone', householdId: 'home-a', active: true, revoked: false,
      role: headers['x-test-role'] === 'viewer' ? 'viewer' : 'editor',
    }),
  });
  const page = async (query = ''): Promise<string> => {
    const response = await fetch(`${app.baseUrl}/inventory-shopping${query}`);
    assert.equal(response.status, 200);
    return response.text();
  };
  const csrfToken = (await page()).match(/name="csrfToken" value="([^"]+)"/)?.[1] ?? '';
  return {
    app, audit, milk, foreign, page,
    snapshot: () => JSON.stringify(repository.transaction(tx => ['home-a', 'home-b'].map(household =>
      [tx.listInventoryItems(household), tx.listShoppingItems(household)]))),
    post: (route: string, values: Record<string, string>, role = 'editor') => fetch(`${app.baseUrl}${route}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        'x-test-role': role,
        cookie: `inventory_shopping_csrf=${csrfToken}`,
      },
      body: new URLSearchParams({ ...values, csrfToken }),
      redirect: 'manual',
    }),
  };
};

const section = (page: string, testId: string): string =>
  page.split(`data-testid="${testId}">`)[1]?.split('</section>')[0] ?? '';
const namesIn = (html: string, tag: string): string[] =>
  [...html.matchAll(new RegExp(`<${tag}>([^<]+)</${tag}>`, 'g'))].map(match => match[1]!);

test('the page lists what to use first, filters by location, and stays in Traditional Chinese', async () => {
  const home = await startHousehold();
  try {
    const page = await home.page();
    assert.match(page, /<html lang="zh-Hant">/);
    assert.ok(page.indexOf('data-testid="expiry-section"') < page.indexOf('data-testid="inventory-section"'));
    const expiry = section(page, 'expiry-section');
    assert.match(expiry, /已過期 1 項・快到期 1 項/);
    assert.match(expiry, /已過期 3 天<\/span><strong>餅乾<\/strong>[\s\S]*2 天後到期<\/span><strong>牛奶<\/strong>/);
    assert.doesNotMatch(page, /鄰居/);

    const link = page.match(/<a href="([^"]+)">冰箱<\/a>/)?.[1]?.replaceAll('&amp;', '&');
    assert.ok(link, 'expected a location link');
    const fridge = await home.page(link.slice(link.indexOf('?')));
    assert.deepEqual(namesIn(section(fridge, 'expiry-section'), 'strong'), ['牛奶']);
    assert.deepEqual(namesIn(section(fridge, 'inventory-section'), 'h3'), ['牛奶']);
    // The other location stays reachable, and every form keeps the filter.
    assert.match(fridge, /aria-current="true">冰箱<\/a>/);
    assert.match(fridge, />儲藏室<\/a>/);
    const actions = [...fridge.matchAll(/<form method="post" action="([^"]+)"/g)].map(match => match[1]!);
    assert.ok(actions.length >= 6);
    for (const action of actions) {
      assert.equal(new URL(action.replaceAll('&amp;', '&'), home.app.baseUrl).searchParams.get('location'), '冰箱');
    }

    // Outside names and the brand, no English is left on the visible page.
    const visible = page.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ').replaceAll('Family Platform', '');
    assert.deepEqual(visible.match(/[A-Za-z]{2,}/g), null);
  } finally {
    await home.app.close();
  }
});

test('one press uses up stock from the page, keeps the filters, and restocks through the shopping list', async () => {
  const home = await startHousehold();
  try {
    const filters = '?q=&status=needed&inventory_q=&location=%E5%86%B0%E7%AE%B1';
    const page = await home.page(filters);
    const form = [...page.matchAll(/<form\b[\s\S]*?<\/form>/g)].map(match => match[0])
      .find(candidate => candidate.includes('data-testid="consume-one"'));
    const action = form?.match(/action="([^"]+)"/)?.[1]?.replaceAll('&amp;', '&');
    assert.ok(action);
    assert.match(form!, /name="quantity" value="1"/);

    const first = await home.post(action, { quantity: '1' });
    assert.equal(first.status, 303);
    const firstUrl = new URL(first.headers.get('location') ?? '', home.app.baseUrl);
    assert.equal(firstUrl.searchParams.get('location'), '冰箱');
    assert.equal(firstUrl.searchParams.get('status'), 'needed');
    const afterFirst = await home.page(firstUrl.search);
    assert.match(afterFirst, /data-testid="operation-notice">已扣掉用量。</);
    assert.match(afterFirst, /data-testid="inventory-on-hand">2 盒/);
    assert.match(afterFirst, /data-testid="shopping-list-empty"/);

    const second = await home.post(action, { quantity: '1.5' });
    const afterSecond = await home.page(new URL(second.headers.get('location') ?? '', home.app.baseUrl).search);
    assert.match(afterSecond, /庫存偏低，已列入採購清單。/);
    assert.match(afterSecond, /data-testid="inventory-on-hand">0.5 盒/);
    assert.match(afterSecond, /data-testid="consume-one"[^>]* disabled>/);
    assert.match(section(afterSecond, 'shopping-list-section'), /<strong>3.5 盒<\/strong>・低庫存自動加入/);

    const before = home.snapshot();
    for (const [quantity, status, message] of [
      ['0.6', 409, /「牛奶」只剩 0.5 盒，不能扣掉 0.6 盒。/],
      ['abc', 400, /用量必須是大於 0 的數字。/],
      ['', 400, /用量必須是大於 0 的數字。/],
      ['-1', 400, /用量必須是大於 0 的數字。/],
    ] as const) {
      const refused = await home.post(action, { quantity });
      assert.equal(refused.status, status, `quantity "${quantity}"`);
      assert.match(await refused.text(), message);
    }
    assert.equal(home.snapshot(), before, 'refused uses change nothing');

    const emptied = await home.post(action, { quantity: '0.5' });
    assert.equal(emptied.status, 303);
    const afterEmptied = await home.page(filters);
    assert.doesNotMatch(section(afterEmptied, 'inventory-section'), /data-testid="consume-/);
    assert.match(afterEmptied, /data-testid="expiry-empty"/);
  } finally {
    await home.app.close();
  }
});

test('viewers and other households cannot use up stock', async () => {
  const home = await startHousehold();
  try {
    const own = `/inventory-shopping/inventory/${home.milk}/consume`;
    const before = home.snapshot();
    const cases = [
      { name: 'viewer', status: 403, run: () => home.post(own, { quantity: '1' }, 'viewer') },
      { name: 'another household in the form', status: 403, run: () => home.post(own, { quantity: '1', householdId: 'home-b' }) },
      { name: 'another household in the URL', status: 403, run: () => home.post(`${own}?household=home-b`, { quantity: '1' }) },
      { name: "another household's item", status: 404, run: () => home.post(`/inventory-shopping/inventory/${home.foreign}/consume`, { quantity: '1' }) },
    ];
    for (const { name, status, run } of cases) {
      const response = await run();
      assert.equal(response.status, status, name);
      assert.doesNotMatch(await response.text(), /鄰居/, name);
    }
    assert.equal(home.snapshot(), before);
    assert.deepEqual(home.audit.map(({ action, outcome, reason }) => [action, outcome, reason]), [
      ['inventory.consume', 'denied', 'insufficient_role'],
      ['inventory.consume', 'denied', 'cross_household'],
      ['inventory.consume', 'denied', 'cross_household'],
    ]);

    assert.equal((await home.post(own, { quantity: '1' })).status, 303);
    assert.deepEqual(home.audit.at(-1)?.action, 'inventory.consume');
    assert.deepEqual(home.audit.at(-1)?.outcome, 'allowed');
  } finally {
    await home.app.close();
  }
});

// --- Backups ---

/** Written by the export v1 / schema v2 build; do not regenerate. */
const EXPORT_V1 = '{"schema":"inventory-shopping-export","version":1,"exportedAt":"2026-12-16T12:00:00.000Z","inventory":[{"householdId":"home-a","itemId":"rice","name":"Rice","unit":"bags","onHand":0,"lowStockAt":1,"restockTo":3,"createdAt":1000,"updatedAt":2000}],"shopping":[{"householdId":"home-a","itemId":"rice-request","name":"Rice","unit":"bags","quantity":3,"source":"inventory","inventoryItemId":"rice","status":"needed","createdAt":2000,"updatedAt":2000}],"checksum":"a754e11565cf89fb53a212c4608cfb8ed4b232828844f105f0c6b4c125c289c9"}';

test('backups taken before this version still restore: v1 exports, v1 to v3 snapshots, encrypted v2 snapshots', (t) => {
  const directory = workspaceDirectory(t);
  const expected = { inventory: [JSON.stringify(rice)], shopping: [JSON.stringify(riceRequest)] };
  const recordsOf = (path: string) => {
    new SqliteInventoryShoppingRepository(path).close();
    const { version, inventory, shopping } = inspectStore(path);
    assert.equal(version, 4);
    return { inventory, shopping };
  };

  const fromExport = join(directory, 'from-export.sqlite');
  restoreInventoryShoppingExport(JSON.parse(EXPORT_V1), fromExport);
  assert.deepEqual(recordsOf(fromExport), expected);

  for (const version of [1, 2, 3] as const) {
    const live = join(directory, `live-v${version}.sqlite`);
    writeLegacyStore(live, version);
    // Backing up reads the old store as it is; only opening it upgrades it.
    const { snapshotPath } = backupInventoryShoppingStore(live, join(directory, `backups-v${version}`));
    assert.equal(inspectStore(live).version, version);
    assert.equal(inspectStore(snapshotPath).version, version);
    const restored = join(directory, `restored-v${version}.sqlite`);
    restoreInventoryShoppingSnapshot(snapshotPath, restored);
    assert.deepEqual(recordsOf(restored), expected);
  }

  const passphrase = 'family-platform-test-passphrase';
  const { snapshotPath } = backupEncryptedInventoryShoppingStore(
    join(directory, 'live-v2.sqlite'), join(directory, 'encrypted'),
    { passphrase, keychain: createInMemoryBackupKeychain() },
  );
  const drill = drillEncryptedRestore(snapshotPath, join(directory, 'encrypted-drill'), { passphrase });
  assert.deepEqual([drill.inventoryCount, drill.shoppingCount], [1, 1]);
  assert.deepEqual(recordsOf(drill.restoredPath), expected);
});

test('an export round-trips location and expiry, and malformed values are refused', (t) => {
  const directory = workspaceDirectory(t);
  const live = join(directory, 'live.sqlite');
  const repository = new SqliteInventoryShoppingRepository(live);
  repository.transaction(tx => {
    tx.saveInventoryItem(rice);
    tx.saveInventoryItem({ ...rice, itemId: 'both', location: '冰箱', expiresOn: '2027-01-31' });
    tx.saveInventoryItem({ ...rice, itemId: 'place-only', location: '儲藏室' });
    tx.saveInventoryItem({ ...rice, itemId: 'date-only', expiresOn: '2027-01-31' });
    tx.saveShoppingItem(riceRequest);
  });
  repository.close();

  const now = at('2026-12-25T00:00:00.000Z');
  const data = exportInventoryShoppingStore(live, now);
  assert.equal(data.version, 3);
  const drill = drillInventoryShoppingRestore(live, join(directory, 'drill'), now);
  assert.deepEqual(exportInventoryShoppingStore(drill.restoredPath, now), data);
  const { inventory, shopping } = inspectStore(live);
  assert.deepEqual(inspectStore(drill.restoredPath).inventory, inventory);
  assert.deepEqual(inspectStore(drill.restoredPath).shopping, shopping);

  for (const [name, version, fields] of [
    ['impossible date', 2, { expiresOn: '2027-02-30' }],
    ['date is not text', 2, { expiresOn: 20270131 }],
    ['blank location', 2, { location: ' ' }],
    ['unknown field', 2, { shelf: '3' }],
    ['v1 has no location', 1, { location: '冰箱' }],
    ['v1 has no expiry', 1, { expiresOn: '2027-01-31' }],
    ['v2 has no deletion time', 2, { deletedAt: 3_000 }],
    ['deletion time is not a number', 3, { deletedAt: '2027-01-31' }],
  ] as const) {
    const records = [{ ...rice, ...fields }];
    assert.throws(() => validateInventoryShoppingExport({
      ...data, version, inventory: records, shopping: [],
      checksum: inventoryShoppingExportChecksum(records as never, []),
    }), /malformed inventory/, name);
  }
});
