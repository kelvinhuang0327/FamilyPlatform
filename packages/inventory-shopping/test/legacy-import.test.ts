import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import {
  backupInventoryShoppingStore,
  exportInventoryShoppingStore,
  restoreInventoryShoppingExport,
  restoreInventoryShoppingSnapshot,
} from '../src/backup.js';
import {
  applyLegacyImport,
  importBackupDirectory,
  previewLegacyImport,
  type LegacyImportOptions,
  type LegacyImportPreview,
  type LegacyImportResult,
  type SameNameChoice,
} from '../src/legacy-import.js';
import { runLegacyImportCli } from '../src/legacy-import-cli.js';
import { LegacyImportError, type LegacySourceKind } from '../src/legacy-import-sources.js';
import { SCHEMA_VERSION, SqliteInventoryShoppingRepository } from '../src/repository.js';
import { createInventoryShoppingService } from '../src/service.js';

const HOME = 'local-household';
const OLD_HOME = 'household-1';
const NOW = new Date('2026-12-26T12:00:00.000Z');
const now = () => NOW;

const workspaceDirectory = (t: TestContext): string => {
  const directory = mkdtempSync(join(tmpdir(), 'legacy-import-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
};

const sha256 = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex');

type Row = Readonly<Record<string, unknown>>;

const INVENTORY_TABLE = `CREATE TABLE household_inventory_items (
  id TEXT NOT NULL, household_id TEXT NOT NULL, name TEXT NOT NULL, location TEXT,
  quantity REAL NOT NULL CHECK (quantity >= 0), minimum_quantity REAL NOT NULL CHECK (minimum_quantity >= 0),
  expires_on TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (household_id, id)) STRICT;`;
const SHOPPING_TABLE = `CREATE TABLE household_shopping_list_items (
  id TEXT NOT NULL, household_id TEXT NOT NULL, source_inventory_item_id TEXT, item_name TEXT NOT NULL,
  requested_quantity REAL NOT NULL CHECK (requested_quantity > 0),
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (household_id, id)) STRICT;`;
const MAIN_PAGE_TABLES = `
  CREATE TABLE pantry_inventory_items (entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL, payload TEXT NOT NULL) STRICT;
  CREATE UNIQUE INDEX pantry_inventory_items_identity ON pantry_inventory_items (household_id, item_id);
  CREATE TABLE shopping_list_items (entry_order INTEGER PRIMARY KEY, household_id TEXT NOT NULL, item_id TEXT NOT NULL,
    source TEXT NOT NULL, inventory_item_id TEXT, status TEXT NOT NULL, payload TEXT NOT NULL) STRICT;
  CREATE UNIQUE INDEX shopping_list_items_identity ON shopping_list_items (household_id, item_id);
  CREATE UNIQUE INDEX shopping_list_one_open_linked_product ON shopping_list_items (household_id, inventory_item_id)
    WHERE inventory_item_id IS NOT NULL AND status = 'needed';`;
/** Same columns without the constraints, for rows no build would have written. */
const relaxed = (sql: string): string => sql
  .replace(/(?<! IS) NOT NULL/g, '').replaceAll(' STRICT', '').replace(/ CHECK \([^)]*\)/g, '').replace(', PRIMARY KEY (household_id, id)', '');

const insertRows = (database: DatabaseSync, table: string, rows: readonly Row[]): void => {
  for (const row of rows) {
    const columns = Object.keys(row);
    database.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
      .run(...Object.values(row) as (string | number | null)[]);
  }
};

interface OldFile {
  readonly version?: number;
  readonly tableSql?: string;
  readonly rows?: readonly Row[];
}

/** Every test names its product the same way for each kind of file. */
interface Product {
  readonly id: string;
  readonly name: string | null;
  readonly quantity: number | null;
  readonly unit?: string;
  readonly expiresOn?: string;
  readonly householdId?: string;
}

const inventoryRow = (product: Product, extra: Row = {}): Row => ({
  id: product.id, household_id: product.householdId ?? OLD_HOME, name: product.name, location: '冰箱',
  quantity: product.quantity, minimum_quantity: 1, expires_on: product.expiresOn ?? null,
  created_at: 1_000, updated_at: 2_000, ...extra,
});
const shoppingRow = (product: Product, extra: Row = {}): Row => ({
  id: product.id, household_id: product.householdId ?? OLD_HOME, source_inventory_item_id: null,
  item_name: product.name, requested_quantity: product.quantity, created_at: 1_000, updated_at: 2_000, ...extra,
});
const mainPageRow = (product: Product, extra: Row = {}): Row => {
  const householdId = product.householdId ?? OLD_HOME;
  return {
    household_id: householdId,
    item_id: product.id,
    payload: JSON.stringify({
      householdId, itemId: product.id, name: product.name, unit: product.unit ?? '個', onHand: product.quantity,
      lowStockAt: 1, restockTo: 4, createdAt: 1_000, updatedAt: 2_000,
      ...(product.expiresOn === undefined ? {} : { expiresOn: product.expiresOn }), ...extra,
    }),
  };
};
const mainPageShoppingRow = (id: string, extra: Partial<ShoppingListItem> = {}): Row => {
  const item: ShoppingListItem = {
    householdId: OLD_HOME, itemId: id, name: '米', unit: '包', quantity: 1, source: 'manual', status: 'needed',
    createdAt: 1_000, updatedAt: 2_000, ...extra,
  };
  return {
    household_id: item.householdId, item_id: id, source: item.source,
    inventory_item_id: item.inventoryItemId ?? null, status: item.status, payload: JSON.stringify(item),
  };
};

const KINDS = {
  inventory: { table: 'household_inventory_items', sql: INVENTORY_TABLE, version: 1, unknownVersion: 2, row: inventoryRow },
  'shopping-list': { table: 'household_shopping_list_items', sql: SHOPPING_TABLE, version: 2, unknownVersion: 3, row: shoppingRow },
  'main-page': {
    table: 'pantry_inventory_items', sql: MAIN_PAGE_TABLES, version: 3, unknownVersion: SCHEMA_VERSION + 1, row: mainPageRow,
  },
} as const;
const kinds = Object.keys(KINDS) as LegacySourceKind[];

const writeOldFile = (path: string, kind: LegacySourceKind, { version, tableSql, rows = [] }: OldFile = {}): string => {
  const database = new DatabaseSync(path);
  database.exec(tableSql ?? KINDS[kind].sql);
  insertRows(database, KINDS[kind].table, rows);
  database.exec(`PRAGMA user_version = ${version ?? KINDS[kind].version}`);
  database.close();
  return path;
};

const rice: PantryInventoryItem = {
  householdId: HOME, itemId: 'rice', name: '米', unit: '個', onHand: 5, lowStockAt: 1, restockTo: 6, createdAt: 10, updatedAt: 20,
};
const riceRequest: ShoppingListItem = {
  householdId: HOME, itemId: 'rice-request', name: '米', unit: '個', quantity: 2, source: 'manual', status: 'needed', createdAt: 10, updatedAt: 20,
};

const writeTarget = (
  path: string,
  { inventory = [], shopping = [] }: { inventory?: readonly PantryInventoryItem[]; shopping?: readonly ShoppingListItem[] } = {},
): string => {
  const repository = new SqliteInventoryShoppingRepository(path);
  repository.transaction(transaction => {
    for (const item of inventory) transaction.saveInventoryItem(item);
    for (const item of shopping) transaction.saveShoppingItem(item);
  });
  repository.close();
  return path;
};

const withDatabase = <T>(path: string, use: (database: DatabaseSync) => T): T => {
  const database = new DatabaseSync(path);
  try {
    return use(database);
  } finally {
    database.close();
  }
};

/** Everything in a store: version, tables and every row. */
const dump = (path: string): unknown => withDatabase(path, database => ({
  version: database.prepare('PRAGMA user_version').get(),
  tables: (database.prepare("SELECT name, sql FROM sqlite_schema WHERE type IN ('table', 'index') ORDER BY name").all() as Row[])
    .map(({ name, sql }) => [name, sql]),
  inventory: database.prepare('SELECT * FROM pantry_inventory_items ORDER BY entry_order').all(),
  shopping: database.prepare('SELECT * FROM shopping_list_items ORDER BY entry_order').all(),
}));

const stored = (path: string): { inventory: PantryInventoryItem[]; shopping: ShoppingListItem[] } => withDatabase(path, database => {
  const payloads = <T>(table: string): T[] => (database.prepare(`SELECT payload FROM ${table} ORDER BY entry_order`).all() as Row[])
    .map(row => JSON.parse(String(row.payload)) as T);
  return { inventory: payloads('pantry_inventory_items'), shopping: payloads('shopping_list_items') };
});

const lines = (preview: LegacyImportPreview, action: string): string[] =>
  preview.entries.filter(entry => entry.action === action).map(({ description, notes }) => [description, ...notes].join('｜'));

interface Scene {
  readonly options: LegacyImportOptions;
  readonly target: string;
  readonly files: readonly string[];
}

const scene = (
  directory: string,
  sources: readonly { readonly kind: LegacySourceKind; readonly file?: OldFile }[],
  target: { inventory?: readonly PantryInventoryItem[]; shopping?: readonly ShoppingListItem[] } = {},
): Scene => {
  const targetFilePath = writeTarget(join(directory, 'main.sqlite'), target);
  const written = sources.map(({ kind, file }, index) => ({ kind, filePath: writeOldFile(join(directory, `old-${index}.sqlite`), kind, file) }));
  return {
    options: { targetFilePath, sources: written, unit: '個', now },
    target: targetFilePath,
    files: [targetFilePath, ...written.map(({ filePath }) => filePath)],
  };
};

/** Previews, proves that nothing moved, applies, and proves the result is what the preview said. */
const previewThenApply = ({ options, target, files }: Scene): { preview: LegacyImportPreview; result: LegacyImportResult } => {
  const hashes = files.map(sha256);
  const before = stored(target);
  const preview = previewLegacyImport(options);
  assert.deepEqual(files.map(sha256), hashes, 'a preview leaves every file byte for byte as it was');
  const result = applyLegacyImport({ ...options, previewCode: preview.previewCode });
  assert.deepEqual(files.slice(1).map(sha256), hashes.slice(1), 'an import never touches the old files');
  assert.deepEqual([result.entries, result.counts], [preview.entries, preview.counts]);
  const after = stored(target);
  assert.equal(
    after.inventory.length + after.shopping.length - before.inventory.length - before.shopping.length,
    preview.counts.add,
    'exactly the previewed number of rows is new',
  );
  return { preview, result };
};

const isSilent = (action: () => unknown, message: RegExp, files: readonly string[]): void => {
  const hashes = files.map(sha256);
  assert.throws(action, (error: unknown) => {
    assert.ok(error instanceof LegacyImportError, String(error));
    assert.match(error.message, message);
    return true;
  });
  assert.deepEqual(files.map(sha256), hashes, 'a refusal changes no file');
};

/** Both ways in, so neither can skip a check the other makes. */
const assertRefused = ({ options, files }: Scene, message: RegExp): void => {
  isSilent(() => previewLegacyImport(options), message, files);
  isSilent(() => applyLegacyImport({ ...options, previewCode: '000000000000' }), message, files);
  assert.equal(existsSync(importBackupDirectory(options.targetFilePath)), false, 'nothing is written, so nothing is backed up');
};

for (const kind of kinds) {
  const { row, version, unknownVersion, table, sql } = KINDS[kind];
  const what = kind === 'shopping-list' ? '待買' : '庫存';
  const rowsOf = (target: string) => kind === 'shopping-list' ? stored(target).shopping : stored(target).inventory;
  const quantities = (target: string) => rowsOf(target).map(item => 'onHand' in item ? item.onHand : item.quantity);
  const existing = kind === 'shopping-list' ? { shopping: [riceRequest] } : { inventory: [rice] };
  const had = kind === 'shopping-list' ? riceRequest.quantity : rice.onHand;

  test(`${kind}: ordinary records move, and a second run adds nothing`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [
      row({ id: '1-milk', name: '牛奶', quantity: 2 }), row({ id: '2-egg', name: '蛋', quantity: 10 }),
    ] } }], existing);
    const { preview, result } = previewThenApply(world);
    assert.deepEqual(preview.counts, { add: 2, merge: 0, skip: 0, undecided: 0 });
    assert.deepEqual(rowsOf(world.target).map(item => [item.householdId, item.name, item.unit]), [
      [HOME, '米', '個'], [HOME, '牛奶', '個'], [HOME, '蛋', '個'],
    ]);
    assert.deepEqual(quantities(world.target), [had, 2, 10]);

    // Each moved row remembers where it came from.
    const records = withDatabase(world.target, database => database.prepare('SELECT * FROM legacy_import_records').all() as Row[]);
    assert.deepEqual(
      records.map(({ source_household_id, source_item_id, action, source_file, imported_at }) =>
        [source_household_id, source_item_id, action, source_file, imported_at]),
      ['1-milk', '2-egg'].map(id => [OLD_HOME, id, 'added', world.options.sources[0]!.filePath, NOW.getTime()]),
    );
    assert.deepEqual(records.map(({ item_id }) => item_id), rowsOf(world.target).slice(1).map(item => item.itemId));
    assert.match(String(records[0]!.source_payload), /牛奶/);

    // The very same command again, then a fresh preview.
    const afterFirst = sha256(world.target);
    const repeated = applyLegacyImport({ ...world.options, previewCode: preview.previewCode });
    assert.deepEqual([repeated.counts, repeated.backupPath], [{ add: 0, merge: 0, skip: 2, undecided: 0 }, undefined]);
    assert.deepEqual(lines(previewLegacyImport(world.options), 'skip').map(line => line.split('｜')[1]), ['之前搬過了', '之前搬過了']);
    assert.equal(sha256(world.target), afterFirst);
    assert.equal(readdirSync(importBackupDirectory(world.target)).length, 1);

    // The moved store still exports and restores as a whole.
    assert.ok(result.backupPath !== undefined && exportInventoryShoppingStore(world.target).checksum.length === 64);
  });

  test(`${kind}: an empty old database is fine and changes nothing`, t => {
    const world = scene(workspaceDirectory(t), [{ kind }], existing);
    const hashes = world.files.map(sha256);
    const preview = previewLegacyImport(world.options);
    assert.deepEqual([preview.entries, preview.sources[0]!.householdId], [[], undefined]);
    assert.equal(applyLegacyImport({ ...world.options, previewCode: preview.previewCode }).backupPath, undefined);
    assert.deepEqual(world.files.map(sha256), hashes);
    assert.equal(existsSync(importBackupDirectory(world.target)), false);
  });

  const missingColumn = kind === 'inventory' ? 'minimum_quantity' : kind === 'shopping-list' ? 'requested_quantity' : 'payload';
  for (const [name, file, message] of [
    ['a missing column', {
      tableSql: relaxed(sql).replace(new RegExp(`,?\\s*${missingColumn} (REAL|TEXT)`), ''),
    }, new RegExp(`缺少欄位 ${missingColumn}`)],
    ['an unknown version', { version: unknownVersion }, new RegExp(`版本是 ${unknownVersion}`)],
    ['no version', { version: 0 }, /版本是 0/],
    ['another kind of database', { tableSql: 'CREATE TABLE something (id TEXT);' }, new RegExp(`沒有資料表 ${table}`)],
  ] as const) {
    test(`${kind}: refuses ${name}`, t => {
      assertRefused(scene(workspaceDirectory(t), [{ kind, file }], existing), message);
    });
  }

  test(`${kind}: refuses a missing, damaged or locked file`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [row({ id: 'milk', name: '牛奶', quantity: 2 })] } }]);
    const { filePath } = world.options.sources[0]!;

    const lock = new DatabaseSync(filePath);
    lock.exec('BEGIN EXCLUSIVE');
    assertRefused(world, /鎖住.*請先關掉正在執行的伺服器/);
    lock.exec('ROLLBACK');
    lock.close();

    assert.equal(previewLegacyImport(world.options).counts.add, 1, 'works again once the lock is gone');
    writeFileSync(filePath, 'not a database, just some text that is long enough to be read as a header');
    assertRefused(world, /讀不出/);
    rmSync(filePath);
    assertRefused({ ...world, files: [world.target] }, /找不到/);
  });

  test(`${kind}: bad rows are left out with their reason and the good ones still move`, t => {
    const broken = (id: string, extra: Row, product: Partial<Product> = {}) => row({ id, name: `壞${id}`, quantity: 1, ...product }, extra);
    const nameColumn = kind === 'shopping-list' ? 'item_name' : 'name';
    const quantityColumn = kind === 'inventory' ? 'quantity' : kind === 'shopping-list' ? 'requested_quantity' : 'onHand';
    const createdColumn = kind === 'main-page' ? 'createdAt' : 'created_at';
    const cases: readonly (readonly [Row, RegExp])[] = [
      [broken('a', { [nameColumn]: null }), /缺少品名/],
      [broken('b', { [nameColumn]: '長'.repeat(101) }), /品名超過 100 個字/],
      [broken('c', { [quantityColumn]: null }), /缺少數量/],
      [broken('d', { [quantityColumn]: -1 }), /數量不是有效的數量/],
      [broken('e', { [quantityColumn]: 1e300 }), /數量不是有效的數量/],
      [broken('f', { [createdColumn]: null }), /缺少建立時間/],
      ...(kind === 'shopping-list' ? [] : [
        [broken('g', {}, { expiresOn: '2026/12/31' }), /到期日「2026\/12\/31」不是有效日期/],
        [broken('h', {}, { expiresOn: '2026-02-30' }), /到期日「2026-02-30」不是有效日期/],
      ] as const),
      ...(kind === 'main-page' ? [
        [{ ...broken('i', {}), payload: '{' }, /內容損壞/],
        [broken('j', { itemId: 'someone-else' }), /內容損壞/],
        [broken('k', { deletedAt: 5 }), /已經刪除/],
        [broken('l', { restockTo: 1 }), /補貨目標沒有大於/],
      ] as const : [
        [{ ...broken('m', {}), household_id: null }, /缺少家庭代號/],
        [broken('n', {}), /編號重複/],
        [broken('n', {}), /編號重複/],
      ] as const),
    ];
    const world = scene(workspaceDirectory(t), [{ kind, file: {
      tableSql: kind === 'main-page' ? sql : relaxed(sql),
      rows: [...cases.map(([bad]) => bad), row({ id: 'good', name: '好的', quantity: 1 })],
    } }]);
    const { preview } = previewThenApply(world);
    assert.deepEqual(preview.counts, { add: 1, merge: 0, skip: cases.length, undecided: 0 });
    const skipped = lines(preview, 'skip');
    for (const [, reason] of cases) assert.ok(skipped.some(line => reason.test(line)), `${reason} in ${skipped.join('\n')}`);
    assert.deepEqual(rowsOf(world.target).map(item => item.name), ['好的']);
  });

  test(`${kind}: the same name with another unit becomes its own row`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [row({ id: 'old-rice', name: '米', quantity: 2 })] } }], {
      inventory: [{ ...rice, unit: '包' }], shopping: [{ ...riceRequest, unit: '包' }],
    });
    const { preview } = previewThenApply(world);
    assert.equal(preview.counts.add, 1);
    if (kind !== 'shopping-list') assert.match(lines(preview, 'add')[0]!, /主頁已有同名但單位不同的5 包/);
    assert.deepEqual(rowsOf(world.target).map(item => item.unit), ['包', '個']);
  });

  for (const [choice, expected, counts] of [
    [undefined, [had], { add: 0, merge: 0, skip: 0, undecided: 1 }],
    ['skip', [had], { add: 0, merge: 0, skip: 1, undecided: 0 }],
    ['merge', [had + 2], { add: 0, merge: 1, skip: 0, undecided: 0 }],
    ['both', [had, 2], { add: 1, merge: 0, skip: 0, undecided: 0 }],
  ] as const satisfies readonly (readonly [SameNameChoice | undefined, readonly number[], LegacyImportPreview['counts']])[]) {
    test(`${kind}: the same name and unit, choosing ${choice ?? 'nothing yet'}`, t => {
      // Case and surrounding blanks do not make it a different product.
      const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [row({ id: 'tea', name: ' TEA ', quantity: 2 })] } }], {
        inventory: [{ ...rice, name: 'Tea' }], shopping: [{ ...riceRequest, name: 'Tea' }],
      });
      const { code } = previewLegacyImport(world.options).entries[0]!;
      const byItem = choice === undefined ? world : { ...world, options: { ...world.options, itemChoices: new Map([[code, choice]]) } };
      const everywhere = { ...world.options, sameName: choice };
      assert.deepEqual(previewLegacyImport(byItem.options), previewLegacyImport(everywhere));

      const { preview, result } = previewThenApply(byItem);
      assert.deepEqual(preview.counts, counts);
      assert.match(preview.entries[0]!.notes[0]!, choice === 'merge' ? /數量 \d \+ 2 = \d 個/ : /已有「Tea」\d 個/);
      assert.deepEqual(quantities(world.target), expected);
      assert.equal(result.backupPath === undefined, choice === undefined || choice === 'skip');

      const second = applyLegacyImport({ ...byItem.options, previewCode: preview.previewCode });
      assert.deepEqual([second.counts.add, second.counts.merge], [0, 0]);
      assert.deepEqual(quantities(world.target), expected, 'a merge never adds its quantity twice');
    });
  }

  test(`${kind}: a failure half-way leaves the store exactly as it was, and the backup restores it`, t => {
    const directory = workspaceDirectory(t);
    const world = scene(directory, [{ kind, file: { rows: ['a', 'b', 'c'].map(id => row({ id, name: `品項${id}`, quantity: 3 })) } }], existing);
    const targetTable = kind === 'shopping-list' ? 'shopping_list_items' : 'pantry_inventory_items';
    withDatabase(world.target, database => database.exec([
      `CREATE TRIGGER disk_full BEFORE INSERT ON ${targetTable}`,
      "WHEN json_extract(NEW.payload, '$.name') = '品項c' BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
    ].join(' ')));
    const { previewCode } = previewLegacyImport(world.options);
    isSilent(() => applyLegacyImport({ ...world.options, previewCode }), /維持原樣/, world.files);

    withDatabase(world.target, database => database.exec('DROP TRIGGER disk_full'));
    const before = dump(world.target);
    const later = { ...world.options, now: () => new Date(NOW.getTime() + 1_000) };
    const { backupPath } = applyLegacyImport({ ...later, previewCode });
    assert.notDeepEqual(dump(world.target), before);
    const restored = join(directory, 'restored.sqlite');
    restoreInventoryShoppingSnapshot(backupPath!, restored);
    assert.deepEqual(dump(restored), before);
  });

  test(`${kind}: refuses a newer, foreign, missing or locked main store, and itself`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [row({ id: 'milk', name: '牛奶', quantity: 2 })] } }], existing);
    withDatabase(world.target, database => database.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`));
    assertRefused(world, new RegExp(`較新的版本 ${SCHEMA_VERSION + 1}.*請先更新程式`));
    withDatabase(world.target, database => database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`));

    const { previewCode } = previewLegacyImport(world.options);
    const lock = new DatabaseSync(world.target);
    lock.exec('BEGIN IMMEDIATE');
    isSilent(() => applyLegacyImport({ ...world.options, previewCode }), /主頁資料庫正被其他程式鎖住/, world.files);
    lock.exec('ROLLBACK');
    lock.close();

    assertRefused({ ...world, options: { ...world.options, sources: [{ kind, filePath: world.target }] } }, /同一個檔案/);
    const foreign = writeOldFile(join(dirname(world.target), 'foreign.sqlite'), 'inventory');
    assertRefused({ ...world, options: { ...world.options, targetFilePath: foreign } }, /不是主頁的資料庫/);
    const missing = join(dirname(world.target), 'missing.sqlite');
    assertRefused({ ...world, options: { ...world.options, targetFilePath: missing } }, /找不到主頁的資料庫/);
    assert.equal(existsSync(missing), false);
  });

  test(`${kind}: refuses when the data changed after the preview`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { rows: [row({ id: 'milk', name: '牛奶', quantity: 2 })] } }], existing);
    const { previewCode } = previewLegacyImport(world.options);
    withDatabase(world.options.sources[0]!.filePath, database =>
      insertRows(database, table, [row({ id: 'late', name: '後來加的', quantity: 1 })]));
    isSilent(() => applyLegacyImport({ ...world.options, previewCode }), /預覽之後資料或選項變了/, world.files);
    isSilent(() => applyLegacyImport({ ...world.options, unit: '包', previewCode }), /預覽之後資料或選項變了/, world.files);
  });

  test(`${kind}: several households in one file need a choice`, t => {
    const world = scene(workspaceDirectory(t), [{ kind, file: { version, rows: [
      row({ id: 'milk', name: '牛奶', quantity: 2 }), row({ id: 'milk', name: '別家的牛奶', quantity: 9, householdId: 'household-2' }),
    ] } }]);
    assertRefused(world, /household-1、household-2.*--from-household/);
    const { preview } = previewThenApply({ ...world, options: { ...world.options, sourceHouseholdId: 'household-2' } });
    assert.deepEqual([preview.counts.add, preview.sources[0]!.otherHouseholdRows], [1, 1]);
    // The two rows share an id but are different records.
    previewThenApply({
      ...world, options: { ...world.options, sourceHouseholdId: OLD_HOME, now: () => new Date(NOW.getTime() + 1_000) },
    });
    assert.deepEqual(rowsOf(world.target).map(item => item.name), ['別家的牛奶', '牛奶']);
  });
}

