import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import {
  backupInventoryShoppingStore,
  drillInventoryShoppingRestore,
  exportInventoryShoppingStore,
  inventoryShoppingExportChecksum,
  restoreInventoryShoppingSnapshot,
  validateInventoryShoppingExport,
} from '../src/backup.js';
import {
  createRepositoryCanonicalMigrationSink, planCanonicalMigration, rehearseCanonicalMigration,
} from '../src/canonical-migration.js';
import { startInventoryShoppingServer } from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import {
  DELETED_ITEM_RESTORE_DAYS, PURCHASED_PAGE_SIZE, RECENT_PURCHASE_DAYS,
  InventoryShoppingError, createInventoryShoppingService,
} from '../src/service.js';
import type { InventoryShoppingAuditRecord } from '../src/trusted-session.js';
import { UNDO_RECORD_RETENTION_MS, UNDO_WINDOW_MS } from '../src/undo.js';

const HOME = 'home-a';
const SECOND = 1_000;
const DAY = 24 * 60 * 60 * SECOND;

/** A household whose clock moves on every read, so any stray write shows in `updatedAt`. */
const createHousehold = (repository = new SqliteInventoryShoppingRepository(':memory:')) => {
  let now = Date.parse('2026-12-25T12:00:00Z');
  let counter = 0;
  const clock = { now: () => now += 1 };
  const service = createInventoryShoppingService({ repository, clock, idGenerator: () => `id-${++counter}` });
  return {
    repository,
    clock,
    service,
    wait: (milliseconds: number) => { now += milliseconds; },
    snapshot: () => repository.transaction(tx => [HOME, 'home-b'].map(household => ({
      inventory: tx.listInventoryItems(household),
      deleted: tx.listDeletedInventoryItems(household, 0),
      shopping: tx.listShoppingItems(household),
    }))),
    view: () => service.getWorkspace({ householdId: HOME }),
    addStock: (name: string, onHand: number, more: object = {}) => service.createInventoryItem({
      householdId: HOME, name, unit: '瓶', onHand, lowStockAt: 1, restockTo: 4, ...more,
    }).itemId,
    openRequestFor: (inventoryItemId: string): ShoppingListItem => {
      const request = repository.transaction(tx => tx.listOpenShoppingItems(HOME))
        .find(item => item.inventoryItemId === inventoryItemId);
      assert.ok(request, 'expected an open request');
      return request;
    },
  };
};
type Household = ReturnType<typeof createHousehold>;

const failsWith = (code: string, message: RegExp) => (thrown: unknown): boolean => {
  assert.ok(thrown instanceof InventoryShoppingError, String(thrown));
  assert.equal(thrown.code, code);
  assert.match(thrown.message, message);
  return true;
};

// --- Undo ---

/** Prepares a household, and returns the item involved with the press to undo. */
type Action = (home: Household) => { readonly itemId: string; readonly act: () => string };

const buy = (home: Household, itemId: string): string =>
  home.service.purchaseShoppingItem({ householdId: HOME, itemId }).undoId;
const use = (home: Household, itemId: string, quantity: number): string =>
  home.service.consumeInventoryItem({ householdId: HOME, itemId, quantity }).undoId;
const addToList = (home: Household, inventoryItemId: string, quantity: number): string =>
  home.service.selectInventoryProduct({ householdId: HOME, inventoryItemId, quantity }).itemId;

const ACTIONS = {
  'buying an automatic low-stock request': home => {
    const itemId = home.addStock('牛奶', 1, { location: '冰箱', expiresOn: '2027-01-31' });
    return { itemId, act: () => buy(home, home.openRequestFor(itemId).itemId) };
  },
  'buying an item picked from inventory': home => {
    const itemId = home.addStock('牛奶', 2.5);
    const request = addToList(home, itemId, 0.3);
    return { itemId, act: () => buy(home, request) };
  },
  // Stock is still low afterwards, so the next page view adds an automatic request.
  'buying too little of a low item picked from inventory': home => {
    const itemId = home.addStock('牛奶', 2);
    const request = addToList(home, itemId, 0.5);
    use(home, itemId, 2);
    return { itemId, act: () => buy(home, request) };
  },
  'buying an item typed in by hand': home => {
    const { itemId } = home.service.createManualShoppingItem({
      householdId: HOME, name: '洗碗精', unit: '罐', quantity: 2,
    });
    return { itemId, act: () => buy(home, itemId) };
  },
  'using stock, still plenty left': home => {
    const itemId = home.addStock('牛奶', 5);
    return { itemId, act: () => use(home, itemId, 1) };
  },
  'using stock down to low, which adds a request': home => {
    const itemId = home.addStock('牛奶', 2);
    return { itemId, act: () => use(home, itemId, 2) };
  },
  'using stock that was already low, which raises its request': home => {
    const itemId = home.addStock('牛奶', 0.3);
    return { itemId, act: () => use(home, itemId, 0.1) };
  },
  'using stock that is on the list by hand': home => {
    const itemId = home.addStock('牛奶', 2);
    addToList(home, itemId, 6);
    return { itemId, act: () => use(home, itemId, 2) };
  },
} satisfies Record<string, Action>;
type ActionName = keyof typeof ACTIONS;
const actionNames = Object.keys(ACTIONS) as ActionName[];

