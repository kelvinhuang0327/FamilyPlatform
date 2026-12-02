import { DatabaseSync } from 'node:sqlite';
import {
  createMissionRewardState,
  DEFAULT_MISSION_REWARDS,
  getFamilyLocalDate,
  migratePersistedMissionRewardStore,
  reviewMissionSubmissionDemoOnly,
  submitMissionForReview,
  type DemoOnlyMissionReviewInput,
  type MissionRewardDefinition,
  type MissionRewardState,
  type MissionSubmission,
  type SubmitMissionInput,
} from './mission-rewards.js';

export interface MissionRewardScope {
  readonly householdId: string;
  /** Supplied by a trusted caller from household settings on every operation. */
  readonly familyTimeZone: string;
}

export type MissionSqliteRepositoryErrorCode =
  | 'INVALID_SCOPE'
  | 'SCOPE_MISMATCH'
  | 'INCOMPATIBLE_SCHEMA'
  | 'INVALID_DATA'
  | 'OPERATION_FAILED'
  | 'CLOSED';

export class MissionSqliteRepositoryError extends Error {
  readonly code: MissionSqliteRepositoryErrorCode;

  constructor(code: MissionSqliteRepositoryErrorCode, message: string) {
    super(message);
    this.name = 'MissionSqliteRepositoryError';
    this.code = code;
  }
}

const SCHEMA_VERSION = 1;
const BUSY_TIMEOUT_MS = 5_000;

const HOUSEHOLDS_TABLE = `CREATE TABLE mission_households (
  household_id TEXT PRIMARY KEY NOT NULL CHECK (length(trim(household_id)) > 0),
  family_time_zone TEXT NOT NULL CHECK (length(trim(family_time_zone)) > 0)
) STRICT`;

const SUBMISSIONS_TABLE = `CREATE TABLE mission_submissions (
  entry_order INTEGER PRIMARY KEY,
  household_id TEXT NOT NULL,
  submission_id TEXT NOT NULL CHECK (length(trim(submission_id)) > 0),
  child_id TEXT NOT NULL CHECK (length(trim(child_id)) > 0),
  mission_id TEXT NOT NULL CHECK (length(trim(mission_id)) > 0),
  mission_title TEXT NOT NULL CHECK (length(trim(mission_title)) > 0),
  local_date TEXT NOT NULL,
  xp INTEGER NOT NULL CHECK (xp > 0),
  attempt INTEGER NOT NULL CHECK (attempt > 0),
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'needs_retry')),
  submitted_at TEXT NOT NULL,
  reviewed_at TEXT,
  reviewer_id TEXT,
  retry_note TEXT,
  CHECK (
    (status = 'pending' AND reviewed_at IS NULL AND reviewer_id IS NULL)
    OR (status IN ('approved', 'needs_retry') AND reviewed_at IS NOT NULL
      AND reviewer_id IS NOT NULL AND length(trim(reviewer_id)) > 0)
  ),
  CHECK (retry_note IS NULL OR status = 'needs_retry'),
  UNIQUE (household_id, submission_id),
  UNIQUE (household_id, child_id, mission_id, local_date, attempt),
  FOREIGN KEY (household_id) REFERENCES mission_households (household_id) ON DELETE CASCADE
) STRICT`;

const REWARDS_TABLE = `CREATE TABLE mission_rewards (
  entry_order INTEGER PRIMARY KEY,
  household_id TEXT NOT NULL,
  reward_id TEXT NOT NULL CHECK (length(trim(reward_id)) > 0),
  child_id TEXT NOT NULL CHECK (length(trim(child_id)) > 0),
  mission_id TEXT NOT NULL CHECK (length(trim(mission_id)) > 0),
  mission_title TEXT NOT NULL CHECK (length(trim(mission_title)) > 0),
  local_date TEXT NOT NULL,
  xp INTEGER NOT NULL CHECK (xp > 0),
  submission_id TEXT NOT NULL,
  approved_at TEXT NOT NULL,
  UNIQUE (household_id, reward_id),
  UNIQUE (household_id, child_id, mission_id, local_date),
  UNIQUE (household_id, submission_id),
  FOREIGN KEY (household_id) REFERENCES mission_households (household_id) ON DELETE CASCADE,
  FOREIGN KEY (household_id, submission_id)
    REFERENCES mission_submissions (household_id, submission_id) ON DELETE RESTRICT
) STRICT`;

