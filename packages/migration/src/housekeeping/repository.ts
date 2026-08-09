import { DatabaseSync } from 'node:sqlite';
import type {
  CommittedHousekeepingRecord,
  CommittedHousekeepingSettings,
  HousekeepingMigrationRun,
} from './types.js';

const SCHEMA_VERSION = 1;
const OPERATION_FAILURE = 'Housekeeping migration SQLite repository operation failed.';
const INCOMPATIBLE_SCHEMA = 'The Housekeeping migration SQLite schema is incompatible.';
const MALFORMED_RECORD = 'Stored Housekeeping migration data is malformed.';

export class HousekeepingMigrationRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'HousekeepingMigrationRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): HousekeepingMigrationRepositoryError =>
  new HousekeepingMigrationRepositoryError(message);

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

const deserialize = (payload: unknown): unknown => {
  if (typeof payload !== 'string') throw publicError(MALFORMED_RECORD);
  try {
    const value: unknown = JSON.parse(payload);
    if (!isRecord(value)) throw new Error('Stored payload is not an object.');
    return value;
  } catch (error) {
    if (error instanceof HousekeepingMigrationRepositoryError) throw error;
    throw publicError(MALFORMED_RECORD);
  }
};

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof HousekeepingMigrationRepositoryError) throw error;
    throw publicError(OPERATION_FAILURE);
  }
};

const decodeRun = (row: Record<string, unknown>): HousekeepingMigrationRun =>
  deserialize(row.payload) as HousekeepingMigrationRun;

const decodeRecord = (row: Record<string, unknown>): CommittedHousekeepingRecord =>
  deserialize(row.payload) as CommittedHousekeepingRecord;

const decodeSettings = (row: Record<string, unknown>): CommittedHousekeepingSettings =>
  deserialize(row.payload) as CommittedHousekeepingSettings;

const initializeDatabase = (database: DatabaseSync): void => {
  const versionRow = database.prepare('PRAGMA user_version').get() as Record<string, unknown>;
  const version = versionRow.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (version !== 0 && version !== SCHEMA_VERSION) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (version !== 0) return;

  const schema = [
    'BEGIN IMMEDIATE;',
    'CREATE TABLE IF NOT EXISTS housekeeping_migration_runs (',
    '  entry_order INTEGER PRIMARY KEY,',
    '  household_id TEXT NOT NULL,',
    '  migration_run_id TEXT NOT NULL,',
    '  source_fingerprint TEXT NOT NULL,',
    "  status TEXT NOT NULL CHECK (status = 'committed'),",
    '  created_at INTEGER NOT NULL,',
    '  payload TEXT NOT NULL',
    ') STRICT;',
    'CREATE UNIQUE INDEX IF NOT EXISTS housekeeping_migration_runs_identity',
    '  ON housekeeping_migration_runs (household_id, source_fingerprint);',
    'CREATE UNIQUE INDEX IF NOT EXISTS housekeeping_migration_runs_id',
    '  ON housekeeping_migration_runs (household_id, migration_run_id);',
    'CREATE TABLE IF NOT EXISTS housekeeping_records (',
    '  entry_order INTEGER PRIMARY KEY,',
    '  household_id TEXT NOT NULL,',
    '  migration_run_id TEXT NOT NULL,',
    '  record_id TEXT NOT NULL,',
    '  payload TEXT NOT NULL',
    ') STRICT;',
    'CREATE UNIQUE INDEX IF NOT EXISTS housekeeping_records_identity',
    '  ON housekeeping_records (household_id, record_id);',
    'CREATE INDEX IF NOT EXISTS housekeeping_records_run',
    '  ON housekeeping_records (household_id, migration_run_id);',
    'CREATE TABLE IF NOT EXISTS housekeeping_settings (',
    '  entry_order INTEGER PRIMARY KEY,',
    '  household_id TEXT NOT NULL,',
    '  migration_run_id TEXT NOT NULL,',
    "  settings_key TEXT NOT NULL CHECK (settings_key = 'config'),",
    '  payload TEXT NOT NULL',
    ') STRICT;',
    'CREATE UNIQUE INDEX IF NOT EXISTS housekeeping_settings_identity',
    '  ON housekeeping_settings (household_id, settings_key);',
    'PRAGMA user_version = 1;',
    'COMMIT;',
  ].join('\n');
  database.exec(schema);
};

export interface HousekeepingMigrationRepositoryTransaction {
  findRunByFingerprint(
    householdId: string,
    sourceFingerprint: string,
  ): HousekeepingMigrationRun | undefined;
  readSettings(householdId: string): CommittedHousekeepingSettings | undefined;
  findRecord(
    householdId: string,
    recordId: string,
  ): CommittedHousekeepingRecord | undefined;
  saveRun(run: HousekeepingMigrationRun): void;
  saveRecords(records: readonly CommittedHousekeepingRecord[]): void;
  saveRecord(record: CommittedHousekeepingRecord): void;
  deleteRecord(householdId: string, recordId: string): boolean;
  saveSettings(settings: CommittedHousekeepingSettings): void;
}

export interface HousekeepingMigrationRepository {
  transaction<T>(operation: (transaction: HousekeepingMigrationRepositoryTransaction) => T): T;
  findRunById(householdId: string, migrationRunId: string): HousekeepingMigrationRun | undefined;
  listRuns(householdId: string): HousekeepingMigrationRun[];
  listActiveRecords(householdId: string): CommittedHousekeepingRecord[];
  readSettings(householdId: string): CommittedHousekeepingSettings | undefined;
}