test('undo puts every field of the shopping list and the stock back, once', () => {
  for (const name of actionNames) {
    for (const pageViewed of [false, true]) {
      for (const wait of [0, UNDO_WINDOW_MS - SECOND]) {
        const label = `${name}, page viewed: ${pageViewed}, after ${wait} ms`;
        const home = createHousehold();
        home.addStock('白米', 0);
        const { act } = ACTIONS[name](home);
        const before = home.snapshot();
        home.wait(SECOND);
        const undoId = act();
        assert.notDeepEqual(home.snapshot(), before, label);
        if (pageViewed) home.view();
        home.wait(wait);

        assert.equal(home.service.canUndo({ householdId: HOME, undoId }), true, label);
        home.service.undo({ householdId: HOME, undoId });
        assert.deepEqual(home.snapshot(), before, label);
        home.view();
        assert.deepEqual(home.snapshot(), before, `${label}: and it stays that way`);

        // Pressing it again must not add or remove anything more.
        assert.equal(home.service.canUndo({ householdId: HOME, undoId }), false, label);
        assert.throws(() => home.service.undo({ householdId: HOME, undoId }), failsWith('conflict', /已經復原過/), label);
        assert.deepEqual(home.snapshot(), before, label);
        home.repository.close();
      }
    }
  }
});

test('undo is refused without changing anything: too late, changed by someone else, deleted, or not theirs', () => {
  const stocked = actionNames.filter(name => name !== 'buying an item typed in by hand');
  const edit = (home: Household, itemId: string, change: object): void => {
    const item = home.repository.transaction(tx => tx.findInventoryItem(HOME, itemId));
    assert.ok(item);
    home.service.updateInventoryItem({ ...item, ...change });
  };
  const cases: readonly {
    readonly name: string;
    readonly actions: readonly ActionName[];
    readonly meddle: (home: Household, itemId: string) => void;
    readonly householdId?: string;
    readonly code?: string;
    readonly message: RegExp;
  }[] = [
    {
      name: 'just past the window', actions: actionNames,
      meddle: home => home.wait(UNDO_WINDOW_MS), message: /已經超過 10 分鐘，不能復原/,
    },
    {
      name: 'long gone', actions: actionNames, code: 'not_found',
      meddle: home => {
        home.wait(UNDO_RECORD_RETENTION_MS + SECOND);
        use(home, home.addStock('雞蛋', 5), 1);
      },
      message: /找不到要復原的動作/,
    },
    {
      name: 'another household', actions: actionNames, householdId: 'home-b', code: 'not_found',
      meddle: () => {}, message: /找不到要復原的動作/,
    },
    {
      name: 'someone set the quantity', actions: stocked,
      meddle: (home, itemId) => edit(home, itemId, { onHand: 9 }), message: /「牛奶」之後又被改過，現在有 9 瓶/,
    },
    {
      name: 'someone renamed it', actions: stocked,
      meddle: (home, itemId) => edit(home, itemId, { name: '鮮奶' }), message: /「鮮奶」之後又被改過，現在有/,
    },
    {
      name: 'the item was deleted', actions: stocked,
      meddle: (home, itemId) => {
        home.service.deleteInventoryItem({ householdId: HOME, itemId, removeOpenRequest: true });
      },
      message: /「牛奶」已經被刪除，不能復原/,
    },
    {
      name: 'the purchase was removed from the list', actions: ['buying an item typed in by hand'],
      meddle: (home, itemId) => { home.service.removeManualShoppingItem({ householdId: HOME, itemId }); },
      message: /「洗碗精」的購買紀錄已經被移除/,
    },
    {
      name: 'someone put it on the list again',
      actions: ['buying an automatic low-stock request', 'buying an item picked from inventory'],
      meddle: (home, itemId) => { addToList(home, itemId, 7); },
      message: /「牛奶」之後又被加入採購清單，現在有/,
    },
  ];
  for (const { name, actions, meddle, householdId = HOME, code = 'conflict', message } of cases) {
    for (const action of actions) {
      const label = `${name}: ${action}`;
      const home = createHousehold();
      const { itemId, act } = ACTIONS[action](home);
      const undoId = act();
      meddle(home, itemId);
      const before = home.snapshot();
      assert.throws(() => home.service.undo({ householdId, undoId }), failsWith(code, message), label);
      assert.deepEqual(home.snapshot(), before, label);
      home.repository.close();
    }
  }
});