const TABLE_DDL = {
  mission_households: HOUSEHOLDS_TABLE,
  mission_submissions: SUBMISSIONS_TABLE,
  mission_rewards: REWARDS_TABLE,
} as const;

type ExpectedColumn = readonly [name: string, type: string, notNull: number, primaryKey: number];

const EXPECTED_COLUMNS: Readonly<Record<keyof typeof TABLE_DDL, readonly ExpectedColumn[]>> = {
  mission_households: [
    ['household_id', 'TEXT', 1, 1],
    ['family_time_zone', 'TEXT', 1, 0],
  ],
  mission_submissions: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['submission_id', 'TEXT', 1, 0],
    ['child_id', 'TEXT', 1, 0],
    ['mission_id', 'TEXT', 1, 0],
    ['mission_title', 'TEXT', 1, 0],
    ['local_date', 'TEXT', 1, 0],
    ['xp', 'INTEGER', 1, 0],
    ['attempt', 'INTEGER', 1, 0],
    ['status', 'TEXT', 1, 0],
    ['submitted_at', 'TEXT', 1, 0],
    ['reviewed_at', 'TEXT', 0, 0],
    ['reviewer_id', 'TEXT', 0, 0],
    ['retry_note', 'TEXT', 0, 0],
  ],
  mission_rewards: [
    ['entry_order', 'INTEGER', 0, 1],
    ['household_id', 'TEXT', 1, 0],
    ['reward_id', 'TEXT', 1, 0],
    ['child_id', 'TEXT', 1, 0],
    ['mission_id', 'TEXT', 1, 0],
    ['mission_title', 'TEXT', 1, 0],
    ['local_date', 'TEXT', 1, 0],
    ['xp', 'INTEGER', 1, 0],
    ['submission_id', 'TEXT', 1, 0],
    ['approved_at', 'TEXT', 1, 0],
  ],
};

const repositoryError = (
  code: MissionSqliteRepositoryErrorCode,
): MissionSqliteRepositoryError => {
  const messages: Record<MissionSqliteRepositoryErrorCode, string> = {
    INVALID_SCOPE: 'A valid household id and family time zone are required.',
    SCOPE_MISMATCH: 'The supplied family time zone does not match the stored household setting.',
    INCOMPATIBLE_SCHEMA: 'The mission SQLite database has an incompatible schema.',
    INVALID_DATA: 'The mission SQLite database contains invalid reward data.',
    OPERATION_FAILED: 'The mission SQLite operation failed.',
    CLOSED: 'The mission SQLite repository is closed.',
  };
  return new MissionSqliteRepositoryError(code, messages[code]);
};

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim().toUpperCase();

const assertDatabaseHealth = (database: DatabaseSync): void => {
  const quickCheck = database.prepare('PRAGMA quick_check').all();
  if (quickCheck.length !== 1 || quickCheck[0]?.quick_check !== 'ok') {
    throw repositoryError('INCOMPATIBLE_SCHEMA');
  }
  if (database.prepare('PRAGMA foreign_key_check').all().length !== 0) {
    throw repositoryError('INCOMPATIBLE_SCHEMA');
  }
};

