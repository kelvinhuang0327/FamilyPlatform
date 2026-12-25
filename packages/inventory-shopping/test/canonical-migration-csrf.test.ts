import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createInMemoryCanonicalMigrationSink,
  createRepositoryCanonicalMigrationSink,
  planCanonicalMigration,
  rehearseCanonicalMigration,
  type CanonicalMigrationInput,
} from '../src/canonical-migration.js';
import { startInventoryShoppingServer } from '../src/http-server.js';
import { SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';

// F2 + F4 (fable-method: whole class of cases, table-driven).
// F1 defaults to /inventory-shopping as the main surface; migration stays a
// synthetic rehearsal, in both directions, and must be idempotent.

const householdId = 'synthetic-household';

const toInventoryShopping: CanonicalMigrationInput = {
  direction: 'household-surfaces-to-inventory-shopping',
  householdId,
  policy: {
    defaultUnit: 'items',
    deriveRestockTo: record => record.minimumQuantity + 4,
  },
  householdInventory: [
    {
      id: 'inv-rice', householdId, name: 'Rice', location: 'pantry',
      quantity: 5, minimumQuantity: 1, expiresOn: '2027-01-01',
      createdAt: 1000, updatedAt: 2000,
    },
    {
      id: 'inv-milk', householdId, name: 'Oat milk',
      quantity: 1, minimumQuantity: 2, createdAt: 1000, updatedAt: 2000,
    },
  ],
  householdShopping: [
    {
      id: 'shop-soap', householdId, sourceInventoryItemId: null,
      itemName: 'Dish soap', requestedQuantity: 2, createdAt: 1000, updatedAt: 2000,
    },
    {
      id: 'shop-milk', householdId, sourceInventoryItemId: 'inv-milk',
      itemName: 'Oat milk', requestedQuantity: 3, createdAt: 1000, updatedAt: 2000,
    },
  ],
};

const toHouseholdSurfaces: CanonicalMigrationInput = {
  direction: 'inventory-shopping-to-household-surfaces',
  householdId,
  policy: { acknowledgedLossyFields: ['unit', 'restockTo', 'status', 'purchasedAt'] },
  inventoryShoppingInventory: [
    {
      householdId, itemId: 'pantry-rice', name: 'Rice', unit: 'bags',
      onHand: 5, lowStockAt: 1, restockTo: 6, createdAt: 1000, updatedAt: 2000,
      location: 'pantry', expiresOn: '2027-01-01',
    },
  ],
  inventoryShoppingShopping: [
    {
      householdId, itemId: 'list-soap', name: 'Dish soap', unit: 'bottles',
      quantity: 2, source: 'manual', status: 'needed', createdAt: 1000, updatedAt: 2000,
    },
    {
      householdId, itemId: 'list-rice', name: 'Rice', unit: 'bags',
      quantity: 1, source: 'manual', inventoryItemId: 'pantry-rice',
      status: 'purchased', createdAt: 1000, updatedAt: 2000, purchasedAt: 3000,
    },
  ],
};

test('F2 rehearsal is idempotent in both directions (synthetic data only)', () => {
  for (const input of [toInventoryShopping, toHouseholdSurfaces]) {
    const plan = planCanonicalMigration(input);
    assert.equal(plan.applyable, true, JSON.stringify(plan.issues));
    const sink = createInMemoryCanonicalMigrationSink();

    const first = rehearseCanonicalMigration(plan, sink);
    const afterFirst = sink.snapshot();
    const second = rehearseCanonicalMigration(plan, sink);

    assert.ok(first.inserted > 0);
    assert.equal(first.skippedIdentical, 0);
    assert.deepEqual(first.conflicts, []);
    assert.equal(second.inserted, 0, 're-running the same plan inserts nothing');
    assert.equal(second.skippedIdentical, first.inserted);
    assert.deepEqual(second.conflicts, []);
    assert.equal(sink.snapshot(), afterFirst, 'state is unchanged by the re-run');
  }
});

test('F2 location and expiresOn survive in both directions without any acknowledgement', () => {
  const forward = planCanonicalMigration(toInventoryShopping);
  assert.deepEqual(forward.issues, []);
  assert.deepEqual(
    Object.fromEntries(forward.inventoryItems.map(item => [item.name, [item.location, item.expiresOn]])),
    { Rice: ['pantry', '2027-01-01'], 'Oat milk': [undefined, undefined] },
  );
  const reverse = planCanonicalMigration(toHouseholdSurfaces);
  assert.deepEqual(
    reverse.householdInventoryItems.map(item => [item.name, item.location, item.expiresOn]),
    [['Rice', 'pantry', '2027-01-01']],
  );
});

test('F2 plan is deterministic regardless of source order', () => {
  const shuffled: CanonicalMigrationInput = {
    ...toInventoryShopping,
    householdInventory: [...(toInventoryShopping.householdInventory ?? [])].reverse(),
    householdShopping: [...(toInventoryShopping.householdShopping ?? [])].reverse(),
  };
  assert.equal(
    planCanonicalMigration(shuffled).planDigest,
    planCanonicalMigration(toInventoryShopping).planDigest,
  );
});

test('F2 rehearsal against a synthetic repository store is idempotent and never overwrites conflicts', () => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  try {
    const plan = planCanonicalMigration(toInventoryShopping);
    const sink = createRepositoryCanonicalMigrationSink(repository);
    const first = rehearseCanonicalMigration(plan, sink);
    const second = rehearseCanonicalMigration(plan, sink);
    assert.equal(second.inserted, 0);
    assert.equal(second.skippedIdentical, first.inserted);

    // A different record squatting on a planned id is a conflict, not an overwrite.
    const squatted = plan.inventoryItems[0]!;
    repository.transaction(tx => tx.saveInventoryItem({ ...squatted, name: 'Changed elsewhere' }));
    const third = rehearseCanonicalMigration(plan, sink);
    assert.equal(third.inserted, 0);
    assert.deepEqual(third.conflicts, [`inventory/${squatted.itemId}`]);
    assert.equal(
      repository.transaction(tx => tx.findInventoryItem(householdId, squatted.itemId))?.name,
      'Changed elsewhere',
    );
  } finally {
    repository.close();
  }
});

