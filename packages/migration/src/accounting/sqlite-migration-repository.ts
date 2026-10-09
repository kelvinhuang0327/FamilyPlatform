import { DatabaseSync } from 'node:sqlite';
import type {
  AccountingCommitResult,
  AccountingMigrationRun,
  AccountingPlanSession,
  AccountingPreviewSession,
  AccountingSessionId,
  Clock,
  CommittedImportedBalance,
  CommittedImportedTransaction,
  HouseholdBudget,
  HouseholdId,
  ImportBatchMetadata,
} from '@family-platform/domain';
import type {
  AccountingMigrationRepository,
  AccountingMigrationRepositoryTransaction,
} from './repository.js';
import { AccountingStatementDuplicatesChangedError, runAccountingMigrationCommitInTransaction } from './commit.js';
import type {
  AccountingAtomicPlanCommitCapable,
  AccountingSessionClaimResult,
  AccountingSessionRepository,
  ClaimPreviewSessionForPlanInput,
} from './session-repository.js';

const SCHEMA_VERSION = 3;

const NUMBER_TAG = '__familyPlatformNumberV1__';
const UNDEFINED_TAG = '__familyPlatformUndefinedV1__';
const OPERATION_FAILURE = 'Accounting migration SQLite repository operation failed.';
const MALFORMED_RECORD = 'Stored Accounting migration data is malformed.';
const INCOMPATIBLE_SCHEMA = 'The Accounting migration SQLite schema is incompatible.';

class AccountingMigrationRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AccountingMigrationRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): AccountingMigrationRepositoryError =>
  new AccountingMigrationRepositoryError(message);

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof AccountingMigrationRepositoryError) throw error;
    throw publicError(OPERATION_FAILURE);
  }
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const encodeValue = (value: unknown, ancestors: Set<object>): unknown => {
  if (typeof value === 'number') {
    const encoded = Object.is(value, -0)
      ? '-0'
      : Number.isNaN(value)
        ? 'NaN'
        : value === Infinity
          ? 'Infinity'
          : value === -Infinity
            ? '-Infinity'
            : String(value);
    return { [NUMBER_TAG]: encoded };
  }
  if (value === undefined) return { [UNDEFINED_TAG]: true };
  if (
    value === null
    || typeof value === 'string'
    || typeof value === 'boolean'
  ) {
    return value;
  }
  if (typeof value !== 'object') throw publicError(OPERATION_FAILURE);
  if (ancestors.has(value)) throw publicError(OPERATION_FAILURE);

  ancestors.add(value);
  const encoded = Array.isArray(value)
    ? value.map(item => encodeValue(item, ancestors))
    : Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, encodeValue(item, ancestors)]),
    );
  ancestors.delete(value);
  return encoded;
};

const serialize = (value: unknown): string => {
  try {
    return JSON.stringify(encodeValue(value, new Set()));
  } catch (error) {
    if (error instanceof AccountingMigrationRepositoryError) throw error;
    throw publicError(OPERATION_FAILURE);
  }
};

const decodeNumber = (encoded: unknown): number => {
  if (typeof encoded !== 'string') throw publicError(MALFORMED_RECORD);
  if (encoded === '-0') return -0;
  if (encoded === 'NaN') return Number.NaN;
  if (encoded === 'Infinity') return Infinity;
  if (encoded === '-Infinity') return -Infinity;
  const decoded = Number(encoded);
  if (!Number.isFinite(decoded) || String(decoded) !== encoded) {
    throw publicError(MALFORMED_RECORD);
  }
  return decoded;
};

const decodeValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(decodeValue);
  if (!isRecord(value)) return value;

  const keys = Object.keys(value);
  if (keys.length === 1 && keys[0] === NUMBER_TAG) {
    return decodeNumber(value[NUMBER_TAG]);
  }
  if (keys.length === 1 && keys[0] === UNDEFINED_TAG && value[UNDEFINED_TAG] === true) {
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, decodeValue(item)]),
  );
};

const deserialize = (payload: string): unknown => {
  try {
    return decodeValue(JSON.parse(payload));
  } catch (error) {
    if (error instanceof AccountingMigrationRepositoryError) throw error;
    throw publicError(MALFORMED_RECORD);
  }
};

const hasOnlyKeys = (
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean => {
  const allowed = new Set([...required, ...optional]);
  return required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => allowed.has(key));
};

const hasString = (value: Record<string, unknown>, key: string): boolean =>
  typeof value[key] === 'string';

const hasNumber = (value: Record<string, unknown>, key: string): boolean =>
  typeof value[key] === 'number';

const isStatementScope = (value: unknown): boolean => {
  if (!isRecord(value) || !hasOnlyKeys(value, ['accountId', 'currency', 'periodStart', 'periodEnd'])) return false;
  return ['accountId', 'currency', 'periodStart', 'periodEnd'].every(key =>
    typeof value[key] === 'string' && value[key] !== '');
};

