import { DatabaseSync } from 'node:sqlite';
import * as path from 'node:path';
import type {
  HouseholdInventoryItemRecord,
  HouseholdId,
  HouseholdShoppingListItemRecord,
} from '@family-platform/domain';
import {
  restockHouseholdInventoryItem,
  type HouseholdInventoryDatabaseSchema,
} from '../household-inventory/repository.js';

export const HOUSEHOLD_SHOPPING_LIST_TABLE_NAME = 'household_shopping_list_items';
const HOUSEHOLD_SOURCE_UNIQUE_INDEX = 'household_shopping_list_household_source';
const SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const OPERATION_FAILURE = 'Household Shopping List SQLite repository operation failed.';
const INCOMPATIBLE_SCHEMA = 'The Household Shopping List SQLite schema is incompatible.';
const MALFORMED_RECORD = 'Stored Household Shopping List data is malformed.';

export class HouseholdShoppingListRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HouseholdShoppingListRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): HouseholdShoppingListRepositoryError =>
  new HouseholdShoppingListRepositoryError(message);

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof HouseholdShoppingListRepositoryError) throw error;
    throw publicError(OPERATION_FAILURE);
  }
};

const asRecord = (value: unknown): Record<string, unknown> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw publicError(MALFORMED_RECORD);
  }
  return value as Record<string, unknown>;
};

const readRequiredString = (row: Record<string, unknown>, key: string): string => {
  const value = row[key];
  if (typeof value !== 'string' || value.trim().length === 0) throw publicError(MALFORMED_RECORD);
  return value;
};

const readNullableString = (row: Record<string, unknown>, key: string): string | null => {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== 'string' || value.trim().length === 0) throw publicError(MALFORMED_RECORD);
  return value;
};

const readPositiveNumber = (row: Record<string, unknown>, key: string): number => {
  const value = row[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw publicError(MALFORMED_RECORD);
  }
  return value;
};