export class SqliteHousekeepingMigrationRepository
implements HousekeepingMigrationRepository {
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(databaseFilePath: string) {
    if (
      typeof databaseFilePath !== 'string'
      || databaseFilePath.trim().length === 0
      || databaseFilePath === ':memory:'
    ) {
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
      if (error instanceof HousekeepingMigrationRepositoryError) throw error;
      throw publicError('Failed to initialize Housekeeping migration SQLite repository.');
    }
    this.#database = database;
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close Housekeeping migration SQLite repository.');
    }
  }

  transaction<T>(operation: (transaction: HousekeepingMigrationRepositoryTransaction) => T): T {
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
      if (error instanceof HousekeepingMigrationRepositoryError) throw error;
      throw publicError(OPERATION_FAILURE);
    }
  }

  findRunById(householdId: string, migrationRunId: string): HousekeepingMigrationRun | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare([
        'SELECT payload',
        'FROM housekeeping_migration_runs',
        'WHERE household_id = ? AND migration_run_id = ?',
        'ORDER BY entry_order',
        'LIMIT 1',
      ].join(' ')).get(householdId, migrationRunId) as Record<string, unknown> | undefined;
      return row === undefined ? undefined : structuredClone(decodeRun(row));
    });
  }

  listRuns(householdId: string): HousekeepingMigrationRun[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare([
      'SELECT payload',
      'FROM housekeeping_migration_runs',
      'WHERE household_id = ?',
      'ORDER BY entry_order',
    ].join(' ')).all(householdId).map(row => decodeRun(row as Record<string, unknown>)));
  }

  listActiveRecords(householdId: string): CommittedHousekeepingRecord[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare([
      'SELECT payload',
      'FROM housekeeping_records',
      'WHERE household_id = ?',
      'ORDER BY entry_order',
    ].join(' ')).all(householdId).map(row => decodeRecord(row as Record<string, unknown>)));
  }

  readSettings(householdId: string): CommittedHousekeepingSettings | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare([
        'SELECT payload',
        'FROM housekeeping_settings',
        "WHERE household_id = ? AND settings_key = 'config'",
        'LIMIT 1',
      ].join(' ')).get(householdId) as Record<string, unknown> | undefined;
      return row === undefined ? undefined : structuredClone(decodeSettings(row));
    });
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The Housekeeping migration SQLite repository is closed.');
    }
  }

  #createTransaction(): HousekeepingMigrationRepositoryTransaction {
    return {
      findRunByFingerprint: (householdId, sourceFingerprint) => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM housekeeping_migration_runs',
          'WHERE household_id = ? AND source_fingerprint = ?',
          'ORDER BY entry_order',
          'LIMIT 1',
        ].join(' ')).get(householdId, sourceFingerprint) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : decodeRun(row);
      }),
      readSettings: householdId => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM housekeeping_settings',
          "WHERE household_id = ? AND settings_key = 'config'",
          'LIMIT 1',
        ].join(' ')).get(householdId) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : decodeSettings(row);
      }),
      findRecord: (householdId, recordId) => databaseCall(() => {
        const row = this.#database.prepare([
          'SELECT payload',
          'FROM housekeeping_records',
          'WHERE household_id = ? AND record_id = ?',
          'LIMIT 1',
        ].join(' ')).get(householdId, recordId) as Record<string, unknown> | undefined;
        return row === undefined ? undefined : decodeRecord(row);
      }),
      saveRun: run => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO housekeeping_migration_runs',
          '(household_id, migration_run_id, source_fingerprint, status, created_at, payload)',
          'VALUES (?, ?, ?, ?, ?, ?)',
        ].join(' ')).run(
          run.householdId,
          run.migrationRunId,
          run.sourceFingerprint,
          run.status,
          run.createdAt,
          serialize(run),
        );
      }),
      saveRecords: records => databaseCall(() => {
        const insert = this.#database.prepare([
          'INSERT INTO housekeeping_records',
          '(household_id, migration_run_id, record_id, payload)',
          'VALUES (?, ?, ?, ?)',
          'ON CONFLICT (household_id, record_id) DO UPDATE SET',
          'migration_run_id = excluded.migration_run_id,',
          'payload = excluded.payload',
        ].join(' '));
        for (const record of records) {
          insert.run(record.householdId, record.migrationRunId, record.recordId, serialize(record));
        }
      }),
      saveRecord: record => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO housekeeping_records',
          '(household_id, migration_run_id, record_id, payload)',
          'VALUES (?, ?, ?, ?)',
          'ON CONFLICT (household_id, record_id) DO UPDATE SET',
          'migration_run_id = excluded.migration_run_id,',
          'payload = excluded.payload',
        ].join(' ')).run(
          record.householdId,
          record.migrationRunId,
          record.recordId,
          serialize(record),
        );
      }),
      deleteRecord: (householdId, recordId) => databaseCall(() => {
        const existing = this.#database.prepare([
          'SELECT 1',
          'FROM housekeeping_records',
          'WHERE household_id = ? AND record_id = ?',
          'LIMIT 1',
        ].join(' ')).get(householdId, recordId);
        if (existing === undefined) return false;
        this.#database.prepare([
          'DELETE FROM housekeeping_records',
          'WHERE household_id = ? AND record_id = ?',
        ].join(' ')).run(householdId, recordId);
        return true;
      }),
      saveSettings: settings => databaseCall(() => {
        this.#database.prepare([
          'INSERT INTO housekeeping_settings',
          "(household_id, migration_run_id, settings_key, payload)",
          "VALUES (?, ?, 'config', ?)",
          'ON CONFLICT (household_id, settings_key) DO UPDATE SET',
          'migration_run_id = excluded.migration_run_id,',
          'payload = excluded.payload',
        ].join(' ')).run(
          settings.householdId,
          settings.migrationRunId,
          serialize(settings),
        );
      }),
    };
  }
}