test('a shopping list from before manual items is read as it is, not upgraded', t => {
  const world = scene(workspaceDirectory(t), [{ kind: 'shopping-list', file: {
    version: 1,
    tableSql: SHOPPING_TABLE.replace('source_inventory_item_id TEXT', 'source_inventory_item_id TEXT NOT NULL'),
    rows: [shoppingRow({ id: 'salt', name: '鹽', quantity: 2 }, { source_inventory_item_id: 'gone' })],
  } }]);
  assert.equal(previewThenApply(world).preview.counts.add, 1);
  assert.deepEqual(stored(world.target).shopping.map(item => [item.name, item.quantity]), [['鹽', 2]]);
});

test('a main store left by an older build is upgraded together with the import, or not at all', t => {
  for (const version of [1, 2, 3]) {
    const directory = join(workspaceDirectory(t), String(version));
    mkdirSync(directory);
    const world = scene(directory, [{ kind: 'inventory', file: { rows: [inventoryRow({ id: 'milk', name: '牛奶', quantity: 2 })] } }]);
    rmSync(world.target);
    writeOldFile(world.target, 'main-page', { version, rows: [mainPageRow({ id: 'rice', name: '米', quantity: 5, householdId: HOME })] });

    withDatabase(world.target, database => database.exec("CREATE TRIGGER broken BEFORE INSERT ON pantry_inventory_items BEGIN SELECT RAISE(ABORT, 'no'); END"));
    const { previewCode } = previewLegacyImport(world.options);
    isSilent(() => applyLegacyImport({ ...world.options, previewCode }), /維持原樣/, world.files);
    withDatabase(world.target, database => database.exec('DROP TRIGGER broken'));

    applyLegacyImport({ ...world.options, now: () => new Date(NOW.getTime() + 1_000), previewCode });
    const repository = new SqliteInventoryShoppingRepository(world.target);
    assert.deepEqual(repository.transaction(tx => tx.listInventoryItems(HOME)).map(item => item.name), ['米', '牛奶']);
    repository.close();
    assert.equal(withDatabase(world.target, database => (database.prepare('PRAGMA user_version').get() as Row).user_version), SCHEMA_VERSION);
  }
});