const isImportBatchMetadata = (value: unknown): value is ImportBatchMetadata => {
  if (!isRecord(value)) return false;
  if (!hasOnlyKeys(value, [], ['id', 'label', 'sourceFileName', 'importedAt', 'statementScope'])) return false;
  return (value.id === undefined || typeof value.id === 'string')
    && (value.label === undefined || typeof value.label === 'string')
    && (value.sourceFileName === undefined || typeof value.sourceFileName === 'string')
    && (value.importedAt === undefined || typeof value.importedAt === 'number')
    && (value.statementScope === undefined || isStatementScope(value.statementScope));
};

const isMigrationRun = (value: unknown): value is AccountingMigrationRun => {
  if (!isRecord(value)) return false;
  const required = [
    'migrationRunId',
    'householdId',
    'sourceSystem',
    'sourceVersion',
    'sourceFingerprint',
    'status',
    'createdAt',
    'committedTransactionCount',
    'committedBalanceCount',
  ];
  return hasOnlyKeys(value, required)
    && hasString(value, 'migrationRunId')
    && hasString(value, 'householdId')
    && value.sourceSystem === 'family-platform'
    && value.sourceVersion === 2
    && hasString(value, 'sourceFingerprint')
    && (value.status === 'committed' || value.status === 'rolled_back')
    && hasNumber(value, 'createdAt')
    && hasNumber(value, 'committedTransactionCount')
    && hasNumber(value, 'committedBalanceCount');
};

const isCommittedTransaction = (
  value: unknown,
): value is CommittedImportedTransaction => {
  if (!isRecord(value)) return false;
  const required = [
    'recordId',
    'householdId',
    'migrationRunId',
    'legacyId',
    'occurredOn',
    'direction',
    'sourceMagnitude',
    'currency',
    'sourceBankLabel',
    'sourceMemberLabel',
    'sourceMainCategoryLabel',
    'sourceSubCategoryLabel',
    'sourceDescription',
  ];
  return hasOnlyKeys(value, required, ['sourceImportBatch', 'sourceRunningBalance', 'sourceReferenceId'])
    && required
      .filter(key => key !== 'sourceMagnitude' && key !== 'direction')
      .every(key => hasString(value, key))
    && (value.direction === 'income' || value.direction === 'expense')
    && hasNumber(value, 'sourceMagnitude')
    && (value.sourceRunningBalance === undefined
      || (typeof value.sourceRunningBalance === 'number' && Number.isFinite(value.sourceRunningBalance)))
    && (value.sourceReferenceId === undefined || (typeof value.sourceReferenceId === 'string'
      && value.sourceReferenceId.length > 0 && value.sourceReferenceId.length <= 120
      && !/[\u0000-\u001f]/.test(value.sourceReferenceId)))
    && (
      !Object.hasOwn(value, 'sourceImportBatch')
      || value.sourceImportBatch === undefined
      || isImportBatchMetadata(value.sourceImportBatch)
    );
};

const isCommittedBalance = (value: unknown): value is CommittedImportedBalance => {
  if (!isRecord(value)) return false;
  const required = [
    'recordId',
    'householdId',
    'migrationRunId',
    'legacyId',
    'snapshotOn',
    'sourceAccountTypeLabel',
    'sourceCurrency',
    'sourceSignedBalance',
  ];
  return hasOnlyKeys(value, required)
    && required
      .filter(key => key !== 'sourceSignedBalance')
      .every(key => hasString(value, key))
    && hasNumber(value, 'sourceSignedBalance');
};

const readText = (row: Record<string, unknown>, key: string): string => {
  const value = row[key];
  if (typeof value !== 'string') throw publicError(MALFORMED_RECORD);
  return value;
};

const decodeRunRow = (row: Record<string, unknown>): AccountingMigrationRun => {
  const run = deserialize(readText(row, 'payload'));
  if (!isMigrationRun(run)) throw publicError(MALFORMED_RECORD);
  if (
    run.householdId !== readText(row, 'household_id')
    || run.migrationRunId !== readText(row, 'migration_run_id')
    || run.sourceFingerprint !== readText(row, 'source_fingerprint')
    || run.status !== readText(row, 'status')
  ) {
    throw publicError(MALFORMED_RECORD);
  }
  return run;
};

const decodeTransactionRow = (
  row: Record<string, unknown>,
): CommittedImportedTransaction => {
  const transaction = deserialize(readText(row, 'payload'));
  if (!isCommittedTransaction(transaction)) throw publicError(MALFORMED_RECORD);
  if (
    transaction.householdId !== readText(row, 'household_id')
    || transaction.migrationRunId !== readText(row, 'migration_run_id')
  ) {
    throw publicError(MALFORMED_RECORD);
  }
  return transaction;
};

