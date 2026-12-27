/**
 * Reads the databases of the older inventory pages without changing them.
 * A file is refused as a whole when its format is not recognised; a single bad
 * row is left out with its reason, so it never blocks the good ones.
 */
import { existsSync, statSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { isValidHouseholdInventoryDate } from '@family-platform/domain';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import {
  canonicalMigrationTargetId,
  planCanonicalMigration,
  type HouseholdInventorySourceRecord,
  type HouseholdShoppingSourceRecord,
} from './canonical-migration.js';
import { isSupportedSchemaVersion } from './repository.js';

export class LegacyImportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LegacyImportError';
  }
}

/** `/inventory`, `/shopping-list`, or another copy of the `/inventory-shopping` file. */
export type LegacySourceKind = 'inventory' | 'shopping-list' | 'main-page';

export const LEGACY_SOURCE_LABELS: Readonly<Record<LegacySourceKind, string>> = {
  inventory: '舊庫存頁 /inventory',
  'shopping-list': '舊採購清單 /shopping-list',
  'main-page': '另一份主頁資料庫 /inventory-shopping',
};

/** Names a kind of source record; part of every imported id, so never rename one. */
export type LegacySurface =
  | 'household-inventory'
  | 'household-shopping-list'
  | 'inventory-shopping'
  | 'inventory-shopping-shopping';

export interface LegacyRecord<T> {
  readonly kind: LegacySourceKind;
  readonly surface: LegacySurface;
  readonly householdId: string;
  readonly sourceId: string;
  /** The stored row, kept with the imported item so its origin can be checked later. */
  readonly sourcePayload: string;
  /** The same record as the main page stores it; ids and household still belong to the source. */
  readonly item: T;
}

export interface RejectedLegacyRecord {
  readonly kind: LegacySourceKind;
  readonly surface: LegacySurface;
  readonly sourceId: string;
  readonly description: string;
  readonly reason: string;
}

export interface LegacySource {
  readonly kind: LegacySourceKind;
  readonly filePath: string;
  readonly householdId: string | undefined;
  /** Rows that belong to a household nobody asked for. */
  readonly otherHouseholdRows: number;
  readonly inventory: readonly LegacyRecord<PantryInventoryItem>[];
  readonly shopping: readonly LegacyRecord<ShoppingListItem>[];
  readonly rejected: readonly RejectedLegacyRecord[];
}

export interface ReadLegacySourceOptions {
  /** Unit for records from the pages that never had one. */
  readonly unit: string;
  /** Needed only when a file holds more than one household. */
  readonly householdId?: string | undefined;
}

type Row = Readonly<Record<string, unknown>>;

const BUSY_TIMEOUT_MS = 1_000;
const MAX_NAME_LENGTH = 100;
const MAX_LOCATION_LENGTH = 100;
export const MAX_UNIT_LENGTH = 24;

const SQLITE_BUSY = 5;
const SQLITE_LOCKED = 6;

export const isDatabaseLocked = (error: unknown): boolean => {
  const code = (error as { readonly errcode?: unknown } | null)?.errcode;
  return typeof code === 'number' && [SQLITE_BUSY, SQLITE_LOCKED].includes(code & 0xff);
};

/** Runs a read-only operation on a database file and turns SQLite errors into plain ones. */
export const readDatabase = <T>(filePath: string, label: string, read: (database: DatabaseSync) => T): T => {
  if (!existsSync(filePath) || !statSync(filePath).isFile()) {
    throw new LegacyImportError(`找不到${label}的資料庫：${filePath}`);
  }
  let database: DatabaseSync | undefined;
  try {
    database = new DatabaseSync(filePath, { readOnly: true, allowExtension: false, timeout: BUSY_TIMEOUT_MS });
    // One read transaction, so rows cannot change between two queries.
    database.exec('BEGIN');
    return read(database);
  } catch (error) {
    if (error instanceof LegacyImportError) throw error;
    throw new LegacyImportError(isDatabaseLocked(error)
      ? `${label}的資料庫正被其他程式鎖住。請先關掉正在執行的伺服器再試：${filePath}`
      : `讀不出${label}的資料庫，檔案可能損壞，或不是資料庫：${filePath}`);
  } finally {
    if (database?.isOpen) database.close();
  }
};