test('requests follow their product wherever it ended up', t => {
  const world = scene(workspaceDirectory(t), [
    { kind: 'inventory', file: { rows: [
      inventoryRow({ id: 'milk', name: '牛奶', quantity: 0 }),
      inventoryRow({ id: 'rice', name: '米', quantity: 1 }),
      inventoryRow({ id: 'tea', name: '茶', quantity: 1 }),
      inventoryRow({ id: 'oil', name: '油', quantity: 0 }),
    ] } },
    { kind: 'shopping-list', file: { rows: [
      shoppingRow({ id: 'r1-milk', name: '牛奶（舊名）', quantity: 1 }, { source_inventory_item_id: 'milk' }),
      shoppingRow({ id: 'r2-rice', name: '米', quantity: 3 }, { source_inventory_item_id: 'rice' }),
      shoppingRow({ id: 'r3-tea', name: '茶', quantity: 4 }, { source_inventory_item_id: 'tea' }),
      shoppingRow({ id: 'r4-gone', name: '鹽', quantity: 2 }, { source_inventory_item_id: 'gone' }),
    ] } },
  ], { inventory: [rice, { ...rice, itemId: 'tea', name: '茶' }] });

  const undecided = previewLegacyImport(world.options);
  assert.deepEqual(undecided.counts, { add: 4, merge: 0, skip: 0, undecided: 4 });
  assert.match(lines(undecided, 'undecided').join('\n'), /待買「米」3 個｜它的庫存品項還沒決定/);
  // What the preview says will be bought automatically is what the page then asks for.
  assert.deepEqual(undecided.autoRequests, [{ name: '油', unit: '個', quantity: 2 }]);

  const codeOf = (name: string): string =>
    undecided.entries.find(entry => entry.surface === 'household-inventory' && entry.sourceId === name)!.code;
  const choices = new Map<string, SameNameChoice>([[codeOf('rice'), 'merge'], [codeOf('tea'), 'skip']]);
  const { preview } = previewThenApply({ ...world, options: { ...world.options, itemChoices: choices } });
  assert.deepEqual(preview.counts, { add: 6, merge: 1, skip: 1, undecided: 0 });
  assert.match(lines(preview, 'add').join('\n'), /待買「鹽」2 個｜原本連到的庫存品項沒有搬，買到後不會加回庫存/);

  const repository = new SqliteInventoryShoppingRepository(world.target);
  t.after(() => repository.close());
  const service = createInventoryShoppingService({ repository, clock: { now: () => NOW.getTime() } });
  const workspace = service.getWorkspace({ householdId: HOME });
  const stock = new Map(workspace.inventory.map(item => [item.name, item]));
  assert.deepEqual([...stock.values()].map(item => [item.name, item.onHand]), [['米', 6], ['茶', 5], ['牛奶', 0], ['油', 0]]);
  assert.deepEqual(workspace.shoppingList.map(item => [item.name, item.quantity, item.source, item.inventoryItemId]), [
    ['牛奶', 1, 'manual', stock.get('牛奶')!.itemId],
    ['米', 3, 'manual', 'rice'],
    ['茶', 4, 'manual', 'tea'],
    ['鹽', 2, 'manual', undefined],
    ['油', 2, 'inventory', stock.get('油')!.itemId],
  ]);
  // Buying a moved request restocks the moved item.
  service.purchaseShoppingItem({ householdId: HOME, itemId: workspace.shoppingList[0]!.itemId });
  assert.equal(service.getWorkspace({ householdId: HOME }).inventory.find(item => item.name === '牛奶')!.onHand, 1);
});

