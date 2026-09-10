import { DatabaseSync } from 'node:sqlite';
import type { HouseholdInventoryItemRecord, HouseholdId } from '@family-platform/domain';
import { isValidHouseholdInventoryDate } from './validation.js';

export const HOUSEHOLD_INVENTORY_TABLE_NAME = 'household_inventory_items';
const SCHEMA_VERSION = 1;
const OPERATION_FAILURE = 'Household Inventory SQLite repository operation failed.';
const INCOMPATIBLE_SCHEMA = 'The Household Inventory SQLite schema is incompatible.';
const MALFORMED_RECORD = 'Stored Household Inventory data is malformed.';

export class HouseholdInventoryRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HouseholdInventoryRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): HouseholdInventoryRepositoryError =>
  new HouseholdInventoryRepositoryError(message);

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof HouseholdInventoryRepositoryError) throw error;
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

const readOptionalString = (row: Record<string, unknown>, key: string): string | undefined => {
  const value = row[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw publicError(MALFORMED_RECORD);
  return value;
};

const readNonNegativeNumber = (row: Record<string, unknown>, key: string): number => {
  const value = row[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw publicError(MALFORMED_RECORD);
  }
  return value;
};

const readTimestamp = (row: Record<string, unknown>, key: string): number => {
  const value = row[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) throw publicError(MALFORMED_RECORD);
  return value;
};

const decodeItem = (rawRow: unknown): HouseholdInventoryItemRecord => {
  const row = asRecord(rawRow);
  const expiresOn = readOptionalString(row, 'expires_on');
  if (expiresOn !== undefined && !isValidHouseholdInventoryDate(expiresOn)) {
    throw publicError(MALFORMED_RECORD);
  }

  const location = readOptionalString(row, 'location');
  return {
    id: readRequiredString(row, 'id'),
    householdId: readRequiredString(row, 'household_id'),
    name: readRequiredString(row, 'name'),
    ...(location === undefined ? {} : { location }),
    quantity: readNonNegativeNumber(row, 'quantity'),
    minimumQuantity: readNonNegativeNumber(row, 'minimum_quantity'),
    ...(expiresOn === undefined ? {} : { expiresOn }),
    createdAt: readTimestamp(row, 'created_at'),
    updatedAt: readTimestamp(row, 'updated_at'),
  };
};

export type HouseholdInventoryDatabaseSchema = 'main' | 'inventory';

const inventoryTableReference = (schema: HouseholdInventoryDatabaseSchema): string =>
  schema === 'inventory'
    ? `inventory.${HOUSEHOLD_INVENTORY_TABLE_NAME}`
    : HOUSEHOLD_INVENTORY_TABLE_NAME;

/**
 * Restock one Inventory item using the caller's SQLite connection and transaction.
 * The Shopping List purchase coordinator uses this to keep both bounded contexts
 * inside one transaction after attaching the Inventory database.
 */
export const restockHouseholdInventoryItem = (
  database: DatabaseSync,
  householdId: HouseholdId,
  itemId: string,
  quantity: number,
  updatedAt: number,
  schema: HouseholdInventoryDatabaseSchema = 'main',
): HouseholdInventoryItemRecord | undefined => {
  if (!Number.isFinite(quantity) || quantity <= 0 || !Number.isFinite(updatedAt)) {
    throw publicError(OPERATION_FAILURE);
  }

  return databaseCall(() => {
    const table = inventoryTableReference(schema);
    const row = database.prepare(`
      SELECT id, household_id, name, location, quantity, minimum_quantity,
             expires_on, created_at, updated_at
      FROM ${table}
      WHERE household_id = ? AND id = ?
      LIMIT 1
    `).get(householdId, itemId);
    if (row === undefined) return undefined;

    const existing = decodeItem(row);
    const nextQuantity = existing.quantity + quantity;
    if (!Number.isFinite(nextQuantity)) throw publicError(OPERATION_FAILURE);

    const result = database.prepare(`
      UPDATE ${table}
      SET quantity = ?, updated_at = ?
      WHERE household_id = ? AND id = ?
    `).run(nextQuantity, updatedAt, householdId, itemId);
    if (Number(result.changes) !== 1) throw publicError(OPERATION_FAILURE);

    return {
      ...existing,
      quantity: nextQuantity,
      updatedAt,
    };
  });
};

const assertCompatibleSchema = (database: DatabaseSync): void => {
  const tables = database.prepare(
    "SELECT name FROM sqlite_schema WHERE type = 'table' AND name = ?",
  ).all(HOUSEHOLD_INVENTORY_TABLE_NAME);
  if (tables.length !== 1) throw publicError(INCOMPATIBLE_SCHEMA);

  const columns = database.prepare(`PRAGMA table_info(${HOUSEHOLD_INVENTORY_TABLE_NAME})`).all();
  const expected = [
    'id',
    'household_id',
    'name',
    'location',
    'quantity',
    'minimum_quantity',
    'expires_on',
    'created_at',
    'updated_at',
  ];
  if (columns.length !== expected.length
    || columns.some((column, index) => asRecord(column).name !== expected[index])) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  const versionRow = asRecord(database.prepare('PRAGMA user_version').get());
  const version = versionRow.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (version !== 0 && version !== SCHEMA_VERSION) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  if (version === 0) {
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS ${HOUSEHOLD_INVENTORY_TABLE_NAME} (
        id TEXT NOT NULL,
        household_id TEXT NOT NULL,
        name TEXT NOT NULL,
        location TEXT,
        quantity REAL NOT NULL CHECK (quantity >= 0),
        minimum_quantity REAL NOT NULL CHECK (minimum_quantity >= 0),
        expires_on TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (household_id, id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS household_inventory_items_household
        ON ${HOUSEHOLD_INVENTORY_TABLE_NAME} (household_id, created_at, id);
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  }

  assertCompatibleSchema(database);
};

export interface HouseholdInventoryRepository {
  findItem(householdId: HouseholdId, itemId: string): HouseholdInventoryItemRecord | undefined;
  listItems(householdId: HouseholdId): HouseholdInventoryItemRecord[];
  insertItem(item: HouseholdInventoryItemRecord): void;
  replaceItem(item: HouseholdInventoryItemRecord): boolean;
  deleteItem(householdId: HouseholdId, itemId: string): boolean;
  close(): void;
}

export class SqliteHouseholdInventoryRepository implements HouseholdInventoryRepository {
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(databaseFilePath: string) {
    if (typeof databaseFilePath !== 'string'
      || databaseFilePath.trim().length === 0
      || databaseFilePath === ':memory:') {
      throw publicError('An explicit SQLite database file path is required.');
    }

    let database: DatabaseSync | undefined;
    try {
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
          // Initialization already failed; retain the stable public failure below.
        }
      }
      if (error instanceof HouseholdInventoryRepositoryError) throw error;
      throw publicError('Failed to initialize Household Inventory SQLite repository.');
    }
    this.#database = database;
  }

  findItem(householdId: HouseholdId, itemId: string): HouseholdInventoryItemRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT id, household_id, name, location, quantity, minimum_quantity,
               expires_on, created_at, updated_at
        FROM ${HOUSEHOLD_INVENTORY_TABLE_NAME}
        WHERE household_id = ? AND id = ?
        LIMIT 1
      `).get(householdId, itemId);
      return row === undefined ? undefined : decodeItem(row);
    });
  }

  listItems(householdId: HouseholdId): HouseholdInventoryItemRecord[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare(`
      SELECT id, household_id, name, location, quantity, minimum_quantity,
             expires_on, created_at, updated_at
      FROM ${HOUSEHOLD_INVENTORY_TABLE_NAME}
      WHERE household_id = ?
      ORDER BY created_at, id
    `).all(householdId).map(decodeItem));
  }

  insertItem(item: HouseholdInventoryItemRecord): void {
    this.#assertOpen();
    databaseCall(() => {
      this.#database.prepare(`
        INSERT INTO ${HOUSEHOLD_INVENTORY_TABLE_NAME}
          (id, household_id, name, location, quantity, minimum_quantity, expires_on, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        item.id,
        item.householdId,
        item.name,
        item.location ?? null,
        item.quantity,
        item.minimumQuantity,
        item.expiresOn ?? null,
        item.createdAt,
        item.updatedAt,
      );
    });
  }

  replaceItem(item: HouseholdInventoryItemRecord): boolean {
    this.#assertOpen();
    return databaseCall(() => {
      const result = this.#database.prepare(`
        UPDATE ${HOUSEHOLD_INVENTORY_TABLE_NAME}
        SET name = ?, location = ?, quantity = ?, minimum_quantity = ?,
            expires_on = ?, created_at = ?, updated_at = ?
        WHERE household_id = ? AND id = ?
      `).run(
        item.name,
        item.location ?? null,
        item.quantity,
        item.minimumQuantity,
        item.expiresOn ?? null,
        item.createdAt,
        item.updatedAt,
        item.householdId,
        item.id,
      );
      return Number(result.changes) > 0;
    });
  }

  deleteItem(householdId: HouseholdId, itemId: string): boolean {
    this.#assertOpen();
    return databaseCall(() => {
      const result = this.#database.prepare(`
        DELETE FROM ${HOUSEHOLD_INVENTORY_TABLE_NAME}
        WHERE household_id = ? AND id = ?
      `).run(householdId, itemId);
      return Number(result.changes) > 0;
    });
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close Household Inventory SQLite repository.');
    }
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The Household Inventory SQLite repository is closed.');
    }
  }
}