export const readUserVersion = (database: DatabaseSync): number =>
  Number((database.prepare('PRAGMA user_version').get() as Row).user_version);

const readTable = (
  database: DatabaseSync,
  { table, columns, orderBy, label }: {
    readonly table: string;
    readonly columns: readonly string[];
    readonly orderBy: string;
    readonly label: string;
  },
): Row[] => {
  const present = new Set(database.prepare(`PRAGMA table_info(${table})`).all().map(column => (column as Row).name));
  if (present.size === 0) throw new LegacyImportError(`這個檔案不是${label}的資料庫，沒有資料表 ${table}。`);
  const missing = columns.filter(column => !present.has(column));
  if (missing.length > 0) {
    throw new LegacyImportError(`${label}的資料庫缺少欄位 ${missing.join('、')}，格式不認得，沒有讀取任何資料。`);
  }
  return database.prepare(`SELECT ${columns.join(', ')} FROM ${table} ORDER BY ${orderBy}`).all() as Row[];
};

const requireVersion = (database: DatabaseSync, label: string, isKnown: (version: number) => boolean): void => {
  const version = readUserVersion(database);
  if (!isKnown(version)) {
    throw new LegacyImportError(`${label}的資料庫版本是 ${version}，這個工具不認得，沒有讀取任何資料。`);
  }
};

const isBlank = (value: unknown): boolean =>
  value === null || value === undefined || (typeof value === 'string' && value.trim() === '');

const textProblem = (value: unknown, label: string, maxLength: number): string | undefined => {
  if (isBlank(value)) return `缺少${label}`;
  if (typeof value !== 'string') return `${label}不是文字`;
  return value.trim().length > maxLength ? `${label}超過 ${maxLength} 個字，主頁放不下` : undefined;
};

const numberProblem = (value: unknown, label: string, allowZero = true): string | undefined => {
  if (value === null || value === undefined) return `缺少${label}`;
  // Above the safe range adding one no longer changes the number.
  return typeof value !== 'number' || !(value >= 0) || value > Number.MAX_SAFE_INTEGER || (!allowZero && value === 0)
    ? `${label}不是有效的數量`
    : undefined;
};

const timeProblem = (value: unknown, label: string): string | undefined =>
  value === null || value === undefined ? `缺少${label}`
    : typeof value !== 'number' || !Number.isFinite(value) || value < 0 ? `${label}不正確` : undefined;

const storageProblem = (location: unknown, expiresOn: unknown): string | undefined =>
  (isBlank(location) ? undefined : textProblem(location, '存放位置', MAX_LOCATION_LENGTH))
  ?? (isBlank(expiresOn) || isValidHouseholdInventoryDate(expiresOn)
    ? undefined
    : `到期日「${String(expiresOn)}」不是有效日期（YYYY-MM-DD）`);

const storageDetails = (location: unknown, expiresOn: unknown): Pick<PantryInventoryItem, 'location' | 'expiresOn'> => ({
  ...(isBlank(location) ? {} : { location: String(location).trim() }),
  ...(isBlank(expiresOn) ? {} : { expiresOn: String(expiresOn) }),
});

/** What the person can recognise the row by when it cannot be moved. */
const describeRow = (name: unknown, quantity: unknown): string =>
  `「${isBlank(name) ? '（沒有品名）' : String(name).trim()}」${isBlank(quantity) ? '' : String(quantity)}`;

/** Splits off the rows of one household; refuses to guess when a file holds several. */
const selectHousehold = (
  rows: readonly Row[],
  requested: string | undefined,
  label: string,
): { readonly householdId: string | undefined; readonly rows: readonly Row[]; readonly otherHouseholdRows: number } => {
  const households = [...new Set(rows.map(row => row.household_id).filter(id => !isBlank(id)).map(String))].sort();
  if (requested === undefined && households.length > 1) {
    throw new LegacyImportError(`${label}裡有好幾個家庭代號：${households.join('、')}。請用 --from-household 指定要搬哪一個。`);
  }
  const householdId = requested ?? households[0];
  // Rows without a household are kept, so they are reported instead of vanishing.
  const selected = rows.filter(row => isBlank(row.household_id) || row.household_id === householdId);
  return { householdId, rows: selected, otherHouseholdRows: rows.length - selected.length };
};