test('requests moved later still find a product moved earlier, and one product keeps one linked request', t => {
  const world = scene(workspaceDirectory(t), [
    { kind: 'inventory', file: { rows: [inventoryRow({ id: 'milk', name: '牛奶', quantity: 0 })] } },
    { kind: 'shopping-list', file: { rows: [shoppingRow({ id: 'r-milk', name: '牛奶', quantity: 7 }, { source_inventory_item_id: 'milk' })] } },
  ]);
  const [inventorySource, shoppingSource] = world.options.sources;
  previewThenApply({ ...world, options: { ...world.options, sources: [inventorySource!] } });
  const open = (): ShoppingListItem[] => {
    const repository = new SqliteInventoryShoppingRepository(world.target);
    try {
      return [...createInventoryShoppingService({ repository, clock: { now: () => NOW.getTime() } })
        .getWorkspace({ householdId: HOME }).shoppingList];
    } finally {
      repository.close();
    }
  };
  assert.deepEqual(open().map(item => [item.source, item.quantity]), [['inventory', 2]]);

  const later = { ...world.options, sources: [shoppingSource!], now: () => new Date(NOW.getTime() + 1_000) };
  assert.equal(previewLegacyImport(later).counts.undecided, 1);
  // An automatic request follows the stock, so nothing can be added to it.
  assert.match(lines(previewLegacyImport({ ...later, sameName: 'merge' }), 'skip')[0]!, /由庫存自動計算/);
  const { preview } = previewThenApply({ ...world, options: { ...later, sameName: 'both' } });
  assert.match(lines(preview, 'add')[0]!, /已經有一筆待買，這筆買到後不會加回庫存/);
  assert.deepEqual(open().map(item => [item.source, item.quantity, item.inventoryItemId === undefined]), [
    ['inventory', 2, false], ['manual', 7, true],
  ]);
});