test('F2 blocking issues: whole class of unsafe plans is refused, not guessed', () => {
  const cases: readonly {
    name: string;
    input: CanonicalMigrationInput;
    code: string;
  }[] = [
    ...[
      { name: 'impossible expiry date', details: { expiresOn: '2027-02-30' } },
      { name: 'blank location', details: { location: '  ' } },
    ].flatMap(({ name, details }) => [
      {
        name,
        input: {
          ...toInventoryShopping,
          householdInventory: [{ ...toInventoryShopping.householdInventory![1]!, ...details }],
          householdShopping: [],
        },
        code: 'invalid_record',
      },
      {
        name: `${name} (reverse)`,
        input: {
          ...toHouseholdSurfaces,
          inventoryShoppingInventory: [{ ...toHouseholdSurfaces.inventoryShoppingInventory![0]!, ...details }],
          inventoryShoppingShopping: [],
        },
        code: 'invalid_record',
      },
    ]),
    {
      name: 'lossy unit/restockTo without acknowledgement (reverse)',
      input: { ...toHouseholdSurfaces, policy: { acknowledgedLossyFields: [] } },
      code: 'unacknowledged_lossy_field',
    },
    {
      name: 'missing defaultUnit policy',
      input: { ...toInventoryShopping, policy: { deriveRestockTo: r => r.minimumQuantity + 1 } },
      code: 'missing_policy',
    },
    {
      name: 'restock derivation not above minimum',
      input: { ...toInventoryShopping, policy: { ...toInventoryShopping.policy, deriveRestockTo: r => r.minimumQuantity } },
      code: 'missing_policy',
    },
    {
      name: 'duplicate source id',
      input: {
        ...toInventoryShopping,
        householdInventory: [
          ...(toInventoryShopping.householdInventory ?? []),
          (toInventoryShopping.householdInventory ?? [])[0]!,
        ],
      },
      code: 'duplicate_source_id',
    },
    {
      name: 'shopping record linked to inventory outside the plan',
      input: {
        ...toInventoryShopping,
        householdShopping: [{
          id: 'shop-orphan', householdId, sourceInventoryItemId: 'inv-missing',
          itemName: 'Ghost', requestedQuantity: 1, createdAt: 1, updatedAt: 1,
        }],
      },
      code: 'unknown_linked_inventory',
    },
    {
      name: 'record from another household',
      input: {
        ...toInventoryShopping,
        householdInventory: [{
          id: 'inv-other', householdId: 'someone-else', name: 'Rice',
          quantity: 1, minimumQuantity: 0, createdAt: 1, updatedAt: 1,
        }],
      },
      code: 'invalid_record',
    },
    {
      name: 'invalid quantity',
      input: {
        ...toInventoryShopping,
        householdShopping: [{
          id: 'shop-bad', householdId, sourceInventoryItemId: null,
          itemName: 'Soap', requestedQuantity: 0, createdAt: 1, updatedAt: 1,
        }],
      },
      code: 'invalid_record',
    },
  ];

  for (const { name, input, code } of cases) {
    const plan = planCanonicalMigration(input);
    assert.equal(plan.applyable, false, name);
    assert.ok(
      plan.issues.some(issue => issue.blocking && issue.code === code),
      `${name}: expected blocking ${code}, got ${JSON.stringify(plan.issues)}`,
    );
    assert.throws(
      () => rehearseCanonicalMigration(plan, createInMemoryCanonicalMigrationSink()),
      /not applyable/,
      name,
    );
  }
});