const assertCompatibleSchema = (database: DatabaseSync): void => {
  const versionRow = database.prepare('PRAGMA user_version').get();
  if (versionRow?.user_version !== SCHEMA_VERSION) throw repositoryError('INCOMPATIBLE_SCHEMA');

  const objects = database.prepare(`
    SELECT type, name, sql
    FROM sqlite_schema
    WHERE name NOT LIKE 'sqlite_%'
    ORDER BY type, name
  `).all();
  if (objects.length !== Object.keys(TABLE_DDL).length) throw repositoryError('INCOMPATIBLE_SCHEMA');

  for (const [table, expectedSql] of Object.entries(TABLE_DDL)) {
    const object = objects.find((candidate) => candidate.type === 'table' && candidate.name === table);
    if (object === undefined || typeof object.sql !== 'string'
      || normalizeSql(object.sql) !== normalizeSql(expectedSql)) {
      throw repositoryError('INCOMPATIBLE_SCHEMA');
    }

    const columns = database.prepare(`PRAGMA table_info('${table}')`).all();
    const expectedColumns = EXPECTED_COLUMNS[table as keyof typeof TABLE_DDL];
    if (columns.length !== expectedColumns.length) throw repositoryError('INCOMPATIBLE_SCHEMA');
    for (const [index, [name, type, notNull, primaryKey]] of expectedColumns.entries()) {
      const column = columns[index];
      if (column === undefined || column.name !== name || column.type !== type
        || column.notnull !== notNull || column.pk !== primaryKey) {
        throw repositoryError('INCOMPATIBLE_SCHEMA');
      }
    }
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  assertDatabaseHealth(database);
  const versionRow = database.prepare('PRAGMA user_version').get();
  const version = versionRow?.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw repositoryError('INCOMPATIBLE_SCHEMA');
  }

  if (version === 0) {
    const existingObjects = database.prepare(`
      SELECT name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'
    `).all();
    if (existingObjects.length !== 0) throw repositoryError('INCOMPATIBLE_SCHEMA');

    database.exec('BEGIN IMMEDIATE');
    try {
      database.exec(`${HOUSEHOLDS_TABLE}; ${SUBMISSIONS_TABLE}; ${REWARDS_TABLE}; PRAGMA user_version = ${SCHEMA_VERSION}; COMMIT;`);
    } catch {
      if (database.isTransaction) database.exec('ROLLBACK');
      throw repositoryError('INCOMPATIBLE_SCHEMA');
    }
  } else if (version !== SCHEMA_VERSION) {
    throw repositoryError('INCOMPATIBLE_SCHEMA');
  }

  assertDatabaseHealth(database);
  assertCompatibleSchema(database);
};

type SqlRow = Record<string, unknown>;

const textColumn = (row: SqlRow, name: string): string => {
  const value = row[name];
  if (typeof value !== 'string') throw repositoryError('INVALID_DATA');
  return value;
};

const nullableTextColumn = (row: SqlRow, name: string): string | undefined => {
  const value = row[name];
  if (value === null) return undefined;
  if (typeof value !== 'string') throw repositoryError('INVALID_DATA');
  return value;
};

const integerColumn = (row: SqlRow, name: string): number => {
  const value = row[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw repositoryError('INVALID_DATA');
  }
  return value;
};

const assertScope = (scope: MissionRewardScope): MissionRewardState => {
  if (scope === null || typeof scope !== 'object'
    || typeof scope.householdId !== 'string' || scope.householdId.trim().length === 0
    || typeof scope.familyTimeZone !== 'string' || scope.familyTimeZone.trim().length === 0) {
    throw repositoryError('INVALID_SCOPE');
  }
  try {
    return createMissionRewardState(scope.familyTimeZone);
  } catch {
    throw repositoryError('INVALID_SCOPE');
  }
};

const decodeSubmission = (row: SqlRow): MissionSubmission => {
  const reviewedAt = nullableTextColumn(row, 'reviewed_at');
  const reviewerId = nullableTextColumn(row, 'reviewer_id');
  const retryNote = nullableTextColumn(row, 'retry_note');
  const status = textColumn(row, 'status');
  return {
    id: textColumn(row, 'submission_id'),
    childId: textColumn(row, 'child_id'),
    missionId: textColumn(row, 'mission_id'),
    missionTitle: textColumn(row, 'mission_title'),
    localDate: textColumn(row, 'local_date'),
    xp: integerColumn(row, 'xp'),
    attempt: integerColumn(row, 'attempt'),
    status: status as MissionSubmission['status'],
    submittedAt: textColumn(row, 'submitted_at'),
    ...(reviewedAt === undefined ? {} : { reviewedAt }),
    ...(reviewerId === undefined ? {} : { reviewerId }),
    ...(retryNote === undefined ? {} : { retryNote }),
  };
};

const validateRewardState = (state: MissionRewardState): MissionRewardState => {
  const store = migratePersistedMissionRewardStore({
    version: 1,
    state: { missionRewardState: state },
  }, state.familyTimeZone);
  if (store === null) throw repositoryError('INVALID_DATA');
  const validated = store.state.missionRewardState;
  const rewardKeys = new Set(validated.rewards.map(({ childId, missionId, localDate }) =>
    JSON.stringify([childId, missionId, localDate])));
  for (const submission of validated.submissions) {
    if (getFamilyLocalDate(submission.submittedAt, validated.familyTimeZone) !== submission.localDate) {
      throw repositoryError('INVALID_DATA');
    }
    if (submission.status === 'approved'
      && !rewardKeys.has(JSON.stringify([submission.childId, submission.missionId, submission.localDate]))) {
      throw repositoryError('INVALID_DATA');
    }
  }
  return validated;
};