const readTimestamp = (row: Record<string, unknown>, key: string): number => {
  const value = row[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw publicError(MALFORMED_RECORD);
  return value;
};

const decodeItem = (rawRow: unknown): HouseholdShoppingListItemRecord => {
  const row = asRecord(rawRow);
  return {
    id: readRequiredString(row, 'id'),
    householdId: readRequiredString(row, 'household_id'),
    sourceInventoryItemId: readNullableString(row, 'source_inventory_item_id'),
    itemName: readRequiredString(row, 'item_name'),
    requestedQuantity: readPositiveNumber(row, 'requested_quantity'),
    createdAt: readTimestamp(row, 'created_at'),
    updatedAt: readTimestamp(row, 'updated_at'),
  };
};

const assertCompatibleSchema = (database: DatabaseSync, sourceNullable: boolean): void => {
  const tables = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",
  ).all(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
  if (tables.length !== 1) throw publicError(INCOMPATIBLE_SCHEMA);

  const columns = database.prepare(`PRAGMA table_info(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`).all();
  const expected = [
    'id',
    'household_id',
    'source_inventory_item_id',
    'item_name',
    'requested_quantity',
    'created_at',
    'updated_at',
  ];
  if (columns.length !== expected.length
    || columns.some((column, index) => asRecord(column).name !== expected[index])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  const sourceColumn = asRecord(columns[2]);
  if (sourceColumn.type !== 'TEXT' || sourceColumn.notnull !== (sourceNullable ? 0 : 1)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const uniqueIndex = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = ?",
  ).get(HOUSEHOLD_SOURCE_UNIQUE_INDEX);
  if (uniqueIndex === undefined) throw publicError(INCOMPATIBLE_SCHEMA);
  const uniqueColumns = database.prepare(`PRAGMA index_info(${HOUSEHOLD_SOURCE_UNIQUE_INDEX})`).all();
  const expectedUniqueColumns = ['household_id', 'source_inventory_item_id'];
  if (uniqueColumns.length !== expectedUniqueColumns.length
    || uniqueColumns.some((column, index) => asRecord(column).name !== expectedUniqueColumns[index])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
};

const migrateLegacySchema = (database: DatabaseSync): void => {
  let transactionStarted = false;
  let writableSchemaEnabled = false;
  try {
    const schemaVersionRow = asRecord(database.prepare('PRAGMA schema_version').get());
    const schemaVersion = schemaVersionRow.schema_version;
    if (typeof schemaVersion !== 'number'
      || !Number.isInteger(schemaVersion)
      || schemaVersion < 0
      || schemaVersion >= 0x7fffffff) {
      throw publicError(INCOMPATIBLE_SCHEMA);
    }
    database.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    database.exec('PRAGMA writable_schema = ON');
    writableSchemaEnabled = true;
    const result = database.prepare(`
      UPDATE sqlite_schema
      SET sql = replace(sql, 'source_inventory_item_id TEXT NOT NULL', 'source_inventory_item_id TEXT')
      WHERE type = 'table'
        AND name = ?
        AND instr(sql, 'source_inventory_item_id TEXT NOT NULL') > 0
    `).run(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
    if (Number(result.changes) !== 1) throw publicError(INCOMPATIBLE_SCHEMA);
    database.exec('PRAGMA writable_schema = OFF');
    writableSchemaEnabled = false;
    database.exec(`PRAGMA schema_version = ${schemaVersion + 1}`);
    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    database.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (writableSchemaEnabled) {
      try {
        database.exec('PRAGMA writable_schema = OFF');
      } catch {
        // Preserve the original migration failure.
      }
    }
    if (transactionStarted) {
      try {
        database.exec('ROLLBACK');
      } catch {
        // Preserve the original migration failure.
      }
    }
    throw error;
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  const versionRow = asRecord(database.prepare('PRAGMA user_version').get());
  const version = versionRow.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (version !== 0 && version !== LEGACY_SCHEMA_VERSION && version !== SCHEMA_VERSION) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  if (version === 0) {
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (
        id TEXT NOT NULL,
        household_id TEXT NOT NULL,
        source_inventory_item_id TEXT,
        item_name TEXT NOT NULL,
        requested_quantity REAL NOT NULL CHECK (requested_quantity > 0),
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (household_id, id)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS ${HOUSEHOLD_SOURCE_UNIQUE_INDEX}
        ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, source_inventory_item_id);
      CREATE INDEX IF NOT EXISTS household_shopping_list_household
        ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, created_at, id);
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  } else if (version === LEGACY_SCHEMA_VERSION) {
    assertCompatibleSchema(database, false);
    migrateLegacySchema(database);
  }

  assertCompatibleSchema(database, true);
};

export interface HouseholdShoppingListRepository {
  findItem(householdId: HouseholdId, itemId: string): HouseholdShoppingListItemRecord | undefined;
  listItems(householdId: HouseholdId): HouseholdShoppingListItemRecord[];
  upsertItem(item: HouseholdShoppingListItemRecord): HouseholdShoppingListItemRecord;
  deleteItem(householdId: HouseholdId, itemId: string): boolean;
  purchaseItem?(
    householdId: HouseholdId,
    itemId: string,
    updatedAt: number,
  ): HouseholdShoppingListPurchaseTransactionResult;
  close(): void;
}

export interface HouseholdShoppingListPurchase {
  readonly shoppingItem: HouseholdShoppingListItemRecord;
  readonly inventoryItem: HouseholdInventoryItemRecord | null;
}

export type HouseholdShoppingListPurchaseTransactionResult =
  | { readonly status: 'success'; readonly value: HouseholdShoppingListPurchase }
  | { readonly status: 'shopping_list_item_not_found' }
  | { readonly status: 'inventory_item_not_found' };

export class SqliteHouseholdShoppingListRepository implements HouseholdShoppingListRepository {
  readonly #database: DatabaseSync;
  #inventorySchema: HouseholdInventoryDatabaseSchema = 'main';
  #hasInventoryDatabase = false;
  #closed = false;

  constructor(databaseFilePath: string, inventoryDatabaseFilePath?: string) {
    if (typeof databaseFilePath !== 'string'
      || databaseFilePath.trim().length === 0
      || databaseFilePath === ':memory:') {
      throw publicError('An explicit SQLite database file path is required.');
    }
    if (inventoryDatabaseFilePath !== undefined
      && (typeof inventoryDatabaseFilePath !== 'string'
        || inventoryDatabaseFilePath.trim().length === 0
        || inventoryDatabaseFilePath === ':memory:')) {
      throw publicError('An explicit Inventory SQLite database file path is required.');
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databaseFilePath, {
        allowExtension: false,
        defensive: true,
        enableForeignKeyConstraints: true,
      });
      initializeDatabase(database);
      if (inventoryDatabaseFilePath !== undefined) {
        this.#hasInventoryDatabase = true;
        if (path.resolve(databaseFilePath) !== path.resolve(inventoryDatabaseFilePath)) {
          database.prepare('ATTACH DATABASE ? AS inventory').run(inventoryDatabaseFilePath);
          this.#inventorySchema = 'inventory';
        }
      }
    } catch (error) {
      if (database?.isOpen) {
        try {
          database.close();
        } catch {
          // Initialization already failed; retain the stable public failure below.
        }
      }
      if (error instanceof HouseholdShoppingListRepositoryError) throw error;
      throw publicError('Failed to initialize Household Shopping List SQLite repository.');
    }
    this.#database = database;
  }

  findItem(householdId: HouseholdId, itemId: string): HouseholdShoppingListItemRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT id, household_id, source_inventory_item_id, item_name,
               requested_quantity, created_at, updated_at
        FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
        WHERE household_id = ? AND id = ?
        LIMIT 1
      `).get(householdId, itemId);
      return row === undefined ? undefined : decodeItem(row);
    });
  }

  listItems(householdId: HouseholdId): HouseholdShoppingListItemRecord[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare(`
      SELECT id, household_id, source_inventory_item_id, item_name,
             requested_quantity, created_at, updated_at
      FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
      WHERE household_id = ?
      ORDER BY created_at, id
    `).all(householdId).map(decodeItem));
  }

  upsertItem(item: HouseholdShoppingListItemRecord): HouseholdShoppingListItemRecord {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        INSERT INTO ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
          (id, household_id, source_inventory_item_id, item_name,
           requested_quantity, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (household_id, source_inventory_item_id) DO UPDATE SET
          item_name = excluded.item_name,
          requested_quantity = excluded.requested_quantity,
          updated_at = excluded.updated_at
        RETURNING id, household_id, source_inventory_item_id, item_name,
                  requested_quantity, created_at, updated_at
      `).get(
        item.id,
        item.householdId,
        item.sourceInventoryItemId,
        item.itemName,
        item.requestedQuantity,
        item.createdAt,
        item.updatedAt,
      );
      if (row === undefined) throw publicError(OPERATION_FAILURE);
      return decodeItem(row);
    });
  }

  deleteItem(householdId: HouseholdId, itemId: string): boolean {
    this.#assertOpen();
    return databaseCall(() => {
      const result = this.#database.prepare(`
        DELETE FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
        WHERE household_id = ? AND id = ?
      `).run(householdId, itemId);
      return Number(result.changes) > 0;
    });
  }

  purchaseItem(
    householdId: HouseholdId,
    itemId: string,
    updatedAt: number,
  ): HouseholdShoppingListPurchaseTransactionResult {
    this.#assertOpen();
    return databaseCall(() => {
      if (!Number.isFinite(updatedAt)) {
        throw publicError(OPERATION_FAILURE);
      }

      let transactionStarted = false;
      try {
        this.#database.exec('BEGIN IMMEDIATE');
        transactionStarted = true;

        const row = this.#database.prepare(`
          SELECT id, household_id, source_inventory_item_id, item_name,
                 requested_quantity, created_at, updated_at
          FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
          WHERE household_id = ? AND id = ?
          LIMIT 1
        `).get(householdId, itemId);
        if (row === undefined) {
          this.#database.exec('ROLLBACK');
          transactionStarted = false;
          return { status: 'shopping_list_item_not_found' };
        }

        const shoppingItem = decodeItem(row);
        if (shoppingItem.sourceInventoryItemId === null) {
          const result = this.#database.prepare(`
            DELETE FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
            WHERE household_id = ? AND id = ?
          `).run(householdId, itemId);
          if (Number(result.changes) !== 1) throw publicError(OPERATION_FAILURE);

          this.#database.exec('COMMIT');
          transactionStarted = false;
          return {
            status: 'success',
            value: { shoppingItem, inventoryItem: null },
          };
        }
        if (!this.#hasInventoryDatabase) throw publicError(OPERATION_FAILURE);

        const inventoryItem = restockHouseholdInventoryItem(
          this.#database,
          householdId,
          shoppingItem.sourceInventoryItemId,
          shoppingItem.requestedQuantity,
          updatedAt,
          this.#inventorySchema,
        );
        if (inventoryItem === undefined) {
          this.#database.exec('ROLLBACK');
          transactionStarted = false;
          return { status: 'inventory_item_not_found' };
        }

        const result = this.#database.prepare(`
          DELETE FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
          WHERE household_id = ? AND id = ?
        `).run(householdId, itemId);
        if (Number(result.changes) !== 1) throw publicError(OPERATION_FAILURE);

        this.#database.exec('COMMIT');
        transactionStarted = false;
        return {
          status: 'success',
          value: { shoppingItem, inventoryItem },
        };
      } catch (error) {
        if (transactionStarted) {
          try {
            this.#database.exec('ROLLBACK');
            transactionStarted = false;
          } catch {
            throw publicError(OPERATION_FAILURE);
          }
        }
        throw error;
      }
    });
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close Household Shopping List SQLite repository.');
    }
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The Household Shopping List SQLite repository is closed.');
    }
  }
}