const decodeBalanceRow = (row: Record<string, unknown>): CommittedImportedBalance => {
  const balance = deserialize(readText(row, 'payload'));
  if (!isCommittedBalance(balance)) throw publicError(MALFORMED_RECORD);
  if (
    balance.householdId !== readText(row, 'household_id')
    || balance.migrationRunId !== readText(row, 'migration_run_id')
  ) {
    throw publicError(MALFORMED_RECORD);
  }
  return balance;
};

const decodePreviewSessionRow = (row: Record<string, unknown>): AccountingPreviewSession => {
  const status = readText(row, 'status');
  if (status !== 'active' && status !== 'consumed') throw publicError(MALFORMED_RECORD);
  const payload = row.payload;
  if (payload !== null && typeof payload !== 'string') throw publicError(MALFORMED_RECORD);
  const createdAt = row.created_at;
  const expiresAt = row.expires_at;
  if (typeof createdAt !== 'number' || typeof expiresAt !== 'number') {
    throw publicError(MALFORMED_RECORD);
  }
  return {
    previewSessionId: readText(row, 'preview_session_id'),
    subjectId: readText(row, 'subject_id'),
    householdId: readText(row, 'household_id'),
    authorizationEpoch: readText(row, 'authorization_epoch'),
    status,
    createdAt,
    expiresAt,
    preview: payload === null ? undefined : (deserialize(payload) as AccountingPreviewSession['preview']),
  };
};

const decodePlanSessionRow = (row: Record<string, unknown>): AccountingPlanSession => {
  const status = readText(row, 'status');
  if (status !== 'active' && status !== 'committed') throw publicError(MALFORMED_RECORD);
  const payload = row.payload;
  if (payload !== null && typeof payload !== 'string') throw publicError(MALFORMED_RECORD);
  const commitPayload = row.commit_payload;
  if (commitPayload !== null && typeof commitPayload !== 'string') throw publicError(MALFORMED_RECORD);
  const createdAt = row.created_at;
  const expiresAt = row.expires_at;
  if (typeof createdAt !== 'number' || typeof expiresAt !== 'number') {
    throw publicError(MALFORMED_RECORD);
  }
  return {
    planSessionId: readText(row, 'plan_session_id'),
    previewSessionId: readText(row, 'preview_session_id'),
    subjectId: readText(row, 'subject_id'),
    householdId: readText(row, 'household_id'),
    authorizationEpoch: readText(row, 'authorization_epoch'),
    status,
    createdAt,
    expiresAt,
    plan: payload === null ? undefined : (deserialize(payload) as AccountingPlanSession['plan']),
    commitResult: commitPayload === null
      ? undefined
      : (deserialize(commitPayload) as AccountingCommitResult),
  };
};

const decodeBudgetRow = (row: Record<string, unknown>): HouseholdBudget => {
  const householdId = readText(row, 'household_id');
  const month = readText(row, 'month');
  const amount = row.amount;
  const createdAt = row.created_at;
  const updatedAt = row.updated_at;
  if (
    typeof amount !== 'number'
    || !Number.isInteger(amount)
    || amount <= 0
    || typeof createdAt !== 'number'
    || !Number.isInteger(createdAt)
    || typeof updatedAt !== 'number'
    || !Number.isInteger(updatedAt)
  ) {
    throw publicError(MALFORMED_RECORD);
  }
  return {
    householdId,
    month,
    amount,
    createdAt,
    updatedAt,
  };
};