const rowProblem = (row: Row, id: unknown): string | undefined =>
  (isBlank(row.household_id) ? '缺少家庭代號' : undefined) ?? textProblem(id, '編號', Number.MAX_SAFE_INTEGER);

interface Sorted {
  readonly accepted: readonly Row[];
  readonly rejected: readonly RejectedLegacyRecord[];
}

const sortRows = (
  rows: readonly Row[],
  { kind, surface, id, describe, problem }: {
    readonly kind: LegacySourceKind;
    readonly surface: LegacySurface;
    readonly id: (row: Row) => unknown;
    readonly describe: (row: Row) => string;
    readonly problem: (row: Row) => string | undefined;
  },
): Sorted => {
  const accepted: Row[] = [];
  const rejected: RejectedLegacyRecord[] = [];
  const copies = new Map<unknown, number>();
  for (const row of rows) copies.set(id(row), (copies.get(id(row)) ?? 0) + 1);
  for (const row of rows) {
    const reason = rowProblem(row, id(row))
      ?? (copies.get(id(row)) === 1 ? undefined : '編號重複，無法判斷哪一筆才對')
      ?? problem(row);
    if (reason === undefined) accepted.push(row);
    else rejected.push({ kind, surface, sourceId: String(id(row)), description: describe(row), reason });
  }
  return { accepted, rejected };
};

const toRecord = <T>(
  kind: LegacySourceKind,
  surface: LegacySurface,
  row: Row,
  sourceId: string,
  item: T,
): LegacyRecord<T> => ({
  kind, surface, householdId: String(row.household_id), sourceId, sourcePayload: JSON.stringify(row), item,
});

const readInventoryPage = (filePath: string, { unit, householdId }: ReadLegacySourceOptions): LegacySource => {
  const kind = 'inventory';
  const surface = 'household-inventory';
  const label = LEGACY_SOURCE_LABELS[kind];
  const rows = readDatabase(filePath, label, database => {
    requireVersion(database, label, version => version === 1);
    return readTable(database, {
      table: 'household_inventory_items',
      columns: ['id', 'household_id', 'name', 'location', 'quantity', 'minimum_quantity', 'expires_on', 'created_at', 'updated_at'],
      orderBy: 'created_at, id',
      label,
    });
  });
  const household = selectHousehold(rows, householdId, label);
  const { accepted, rejected } = sortRows(household.rows, {
    kind,
    surface,
    id: row => row.id,
    describe: row => `庫存${describeRow(row.name, row.quantity)}`,
    problem: row => textProblem(row.name, '品名', MAX_NAME_LENGTH)
      ?? numberProblem(row.quantity, '數量')
      ?? numberProblem(row.minimum_quantity, '最低數量')
      ?? storageProblem(row.location, row.expires_on)
      ?? timeProblem(row.created_at, '建立時間')
      ?? timeProblem(row.updated_at, '更新時間'),
  });
  const plan = planCanonicalMigration({
    direction: 'household-surfaces-to-inventory-shopping',
    householdId: household.householdId ?? '',
    // The old page has no restock target; the smallest one the main page accepts asks for the least.
    policy: { defaultUnit: unit, deriveRestockTo: record => record.minimumQuantity + 1 },
    householdInventory: accepted.map((row): HouseholdInventorySourceRecord => ({
      id: String(row.id),
      householdId: String(row.household_id),
      name: String(row.name).trim(),
      quantity: Number(row.quantity),
      minimumQuantity: Number(row.minimum_quantity),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
      ...storageDetails(row.location, row.expires_on),
    })),
  });
  if (!plan.applyable) throw new LegacyImportError(`${label}的資料無法轉換，沒有寫入任何東西。`);
  return {
    kind,
    filePath,
    householdId: household.householdId,
    otherHouseholdRows: household.otherHouseholdRows,
    inventory: pairById(accepted, plan.inventoryItems, surface)
      .map(([row, item]) => toRecord(kind, surface, row, String(row.id), item)),
    shopping: [],
    rejected,
  };
};

