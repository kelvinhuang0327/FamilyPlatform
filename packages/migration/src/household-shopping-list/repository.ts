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
const HOUSEHOLD_INDEX = 'household_shopping_list_household';
const SCHEMA_VERSION = 2;
const LEGACY_SCHEMA_VERSION = 1;
const OPERATION_FAILURE = 'Household Shopping List SQLite repository operation failed.';
const INCOMPATIBLE_SCHEMA = 'The Household Shopping List SQLite schema is incompatible.';
const MALFORMED_RECORD = 'Stored Household Shopping List data is malformed.';

const LEGACY_TABLE_SQL = `
CREATE TABLE ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (
  id TEXT NOT NULL,
  household_id TEXT NOT NULL,
  source_inventory_item_id TEXT NOT NULL,
  item_name TEXT NOT NULL,
  requested_quantity REAL NOT NULL CHECK (requested_quantity > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, id)
) STRICT`;

const CURRENT_TABLE_SQL = `
CREATE TABLE ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (
  id TEXT NOT NULL,
  household_id TEXT NOT NULL,
  source_inventory_item_id TEXT,
  item_name TEXT NOT NULL,
  requested_quantity REAL NOT NULL CHECK (requested_quantity > 0),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (household_id, id)
) STRICT`;

const INDEX_SQL = {
  [HOUSEHOLD_SOURCE_UNIQUE_INDEX]: `
CREATE UNIQUE INDEX ${HOUSEHOLD_SOURCE_UNIQUE_INDEX}
  ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, source_inventory_item_id)`,
  [HOUSEHOLD_INDEX]: `
CREATE INDEX ${HOUSEHOLD_INDEX}
  ON ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME} (household_id, created_at, id)`,
} as const;

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim().toLowerCase();