test('merging keeps the main page details, fills the empty ones, and says what is dropped', t => {
  const world = scene(workspaceDirectory(t), [{ kind: 'inventory', file: { rows: [
    inventoryRow({ id: 'rice', name: '米', quantity: 0.1, expiresOn: '2027-01-01' }),
    inventoryRow({ id: 'tea', name: '茶', quantity: 1, expiresOn: '2027-02-02' }),
  ] } }], { inventory: [{ ...rice, onHand: 0.2 }, { ...rice, itemId: 'tea', name: '茶', location: '櫃子', expiresOn: '2026-12-30' }] });
  const { preview } = previewThenApply({ ...world, options: { ...world.options, sameName: 'merge' } });
  assert.deepEqual(lines(preview, 'merge').map(line => line.split('｜').slice(1)), [
    ['主頁數量 0.2 + 0.1 = 0.3 個', '主頁沒有存放位置，補上 冰箱', '主頁沒有到期日，補上 2027-01-01'],
    ['主頁數量 5 + 1 = 6 個', '存放位置保留主頁的 櫃子，舊資料的 冰箱 不會搬', '到期日保留主頁的 2026-12-30，舊資料的 2027-02-02 不會搬'],
  ]);
  assert.deepEqual(stored(world.target).inventory, [
    { ...rice, onHand: 0.3, updatedAt: NOW.getTime(), location: '冰箱', expiresOn: '2027-01-01' },
    { ...rice, itemId: 'tea', name: '茶', onHand: 6, updatedAt: NOW.getTime(), location: '櫃子', expiresOn: '2026-12-30' },
  ]);
});