test('F2 same name on two surfaces warns and keeps both records separate', () => {
  const plan = planCanonicalMigration({
    ...toInventoryShopping,
    inventoryShoppingInventory: [{
      householdId, itemId: 'existing-rice', name: ' rice ', unit: 'bags',
      onHand: 2, lowStockAt: 1, restockTo: 4, createdAt: 1, updatedAt: 1,
    }],
  });
  assert.equal(plan.applyable, true);
  assert.ok(plan.issues.some(issue => !issue.blocking && issue.code === 'possible_duplicate_name'));
});

// --- F4: CSRF token required on every POST route ---

interface SeededServer {
  baseUrl: string;
  close(): Promise<void>;
  csrfToken: string;
  snapshot(): string;
  inventoryItemId: string;
  manualItemId: string;
}

const startSeededServer = async (): Promise<SeededServer> => {
  const repository = new SqliteInventoryShoppingRepository(':memory:');
  let counter = 0;
  const service = createInventoryShoppingService({
    repository,
    idGenerator: () => `seed-${++counter}`,
  });
  const inventory = service.createInventoryItem({
    householdId, name: 'Rice', unit: 'bags', onHand: 5, lowStockAt: 1, restockTo: 6,
  });
  const manual = service.createManualShoppingItem({
    householdId, name: 'Dish soap', unit: 'bottles', quantity: 1,
  });
  const app = await startInventoryShoppingServer({ householdId, repository, port: 0 });
  const pageResponse = await fetch(`${app.baseUrl}/inventory-shopping`);
  assert.equal(pageResponse.status, 200);
  const setCookie = pageResponse.headers.get('set-cookie') ?? '';
  assert.match(setCookie, /inventory_shopping_csrf=[^;]+; Path=\/inventory-shopping; HttpOnly; SameSite=Strict/);
  const page = await pageResponse.text();
  const csrfToken = page.match(/name="csrfToken" value="([^"]+)"/)?.[1];
  assert.ok(csrfToken, 'expected CSRF token in rendered forms');
  // Every POST form on the page carries the token; GET search forms do not need it.
  const postForms = [...page.matchAll(/<form method="post"[\s\S]*?<\/form>/g)].map(m => m[0]);
  assert.ok(postForms.length >= 5);
  for (const form of postForms) assert.match(form, /name="csrfToken"/);

  return {
    baseUrl: app.baseUrl,
    close: () => app.close(),
    csrfToken,
    inventoryItemId: inventory.itemId,
    manualItemId: manual.itemId,
    snapshot: () => JSON.stringify(repository.transaction(tx => ({
      inventory: tx.listInventoryItems(householdId),
      shopping: tx.listShoppingItems(householdId),
    }))),
  };
};