const readShoppingPage = (filePath: string, { unit, householdId }: ReadLegacySourceOptions): LegacySource => {
  const kind = 'shopping-list';
  const surface = 'household-shopping-list';
  const label = LEGACY_SOURCE_LABELS[kind];
  const rows = readDatabase(filePath, label, database => {
    // Version 1 only differs in requiring every request to come from inventory.
    requireVersion(database, label, version => version === 1 || version === 2);
    return readTable(database, {
      table: 'household_shopping_list_items',
      columns: ['id', 'household_id', 'source_inventory_item_id', 'item_name', 'requested_quantity', 'created_at', 'updated_at'],
      orderBy: 'created_at, id',
      label,
    });
  });
  const household = selectHousehold(rows, householdId, label);
  const { accepted, rejected } = sortRows(household.rows, {
    kind,
    surface,
    id: row => row.id,
    describe: row => `待買${describeRow(row.item_name, row.requested_quantity)}`,
    problem: row => textProblem(row.item_name, '品名', MAX_NAME_LENGTH)
      ?? numberProblem(row.requested_quantity, '數量', false)
      ?? timeProblem(row.created_at, '建立時間')
      ?? timeProblem(row.updated_at, '更新時間'),
  });
  const plan = planCanonicalMigration({
    direction: 'household-surfaces-to-inventory-shopping',
    householdId: household.householdId ?? '',
    policy: { defaultUnit: unit },
    householdShopping: accepted.map((row): HouseholdShoppingSourceRecord => ({
      id: String(row.id),
      householdId: String(row.household_id),
      // Where the product ends up is only known once the whole import is planned.
      sourceInventoryItemId: null,
      itemName: String(row.item_name).trim(),
      requestedQuantity: Number(row.requested_quantity),
      createdAt: Number(row.created_at),
      updatedAt: Number(row.updated_at),
    })),
  });
  if (!plan.applyable) throw new LegacyImportError(`${label}的資料無法轉換，沒有寫入任何東西。`);
  return {
    kind,
    filePath,
    householdId: household.householdId,
    otherHouseholdRows: household.otherHouseholdRows,
    inventory: [],
    shopping: pairById(accepted, plan.shoppingItems, surface).map(([row, item]) => toRecord(
      kind, surface, row, String(row.id),
      isBlank(row.source_inventory_item_id) ? item : { ...item, inventoryItemId: String(row.source_inventory_item_id) },
    )),
    rejected,
  };
};

/** Puts planned records back in the order the old page showed them. */
const pairById = <T extends { readonly itemId: string; readonly householdId: string }>(
  rows: readonly Row[],
  items: readonly T[],
  surface: LegacySurface,
): (readonly [Row, T])[] => {
  const byId = new Map(items.map(item => [item.itemId, item]));
  return rows.map(row => {
    const item = byId.get(canonicalMigrationTargetId(surface, String(row.household_id), String(row.id)));
    if (item === undefined) throw new LegacyImportError('舊資料轉換後對不上，沒有寫入任何東西。');
    return [row, item] as const;
  });
};

const parsePayload = (row: Row): Row => {
  try {
    const value: unknown = JSON.parse(String(row.payload));
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Row;
  } catch {
    // Reported below like any other unreadable row.
  }
  return {};
};

const payloadProblem = (row: Row, payload: Row): string | undefined =>
  payload.itemId !== row.item_id || payload.householdId !== row.household_id ? '內容損壞，讀不出來' : undefined;

