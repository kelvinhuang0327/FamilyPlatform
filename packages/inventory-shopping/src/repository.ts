import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PantryInventoryItem, ShoppingListItem } from '@family-platform/domain';
import { InventoryShoppingError } from './errors.js';

/**
 * v1: one open low-stock request per inventory item.
 * v2: one open request of any source per linked product.
 * v3: inventory payloads may carry `location` and `expiresOn`. Rows keep
 *     their shape; the version moves so an older build, which would drop or
 *     reject those fields, refuses the store instead of opening it.
 */
export const SCHEMA_VERSION = 3;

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

/** Creates or upgrades the store in one transaction: it ends at the current version or untouched. */
const initializeDatabase = (database: DatabaseSync): void => {
  if (readSchemaVersion(database) === SCHEMA_VERSION) return;

  database.exec('BEGIN IMMEDIATE');
  try {
    // Re-read under the write lock: another process may have just upgraded.
    const version = readSchemaVersion(database);
    if (version === 0) {
      database.exec(CREATE_SCHEMA);
    } else if (version === 1) {
      database.exec(`DROP INDEX IF EXISTS shopping_list_one_open_inventory_item;\n${LINKED_PRODUCT_INDEX}`);
    }
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
};

export interface InventoryShoppingRepositoryTransaction {
  listInventoryItems(householdId: string): PantryInventoryItem[];
  findInventoryItem(householdId: string, itemId: string): PantryInventoryItem | undefined;
  saveInventoryItem(item: PantryInventoryItem): void;
  listShoppingItems(householdId: string): ShoppingListItem[];
  findShoppingItem(householdId: string, itemId: string): ShoppingListItem | undefined;
  saveShoppingItem(item: ShoppingListItem): void;
  deleteShoppingItem(householdId: string, itemId: string): boolean;
}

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
        'WHERE household_id = ?',
        'ORDER BY entry_order',
      ].join(' ')).all(householdId).map(row => deserialize<PantryInventoryItem>(
        (row as Record<string, unknown>).payload,
      ))),
      findInventoryItem: (householdId, itemId) => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM pantry_inventory_items',
          'WHERE household_id = ? AND item_id = ?',
          'LIMIT 1',
        ].join(' ')).get(householdId, itemId) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : deserialize<PantryInventoryItem>(row.payload);
      }),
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
    };
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The inventory and shopping list store is closed.');
    }
  }
}