test("two people use the same item: the later one undoes first, and the first undo never removes the other's use", () => {
  const home = createHousehold();
  const milk = home.addStock('牛奶', 5);
  const mine = use(home, milk, 1);
  const theirs = use(home, milk, 2);
  assert.throws(() => home.service.undo({ householdId: HOME, undoId: mine }), failsWith('conflict', /現在有 2 瓶/));
  home.service.undo({ householdId: HOME, undoId: theirs });
  home.service.undo({ householdId: HOME, undoId: mine });
  assert.equal(home.view().inventory[0]?.onHand, 5);
  home.repository.close();
});

test('a request the family removed by hand stays removed when the use before it is undone', () => {
  const home = createHousehold();
  const milk = home.addStock('牛奶', 5);
  const request = addToList(home, milk, 6);
  const undoId = use(home, milk, 5);
  home.service.removeManualShoppingItem({ householdId: HOME, itemId: request });
  assert.equal(home.view().shoppingList[0]?.source, 'inventory');
  home.service.undo({ householdId: HOME, undoId });
  assert.deepEqual([home.view().inventory[0]?.onHand, home.view().shoppingList], [5, []]);
  home.repository.close();
});

// --- Deleting and bringing back ---

test('deleting an item: asks about an open request, hides the item everywhere, and can be taken back', () => {
  const requests = {
    none: () => {},
    automatic: (home, itemId) => { use(home, itemId, 5); },
    'picked by hand': (home, itemId) => { addToList(home, itemId, 2); },
  } satisfies Record<string, (home: Household, itemId: string) => void>;
  for (const [name, request] of Object.entries(requests)) {
    const home = createHousehold();
    const itemId = home.addStock('牛奶', 5, { location: '冰箱', expiresOn: '2026-12-26' });
    const other = home.addStock('白米', 0);
    buy(home, addToList(home, itemId, 1));
    request(home, itemId);
    const before = home.snapshot();
    const target = { householdId: HOME, itemId };

    if (name !== 'none') {
      assert.throws(() => home.service.deleteInventoryItem(target), failsWith('conflict', /「牛奶」還在採購清單上，刪除會一起移除/), name);
      assert.deepEqual(home.snapshot(), before, name);
    }
    home.service.deleteInventoryItem({ ...target, removeOpenRequest: name !== 'none' });
    const gone = home.view();
    assert.deepEqual(gone.inventory.map(item => item.itemId), [other], name);
    assert.deepEqual([gone.expiryAlerts, gone.locations, gone.lowStockCount, gone.neededCount], [[], [], 1, 1], name);
    assert.deepEqual(gone.recentlyDeleted.map(item => item.itemId), [itemId], name);
    // The purchase stays in the history; only the open request went.
    assert.equal(gone.purchased.recentCount, 1, name);
    for (const attempt of [
      () => home.service.deleteInventoryItem({ ...target, removeOpenRequest: true }),
      () => home.service.updateInventoryItem({ ...target, name: 'x', unit: 'x', onHand: 1, lowStockAt: 1, restockTo: 2 }),
      () => home.service.consumeInventoryItem({ ...target, quantity: 1 }),
      () => home.service.selectInventoryProduct({ householdId: HOME, inventoryItemId: itemId, quantity: 1 }),
      () => home.service.restoreInventoryItem({ householdId: 'home-b', itemId }),
      () => home.service.deleteInventoryItem({ householdId: 'home-b', itemId: other, removeOpenRequest: true }),
    ]) assert.throws(attempt, failsWith('not_found', /找不到這個品項/), name);

    home.wait(DELETED_ITEM_RESTORE_DAYS * DAY - SECOND);
    home.service.restoreInventoryItem(target);
    const [restored] = home.snapshot();
    assert.deepEqual(restored?.inventory, before[0]?.inventory, `${name}: every field and its place in the list`);
    assert.deepEqual(restored?.deleted, [], name);
    // A low item is asked for again; a request someone typed in is not made up.
    const open = home.view().shoppingList.filter(item => item.inventoryItemId === itemId && item.status === 'needed');
    assert.deepEqual(open.map(item => [item.source, item.quantity]), name === 'automatic' ? [['inventory', 3]] : [], name);
    assert.throws(() => home.service.restoreInventoryItem(target), failsWith('conflict', /「牛奶」已經在庫存裡了/), name);
    home.repository.close();
  }
});