const readMainPageCopy = (filePath: string, { householdId }: ReadLegacySourceOptions): LegacySource => {
  const kind = 'main-page';
  const label = LEGACY_SOURCE_LABELS[kind];
  const columns = ['household_id', 'item_id', 'payload'];
  const tables = readDatabase(filePath, label, database => {
    requireVersion(database, label, isSupportedSchemaVersion);
    return {
      inventory: readTable(database, { table: 'pantry_inventory_items', columns, orderBy: 'entry_order', label }),
      shopping: readTable(database, { table: 'shopping_list_items', columns, orderBy: 'entry_order', label }),
    };
  });
  const all = [...tables.inventory, ...tables.shopping];
  const household = selectHousehold(all, householdId, label);
  const mine = new Set(household.rows);

  const inventory = sortRows(tables.inventory.filter(row => mine.has(row)), {
    kind,
    surface: 'inventory-shopping',
    id: row => row.item_id,
    describe: row => {
      const { name, onHand } = parsePayload(row);
      return `庫存${describeRow(name, onHand)}`;
    },
    problem: row => {
      const item = parsePayload(row);
      return payloadProblem(row, item)
        ?? (item.deletedAt === undefined ? undefined : '在那份資料庫裡已經刪除')
        ?? textProblem(item.name, '品名', MAX_NAME_LENGTH)
        ?? textProblem(item.unit, '單位', MAX_UNIT_LENGTH)
        ?? numberProblem(item.onHand, '數量')
        ?? numberProblem(item.lowStockAt, '低庫存門檻')
        ?? numberProblem(item.restockTo, '補貨目標')
        ?? (Number(item.restockTo) > Number(item.lowStockAt) ? undefined : '補貨目標沒有大於低庫存門檻')
        ?? storageProblem(item.location, item.expiresOn)
        ?? timeProblem(item.createdAt, '建立時間')
        ?? timeProblem(item.updatedAt, '更新時間');
    },
  });
  const shopping = sortRows(tables.shopping.filter(row => mine.has(row)), {
    kind,
    surface: 'inventory-shopping-shopping',
    id: row => row.item_id,
    describe: row => {
      const { name, quantity, status } = parsePayload(row);
      return `${status === 'purchased' ? '已買紀錄' : '待買'}${describeRow(name, quantity)}`;
    },
    problem: row => {
      const item = parsePayload(row);
      const isPurchase = item.status === 'purchased';
      return payloadProblem(row, item)
        ?? (isPurchase || item.status === 'needed' ? undefined : '購買狀態不正確')
        ?? (isPurchase || item.source !== 'inventory' ? undefined : '低庫存自動加入的項目，主頁會依庫存自己算')
        ?? textProblem(item.name, '品名', MAX_NAME_LENGTH)
        ?? textProblem(item.unit, '單位', MAX_UNIT_LENGTH)
        ?? numberProblem(item.quantity, '數量', false)
        ?? timeProblem(item.createdAt, '建立時間')
        ?? timeProblem(item.updatedAt, '更新時間')
        ?? (isPurchase ? timeProblem(item.purchasedAt, '購買時間') : undefined);
    },
  });

  return {
    kind,
    filePath,
    householdId: household.householdId,
    otherHouseholdRows: household.otherHouseholdRows,
    inventory: inventory.accepted.map(row => {
      const item = parsePayload(row);
      return toRecord<PantryInventoryItem>(kind, 'inventory-shopping', row, String(row.item_id), {
        householdId: String(row.household_id),
        itemId: String(row.item_id),
        name: String(item.name).trim(),
        unit: String(item.unit).trim(),
        onHand: Number(item.onHand),
        lowStockAt: Number(item.lowStockAt),
        restockTo: Number(item.restockTo),
        createdAt: Number(item.createdAt),
        updatedAt: Number(item.updatedAt),
        ...storageDetails(item.location, item.expiresOn),
      });
    }),
    shopping: shopping.accepted.map(row => {
      const item = parsePayload(row);
      return toRecord<ShoppingListItem>(kind, 'inventory-shopping-shopping', row, String(row.item_id), {
        householdId: String(row.household_id),
        itemId: String(row.item_id),
        name: String(item.name).trim(),
        unit: String(item.unit).trim(),
        quantity: Number(item.quantity),
        source: item.source === 'inventory' ? 'inventory' : 'manual',
        ...(isBlank(item.inventoryItemId) ? {} : { inventoryItemId: String(item.inventoryItemId) }),
        status: item.status === 'purchased' ? 'purchased' : 'needed',
        createdAt: Number(item.createdAt),
        updatedAt: Number(item.updatedAt),
        ...(item.status === 'purchased' ? { purchasedAt: Number(item.purchasedAt) } : {}),
      });
    }),
    rejected: [...inventory.rejected, ...shopping.rejected],
  };
};

const READERS: Readonly<Record<LegacySourceKind, (filePath: string, options: ReadLegacySourceOptions) => LegacySource>> = {
  inventory: readInventoryPage,
  'shopping-list': readShoppingPage,
  'main-page': readMainPageCopy,
};

export const readLegacySource = (
  kind: LegacySourceKind,
  filePath: string,
  options: ReadLegacySourceOptions,
): LegacySource => READERS[kind](filePath, options);