const post = (
  server: SeededServer,
  route: string,
  values: Record<string, string>,
  options: { formToken?: string; cookieToken?: string } = {},
): Promise<Response> => fetch(`${server.baseUrl}${route}`, {
  method: 'POST',
  headers: {
    'content-type': 'application/x-www-form-urlencoded',
    ...(options.cookieToken === undefined
      ? {}
      : { cookie: `inventory_shopping_csrf=${options.cookieToken}` }),
  },
  body: new URLSearchParams({
    ...values,
    ...(options.formToken === undefined ? {} : { csrfToken: options.formToken }),
  }),
  redirect: 'manual',
});

test('F4: missing or wrong CSRF token is rejected on every POST route without mutating state', async () => {
  const server = await startSeededServer();
  try {
    const routes: readonly { name: string; route: string; values: Record<string, string> }[] = [
      { name: 'create inventory', route: '/inventory-shopping/inventory', values: { name: 'Coffee', unit: 'bags', onHand: '1', lowStockAt: '1', restockTo: '3' } },
      { name: 'create manual item', route: '/inventory-shopping/items', values: { name: 'Soap', unit: 'bars', quantity: '1' } },
      { name: 'select product', route: '/inventory-shopping/items/from-inventory', values: { inventoryItemId: server.inventoryItemId, quantity: '1' } },
      { name: 'update inventory', route: `/inventory-shopping/inventory/${server.inventoryItemId}`, values: { name: 'Rice XL', unit: 'bags', onHand: '9', lowStockAt: '1', restockTo: '10' } },
      { name: 'consume inventory', route: `/inventory-shopping/inventory/${server.inventoryItemId}/consume`, values: { quantity: '1' } },
      { name: 'update manual item', route: `/inventory-shopping/items/${server.manualItemId}`, values: { name: 'Soap XL', unit: 'bottles', quantity: '9' } },
      { name: 'purchase item', route: `/inventory-shopping/items/${server.manualItemId}/purchase`, values: {} },
      { name: 'remove item', route: `/inventory-shopping/items/${server.manualItemId}/remove`, values: {} },
      { name: 'unknown action', route: '/inventory-shopping/nope', values: {} },
    ];
    const variants: readonly { name: string; options: { formToken?: string; cookieToken?: string } }[] = [
      { name: 'no token, no cookie', options: {} },
      { name: 'wrong form token', options: { formToken: 'wrong-token', cookieToken: server.csrfToken } },
      { name: 'correct form token, no cookie', options: { formToken: server.csrfToken } },
      { name: 'correct form token, wrong cookie', options: { formToken: server.csrfToken, cookieToken: 'wrong-token' } },
      { name: 'empty form token', options: { formToken: '', cookieToken: server.csrfToken } },
    ];

    const before = server.snapshot();
    for (const { name, route, values } of routes) {
      for (const variant of variants) {
        const response = await post(server, route, values, variant.options);
        assert.equal(response.status, 403, `${name} / ${variant.name}`);
        await response.text();
      }
    }
    assert.equal(server.snapshot(), before, 'rejected POSTs must not mutate state');
  } finally {
    await server.close();
  }
});

test('F4: correct CSRF token + cookie succeeds on representative POST routes', async () => {
  const server = await startSeededServer();
  try {
    const auth = { formToken: server.csrfToken, cookieToken: server.csrfToken };
    const created = await post(server, '/inventory-shopping/items',
      { name: 'Paper towels', unit: 'rolls', quantity: '2' }, auth);
    assert.equal(created.status, 303);
    const purchased = await post(server,
      `/inventory-shopping/items/${server.manualItemId}/purchase`, {}, auth);
    assert.equal(purchased.status, 303);
    const page = await (await fetch(`${server.baseUrl}/inventory-shopping`)).text();
    assert.match(page, /Paper towels/);
  } finally {
    await server.close();
  }
});