/**
 * A household-scoped SQLite store for the PET-01 reward domain contract.
 * The database path is mandatory; this repository never selects a default DB.
 */
export class SqliteMissionRewardRepository {
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(databaseFilePath: string) {
    if (typeof databaseFilePath !== 'string' || databaseFilePath.trim().length === 0
      || databaseFilePath === ':memory:' || /^file:/i.test(databaseFilePath)) {
      throw repositoryError('OPERATION_FAILED');
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databaseFilePath, {
        allowExtension: false,
        defensive: true,
        enableForeignKeyConstraints: true,
      });
      database.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
      initializeDatabase(database);
    } catch (error) {
      if (database?.isOpen) {
        try {
          database.close();
        } catch {
          // Preserve the stable, non-sensitive public error below.
        }
      }
      if (error instanceof MissionSqliteRepositoryError) throw error;
      throw repositoryError('INCOMPATIBLE_SCHEMA');
    }
    this.#database = database;
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw repositoryError('OPERATION_FAILED');
    }
  }

  load(scope: MissionRewardScope): MissionRewardState {
    const emptyState = assertScope(scope);
    this.#assertOpen();
    return this.#transaction('BEGIN', () => this.#readState(scope, emptyState));
  }

  submit(
    scope: MissionRewardScope,
    input: SubmitMissionInput,
    definitions: readonly MissionRewardDefinition[] = DEFAULT_MISSION_REWARDS,
  ): MissionRewardState {
    const emptyState = assertScope(scope);
    this.#assertOpen();
    return this.#transaction('BEGIN IMMEDIATE', () => {
      const current = this.#readState(scope, emptyState);
      const next = submitMissionForReview(current, input, definitions);
      if (next === current) return current;

      this.#ensureHousehold(scope);
      const oldIds = new Set(current.submissions.map(({ id }) => id));
      const created = next.submissions.filter(({ id }) => !oldIds.has(id));
      if (created.length !== 1) throw repositoryError('INVALID_DATA');
      this.#insertSubmission(scope.householdId, created[0]!);
      return next;
    });
  }

  review(
    scope: MissionRewardScope,
    input: DemoOnlyMissionReviewInput,
  ): MissionRewardState {
    const emptyState = assertScope(scope);
    this.#assertOpen();
    return this.#transaction('BEGIN IMMEDIATE', () => {
      const current = this.#readState(scope, emptyState);
      const next = reviewMissionSubmissionDemoOnly(current, input);
      if (next === current) return current;

      const updated = next.submissions.find(({ id }) => id === input.submissionId);
      if (updated === undefined) throw repositoryError('INVALID_DATA');
      const update = this.#database.prepare(`
        UPDATE mission_submissions
        SET status = ?, reviewed_at = ?, reviewer_id = ?, retry_note = ?
        WHERE household_id = ? AND submission_id = ? AND status = 'pending'
      `).run(
        updated.status,
        updated.reviewedAt ?? null,
        updated.reviewerId ?? null,
        updated.retryNote ?? null,
        scope.householdId,
        updated.id,
      );
      if (Number(update.changes) !== 1) throw repositoryError('INVALID_DATA');

      const oldRewardIds = new Set(current.rewards.map(({ id }) => id));
      const createdRewards = next.rewards.filter(({ id }) => !oldRewardIds.has(id));
      if (createdRewards.length > 1) throw repositoryError('INVALID_DATA');
      for (const reward of createdRewards) this.#insertReward(scope.householdId, reward);
      return validateRewardState(next);
    });
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) throw repositoryError('CLOSED');
  }

  #transaction<T>(begin: 'BEGIN' | 'BEGIN IMMEDIATE', operation: () => T): T {
    try {
      this.#database.exec(begin);
      const result = operation();
      this.#database.exec('COMMIT');
      return structuredClone(result);
    } catch (error) {
      if (this.#database.isTransaction) {
        try {
          this.#database.exec('ROLLBACK');
        } catch {
          throw repositoryError('OPERATION_FAILED');
        }
      }
      if (error instanceof MissionSqliteRepositoryError
        || error instanceof RangeError || error instanceof TypeError) throw error;
      throw repositoryError('OPERATION_FAILED');
    }
  }

  #readState(scope: MissionRewardScope, emptyState: MissionRewardState): MissionRewardState {
    const household = this.#database.prepare(`
      SELECT family_time_zone FROM mission_households WHERE household_id = ?
    `).get(scope.householdId);
    if (household === undefined) {
      const hasSubmissions = this.#database.prepare(`
        SELECT 1 AS present FROM mission_submissions WHERE household_id = ? LIMIT 1
      `).get(scope.householdId);
      const hasRewards = this.#database.prepare(`
        SELECT 1 AS present FROM mission_rewards WHERE household_id = ? LIMIT 1
      `).get(scope.householdId);
      if (hasSubmissions !== undefined || hasRewards !== undefined) throw repositoryError('INVALID_DATA');
      return emptyState;
    }

    const storedTimeZone = textColumn(household, 'family_time_zone');
    if (storedTimeZone !== scope.familyTimeZone) throw repositoryError('SCOPE_MISMATCH');

    const submissionRows = this.#database.prepare(`
      SELECT submission_id, child_id, mission_id, mission_title, local_date, xp, attempt,
             status, submitted_at, reviewed_at, reviewer_id, retry_note
      FROM mission_submissions
      WHERE household_id = ?
      ORDER BY entry_order
    `).all(scope.householdId);
    const rewardRows = this.#database.prepare(`
      SELECT reward_id, child_id, mission_id, mission_title, local_date, xp, submission_id, approved_at
      FROM mission_rewards
      WHERE household_id = ?
      ORDER BY entry_order
    `).all(scope.householdId);

    const state: MissionRewardState = {
      schemaVersion: 1,
      familyTimeZone: storedTimeZone,
      submissions: submissionRows.map(decodeSubmission),
      rewards: rewardRows.map((row) => ({
        id: textColumn(row, 'reward_id'),
        childId: textColumn(row, 'child_id'),
        missionId: textColumn(row, 'mission_id'),
        missionTitle: textColumn(row, 'mission_title'),
        localDate: textColumn(row, 'local_date'),
        xp: integerColumn(row, 'xp'),
        submissionId: textColumn(row, 'submission_id'),
        approvedAt: textColumn(row, 'approved_at'),
      })),
    };
    return structuredClone(validateRewardState(state));
  }

  #ensureHousehold(scope: MissionRewardScope): void {
    const existing = this.#database.prepare(`
      SELECT family_time_zone FROM mission_households WHERE household_id = ?
    `).get(scope.householdId);
    if (existing !== undefined) {
      if (textColumn(existing, 'family_time_zone') !== scope.familyTimeZone) {
        throw repositoryError('SCOPE_MISMATCH');
      }
      return;
    }
    this.#database.prepare(`
      INSERT INTO mission_households (household_id, family_time_zone) VALUES (?, ?)
    `).run(scope.householdId, scope.familyTimeZone);
  }

  #insertSubmission(householdId: string, submission: MissionSubmission): void {
    this.#database.prepare(`
      INSERT INTO mission_submissions (
        household_id, submission_id, child_id, mission_id, mission_title, local_date,
        xp, attempt, status, submitted_at, reviewed_at, reviewer_id, retry_note
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      householdId,
      submission.id,
      submission.childId,
      submission.missionId,
      submission.missionTitle,
      submission.localDate,
      submission.xp,
      submission.attempt,
      submission.status,
      submission.submittedAt,
      submission.reviewedAt ?? null,
      submission.reviewerId ?? null,
      submission.retryNote ?? null,
    );
  }

  #insertReward(householdId: string, reward: MissionRewardState['rewards'][number]): void {
    this.#database.prepare(`
      INSERT INTO mission_rewards (
        household_id, reward_id, child_id, mission_id, mission_title, local_date,
        xp, submission_id, approved_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      householdId,
      reward.id,
      reward.childId,
      reward.missionId,
      reward.missionTitle,
      reward.localDate,
      reward.xp,
      reward.submissionId,
      reward.approvedAt,
    );
  }
}