test('same names inside one old page stay apart, and an unclear merge target is never guessed', t => {
  const file = { rows: [
    inventoryRow({ id: 'milk-1', name: '牛奶', quantity: 1, expiresOn: '2027-01-01' }),
    inventoryRow({ id: 'milk-2', name: '牛奶', quantity: 2, expiresOn: '2027-01-09' }),
  ] };
  const apart = scene(workspaceDirectory(t), [{ kind: 'inventory', file }]);
  assert.equal(previewThenApply(apart).preview.counts.add, 2);
  assert.deepEqual(stored(apart.target).inventory.map(item => [item.onHand, item.expiresOn]), [[1, '2027-01-01'], [2, '2027-01-09']]);

  // Two old files in one run are compared with each other as well.
  const across = scene(workspaceDirectory(t), [
    { kind: 'inventory', file }, { kind: 'main-page', file: { rows: [mainPageRow({ id: 'milk-3', name: '牛奶', quantity: 4 })] } },
  ]);
  const merged = previewLegacyImport({ ...across.options, sameName: 'merge' });
  assert.deepEqual(merged.counts, { add: 2, merge: 0, skip: 0, undecided: 1 });
  assert.match(lines(merged, 'undecided')[0]!, /不知道要加到哪一筆/);
});

test('an item changed or deleted on the main page after the import is not brought back', t => {
  const world = scene(workspaceDirectory(t), [
    { kind: 'inventory', file: { rows: [inventoryRow({ id: '1-milk', name: '牛奶', quantity: 2 }), inventoryRow({ id: '2-egg', name: '蛋', quantity: 2 })] } },
    { kind: 'shopping-list', file: { rows: [shoppingRow({ id: 'salt', name: '鹽', quantity: 1 })] } },
  ]);
  previewThenApply(world);
  const repository = new SqliteInventoryShoppingRepository(world.target);
  const service = createInventoryShoppingService({ repository, clock: { now: () => NOW.getTime() } });
  const { inventory, shoppingList } = service.getWorkspace({ householdId: HOME });
  service.deleteInventoryItem({ householdId: HOME, itemId: inventory[0]!.itemId });
  service.consumeInventoryItem({ householdId: HOME, itemId: inventory[1]!.itemId, quantity: 0.5 });
  service.removeManualShoppingItem({ householdId: HOME, itemId: shoppingList[0]!.itemId });
  repository.close();
  withDatabase(world.options.sources[0]!.filePath, database => database.exec("UPDATE household_inventory_items SET quantity = 9 WHERE id = '2-egg'"));

  const again = previewLegacyImport({ ...world.options, sameName: 'merge' });
  assert.deepEqual(again.counts, { add: 0, merge: 0, skip: 3, undecided: 0 });
  assert.deepEqual(lines(again, 'skip').map(line => line.split('｜')[1]), [
    '之前搬過，之後在主頁移除了', '之前搬過，舊資料後來又改過；需要的話請直接改主頁', '之前搬過，之後在主頁移除了',
  ]);
});

