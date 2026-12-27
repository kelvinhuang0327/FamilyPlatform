import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PantryInventoryItem, PurchasedPeriod, ShoppingListItem } from '@family-platform/domain';
import { InventoryShoppingError } from './errors.js';
import type { UndoRecord } from './undo.js';

/**
 * v1: one open low-stock request per inventory item.
 * v2: one open request of any source per linked product.
 * v3: inventory payloads may carry `location` and `expiresOn`. Rows keep
 *     their shape; the version moves so an older build, which would drop or
 *     reject those fields, refuses the store instead of opening it.
 * v4: inventory payloads may carry `deletedAt`, and `undo_records` keeps what
 *     a purchase or a use changed. Existing rows keep their shape; an older
 *     build would show deleted items as live, so it must refuse the store.
 */
export const SCHEMA_VERSION = 4;

/** A store version this build can open, upgrading it in place if older. */
export const isSupportedSchemaVersion = (version: unknown): version is number =>
  typeof version === 'number' && Number.isInteger(version) && version >= 1 && version <= SCHEMA_VERSION;

const OPERATION_FAILURE = 'The inventory and shopping list store could not complete the operation.';
const INCOMPATIBLE_SCHEMA = 'The inventory and shopping list store has an incompatible schema.';
const MALFORMED_RECORD = 'Stored inventory or shopping list data is malformed.';

export class InventoryShoppingRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InventoryShoppingRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): InventoryShoppingRepositoryError =>
  new InventoryShoppingRepositoryError(message);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const serialize = (value: unknown): string => {
  try {
    const payload = JSON.stringify(value);
    if (payload === undefined) throw new Error('Cannot serialize undefined.');
    return payload;
  } catch {
    throw publicError(OPERATION_FAILURE);
  }
};

const deserialize = <T>(payload: unknown): T => {
  if (typeof payload !== 'string') throw publicError(MALFORMED_RECORD);
  try {
    const value: unknown = JSON.parse(payload);
    if (!isRecord(value)) throw new Error('Stored payload is not an object.');
    return value as T;
  } catch {
    throw publicError(MALFORMED_RECORD);
  }
};

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof InventoryShoppingRepositoryError) throw error;
    throw publicError(OPERATION_FAILURE);
  }
};

const LINKED_PRODUCT_INDEX = [
  'CREATE UNIQUE INDEX IF NOT EXISTS shopping_list_one_open_linked_product',
  '  ON shopping_list_items (household_id, inventory_item_id)',
  "  WHERE inventory_item_id IS NOT NULL AND status = 'needed';",
].join('\n');

const UNDO_RECORDS = [
  'CREATE TABLE IF NOT EXISTS undo_records (',
  '  entry_order INTEGER PRIMARY KEY,',
  '  household_id TEXT NOT NULL,',
  '  undo_id TEXT NOT NULL,',
  '  performed_at INTEGER NOT NULL,',
  '  payload TEXT NOT NULL',
  ') STRICT;',
  'CREATE UNIQUE INDEX IF NOT EXISTS undo_records_identity',
  '  ON undo_records (household_id, undo_id);',
].join('\n');

const CREATE_SCHEMA = [
  'CREATE TABLE IF NOT EXISTS pantry_inventory_items (',
  '  entry_order INTEGER PRIMARY KEY,',
  '  household_id TEXT NOT NULL,',
  '  item_id TEXT NOT NULL,',
  '  payload TEXT NOT NULL',
  ') STRICT;',
  'CREATE UNIQUE INDEX IF NOT EXISTS pantry_inventory_items_identity',
  '  ON pantry_inventory_items (household_id, item_id);',
  'CREATE TABLE IF NOT EXISTS shopping_list_items (',
  '  entry_order INTEGER PRIMARY KEY,',
  '  household_id TEXT NOT NULL,',
  '  item_id TEXT NOT NULL,',
  "  source TEXT NOT NULL CHECK (source IN ('inventory', 'manual')),",
  '  inventory_item_id TEXT,',
  "  status TEXT NOT NULL CHECK (status IN ('needed', 'purchased')),",
  '  payload TEXT NOT NULL',
  ') STRICT;',
  'CREATE UNIQUE INDEX IF NOT EXISTS shopping_list_items_identity',
  '  ON shopping_list_items (household_id, item_id);',
  LINKED_PRODUCT_INDEX,
  'CREATE INDEX IF NOT EXISTS shopping_list_household_status',
  '  ON shopping_list_items (household_id, status, entry_order);',
].join('\n');