test('bringing back is refused after 30 days or when the name is taken again', () => {
  const cases = [
    { name: 'too late', message: /刪除超過 30 天，不能找回/, meddle: (home: Household) => home.wait(DELETED_ITEM_RESTORE_DAYS * DAY) },
    { name: 'same name', message: /已經有「Milk」（現有 3 瓶）/, meddle: (home: Household) => { home.addStock('Milk', 3); } },
    { name: 'same name, other case', message: /已經有「MILK」（現有 3 瓶）/, meddle: (home: Household) => { home.addStock(' MILK ', 3); } },
  ];
  for (const { name, message, meddle } of cases) {
    const home = createHousehold();
    const itemId = home.addStock('Milk', 5);
    home.service.deleteInventoryItem({ householdId: HOME, itemId });
    meddle(home);
    assert.equal(home.view().recentlyDeleted.length, name === 'too late' ? 0 : 1, name);
    const before = home.snapshot();
    assert.throws(() => home.service.restoreInventoryItem({ householdId: HOME, itemId }), failsWith('conflict', message), name);
    assert.deepEqual(home.snapshot(), before, name);
    home.repository.close();
  }
});

// --- Purchases, page by page ---

const seedPurchases = (home: Household, count: number, daysAgo: number, name: string, householdId = HOME): void => {
  const at = home.clock.now() - daysAgo * DAY;
  home.repository.transaction(tx => {
    for (let index = 1; index <= count; index += 1) {
      const purchasedAt = at + index;
      tx.saveShoppingItem({
        householdId, itemId: `${name}-${daysAgo}-${index}`, name: `${name}${index}`, unit: '包', quantity: 1,
        source: 'manual', status: 'purchased', createdAt: purchasedAt, updatedAt: purchasedAt, purchasedAt,
      });
    }
  });
};

/** Counts the rows SQLite hands over from the shopping list while `run` works. */
const countShoppingRows = async <T>(run: () => T | Promise<T>): Promise<{ result: T; rows: number }> => {
  const { all, get } = StatementSync.prototype;
  let rows = 0;
  const count = (statement: StatementSync, returned: number): void => {
    if (/SELECT payload FROM shopping_list_items/.test(statement.sourceSQL)) rows += returned;
  };
  StatementSync.prototype.all = function counted(this: StatementSync, ...parameters: unknown[]) {
    const result = Reflect.apply(all, this, parameters);
    count(this, result.length);
    return result;
  } as typeof all;
  StatementSync.prototype.get = function counted(this: StatementSync, ...parameters: unknown[]) {
    const result = Reflect.apply(get, this, parameters);
    count(this, result === undefined ? 0 : 1);
    return result;
  } as typeof get;
  try {
    return { result: await run(), rows };
  } finally {
    Object.assign(StatementSync.prototype, { all, get });
  }
};

test('purchases: the last 30 days by default, older ones on request, one page read at a time', async () => {
  const home = createHousehold();
  home.addStock('牛奶', 0);
  seedPurchases(home, 200, 1, '餅乾');
  seedPurchases(home, 45, RECENT_PURCHASE_DAYS + 1, 'Éclair');
  seedPurchases(home, 3, 1, '鄰居的餅乾', 'home-b');

  const cases = [
    { ask: {}, period: 'recent', page: 1, pageCount: 10, first: '餅乾200', shown: 20 },
    { ask: { purchasedPage: 10 }, period: 'recent', page: 10, pageCount: 10, first: '餅乾20', shown: 20 },
    { ask: { purchasedPage: 11 }, period: 'recent', page: 10, pageCount: 10, first: '餅乾20', shown: 20 },
    { ask: { purchasedPage: Number.NaN }, period: 'recent', page: 1, pageCount: 10, first: '餅乾200', shown: 20 },
    { ask: { purchasedPage: -5 }, period: 'recent', page: 1, pageCount: 10, first: '餅乾200', shown: 20 },
    { ask: { purchasedPeriod: 'older' }, period: 'older', page: 1, pageCount: 3, first: 'Éclair45', shown: 20 },
    { ask: { purchasedPeriod: 'older', purchasedPage: 3 }, period: 'older', page: 3, pageCount: 3, first: 'Éclair5', shown: 5 },
    // Searching covers every page, whatever the case, and still reads one page.
    { ask: { query: '餅乾20' }, period: 'recent', page: 1, pageCount: 1, first: '餅乾200', shown: 2, counts: [2, 0] },
    { ask: { query: 'éCLAIR4', purchasedPeriod: 'older' }, period: 'older', page: 1, pageCount: 1, first: 'Éclair45', shown: 7, counts: [0, 7] },
    { ask: { query: "%' OR 1=1 --" }, period: 'recent', page: 1, pageCount: 1, first: undefined, shown: 0, counts: [0, 0] },
    { ask: { status: 'needed' }, period: 'recent', page: 1, pageCount: 10, first: undefined, shown: 0 },
  ] as const;
  for (const { ask, first, shown, ...expected } of cases) {
    const label = JSON.stringify(ask);
    const { result, rows } = await countShoppingRows(() => home.service.getWorkspace({ householdId: HOME, ...ask }));
    const purchased = result.shoppingList.filter(item => item.status === 'purchased');
    assert.deepEqual([purchased[0]?.name, purchased.length], [first, shown], label);
    const [recentCount, olderCount] = 'counts' in expected ? expected.counts : [200, 45];
    const { period, page, pageCount } = expected;
    assert.deepEqual(result.purchased, { period, page, pageCount, recentCount, olderCount }, label);
    // One open request, read once to refresh the list and once to show it.
    assert.equal(rows, shown + 2, `${label}: rows read`);
    assert.equal(result.neededCount, 1, label);
  }
  home.repository.close();
});