test('another copy of the main page brings its purchases but not its automatic requests', t => {
  const directory = workspaceDirectory(t);
  const world = scene(directory, [{ kind: 'main-page', file: { rows: [mainPageRow({ id: 'rice', name: '米', quantity: 1, unit: '包' })] } }]);
  const { filePath } = world.options.sources[0]!;
  withDatabase(filePath, database => insertRows(database, 'shopping_list_items', [
    mainPageShoppingRow('auto', { source: 'inventory', inventoryItemId: 'rice', quantity: 3 }),
    mainPageShoppingRow('bought', { source: 'inventory', inventoryItemId: 'rice', status: 'purchased', purchasedAt: 3_000 }),
    mainPageShoppingRow('bought-orphan', { source: 'inventory', inventoryItemId: 'gone', status: 'purchased', purchasedAt: 4_000 }),
    mainPageShoppingRow('manual', { name: '鹽' }),
  ]));
  const { preview } = previewThenApply(world);
  assert.deepEqual(preview.counts, { add: 4, merge: 0, skip: 1, undecided: 0 });
  assert.match(lines(preview, 'skip')[0]!, /主頁會依庫存自己算/);
  const { inventory, shopping } = stored(world.target);
  assert.deepEqual(shopping.map(item => [item.name, item.status, item.source, item.inventoryItemId, item.purchasedAt]), [
    ['米', 'purchased', 'inventory', inventory[0]!.itemId, 3_000],
    ['米', 'purchased', 'manual', undefined, 4_000],
    ['鹽', 'needed', 'manual', undefined, undefined],
  ]);
  exportInventoryShoppingStore(world.target);

  // A backup of the main store itself holds nothing new.
  const { snapshotPath } = backupInventoryShoppingStore(world.target, join(directory, 'copies'), { now });
  const self = previewLegacyImport({ ...world.options, sources: [{ kind: 'main-page', filePath: snapshotPath }] });
  assert.deepEqual([self.counts.add, self.counts.merge, self.counts.undecided], [0, 0, 0]);
});

test('a store rebuilt from a JSON export still recognises what was moved', t => {
  const world = scene(workspaceDirectory(t), [{ kind: 'inventory', file: { rows: [
    inventoryRow({ id: 'milk', name: '牛奶', quantity: 2 }), inventoryRow({ id: 'rice', name: '米', quantity: 2 }),
  ] } }], { inventory: [rice] });
  previewThenApply({ ...world, options: { ...world.options, sameName: 'merge' } });
  const rebuilt = join(dirname(world.target), 'rebuilt.sqlite');
  restoreInventoryShoppingExport(exportInventoryShoppingStore(world.target), rebuilt);
  // The export has no import records: the merged one asks again instead of adding its quantity twice.
  const { counts } = previewLegacyImport({ ...world.options, targetFilePath: rebuilt });
  assert.deepEqual(counts, { add: 0, merge: 0, skip: 1, undecided: 1 });
});