const readSchemaVersion = (database: DatabaseSync): number => {
  const { user_version: version } = database.prepare('PRAGMA user_version').get() as Record<string, unknown>;
  if (version !== 0 && !isSupportedSchemaVersion(version)) throw publicError(INCOMPATIBLE_SCHEMA);
  return version;
};

/** Brings the store to the current version; the caller holds the write transaction. */
export const upgradeSchema = (database: DatabaseSync): void => {
  const version = readSchemaVersion(database);
  if (version === SCHEMA_VERSION) return;
  if (version === 0) {
    database.exec(CREATE_SCHEMA);
  } else if (version === 1) {
    database.exec(`DROP INDEX IF EXISTS shopping_list_one_open_inventory_item;\n${LINKED_PRODUCT_INDEX}`);
  }
  database.exec(UNDO_RECORDS);
  database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
};

/** Creates or upgrades the store in one transaction: it ends at the current version or untouched. */
const initializeDatabase = (database: DatabaseSync): void => {
  if (readSchemaVersion(database) === SCHEMA_VERSION) return;

  database.exec('BEGIN IMMEDIATE');
  try {
    // Reads the version again under the write lock: another process may have just upgraded.
    upgradeSchema(database);
    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
};

export interface PurchasedItemsQuery {
  readonly period: PurchasedPeriod;
  /** Purchases at or after this time are recent; the rest are older. */
  readonly recentSince: number;
  /** Lower-cased text to find in the name or unit; empty matches everything. */
  readonly search: string;
}

export interface InventoryShoppingRepositoryTransaction {
  /** Deleted items are left out here and in `findInventoryItem`. */
  listInventoryItems(householdId: string): PantryInventoryItem[];
  findInventoryItem(householdId: string, itemId: string): PantryInventoryItem | undefined;
  /** Items deleted at or after `since`, most recently deleted first. */
  listDeletedInventoryItems(householdId: string, since: number): PantryInventoryItem[];
  findDeletedInventoryItem(householdId: string, itemId: string): PantryInventoryItem | undefined;
  saveInventoryItem(item: PantryInventoryItem): void;
  /** Every request and purchase ever made; pages use the narrower reads below. */
  listShoppingItems(householdId: string): ShoppingListItem[];
  listOpenShoppingItems(householdId: string): ShoppingListItem[];
  countPurchasedItems(householdId: string, query: PurchasedItemsQuery): number;
  /** One page of purchases, newest first. */
  listPurchasedItems(
    householdId: string,
    query: PurchasedItemsQuery & { readonly limit: number; readonly offset: number },
  ): ShoppingListItem[];
  findShoppingItem(householdId: string, itemId: string): ShoppingListItem | undefined;
  saveShoppingItem(item: ShoppingListItem): void;
  deleteShoppingItem(householdId: string, itemId: string): boolean;
  findUndoRecord(householdId: string, undoId: string): UndoRecord | undefined;
  saveUndoRecord(record: UndoRecord): void;
  deleteUndoRecordsBefore(performedAt: number): void;
}

const DELETED_AT = "json_extract(payload, '$.deletedAt')";
// A purchase always carries its time; one that somehow does not still shows up, as an old one.
const PURCHASED_AT = "COALESCE(json_extract(payload, '$.purchasedAt'), 0)";

const purchasedItemsFilter = (
  householdId: string,
  { period, recentSince, search }: PurchasedItemsQuery,
): { readonly where: string; readonly parameters: readonly (string | number)[] } => ({
  where: [
    "WHERE household_id = ? AND status = 'purchased'",
    `AND ${PURCHASED_AT} ${period === 'recent' ? '>=' : '<'} ?`,
    ...(search === '' ? [] : [
      "AND (instr(fold_text(json_extract(payload, '$.name')), ?) > 0",
      "OR instr(fold_text(json_extract(payload, '$.unit')), ?) > 0)",
    ]),
  ].join(' '),
  parameters: [householdId, recentSince, ...(search === '' ? [] : [search, search])],
});

export interface InventoryShoppingRepository {
  transaction<T>(operation: (transaction: InventoryShoppingRepositoryTransaction) => T): T;
  close(): void;
}

export class SqliteInventoryShoppingRepository implements InventoryShoppingRepository {
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(databaseFilePath: string) {
    if (
      typeof databaseFilePath !== 'string'
      || databaseFilePath.trim().length === 0
    ) {
      throw publicError('An explicit SQLite database file path is required.');
    }

    let database: DatabaseSync | undefined;
    try {
      if (databaseFilePath !== ':memory:') mkdirSync(dirname(databaseFilePath), { recursive: true });
      database = new DatabaseSync(databaseFilePath, {
        allowExtension: false,
        defensive: true,
        enableForeignKeyConstraints: true,
      });
      // SQLite only folds ASCII case; searching must match the JavaScript folding used elsewhere.
      database.function('fold_text', { deterministic: true }, value => String(value).toLocaleLowerCase());
      initializeDatabase(database);
    } catch (error) {
      if (database?.isOpen) {
        try {
          database.close();
        } catch {
          // Keep the initialization error stable for callers.
        }
      }
      if (error instanceof InventoryShoppingRepositoryError) throw error;
      throw publicError('Failed to initialize the inventory and shopping list store.');
    }
    this.#database = database;
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close the inventory and shopping list store.');
    }
  }

  transaction<T>(operation: (transaction: InventoryShoppingRepositoryTransaction) => T): T {
    this.#assertOpen();
    try {
      this.#database.exec('BEGIN IMMEDIATE');
      const result = operation(this.#createTransaction());
      this.#database.exec('COMMIT');
      return structuredClone(result);
    } catch (error) {
      if (this.#database.isTransaction) {
        try {
          this.#database.exec('ROLLBACK');
        } catch {
          throw publicError(OPERATION_FAILURE);
        }
      }
      if (error instanceof InventoryShoppingRepositoryError || error instanceof InventoryShoppingError) throw error;
      throw publicError(OPERATION_FAILURE);
    }
  }

  #createTransaction(): InventoryShoppingRepositoryTransaction {
    return {
      listInventoryItems: (householdId) => databaseCall(() => this.#database.prepare([
        'SELECT payload',
        'FROM pantry_inventory_items',
        `WHERE household_id = ? AND ${DELETED_AT} IS NULL`,
        'ORDER BY entry_order',
      ].join(' ')).all(householdId).map(row => deserialize<PantryInventoryItem>(
        (row as Record<string, unknown>).payload,
      ))),
      findInventoryItem: (householdId, itemId) => this.#findInventoryItem(householdId, itemId, false),
      listDeletedInventoryItems: (householdId, since) => databaseCall(() => this.#database.prepare([
        'SELECT payload',
        'FROM pantry_inventory_items',
        `WHERE household_id = ? AND ${DELETED_AT} >= ?`,
        `ORDER BY ${DELETED_AT} DESC, entry_order DESC`,
      ].join(' ')).all(householdId, since).map(row => deserialize<PantryInventoryItem>(
        (row as Record<string, unknown>).payload,
      ))),
      findDeletedInventoryItem: (householdId, itemId) => this.#findInventoryItem(householdId, itemId, true),
      saveInventoryItem: (item) => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO pantry_inventory_items (household_id, item_id, payload)',
          'VALUES (?, ?, ?)',
          'ON CONFLICT (household_id, item_id) DO UPDATE SET payload = excluded.payload',
        ].join(' ')).run(item.householdId, item.itemId, serialize(item));
      }),
      listShoppingItems: (householdId) => databaseCall(() => this.#database.prepare([
        'SELECT payload',
        'FROM shopping_list_items',
        'WHERE household_id = ?',
        'ORDER BY entry_order',
      ].join(' ')).all(householdId).map(row => deserialize<ShoppingListItem>(
        (row as Record<string, unknown>).payload,
      ))),
      listOpenShoppingItems: (householdId) => databaseCall(() => this.#database.prepare([
        'SELECT payload',
        'FROM shopping_list_items',
        "WHERE household_id = ? AND status = 'needed'",
        'ORDER BY entry_order',
      ].join(' ')).all(householdId).map(row => deserialize<ShoppingListItem>(
        (row as Record<string, unknown>).payload,
      ))),
      countPurchasedItems: (householdId, query) => databaseCall(() => {
        const { where, parameters } = purchasedItemsFilter(householdId, query);
        const row = this.#database.prepare(`SELECT COUNT(*) AS total FROM shopping_list_items ${where}`)
          .get(...parameters) as Record<string, unknown>;
        return Number(row.total);
      }),
      listPurchasedItems: (householdId, query) => databaseCall(() => {
        const { where, parameters } = purchasedItemsFilter(householdId, query);
        return this.#database.prepare([
          'SELECT payload',
          'FROM shopping_list_items',
          where,
          `ORDER BY ${PURCHASED_AT} DESC, entry_order DESC`,
          'LIMIT ? OFFSET ?',
        ].join(' ')).all(...parameters, query.limit, query.offset).map(row => deserialize<ShoppingListItem>(
          (row as Record<string, unknown>).payload,
        ));
      }),
      findShoppingItem: (householdId, itemId) => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM shopping_list_items',
          'WHERE household_id = ? AND item_id = ?',
          'LIMIT 1',
        ].join(' ')).get(householdId, itemId) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : deserialize<ShoppingListItem>(row.payload);
      }),
      saveShoppingItem: (item) => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO shopping_list_items',
          '(household_id, item_id, source, inventory_item_id, status, payload)',
          'VALUES (?, ?, ?, ?, ?, ?)',
          'ON CONFLICT (household_id, item_id) DO UPDATE SET',
          'source = excluded.source,',
          'inventory_item_id = excluded.inventory_item_id,',
          'status = excluded.status,',
          'payload = excluded.payload',
        ].join(' ')).run(
          item.householdId,
          item.itemId,
          item.source,
          item.inventoryItemId ?? null,
          item.status,
          serialize(item),
        );
      }),
      deleteShoppingItem: (householdId, itemId) => databaseCall(() => {
        const result = this.#database.prepare([
          'DELETE FROM shopping_list_items',
          'WHERE household_id = ? AND item_id = ?',
        ].join(' ')).run(householdId, itemId);
        return result.changes > 0;
      }),
      findUndoRecord: (householdId, undoId) => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM undo_records',
          'WHERE household_id = ? AND undo_id = ?',
          'LIMIT 1',
        ].join(' ')).get(householdId, undoId) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : deserialize<UndoRecord>(row.payload);
      }),
      saveUndoRecord: (record) => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO undo_records (household_id, undo_id, performed_at, payload)',
          'VALUES (?, ?, ?, ?)',
          'ON CONFLICT (household_id, undo_id) DO UPDATE SET payload = excluded.payload',
        ].join(' ')).run(record.householdId, record.undoId, record.performedAt, serialize(record));
      }),
      deleteUndoRecordsBefore: (performedAt) => databaseCall(() => {
        this.#database.prepare('DELETE FROM undo_records WHERE performed_at < ?').run(performedAt);
      }),
    };
  }

  #findInventoryItem(householdId: string, itemId: string, deleted: boolean): PantryInventoryItem | undefined {
    return databaseCall(() => {
      const row = this.#database.prepare([
        'SELECT payload',
        'FROM pantry_inventory_items',
        `WHERE household_id = ? AND item_id = ? AND ${DELETED_AT} IS ${deleted ? 'NOT ' : ''}NULL`,
        'LIMIT 1',
      ].join(' ')).get(householdId, itemId) as Record<string, unknown> | undefined;
      return row === undefined ? undefined : deserialize<PantryInventoryItem>(row.payload);
    });
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The inventory and shopping list store is closed.');
    }
  }
}