test('looking at the page does not rewrite requests that are already right', () => {
  const home = createHousehold();
  home.addStock('牛奶', 0);
  const before = home.snapshot();
  home.wait(DAY);
  home.view();
  assert.deepEqual(home.snapshot(), before);
  home.repository.close();
});

// --- The page ---

const startApp = async (repository?: SqliteInventoryShoppingRepository) => {
  const home = createHousehold(repository);
  const audit: InventoryShoppingAuditRecord[] = [];
  const app = await startInventoryShoppingServer({
    repository: home.repository, clock: home.clock, port: 0,
    auditLog: record => audit.push(record),
    resolveTrustedSession: ({ headers }) => ({
      subjectId: 'someone', active: true, revoked: false,
      householdId: headers['x-test-household'] ?? HOME,
      role: headers['x-test-role'] ?? 'editor',
    }),
  });
  const page = async (path = '/inventory-shopping', role = 'editor'): Promise<string> => {
    const response = await fetch(`${app.baseUrl}${path}`, { headers: { 'x-test-role': role } });
    assert.equal(response.status, 200);
    return response.text();
  };
  const csrfToken = (await page()).match(/name="csrfToken" value="([^"]+)"/)?.[1] ?? '';
  const post = (path: string, fields: Record<string, string>, headers: Record<string, string> = {}) =>
    fetch(`${app.baseUrl}${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        cookie: `inventory_shopping_csrf=${csrfToken}`,
        ...headers,
      },
      body: new URLSearchParams(fields),
      redirect: 'manual',
    });
  /** Presses a button the way a browser would: the form's own action and hidden fields. */
  const press = async (html: string, testId: string, extra: Record<string, string> = {}): Promise<Response> => {
    const form = [...html.matchAll(/<form\b[\s\S]*?<\/form>/g)].map(match => match[0])
      .find(candidate => candidate.includes(`data-testid="${testId}"`));
    assert.ok(form, `expected a ${testId} button`);
    const fields = [...form.matchAll(/<input type="hidden" name="([^"]+)" value="([^"]*)"/g)]
      .map(match => [match[1]!, match[2]!] as const);
    return post(form.match(/action="([^"]+)"/)![1]!.replaceAll('&amp;', '&'), { ...Object.fromEntries(fields), ...extra });
  };
  const follow = async (response: Response): Promise<string> => {
    assert.equal(response.status, 303, await response.clone().text());
    return page(response.headers.get('location') ?? '');
  };
  return { ...home, app, audit, csrfToken, page, post, press, follow };
};

const visibleText = (html: string): string => html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<[^>]+>/g, ' ');

test('from the page: undo sits next to the notice, works once, and explains a refusal', async () => {
  const home = await startApp();
  try {
    const milk = home.addStock('牛奶', 5, { location: '冰箱' });
    const path = '/inventory-shopping?location=%E5%86%B0%E7%AE%B1&purchased=older&purchased_page=2';
    const start = await home.page(path);
    const before = home.snapshot();

    const used = await home.follow(await home.press(start, 'consume-one'));
    assert.match(used, /data-testid="operation-notice">已扣掉用量。<\/p><form[^>]+data-testid="undo-form"/);
    assert.match(used, /data-testid="undo">復原<\/button><span class="item-meta">10 分鐘內有效/);
    const undone = await home.follow(await home.press(used, 'undo'));
    assert.match(undone, /data-testid="operation-notice">已復原，用掉的數量加回來了。/);
    assert.doesNotMatch(undone, /data-testid="undo"/);
    assert.match(undone, /aria-current="true">冰箱<\/a>/);
    assert.match(undone, /name="purchased" value="older"/);
    assert.deepEqual(home.snapshot(), before);
    assert.deepEqual(home.audit.map(({ action, outcome, itemId }) => [action, outcome, itemId]), [
      ['inventory.consume', 'allowed', milk], ['workspace.undo', 'allowed', milk],
    ]);
    const twice = await home.press(used, 'undo');
    assert.equal(twice.status, 409);
    assert.match(await twice.text(), /data-testid="operation-error">這個動作已經復原過了。/);

    home.service.createManualShoppingItem({ householdId: HOME, name: '洗碗精', unit: '罐', quantity: 2 });
    const bought = await home.follow(await home.press(await home.page(), 'purchase-shopping-item'));
    const back = await home.follow(await home.press(bought, 'undo'));
    assert.match(back, /已復原，這個項目回到待購買/);
    assert.match(back, /data-testid="purchase-shopping-item"/);

    const stale = await home.follow(await home.press(await home.page(), 'consume-one'));
    use(home, milk, 2);
    const refused = await home.press(stale, 'undo');
    assert.equal(refused.status, 409);
    assert.match(await refused.text(), /「牛奶」之後又被改過，現在有 2 瓶，所以沒有復原。/);

    // The offer disappears once it can no longer be accepted.
    const late = await home.press(await home.page(), 'consume-one');
    home.wait(UNDO_WINDOW_MS + SECOND);
    const latePage = await home.follow(late);
    assert.match(latePage, /data-testid="operation-notice"/);
    assert.doesNotMatch(latePage, /data-testid="undo"/);
  } finally {
    await home.app.close();
  }
});

test('from the page: deleting asks first, names the open request, and the item can be found again', async () => {
  const home = await startApp();
  try {
    const milk = home.addStock('牛奶', 5);
    const calm = await home.page();
    assert.match(calm, /<summary>刪除品項<\/summary>\s*<p class="item-meta">要刪除「牛奶」嗎？30 天內可以從「最近刪除」找回。/);
    assert.doesNotMatch(calm, /delete-removes-request|最近刪除（/);

    // Someone adds it to the list while this page is open: the old question no longer covers that.
    addToList(home, milk, 2);
    const stale = await home.press(calm, 'confirm-delete-inventory-item');
    assert.equal(stale.status, 409);
    const asked = await stale.text();
    assert.match(asked, /「牛奶」還在採購清單上，刪除會一起移除/);
    assert.match(asked, /data-testid="delete-removes-request">它還在採購清單上，會一起移除。/);

    const deleted = await home.follow(await home.press(asked, 'confirm-delete-inventory-item'));
    assert.match(deleted, /已刪除庫存品項。30 天內可以從「最近刪除」找回。/);
    assert.match(deleted, /data-testid="inventory-empty"/);
    assert.match(deleted, /<summary>最近刪除（1）<\/summary>/);
    assert.equal(home.view().neededCount, 0);
    // Outside the brand, no English is left on the visible page.
    assert.deepEqual(visibleText(deleted).replaceAll('Family Platform', '').match(/[A-Za-z]{2,}/g), null);

    const restored = await home.follow(await home.press(deleted, 'restore-inventory-item'));
    assert.match(restored, /已找回庫存品項。/);
    assert.match(restored, /data-testid="inventory-on-hand">5 瓶/);
    assert.deepEqual(home.audit.map(({ action, outcome, itemId }) => [action, outcome, itemId]), [
      ['inventory.delete', 'allowed', milk], ['inventory.restore', 'allowed', milk],
    ]);
  } finally {
    await home.app.close();
  }
});

test('from the page: 200 purchases are reached page by page, and each view reads only its own page', async () => {
  const home = await startApp();
  try {
    seedPurchases(home, 200, 1, '餅乾');
    const seen: string[] = [];
    let path: string | undefined = '/inventory-shopping?status=purchased';
    let pages = 0;
    while (path !== undefined) {
      const { result: html, rows } = await countShoppingRows(() => home.page(path));
      assert.equal(rows, PURCHASED_PAGE_SIZE);
      seen.push(...[...html.matchAll(/data-testid="shopping-item" data-shopping-id="([^"]+)"/g)].map(match => match[1]!));
      pages += 1;
      assert.match(html, new RegExp(`第 ${pages} 頁，共 10 頁`));
      path = html.match(/<a href="([^"#]+)#purchased" rel="next">/)?.[1]?.replaceAll('&amp;', '&');
    }
    assert.equal(pages, 10);
    assert.deepEqual(seen, Array.from({ length: 200 }, (_, index) => `餅乾-1-${200 - index}`));

    const older = await home.page('/inventory-shopping?purchased=older');
    assert.match(older, /data-testid="purchased-empty"/);
    assert.match(older, />最近 30 天（200）<\/a><a [^>]*aria-current="true">更早（0）<\/a>/);
    // A new search starts from its first page.
    const third = await home.page('/inventory-shopping?purchased_page=3');
    const search = third.match(/<form[^>]+data-testid="shopping-list-search-form">[\s\S]*?<\/form>/)?.[0] ?? '';
    assert.doesNotMatch(search, /purchased_page/);
  } finally {
    await home.app.close();
  }
});

test('undo, delete and bring back need an editor of this household and a valid form', async () => {
  const home = await startApp();
  try {
    const milk = home.addStock('豆漿', 5);
    const eggs = home.addStock('鴨蛋', 5);
    home.service.deleteInventoryItem({ householdId: HOME, itemId: eggs });
    const undoId = use(home, milk, 1);
    const before = home.snapshot();
    const routes = [
      [`/inventory-shopping/undo/${undoId}`, 'workspace.undo'],
      [`/inventory-shopping/inventory/${milk}/delete`, 'inventory.delete'],
      [`/inventory-shopping/inventory/${eggs}/restore`, 'inventory.restore'],
    ] as const;
    for (const [route, action] of routes) {
      const token = { csrfToken: home.csrfToken };
      const attempts = [
        ['viewer', 403, 'insufficient_role', () => home.post(route, token, { 'x-test-role': 'viewer' })],
        ['another household in the form', 403, 'cross_household', () => home.post(route, { ...token, householdId: 'home-b' })],
        ['another household in the URL', 403, 'cross_household', () => home.post(`${route}?household=home-b`, token)],
        ['no CSRF token', 403, 'csrf', () => home.post(route, {})],
        ['a wrong CSRF token', 403, 'csrf', () => home.post(route, { csrfToken: 'x'.repeat(43) })],
        ['no CSRF cookie', 403, 'csrf', () => home.post(route, token, { cookie: '' })],
        ['another site', 403, 'csrf', () => home.post(route, token, { 'sec-fetch-site': 'cross-site' })],
        ["another household's member", 404, undefined, () => home.post(route, token, { 'x-test-household': 'home-b' })],
      ] as const;
      for (const [name, status, reason, attempt] of attempts) {
        home.audit.length = 0;
        const response = await attempt();
        assert.equal(response.status, status, `${action}: ${name}`);
        assert.doesNotMatch(await response.text(), /豆漿|鴨蛋/, `${action}: ${name}`);
        assert.deepEqual(
          home.audit.map(record => [record.action, record.outcome, record.reason]),
          reason === undefined ? [] : [[action, 'denied', reason]],
          `${action}: ${name}`,
        );
      }
    }
    assert.deepEqual(home.snapshot(), before);

    // A viewer sees what was deleted, but no way to act on any of it.
    const viewerPage = await home.page(`/inventory-shopping?notice=inventory-consumed&undo=${undoId}`, 'viewer');
    assert.match(viewerPage, /最近刪除（1）/);
    assert.doesNotMatch(viewerPage, /<form method="post"/);

    for (const [route] of routes) assert.equal((await home.post(route, { csrfToken: home.csrfToken })).status, 303);
  } finally {
    await home.app.close();
  }
});

// --- Stores and backups ---

const workspaceDirectory = (t: TestContext): string => {
  const directory = mkdtempSync(join(tmpdir(), 'inventory-shopping-undo-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const rowsOf = (path: string) => {
  const database = new DatabaseSync(path, { readOnly: true });
  try {
    return {
      version: (database.prepare('PRAGMA user_version').get() as { user_version: number }).user_version,
      inventory: database.prepare('SELECT * FROM pantry_inventory_items ORDER BY entry_order').all(),
      shopping: database.prepare('SELECT * FROM shopping_list_items ORDER BY entry_order').all(),
    };
  } finally {
    database.close();
  }
};

test('a v3 store opens with every row unchanged, and its backup can be upgraded again', (t) => {
  const directory = workspaceDirectory(t);
  const live = join(directory, 'live.sqlite');
  const seeded = createHousehold(new SqliteInventoryShoppingRepository(live));
  for (let index = 0; index < 20; index += 1) seeded.addStock(`品項${index}`, index % 3, { location: '冰箱' });
  seedPurchases(seeded, 200, 40, '餅乾');
  seeded.repository.close();
  // Exactly what separates a v3 file from this one.
  const database = new DatabaseSync(live);
  database.exec('DROP TABLE undo_records; PRAGMA user_version = 3;');
  database.close();
  const v3 = rowsOf(live);
  assert.deepEqual([v3.version, v3.inventory.length], [3, 20]);

  const { snapshotPath } = backupInventoryShoppingStore(live, join(directory, 'backups'));
  assert.deepEqual(rowsOf(snapshotPath), v3);
  const restored = join(directory, 'restored.sqlite');
  restoreInventoryShoppingSnapshot(snapshotPath, restored);
  for (const path of [live, restored, snapshotPath]) {
    const home = createHousehold(new SqliteInventoryShoppingRepository(path));
    assert.deepEqual(rowsOf(path), { ...v3, version: 4 });
    const undoId = use(home, home.view().inventory[2]!.itemId, 1);
    home.service.undo({ householdId: HOME, undoId });
    assert.deepEqual(rowsOf(path), { ...v3, version: 4 });
    home.repository.close();
  }
});

test('undo and recently deleted survive a restart, and a restored backup keeps recently deleted items', (t) => {
  const directory = workspaceDirectory(t);
  const live = join(directory, 'live.sqlite');
  const first = createHousehold(new SqliteInventoryShoppingRepository(live));
  const eggs = first.addStock('雞蛋', 5, { expiresOn: '2027-01-31' });
  buy(first, addToList(first, eggs, 1));
  first.service.deleteInventoryItem({ householdId: HOME, itemId: eggs });
  const undoId = use(first, first.addStock('牛奶', 5), 1);
  first.repository.close();

  const now = { now: () => new Date('2026-12-26T00:00:00Z') };
  const data = exportInventoryShoppingStore(live, now);
  const { restoredPath } = drillInventoryShoppingRestore(live, join(directory, 'drill'), now);
  for (const path of [live, restoredPath]) {
    const home = createHousehold(new SqliteInventoryShoppingRepository(path));
    if (path === live) home.service.undo({ householdId: HOME, undoId });
    home.service.restoreInventoryItem({ householdId: HOME, itemId: eggs });
    assert.deepEqual(home.view().inventory.map(item => [item.name, item.onHand]), [['雞蛋', 6], ['牛奶', path === live ? 5 : 4]]);
    home.repository.close();
  }

  // A deleted item with an open request is not a state this program writes.
  const request: ShoppingListItem = {
    householdId: HOME, itemId: 'request', name: '雞蛋', unit: '瓶', quantity: 1, source: 'manual',
    inventoryItemId: eggs, status: 'needed', createdAt: 1, updatedAt: 1,
  };
  assert.throws(() => validateInventoryShoppingExport({
    ...data, shopping: [request], checksum: inventoryShoppingExportChecksum(data.inventory, [request]),
  }), /open request for a deleted product/);
});

test('moving data between surfaces neither brings deleted items back nor blocks their purchase history', () => {
  const deleted: PantryInventoryItem = {
    householdId: HOME, itemId: 'eggs', name: '雞蛋', unit: '盒', onHand: 1, lowStockAt: 1, restockTo: 2,
    createdAt: 1, updatedAt: 1, deletedAt: 2,
  };
  const purchase: ShoppingListItem = {
    householdId: HOME, itemId: 'bought', name: '雞蛋', unit: '盒', quantity: 1, source: 'manual',
    inventoryItemId: 'eggs', status: 'purchased', createdAt: 1, updatedAt: 1, purchasedAt: 1,
  };
  const outward = (acknowledgedLossyFields: string[]) => planCanonicalMigration({
    direction: 'inventory-shopping-to-household-surfaces', householdId: HOME,
    policy: { acknowledgedLossyFields },
    inventoryShoppingInventory: [deleted], inventoryShoppingShopping: [purchase],
  });
  assert.equal(outward(['unit', 'restockTo', 'status', 'purchasedAt']).applyable, false);
  const plan = outward(['unit', 'restockTo', 'status', 'purchasedAt', 'deletedAt']);
  assert.equal(plan.applyable, true);
  assert.deepEqual(plan.householdInventoryItems, []);
  assert.equal(plan.householdShoppingItems[0]?.sourceInventoryItemId, null);

  const home = createHousehold();
  const inward = planCanonicalMigration({
    direction: 'household-surfaces-to-inventory-shopping', householdId: HOME,
    policy: { defaultUnit: '盒', deriveRestockTo: () => 9 },
    householdInventory: [{ id: 'eggs', householdId: HOME, name: '雞蛋', quantity: 5, minimumQuantity: 1, createdAt: 1, updatedAt: 1 }],
  });
  const sink = createRepositoryCanonicalMigrationSink(home.repository);
  const itemId = inward.inventoryItems[0]!.itemId;
  assert.equal(rehearseCanonicalMigration(inward, sink).inserted, 1);
  home.service.deleteInventoryItem({ householdId: HOME, itemId });
  const before = home.snapshot();
  assert.deepEqual(rehearseCanonicalMigration(inward, sink).conflicts, [`inventory/${itemId}`]);
  assert.deepEqual(home.snapshot(), before);
  home.repository.close();
});