test('the main household: the only one in the file, the default for an empty file, or a choice', t => {
  const file = { rows: [inventoryRow({ id: 'milk', name: '牛奶', quantity: 2 })] };
  const other = { ...rice, householdId: OLD_HOME };
  const previewWith = (inventory: readonly PantryInventoryItem[], targetHouseholdId?: string) => {
    const { options } = scene(workspaceDirectory(t), [{ kind: 'inventory', file }], { inventory });
    return previewLegacyImport({ ...options, targetHouseholdId });
  };
  assert.equal(previewWith([]).targetHouseholdId, HOME);
  assert.equal(previewWith([other]).targetHouseholdId, OLD_HOME);
  assert.throws(() => previewWith([rice, other]), /household-1、local-household.*--household/);
  const chosen = previewWith([rice, other], HOME);
  assert.deepEqual([chosen.targetHouseholdId, chosen.otherTargetHouseholds], [HOME, [{ householdId: OLD_HOME, inventory: 1 }]]);
});

const runCli = (root: string, ...args: string[]): { code: number; lines: string[]; text: string } => {
  const printed: string[] = [];
  const code = runLegacyImportCli(args, line => printed.push(line), { root, now });
  return { code, lines: printed, text: printed.join('\n') };
};

test('command line: preview, apply and restore with the printed commands', t => {
  // A path with a blank and a quote must survive being pasted into a shell.
  const root = join(workspaceDirectory(t), "Kid's files");
  const target = join(root, '.runtime', 'inventory-shopping', 'inventory-shopping.sqlite');
  writeTarget(target, { inventory: [rice] });
  const missing = runCli(root);
  assert.equal(missing.code, 1);
  assert.match(missing.text, /找不到舊資料庫[\s\S]*fp2-b096-household-inventory[\s\S]*fp2-b097-household-shopping-list/);

  const oldInventory = join(root, 'packages', 'migration', '.runtime', 'fp2-b096-household-inventory', 'household-inventory.sqlite');
  mkdirSync(dirname(oldInventory), { recursive: true });
  writeOldFile(oldInventory, 'inventory', { rows: [
    inventoryRow({ id: 'milk', name: '牛奶\u001b[2J', quantity: 0 }),
    inventoryRow({ id: 'rice', name: '米', quantity: 2 }),
    inventoryRow({ id: 'bad', name: '起司', quantity: 1, expiresOn: '明天' }),
  ] });
  const before = dump(target);

  const preview = runCli(root);
  assert.equal(preview.code, 0);
  assert.match(preview.text, /還沒有寫入任何東西/);
  assert.match(preview.text, /會新增 1 筆｜會合併 0 筆｜會略過 1 筆｜要你決定 1 筆/);
  assert.match(preview.text, /略過：\n {2}庫存「起司」1 ─ 到期日「明天」不是有效日期/);
  assert.match(preview.text, /自動加入採購清單：\n.*2 個/);
  assert.doesNotMatch(preview.text, /\u001b/, 'stored text cannot steer the terminal');
  assert.deepEqual(dump(target), before);

  const chosen = runCli(root, '--same-name', 'merge');
  const applyLine = chosen.lines.find(line => line.includes('--apply'))!;
  const applied = execFileSync('/bin/sh', ['-c', applyLine], { encoding: 'utf8' });
  assert.match(applied, /搬移完成。[\s\S]*已新增 1 筆｜已合併 1 筆｜已略過 1 筆/);
  assert.deepEqual(stored(target).inventory.map(item => item.onHand), [7, 0]);
  assert.doesNotMatch(preview.text, /一般啟動的主頁/);
  assert.match(runCli(root, '--household', OLD_HOME).text, /一般啟動的主頁顯示的是 local-household/);

  const restoreLine = applied.split('\n').find(line => line.includes('npm run restore'))!;
  execFileSync('/bin/sh', ['-c', restoreLine], { encoding: 'utf8' });
  assert.deepEqual(dump(target), before, 'the printed command brings the old state back');
  assert.equal(readdirSync(dirname(target)).filter(name => name.includes('.after-import-')).length, 1);
});

test('command line: two default files, wrong options and stale codes change nothing', t => {
  const root = workspaceDirectory(t);
  const target = writeTarget(join(root, '.runtime', 'inventory-shopping', 'inventory-shopping.sqlite'), { inventory: [rice] });
  const relative = join('.runtime', 'fp2-b097-household-shopping-list', 'household-shopping-list.sqlite');
  const atRoot = join(root, relative);
  const inPackage = join(root, 'packages', 'migration', relative);
  mkdirSync(dirname(atRoot), { recursive: true });
  mkdirSync(dirname(inPackage), { recursive: true });
  writeOldFile(atRoot, 'shopping-list', { rows: [shoppingRow({ id: 'salt', name: '鹽', quantity: 1 })] });
  copyFileSync(atRoot, inPackage);
  const hashes = [target, atRoot, inPackage].map(sha256);

  const twice = runCli(root);
  assert.equal(twice.code, 1);
  assert.ok(twice.lines.includes(atRoot) && twice.lines.includes(inPackage));
  assert.equal(runCli(root, '--shopping-db', atRoot).code, 0);
  assert.equal(runCli(root, '--help').code, 0);
  for (const [args, code, message] of [
    [['--shopping-db', atRoot, '--apply', 'wrong'], 1, /重新預覽/],
    [['--shopping-db', atRoot, '--item', 'nope=merge'], 1, /找不到編號 nope/],
    [['--shopping-db', atRoot, '--item', 'nope'], 2, /skip、merge、both/],
    [['--shopping-db', atRoot, '--same-name', 'add'], 2, /skip、merge、both/],
    [['--shopping-db', atRoot, '--unit', ' '], 2, /不可以是空白/],
    [['--shopping-db', atRoot, '--unit', '長'.repeat(25)], 2, /最多 24 個字/],
    [['--shopping-db', atRoot, '--aply'], 2, /用法/],
    [['--shopping-db', atRoot, '--apply'], 2, /用法/],
    [[atRoot], 2, /用法/],
  ] as const) {
    const result = runCli(root, ...args);
    assert.equal(result.code, code, args.join(' '));
    assert.match(result.text, message);
  }
  assert.deepEqual([target, atRoot, inPackage].map(sha256), hashes);
});