const expectedColumns = {
  migration_runs: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['migration_run_id', 'TEXT', 1, 0],
    ['source_fingerprint', 'TEXT', 1, 0],
    ['status', 'TEXT', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  committed_transactions: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['migration_run_id', 'TEXT', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  committed_balances: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['migration_run_id', 'TEXT', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  accounting_preview_sessions: [
    ['entry_order', 'INTEGER', 0, 1],
    ['preview_session_id', 'TEXT', 1, 0],
    ['subject_id', 'TEXT', 1, 0],
    ['household_id', 'TEXT', 1, 0],
    ['authorization_epoch', 'TEXT', 1, 0],
    ['status', 'TEXT', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['expires_at', 'INTEGER', 1, 0],
    ['payload', 'TEXT', 0, 0],
  ],
  accounting_plan_sessions: [
    ['entry_order', 'INTEGER', 0, 1],
    ['plan_session_id', 'TEXT', 1, 0],
    ['preview_session_id', 'TEXT', 1, 0],
    ['subject_id', 'TEXT', 1, 0],
    ['household_id', 'TEXT', 1, 0],
    ['authorization_epoch', 'TEXT', 1, 0],
    ['status', 'TEXT', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['expires_at', 'INTEGER', 1, 0],
    ['payload', 'TEXT', 0, 0],
    ['commit_payload', 'TEXT', 0, 0],
  ],
  household_budgets: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['month', 'TEXT', 1, 0],
    ['amount', 'INTEGER', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['updated_at', 'INTEGER', 1, 0],
  ],
} as const;

const SESSION_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS accounting_preview_sessions (
    entry_order INTEGER PRIMARY KEY,
    preview_session_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    household_id TEXT NOT NULL,
    authorization_epoch TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'consumed')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    payload TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS accounting_preview_sessions_id
    ON accounting_preview_sessions (preview_session_id);
  CREATE INDEX IF NOT EXISTS accounting_preview_sessions_expiry
    ON accounting_preview_sessions (expires_at);

  CREATE TABLE IF NOT EXISTS accounting_plan_sessions (
    entry_order INTEGER PRIMARY KEY,
    plan_session_id TEXT NOT NULL,
    preview_session_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    household_id TEXT NOT NULL,
    authorization_epoch TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('active', 'committed')),
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    payload TEXT,
    commit_payload TEXT
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS accounting_plan_sessions_id
    ON accounting_plan_sessions (plan_session_id);
  CREATE INDEX IF NOT EXISTS accounting_plan_sessions_expiry
    ON accounting_plan_sessions (expires_at);
`;

const BUDGET_TABLE_DDL = `
  CREATE TABLE IF NOT EXISTS household_budgets (
    entry_order INTEGER PRIMARY KEY,
    household_id TEXT NOT NULL,
    month TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount > 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS household_budgets_household_month
    ON household_budgets (household_id, month);
`;

const assertCompatibleSchema = (database: DatabaseSync): void => {
  for (const [table, expected] of Object.entries(expectedColumns)) {
    const sqlRow = database.prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?",
    ).get(table);
    if (sqlRow === undefined || typeof sqlRow.sql !== 'string') {
      throw publicError(INCOMPATIBLE_SCHEMA);
    }
    if (!sqlRow.sql.toUpperCase().trimEnd().endsWith('STRICT')) {
      throw publicError(INCOMPATIBLE_SCHEMA);
    }
    const columns = database.prepare(`PRAGMA table_info('${table}')`).all();
    if (columns.length !== expected.length) throw publicError(INCOMPATIBLE_SCHEMA);
    for (const [index, [name, type, notNull, primaryKey]] of expected.entries()) {
      const column = columns[index];
      if (
        column === undefined
        || column.name !== name
        || column.type !== type
        || column.notnull !== notNull
        || column.pk !== primaryKey
      ) {
        throw publicError(INCOMPATIBLE_SCHEMA);
      }
    }
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  const versionRow = database.prepare('PRAGMA user_version').get();
  const version = versionRow?.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }
  if (version !== 0 && version !== 1 && version !== 2 && version !== SCHEMA_VERSION) {
    throw publicError(INCOMPATIBLE_SCHEMA);
  }

  if (version === 0) {
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS migration_runs (
        entry_order INTEGER PRIMARY KEY,
        household_id TEXT NOT NULL,
        migration_run_id TEXT NOT NULL,
        source_fingerprint TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('committed', 'rolled_back')),
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS migration_runs_household_run
        ON migration_runs (household_id, migration_run_id);
      CREATE INDEX IF NOT EXISTS migration_runs_household_fingerprint
        ON migration_runs (household_id, source_fingerprint);

      CREATE TABLE IF NOT EXISTS committed_transactions (
        entry_order INTEGER PRIMARY KEY,
        household_id TEXT NOT NULL,
        migration_run_id TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS committed_transactions_household_run
        ON committed_transactions (household_id, migration_run_id);

      CREATE TABLE IF NOT EXISTS committed_balances (
        entry_order INTEGER PRIMARY KEY,
        household_id TEXT NOT NULL,
        migration_run_id TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS committed_balances_household_run
        ON committed_balances (household_id, migration_run_id);
      ${SESSION_TABLE_DDL}
      ${BUDGET_TABLE_DDL}
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  } else if (version === 1) {
    database.exec(`
      BEGIN IMMEDIATE;
      ${SESSION_TABLE_DDL}
      ${BUDGET_TABLE_DDL}
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  } else if (version === 2) {
    database.exec(`
      BEGIN IMMEDIATE;
      ${BUDGET_TABLE_DDL}
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  }

  assertCompatibleSchema(database);
};


export class SqliteAccountingMigrationRepository
implements AccountingMigrationRepository, AccountingSessionRepository, AccountingAtomicPlanCommitCapable {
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
      if (error instanceof AccountingMigrationRepositoryError) throw error;
      throw publicError('Failed to initialize Accounting migration SQLite repository.');
    }
    this.#database = database;
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close Accounting migration SQLite repository.');
    }
  }

  transaction<T>(operation: (transaction: AccountingMigrationRepositoryTransaction) => T): T {
    this.#assertOpen();
    databaseCall(() => this.#database.exec('BEGIN IMMEDIATE'));
    try {
      const result = operation(this.#createTransaction());
      databaseCall(() => this.#database.exec('COMMIT'));
      return structuredClone(result);
    } catch (error) {
      if (this.#database.isTransaction) {
        try {
          this.#database.exec('ROLLBACK');
        } catch {
          throw publicError(OPERATION_FAILURE);
        }
      }
      throw error;
    }
  }

  findRunById(
    householdId: HouseholdId,
    migrationRunId: string,
  ): AccountingMigrationRun | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT household_id, migration_run_id, source_fingerprint, status, payload
        FROM migration_runs
        WHERE household_id = ? AND migration_run_id = ?
        ORDER BY entry_order
        LIMIT 1
      `).get(householdId, migrationRunId);
      return row === undefined ? undefined : decodeRunRow(row);
    });
  }

  listRuns(householdId: HouseholdId): AccountingMigrationRun[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare(`
      SELECT household_id, migration_run_id, source_fingerprint, status, payload
      FROM migration_runs
      WHERE household_id = ?
      ORDER BY entry_order
    `).all(householdId).map(decodeRunRow));
  }

  listActiveTransactions(householdId: HouseholdId): CommittedImportedTransaction[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare(`
      SELECT transaction_row.household_id, transaction_row.migration_run_id,
             transaction_row.payload
      FROM committed_transactions AS transaction_row
      WHERE transaction_row.household_id = ?
        AND EXISTS (
          SELECT 1
          FROM migration_runs AS run
          WHERE run.household_id = transaction_row.household_id
            AND run.migration_run_id = transaction_row.migration_run_id
            AND run.status = 'committed'
        )
      ORDER BY transaction_row.entry_order
      `).all(householdId).map(decodeTransactionRow));
  }

  findTransactionById(
    householdId: HouseholdId,
    transactionId: string,
  ): CommittedImportedTransaction | undefined {
    this.#assertOpen();
    return databaseCall(() => this.#findActiveTransactionRow(householdId, transactionId)?.transaction);
  }

  listActiveBalances(householdId: HouseholdId): CommittedImportedBalance[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare(`
      SELECT balance_row.household_id, balance_row.migration_run_id,
             balance_row.payload
      FROM committed_balances AS balance_row
      WHERE balance_row.household_id = ?
        AND EXISTS (
          SELECT 1
          FROM migration_runs AS run
          WHERE run.household_id = balance_row.household_id
            AND run.migration_run_id = balance_row.migration_run_id
            AND run.status = 'committed'
        )
      ORDER BY balance_row.entry_order
    `).all(householdId).map(decodeBalanceRow));
  }

  findBudgetByMonth(
    householdId: HouseholdId,
    month: string,
  ): HouseholdBudget | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT household_id, month, amount, created_at, updated_at
        FROM household_budgets
        WHERE household_id = ? AND month = ?
        LIMIT 1
      `).get(householdId, month);
      return row === undefined ? undefined : decodeBudgetRow(row as Record<string, unknown>);
    });
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The Accounting migration SQLite repository is closed.');
    }
  }

  #findActiveTransactionRow(
    householdId: HouseholdId,
    transactionId: string,
  ): { readonly entryOrder: number; readonly transaction: CommittedImportedTransaction } | undefined {
    const rows = this.#database.prepare(`
      SELECT transaction_row.entry_order, transaction_row.household_id,
             transaction_row.migration_run_id, transaction_row.payload
      FROM committed_transactions AS transaction_row
      WHERE transaction_row.household_id = ?
        AND EXISTS (
          SELECT 1
          FROM migration_runs AS run
          WHERE run.household_id = transaction_row.household_id
            AND run.migration_run_id = transaction_row.migration_run_id
            AND run.status = 'committed'
        )
      ORDER BY transaction_row.entry_order
    `).all(householdId);

    for (const row of rows) {
      if (typeof row.entry_order !== 'number') throw publicError(MALFORMED_RECORD);
      const transaction = decodeTransactionRow(row);
      if (transaction.recordId === transactionId) return { entryOrder: row.entry_order, transaction };
    }
    return undefined;
  }

  #createTransaction(): AccountingMigrationRepositoryTransaction {
    return {
      listActiveTransactions: householdId => this.listActiveTransactions(householdId),
      findRunByFingerprint: (householdId, sourceFingerprint) => databaseCall(() => {
        const row = this.#database.prepare(`
          SELECT household_id, migration_run_id, source_fingerprint, status, payload
          FROM migration_runs
          WHERE household_id = ? AND source_fingerprint = ?
          ORDER BY entry_order
          LIMIT 1
        `).get(householdId, sourceFingerprint);
        return row === undefined ? undefined : decodeRunRow(row);
      }),
      findRunById: (householdId, migrationRunId) => databaseCall(() => {
        const row = this.#database.prepare(`
          SELECT household_id, migration_run_id, source_fingerprint, status, payload
          FROM migration_runs
          WHERE household_id = ? AND migration_run_id = ?
          ORDER BY entry_order
          LIMIT 1
        `).get(householdId, migrationRunId);
        return row === undefined ? undefined : decodeRunRow(row);
      }),
      saveRun: run => databaseCall(() => {
        const duplicate = this.#database.prepare(`
          SELECT 1
          FROM migration_runs
          WHERE household_id = ? AND source_fingerprint = ?
          LIMIT 1
        `).get(run.householdId, run.sourceFingerprint);
        if (duplicate !== undefined) {
          throw publicError(
            'A migration run already exists for this household and fingerprint.',
          );
        }
        this.#database.prepare(`
          INSERT INTO migration_runs (
            household_id, migration_run_id, source_fingerprint, status, payload
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          run.householdId,
          run.migrationRunId,
          run.sourceFingerprint,
          run.status,
          serialize(run),
        );
      }),
      replaceRun: run => databaseCall(() => {
        const existing = this.#database.prepare(`
          SELECT entry_order
          FROM migration_runs
          WHERE household_id = ? AND migration_run_id = ?
          ORDER BY entry_order
          LIMIT 1
        `).get(run.householdId, run.migrationRunId);
        if (existing === undefined || typeof existing.entry_order !== 'number') {
          throw publicError('The migration run does not exist.');
        }
        this.#database.prepare(`
          UPDATE migration_runs
          SET source_fingerprint = ?, status = ?, payload = ?
          WHERE entry_order = ?
        `).run(
          run.sourceFingerprint,
          run.status,
          serialize(run),
          existing.entry_order,
        );
      }),
      saveTransactions: transactions => databaseCall(() => {
        if (transactions.length === 0) return;
        const insert = this.#database.prepare(`
          INSERT INTO committed_transactions (
            household_id, migration_run_id, payload
          ) VALUES (?, ?, ?)
        `);
        for (const transaction of transactions) {
          insert.run(
            transaction.householdId,
            transaction.migrationRunId,
            serialize(transaction),
          );
        }
      }),
      findTransactionById: (householdId, transactionId) =>
        databaseCall(() => this.#findActiveTransactionRow(householdId, transactionId)?.transaction),
      replaceTransaction: transaction => databaseCall(() => {
        const existing = this.#findActiveTransactionRow(transaction.householdId, transaction.recordId);
        if (existing === undefined) throw publicError('The Accounting transaction does not exist.');
        this.#database.prepare(`
          UPDATE committed_transactions
          SET payload = ?
          WHERE entry_order = ? AND household_id = ? AND migration_run_id = ?
        `).run(
          serialize(transaction),
          existing.entryOrder,
          transaction.householdId,
          transaction.migrationRunId,
        );
      }),
      removeTransactionById: (householdId, transactionId) => databaseCall(() => {
        const existing = this.#findActiveTransactionRow(householdId, transactionId);
        if (existing === undefined) return 0;
        const result = this.#database.prepare(`
          DELETE FROM committed_transactions
          WHERE entry_order = ? AND household_id = ?
        `).run(existing.entryOrder, householdId);
        return Number(result.changes);
      }),
      saveBalances: balances => databaseCall(() => {
        if (balances.length === 0) return;
        const insert = this.#database.prepare(`
          INSERT INTO committed_balances (
            household_id, migration_run_id, payload
          ) VALUES (?, ?, ?)
        `);
        for (const balance of balances) {
          insert.run(balance.householdId, balance.migrationRunId, serialize(balance));
        }
      }),
      removeTransactionsByRun: (householdId, migrationRunId) => databaseCall(() => {
        const result = this.#database.prepare(`
          DELETE FROM committed_transactions
          WHERE household_id = ? AND migration_run_id = ?
        `).run(householdId, migrationRunId);
        return Number(result.changes);
      }),
      removeBalancesByRun: (householdId, migrationRunId) => databaseCall(() => {
        const result = this.#database.prepare(`
          DELETE FROM committed_balances
          WHERE household_id = ? AND migration_run_id = ?
        `).run(householdId, migrationRunId);
        return Number(result.changes);
      }),
      findBudgetByMonth: (householdId, month) => databaseCall(() => {
        const row = this.#database.prepare(`
          SELECT household_id, month, amount, created_at, updated_at
          FROM household_budgets
          WHERE household_id = ? AND month = ?
          LIMIT 1
        `).get(householdId, month);
        return row === undefined ? undefined : decodeBudgetRow(row as Record<string, unknown>);
      }),
      saveBudget: budget => databaseCall(() => {
        const duplicate = this.#database.prepare(`
          SELECT 1
          FROM household_budgets
          WHERE household_id = ? AND month = ?
          LIMIT 1
        `).get(budget.householdId, budget.month);
        if (duplicate !== undefined) {
          throw publicError('A budget already exists for this household and month.');
        }
        this.#database.prepare(`
          INSERT INTO household_budgets (
            household_id, month, amount, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?)
        `).run(
          budget.householdId,
          budget.month,
          budget.amount,
          budget.createdAt,
          budget.updatedAt,
        );
      }),
      replaceBudget: budget => databaseCall(() => {
        const existing = this.#database.prepare(`
          SELECT entry_order
          FROM household_budgets
          WHERE household_id = ? AND month = ?
          LIMIT 1
        `).get(budget.householdId, budget.month);
        if (existing === undefined) {
          throw publicError('The household budget does not exist.');
        }
        this.#database.prepare(`
          UPDATE household_budgets
          SET amount = ?, updated_at = ?
          WHERE household_id = ? AND month = ?
        `).run(
          budget.amount,
          budget.updatedAt,
          budget.householdId,
          budget.month,
        );
      }),
    };
  }


  savePreviewSession(session: AccountingPreviewSession): void {
    this.#assertOpen();
    databaseCall(() => {
      this.#database.prepare(`
        INSERT INTO accounting_preview_sessions (
          preview_session_id, subject_id, household_id, authorization_epoch,
          status, created_at, expires_at, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        session.previewSessionId,
        session.subjectId,
        session.householdId,
        session.authorizationEpoch,
        session.status,
        session.createdAt,
        session.expiresAt,
        session.preview === undefined ? null : serialize(session.preview),
      );
    });
  }

  findPreviewSessionById(previewSessionId: AccountingSessionId): AccountingPreviewSession | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT preview_session_id, subject_id, household_id, authorization_epoch,
               status, created_at, expires_at, payload
        FROM accounting_preview_sessions
        WHERE preview_session_id = ?
      `).get(previewSessionId);
      return row === undefined ? undefined : decodePreviewSessionRow(row);
    });
  }

  replacePreviewSession(session: AccountingPreviewSession): void {
    this.#assertOpen();
    databaseCall(() => {
      const result = this.#database.prepare(`
        UPDATE accounting_preview_sessions
        SET subject_id = ?, household_id = ?, authorization_epoch = ?,
            status = ?, created_at = ?, expires_at = ?, payload = ?
        WHERE preview_session_id = ?
      `).run(
        session.subjectId,
        session.householdId,
        session.authorizationEpoch,
        session.status,
        session.createdAt,
        session.expiresAt,
        session.preview === undefined ? null : serialize(session.preview),
        session.previewSessionId,
      );
      if (Number(result.changes) === 0) throw publicError('The preview session does not exist.');
    });
  }

  claimPreviewSessionForPlan(
    input: ClaimPreviewSessionForPlanInput,
  ): AccountingSessionClaimResult<void> {
    this.#assertOpen();
    databaseCall(() => this.#database.exec('BEGIN IMMEDIATE'));
    try {
      const row = this.#database.prepare(`
        SELECT preview_session_id, subject_id, household_id, authorization_epoch,
               status, created_at, expires_at, payload
        FROM accounting_preview_sessions
        WHERE preview_session_id = ?
          AND status = 'active'
          AND subject_id = ?
          AND household_id = ?
          AND authorization_epoch = ?
          AND expires_at > ?
      `).get(
        input.previewSessionId,
        input.subjectId,
        input.householdId,
        input.authorizationEpoch,
        input.now,
      );

      if (row === undefined) {
        databaseCall(() => this.#database.exec('ROLLBACK'));
        return { status: 'lost' };
      }

      const planSession = input.planSession;
      this.#database.prepare(`
        UPDATE accounting_preview_sessions SET status = 'consumed', payload = NULL
        WHERE preview_session_id = ?
      `).run(input.previewSessionId);
      this.#database.prepare(`
        INSERT INTO accounting_plan_sessions (
          plan_session_id, preview_session_id, subject_id, household_id, authorization_epoch,
          status, created_at, expires_at, payload, commit_payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        planSession.planSessionId,
        planSession.previewSessionId,
        planSession.subjectId,
        planSession.householdId,
        planSession.authorizationEpoch,
        planSession.status,
        planSession.createdAt,
        planSession.expiresAt,
        planSession.plan === undefined ? null : serialize(planSession.plan),
        planSession.commitResult === undefined ? null : serialize(planSession.commitResult),
      );

      databaseCall(() => this.#database.exec('COMMIT'));
      return { status: 'claimed', value: undefined };
    } catch (error) {
      this.#rollbackOnError();
      throw error instanceof Error && error.name === 'AccountingMigrationRepositoryError'
        ? error
        : publicError(OPERATION_FAILURE);
    }
  }

  savePlanSession(session: AccountingPlanSession): void {
    this.#assertOpen();
    databaseCall(() => {
      this.#database.prepare(`
        INSERT INTO accounting_plan_sessions (
          plan_session_id, preview_session_id, subject_id, household_id, authorization_epoch,
          status, created_at, expires_at, payload, commit_payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        session.planSessionId,
        session.previewSessionId,
        session.subjectId,
        session.householdId,
        session.authorizationEpoch,
        session.status,
        session.createdAt,
        session.expiresAt,
        session.plan === undefined ? null : serialize(session.plan),
        session.commitResult === undefined ? null : serialize(session.commitResult),
      );
    });
  }

  findPlanSessionById(planSessionId: AccountingSessionId): AccountingPlanSession | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT plan_session_id, preview_session_id, subject_id, household_id, authorization_epoch,
               status, created_at, expires_at, payload, commit_payload
        FROM accounting_plan_sessions
        WHERE plan_session_id = ?
      `).get(planSessionId);
      return row === undefined ? undefined : decodePlanSessionRow(row);
    });
  }

  replacePlanSession(session: AccountingPlanSession): void {
    this.#assertOpen();
    databaseCall(() => {
      const result = this.#database.prepare(`
        UPDATE accounting_plan_sessions
        SET preview_session_id = ?, subject_id = ?, household_id = ?, authorization_epoch = ?,
            status = ?, created_at = ?, expires_at = ?, payload = ?, commit_payload = ?
        WHERE plan_session_id = ?
      `).run(
        session.previewSessionId,
        session.subjectId,
        session.householdId,
        session.authorizationEpoch,
        session.status,
        session.createdAt,
        session.expiresAt,
        session.plan === undefined ? null : serialize(session.plan),
        session.commitResult === undefined ? null : serialize(session.commitResult),
        session.planSessionId,
      );
      if (Number(result.changes) === 0) throw publicError('The plan session does not exist.');
    });
  }

  runAtomicPlanCommit(input: {
    readonly planSessionId: AccountingSessionId;
    readonly subjectId: string;
    readonly householdId: HouseholdId;
    readonly authorizationEpoch: string;
    readonly now: number;
    readonly clock: Clock;
  }):
    | { readonly status: 'claimed'; readonly value: AccountingCommitResult }
    | { readonly status: 'lost' }
    | { readonly status: 'duplicates_changed' }
    | { readonly status: 'not_ready' } {
    this.#assertOpen();
    databaseCall(() => this.#database.exec('BEGIN IMMEDIATE'));
    try {
      const row = this.#database.prepare(`
        SELECT plan_session_id, preview_session_id, subject_id, household_id, authorization_epoch,
               status, created_at, expires_at, payload, commit_payload
        FROM accounting_plan_sessions
        WHERE plan_session_id = ?
          AND status = 'active'
          AND subject_id = ?
          AND household_id = ?
          AND authorization_epoch = ?
          AND expires_at > ?
      `).get(
        input.planSessionId,
        input.subjectId,
        input.householdId,
        input.authorizationEpoch,
        input.now,
      );

      if (row === undefined) {
        databaseCall(() => this.#database.exec('ROLLBACK'));
        return { status: 'lost' };
      }

      const planSession = decodePlanSessionRow(row);
      if (planSession.plan === undefined || planSession.plan.status !== 'ready') {
        databaseCall(() => this.#database.exec('ROLLBACK'));
        return { status: 'not_ready' };
      }

      const commitResult = runAccountingMigrationCommitInTransaction({
        plan: planSession.plan.plan,
        transaction: this.#createTransaction(),
        clock: input.clock,
      });

      this.#database.prepare(`
        UPDATE accounting_plan_sessions SET status = 'committed', payload = NULL, commit_payload = ?
        WHERE plan_session_id = ?
      `).run(serialize(commitResult), input.planSessionId);

      databaseCall(() => this.#database.exec('COMMIT'));
      return { status: 'claimed', value: commitResult };
    } catch (error) {
      this.#rollbackOnError();
      if (error instanceof AccountingStatementDuplicatesChangedError) return { status: 'duplicates_changed' };
      throw error instanceof Error && error.name === 'AccountingMigrationRepositoryError'
        ? error
        : publicError(OPERATION_FAILURE);
    }
  }

  purgeExpired(now: number): void {
    this.#assertOpen();
    databaseCall(() => {
      this.#database.exec('BEGIN IMMEDIATE');
      try {
        this.#database.prepare('DELETE FROM accounting_preview_sessions WHERE expires_at <= ?').run(now);
        this.#database.prepare('DELETE FROM accounting_plan_sessions WHERE expires_at <= ?').run(now);
        this.#database.exec('COMMIT');
      } catch (error) {
        this.#rollbackOnError();
        throw error;
      }
    });
  }

  #rollbackOnError(): void {
    if (this.#database.isTransaction) {
      try {
        this.#database.exec('ROLLBACK');
      } catch {
        throw publicError(OPERATION_FAILURE);
      }
    }
  }
}