const EXPECTED_COLUMNS = [
  { cid: 0, name: 'id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 2 },
  { cid: 1, name: 'household_id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 1 },
  { cid: 2, name: 'source_inventory_item_id', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
  { cid: 3, name: 'item_name', type: 'TEXT', notnull: 1, dflt_value: null, pk: 0 },
  { cid: 4, name: 'requested_quantity', type: 'REAL', notnull: 1, dflt_value: null, pk: 0 },
  { cid: 5, name: 'created_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
  { cid: 6, name: 'updated_at', type: 'INTEGER', notnull: 1, dflt_value: null, pk: 0 },
] as const;

type PersistedRowsSnapshot = {
  readonly rowCount: number;
  readonly rows: string;
};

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

const assertIndex = (
  database: DatabaseSync,
  indexName: string,
  expectedUnique: number,
  expectedColumns: readonly string[],
): void => {
  const index = database.prepare('PRAGMA index_list(household_shopping_list_items)').all()
    .map(asRecord)
    .find(candidate => candidate.name === indexName);
  if (index === undefined
    || index.unique !== expectedUnique
    || index.origin !== 'c'
    || index.partial !== 0) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const columns = database.prepare(`PRAGMA index_info(${indexName})`).all().map(asRecord);
  if (columns.length !== expectedColumns.length
    || columns.some((column, index) => column.seqno !== index
      || column.name !== expectedColumns[index])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const schemaIndex = database.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE type = 'index' AND name = ?",
  ).get(indexName);
  const schemaIndexRecord = schemaIndex === undefined ? undefined : asRecord(schemaIndex);
  if (schemaIndexRecord === undefined
    || schemaIndexRecord.type !== 'index'
    || schemaIndexRecord.tbl_name !== HOUSEHOLD_SHOPPING_LIST_TABLE_NAME
    || typeof schemaIndexRecord.sql !== 'string'
    || normalizeSql(schemaIndexRecord.sql) !== normalizeSql(INDEX_SQL[indexName as keyof typeof INDEX_SQL])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
};

const assertCompatibleSchema = (database: DatabaseSync, sourceNullable: boolean): void => {
  const tableRows = database.prepare(
    "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE type = 'table' AND name = ?",
  ).all(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
  if (tableRows.length !== 1) throw publicError(INCOMPATIBLE_SCHEMA);
  const table = asRecord(tableRows[0]);
  const expectedTableSql = sourceNullable ? CURRENT_TABLE_SQL : LEGACY_TABLE_SQL;
  if (table.type !== 'table'
    || table.name !== HOUSEHOLD_SHOPPING_LIST_TABLE_NAME
    || table.tbl_name !== HOUSEHOLD_SHOPPING_LIST_TABLE_NAME
    || typeof table.sql !== 'string'
    || normalizeSql(table.sql) !== normalizeSql(expectedTableSql)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const tableList = database.prepare('PRAGMA table_list').all().map(asRecord)
    .filter(candidate => candidate.schema === 'main' && candidate.name === HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
  if (tableList.length !== 1
    || tableList[0]?.type !== 'table'
    || tableList[0]?.ncol !== EXPECTED_COLUMNS.length
    || tableList[0]?.wr !== 0
    || tableList[0]?.strict !== 1) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const expectedColumns = EXPECTED_COLUMNS.map((column, index) => index === 2
    ? { ...column, notnull: sourceNullable ? 0 : 1 }
    : column);
  const columns = database.prepare(`PRAGMA table_info(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`).all()
    .map(asRecord);
  if (columns.length !== expectedColumns.length
    || columns.some((column, index) => {
      const expected = expectedColumns[index];
      return expected === undefined
        || column.cid !== expected.cid
        || column.name !== expected.name
        || column.type !== expected.type
        || column.notnull !== expected.notnull
        || column.dflt_value !== expected.dflt_value
        || column.pk !== expected.pk;
    })) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  assertIndex(
    database,
    HOUSEHOLD_SOURCE_UNIQUE_INDEX,
    1,
    ['household_id', 'source_inventory_item_id'],
  );
  assertIndex(database, HOUSEHOLD_INDEX, 0, ['household_id', 'created_at', 'id']);

  const indexes = database.prepare(`PRAGMA index_list(${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME})`).all()
    .map(asRecord);
  const primaryKeyIndexes = indexes.filter(index => index.origin === 'pk');
  if (indexes.length !== 3
    || primaryKeyIndexes.length !== 1
    || primaryKeyIndexes[0]?.unique !== 1
    || primaryKeyIndexes[0]?.partial !== 0) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  const primaryKeyIndexName = primaryKeyIndexes[0]?.name;
  if (typeof primaryKeyIndexName !== 'string') throw publicError(INCOMPATIBLE_SCHEMA);
  const primaryKeyColumns = database.prepare(`PRAGMA index_info(${primaryKeyIndexName})`).all()
    .map(asRecord);
  if (primaryKeyColumns.length !== 2
    || primaryKeyColumns.some((column, index) => column.seqno !== index
      || column.name !== ['household_id', 'id'][index])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (indexes.some(index => index.origin !== 'pk'
    && index.name !== HOUSEHOLD_SOURCE_UNIQUE_INDEX
    && index.name !== HOUSEHOLD_INDEX)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  const triggers = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = ?",
  ).all(HOUSEHOLD_SHOPPING_LIST_TABLE_NAME);
  if (triggers.length !== 0) throw publicError(INCOMPATIBLE_SCHEMA);
};

const readPersistedRows = (database: DatabaseSync): PersistedRowsSnapshot => {
  const rows = database.prepare(`
    SELECT id, household_id, source_inventory_item_id, item_name,
           requested_quantity, created_at, updated_at
    FROM ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
    ORDER BY household_id, id
  `).all();
  return { rowCount: rows.length, rows: JSON.stringify(rows) };
};

const assertPreservedRows = (
  before: PersistedRowsSnapshot,
  after: PersistedRowsSnapshot,
): void => {
  if (before.rowCount !== after.rowCount || before.rows !== after.rows) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
};

const readUserVersion = (database: DatabaseSync): number => {
  const versionRow = asRecord(database.prepare('PRAGMA user_version').get());
  const version = versionRow.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  return version;
};

const migrateLegacySchema = (database: DatabaseSync): void => {
  let transactionStarted = false;
  try {
    database.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    if (readUserVersion(database) !== LEGACY_SCHEMA_VERSION) {
      throw publicError(INCOMPATIBLE_SCHEMA);
    }
    assertCompatibleSchema(database, false);
    const beforeRows = readPersistedRows(database);

    database.exec(`
      ALTER TABLE ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
      ALTER COLUMN source_inventory_item_id DROP NOT NULL
    `);
    assertCompatibleSchema(database, true);
    assertPreservedRows(beforeRows, readPersistedRows(database));

    database.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
    if (readUserVersion(database) !== SCHEMA_VERSION) {
      throw publicError(INCOMPATIBLE_SCHEMA);
    }
    database.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) {
      try {
        database.exec('ROLLBACK');
        transactionStarted = false;
      } catch {
        throw publicError(OPERATION_FAILURE);
      }
    }
    throw error;
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  const version = readUserVersion(database);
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
    assertCompatibleSchema(database, true);
    return;
  } else if (version === LEGACY_SCHEMA_VERSION) {
    assertCompatibleSchema(database, false);
    migrateLegacySchema(database);
    return;
  }

  assertCompatibleSchema(database, true);
};

export interface HouseholdShoppingListRepository {
  findItem(householdId: HouseholdId, itemId: string): HouseholdShoppingListItemRecord | undefined;
  listItems(householdId: HouseholdId): HouseholdShoppingListItemRecord[];
  upsertItem(item: HouseholdShoppingListItemRecord): HouseholdShoppingListItemRecord;
  updateManualItem(
    householdId: HouseholdId,
    itemId: string,
    itemName: string,
    requestedQuantity: number,
    updatedAt: number,
  ): HouseholdShoppingListItemRecord | undefined;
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

  updateManualItem(
    householdId: HouseholdId,
    itemId: string,
    itemName: string,
    requestedQuantity: number,
    updatedAt: number,
  ): HouseholdShoppingListItemRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      if (typeof itemName !== 'string'
        || itemName.trim().length === 0
        || !Number.isFinite(requestedQuantity)
        || requestedQuantity <= 0
        || !Number.isFinite(updatedAt)) {
        throw publicError(OPERATION_FAILURE);
      }

      const row = this.#database.prepare(`
        UPDATE ${HOUSEHOLD_SHOPPING_LIST_TABLE_NAME}
        SET item_name = ?, requested_quantity = ?, updated_at = ?
        WHERE household_id = ? AND id = ? AND source_inventory_item_id IS NULL
        RETURNING id, household_id, source_inventory_item_id, item_name,
                  requested_quantity, created_at, updated_at
      `).get(
        itemName,
        requestedQuantity,
        updatedAt,
        householdId,
        itemId,
      );
      return row === undefined ? undefined : decodeItem(row);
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
