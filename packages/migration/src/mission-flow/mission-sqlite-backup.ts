import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdtemp,
  realpath,
  rm,
  stat,
} from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite';
import {
  getFamilyLocalDate,
  migratePersistedMissionRewardStore,
  type MissionRewardState,
  type MissionSubmission,
} from './mission-rewards.js';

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
type SqlRow = Record<string, unknown>;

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

export type MissionSqliteBackupErrorCode =
  | 'INVALID_PATH'
  | 'UNSAFE_PATH'
  | 'PATH_EXISTS'
  | 'SAME_FILE'
  | 'INVALID_SOURCE'
  | 'INVALID_BACKUP'
  | 'BACKUP_IDENTITY_MISMATCH'
  | 'OPERATION_FAILED';

const ERROR_MESSAGES: Record<MissionSqliteBackupErrorCode, string> = {
  INVALID_PATH: 'A non-empty absolute database file path is required.',
  UNSAFE_PATH: 'The database path or its parent directory is unsafe.',
  PATH_EXISTS: 'The destination already exists.',
  SAME_FILE: 'The source and destination must be different files.',
  INVALID_SOURCE: 'The source Mission SQLite database is invalid.',
  INVALID_BACKUP: 'The Mission SQLite backup is invalid.',
  BACKUP_IDENTITY_MISMATCH: 'The backup does not match the expected SHA-256 identity.',
  OPERATION_FAILED: 'The Mission SQLite backup operation failed.',
};

export class MissionSqliteBackupError extends Error {
  readonly code: MissionSqliteBackupErrorCode;

  constructor(code: MissionSqliteBackupErrorCode) {
    super(ERROR_MESSAGES[code]);
    this.name = 'MissionSqliteBackupError';
    this.code = code;
  }
}

export interface MissionSqliteFileIdentity {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
  readonly mode: number;
  readonly device: string;
  readonly inode: string;
}

export interface MissionSqliteBackupOptions {
  readonly sourceDatabaseFilePath: string;
  readonly destinationBackupFilePath: string;
}

export interface MissionSqliteBackupResult {
  readonly backupFilePath: string;
  readonly fileIdentity: MissionSqliteFileIdentity;
  readonly dataSha256: string;
  readonly pagesCopied: number;
  readonly householdCount: number;
  readonly submissionCount: number;
  readonly rewardCount: number;
}

export interface MissionSqliteRestoreOptions {
  readonly sourceBackupFilePath: string;
  readonly destinationDatabaseFilePath: string;
  /** The SHA-256 returned by backupMissionSqliteDatabase, retained by the caller. */
  readonly expectedBackupSha256: string;
}

export interface MissionSqliteRestoreResult {
  readonly databaseFilePath: string;
  readonly fileIdentity: MissionSqliteFileIdentity;
  readonly dataSha256: string;
  readonly householdCount: number;
  readonly submissionCount: number;
  readonly rewardCount: number;
}

interface HouseholdSnapshot {
  readonly householdId: string;
  readonly familyTimeZone: string;
  readonly state: MissionRewardState;
}

interface DatabaseSnapshot {
  readonly households: readonly HouseholdSnapshot[];
  readonly dataSha256: string;
  readonly householdCount: number;
  readonly submissionCount: number;
  readonly rewardCount: number;
}

const normalizeSql = (sql: string): string => sql.replace(/\s+/g, ' ').trim().toUpperCase();

const failDatabase = (code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): never => {
  throw new MissionSqliteBackupError(code);
};

const textColumn = (row: SqlRow, name: string, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): string => {
  const value = row[name];
  if (typeof value !== 'string') failDatabase(code);
  return value as string;
};

const nullableTextColumn = (
  row: SqlRow,
  name: string,
  code: 'INVALID_SOURCE' | 'INVALID_BACKUP',
): string | undefined => {
  const value = row[name];
  if (value === null) return undefined;
  if (typeof value !== 'string') failDatabase(code);
  return value as string;
};

const integerColumn = (row: SqlRow, name: string, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): number => {
  const value = row[name];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) failDatabase(code);
  return value as number;
};

const assertDatabaseHealth = (database: DatabaseSync, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): void => {
  try {
    const quickCheck = database.prepare('PRAGMA quick_check').all();
    if (quickCheck.length !== 1 || quickCheck[0]?.quick_check !== 'ok') failDatabase(code);
    if (database.prepare('PRAGMA foreign_key_check').all().length !== 0) failDatabase(code);
  } catch {
    failDatabase(code);
  }
};

const assertCompatibleSchema = (database: DatabaseSync, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): void => {
  try {
    const versionRow = database.prepare('PRAGMA user_version').get();
    if (versionRow?.user_version !== SCHEMA_VERSION) failDatabase(code);

    const objects = database.prepare(`
      SELECT type, name, sql
      FROM sqlite_schema
      WHERE name NOT LIKE 'sqlite_%'
      ORDER BY type, name
    `).all();
    if (objects.length !== Object.keys(TABLE_DDL).length) failDatabase(code);

    for (const [table, expectedSql] of Object.entries(TABLE_DDL)) {
      const object = objects.find((candidate) => candidate.type === 'table' && candidate.name === table);
      if (object === undefined || typeof object.sql !== 'string'
        || normalizeSql(object.sql) !== normalizeSql(expectedSql)) failDatabase(code);

      const columns = database.prepare(`PRAGMA table_info('${table}')`).all();
      const expectedColumns = EXPECTED_COLUMNS[table as keyof typeof TABLE_DDL];
      if (columns.length !== expectedColumns.length) failDatabase(code);
      for (const [index, [name, type, notNull, primaryKey]] of expectedColumns.entries()) {
        const column = columns[index];
        if (column === undefined || column.name !== name || column.type !== type
          || column.notnull !== notNull || column.pk !== primaryKey) failDatabase(code);
      }
    }
  } catch {
    failDatabase(code);
  }
};

const decodeSubmission = (row: SqlRow, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): MissionSubmission => {
  const reviewedAt = nullableTextColumn(row, 'reviewed_at', code);
  const reviewerId = nullableTextColumn(row, 'reviewer_id', code);
  const retryNote = nullableTextColumn(row, 'retry_note', code);
  const status = textColumn(row, 'status', code);
  return {
    id: textColumn(row, 'submission_id', code),
    childId: textColumn(row, 'child_id', code),
    missionId: textColumn(row, 'mission_id', code),
    missionTitle: textColumn(row, 'mission_title', code),
    localDate: textColumn(row, 'local_date', code),
    xp: integerColumn(row, 'xp', code),
    attempt: integerColumn(row, 'attempt', code),
    status: status as MissionSubmission['status'],
    submittedAt: textColumn(row, 'submitted_at', code),
    ...(reviewedAt === undefined ? {} : { reviewedAt }),
    ...(reviewerId === undefined ? {} : { reviewerId }),
    ...(retryNote === undefined ? {} : { retryNote }),
  };
};

const readDatabaseSnapshot = (
  database: DatabaseSync,
  code: 'INVALID_SOURCE' | 'INVALID_BACKUP',
): DatabaseSnapshot => {
  assertDatabaseHealth(database, code);
  assertCompatibleSchema(database, code);

  try {
    const householdRows = database.prepare(`
      SELECT household_id, family_time_zone
      FROM mission_households
      ORDER BY household_id
    `).all();
    const households: HouseholdSnapshot[] = householdRows.map((row) => {
      const householdId = textColumn(row, 'household_id', code);
      const familyTimeZone = textColumn(row, 'family_time_zone', code);
      const submissionRows = database.prepare(`
        SELECT submission_id, child_id, mission_id, mission_title, local_date, xp, attempt,
               status, submitted_at, reviewed_at, reviewer_id, retry_note
        FROM mission_submissions
        WHERE household_id = ?
        ORDER BY entry_order
      `).all(householdId);
      const rewardRows = database.prepare(`
        SELECT reward_id, child_id, mission_id, mission_title, local_date, xp, submission_id, approved_at
        FROM mission_rewards
        WHERE household_id = ?
        ORDER BY entry_order
      `).all(householdId);

      const state: MissionRewardState = {
        schemaVersion: 1,
        familyTimeZone,
        submissions: submissionRows.map((submission) => decodeSubmission(submission, code)),
        rewards: rewardRows.map((reward) => ({
          id: textColumn(reward, 'reward_id', code),
          childId: textColumn(reward, 'child_id', code),
          missionId: textColumn(reward, 'mission_id', code),
          missionTitle: textColumn(reward, 'mission_title', code),
          localDate: textColumn(reward, 'local_date', code),
          xp: integerColumn(reward, 'xp', code),
          submissionId: textColumn(reward, 'submission_id', code),
          approvedAt: textColumn(reward, 'approved_at', code),
        })),
      };

      // The domain validator owns reward identity, uniqueness, and approved-ledger relationships.
      const validated = migratePersistedMissionRewardStore({
        version: 1,
        state: { missionRewardState: state },
      }, familyTimeZone);
      if (validated === null) throw new MissionSqliteBackupError(code);

      const rewardKeys = new Set(validated.state.missionRewardState.rewards.map((reward) =>
        JSON.stringify([reward.childId, reward.missionId, reward.localDate])));
      for (const submission of validated.state.missionRewardState.submissions) {
        if (getFamilyLocalDate(submission.submittedAt, familyTimeZone) !== submission.localDate) {
          failDatabase(code);
        }
        if (submission.status === 'approved'
          && !rewardKeys.has(JSON.stringify([submission.childId, submission.missionId, submission.localDate]))) {
          failDatabase(code);
        }
      }

      return { householdId, familyTimeZone, state: validated.state.missionRewardState };
    });
    const snapshotData = JSON.stringify(households);
    return {
      households,
      dataSha256: createHash('sha256').update(snapshotData).digest('hex'),
      householdCount: households.length,
      submissionCount: households.reduce((total, household) => total + household.state.submissions.length, 0),
      rewardCount: households.reduce((total, household) => total + household.state.rewards.length, 0),
    };
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    return failDatabase(code);
  }
};

const requireCanonicalFilePath = (filePath: string): string => {
  if (typeof filePath !== 'string' || filePath.trim().length === 0 || !isAbsolute(filePath)
    || normalize(filePath) !== filePath || resolve(filePath) !== filePath
    || filePath.includes('\0') || basename(filePath).length === 0) {
    throw new MissionSqliteBackupError('INVALID_PATH');
  }
  return filePath;
};

const requirePrivateParent = async (filePath: string): Promise<string> => {
  const parent = dirname(filePath);
  try {
    const parentStat = await lstat(parent);
    if (!parentStat.isDirectory() || parentStat.isSymbolicLink()
      || (parentStat.mode & 0o700) !== 0o700 || (parentStat.mode & 0o077) !== 0
      || await realpath(parent) !== parent) {
      throw new MissionSqliteBackupError('UNSAFE_PATH');
    }
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    throw new MissionSqliteBackupError('UNSAFE_PATH');
  }
  return parent;
};

const assertSourceFile = async (filePath: string, code: 'INVALID_SOURCE' | 'INVALID_BACKUP'): Promise<void> => {
  try {
    const sourceStat = await lstat(filePath);
    if (!sourceStat.isFile() || sourceStat.isSymbolicLink() || await realpath(filePath) !== filePath) {
      throw new MissionSqliteBackupError(code);
    }
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    throw new MissionSqliteBackupError(code);
  }
};

const assertDestinationAbsent = async (filePath: string): Promise<void> => {
  try {
    const destinationStat = await lstat(filePath);
    if (destinationStat.isSymbolicLink()) throw new MissionSqliteBackupError('UNSAFE_PATH');
    throw new MissionSqliteBackupError('PATH_EXISTS');
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return;
    throw new MissionSqliteBackupError('UNSAFE_PATH');
  }
};

const openReadOnlyDatabase = (
  filePath: string,
  code: 'INVALID_SOURCE' | 'INVALID_BACKUP',
): DatabaseSync => {
  try {
    return new DatabaseSync(filePath, {
      allowExtension: false,
      defensive: true,
      enableForeignKeyConstraints: true,
      readOnly: true,
      timeout: BUSY_TIMEOUT_MS,
    });
  } catch {
    throw new MissionSqliteBackupError(code);
  }
};

const hashFile = async (filePath: string): Promise<string> => new Promise((resolveHash, reject) => {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  stream.on('data', (chunk: Buffer | string) => hash.update(chunk));
  stream.on('error', reject);
  stream.on('end', () => resolveHash(hash.digest('hex')));
});

const getFileIdentity = async (filePath: string): Promise<MissionSqliteFileIdentity> => {
  try {
    const fileStat = await stat(filePath);
    if (!fileStat.isFile() || (fileStat.mode & 0o077) !== 0) {
      throw new MissionSqliteBackupError('OPERATION_FAILED');
    }
    return {
      path: filePath,
      sizeBytes: fileStat.size,
      sha256: await hashFile(filePath),
      mode: fileStat.mode & 0o777,
      device: String(fileStat.dev),
      inode: String(fileStat.ino),
    };
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    throw new MissionSqliteBackupError('OPERATION_FAILED');
  }
};

const makeStagingDirectory = async (parent: string): Promise<string> => {
  let stagingDirectory: string | undefined;
  try {
    stagingDirectory = await mkdtemp(join(parent, '.mission-sqlite-staging-'));
    await chmod(stagingDirectory, 0o700);
    return stagingDirectory;
  } catch {
    await cleanupStagingDirectory(stagingDirectory);
    throw new MissionSqliteBackupError('OPERATION_FAILED');
  }
};

const cleanupStagingDirectory = async (stagingDirectory: string | undefined): Promise<void> => {
  if (stagingDirectory === undefined) return;
  try {
    const stagingStat = await lstat(stagingDirectory);
    if (!stagingStat.isDirectory() || stagingStat.isSymbolicLink() || (stagingStat.mode & 0o077) !== 0) return;
    await rm(stagingDirectory, { recursive: true, force: false });
  } catch {
    // Preserve the primary operation result; only the exact task-created staging directory is eligible.
  }
};

const publishWithoutOverwrite = async (stagingFilePath: string, destinationFilePath: string): Promise<void> => {
  try {
    await link(stagingFilePath, destinationFilePath);
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      let existsAsSymlink = false;
      try {
        existsAsSymlink = (await lstat(destinationFilePath)).isSymbolicLink();
      } catch {
        // The target may have disappeared; report the publication race without altering it.
      }
      throw new MissionSqliteBackupError(existsAsSymlink ? 'UNSAFE_PATH' : 'PATH_EXISTS');
    }
    throw new MissionSqliteBackupError('OPERATION_FAILED');
  }
};

const openValidatedSource = async (filePath: string): Promise<DatabaseSync> => {
  await assertSourceFile(filePath, 'INVALID_SOURCE');
  return openReadOnlyDatabase(filePath, 'INVALID_SOURCE');
};

const openValidatedBackup = async (filePath: string): Promise<DatabaseSync> => {
  await assertSourceFile(filePath, 'INVALID_BACKUP');
  return openReadOnlyDatabase(filePath, 'INVALID_BACKUP');
};

const validatePublishedFile = (filePath: string, expectedDataSha256: string): void => {
  const database = openReadOnlyDatabase(filePath, 'INVALID_BACKUP');
  try {
    if (readDatabaseSnapshot(database, 'INVALID_BACKUP').dataSha256 !== expectedDataSha256) {
      throw new MissionSqliteBackupError('INVALID_BACKUP');
    }
  } finally {
    database.close();
  }
};

/** Creates a consistent Mission SQLite backup using Node's built-in SQLite backup API. */
export const backupMissionSqliteDatabase = async (
  options: MissionSqliteBackupOptions,
): Promise<MissionSqliteBackupResult> => {
  const sourcePath = requireCanonicalFilePath(options?.sourceDatabaseFilePath);
  const destinationPath = requireCanonicalFilePath(options?.destinationBackupFilePath);
  if (sourcePath === destinationPath) throw new MissionSqliteBackupError('SAME_FILE');
  const parent = await requirePrivateParent(destinationPath);
  await assertDestinationAbsent(destinationPath);
  const source = await openValidatedSource(sourcePath);
  let stagingDirectory: string | undefined;
  try {
    source.exec('BEGIN');
    const sourceSnapshot = readDatabaseSnapshot(source, 'INVALID_SOURCE');
    stagingDirectory = await makeStagingDirectory(parent);
    const stagingFilePath = join(stagingDirectory, 'mission.sqlite');
    const pagesCopied = await sqliteBackup(source, stagingFilePath);
    const staged = openReadOnlyDatabase(stagingFilePath, 'INVALID_BACKUP');
    let stagedSnapshot: DatabaseSnapshot;
    try {
      stagedSnapshot = readDatabaseSnapshot(staged, 'INVALID_BACKUP');
    } finally {
      staged.close();
    }
    if (sourceSnapshot.dataSha256 !== stagedSnapshot.dataSha256) {
      throw new MissionSqliteBackupError('INVALID_BACKUP');
    }

    await chmod(stagingFilePath, 0o600);
    const stagedIdentity = await getFileIdentity(stagingFilePath);
    await publishWithoutOverwrite(stagingFilePath, destinationPath);
    validatePublishedFile(destinationPath, sourceSnapshot.dataSha256);
    const fileIdentity = await getFileIdentity(destinationPath);
    if (fileIdentity.sha256 !== stagedIdentity.sha256 || fileIdentity.sizeBytes !== stagedIdentity.sizeBytes) {
      throw new MissionSqliteBackupError('OPERATION_FAILED');
    }
    return {
      backupFilePath: destinationPath,
      fileIdentity,
      dataSha256: sourceSnapshot.dataSha256,
      pagesCopied,
      householdCount: sourceSnapshot.householdCount,
      submissionCount: sourceSnapshot.submissionCount,
      rewardCount: sourceSnapshot.rewardCount,
    };
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    throw new MissionSqliteBackupError('OPERATION_FAILED');
  } finally {
    if (source.isTransaction) {
      try {
        source.exec('ROLLBACK');
      } catch {
        // Closing the read-only connection releases any remaining read transaction.
      }
    }
    try {
      source.close();
    } catch {
      // Do not leave a task-created staging file behind if closing fails.
    }
    await cleanupStagingDirectory(stagingDirectory);
  }
};

/** Restores a validated backup into a new, absent database path. */
export const restoreMissionSqliteDatabaseToNewPath = async (
  options: MissionSqliteRestoreOptions,
): Promise<MissionSqliteRestoreResult> => {
  const sourcePath = requireCanonicalFilePath(options?.sourceBackupFilePath);
  const destinationPath = requireCanonicalFilePath(options?.destinationDatabaseFilePath);
  if (sourcePath === destinationPath) throw new MissionSqliteBackupError('SAME_FILE');
  if (typeof options.expectedBackupSha256 !== 'string' || !/^[a-f\d]{64}$/i.test(options.expectedBackupSha256)) {
    throw new MissionSqliteBackupError('BACKUP_IDENTITY_MISMATCH');
  }
  const parent = await requirePrivateParent(destinationPath);
  await assertDestinationAbsent(destinationPath);
  const sourceIdentityBefore = await getFileIdentity(sourcePath).catch(() => {
    throw new MissionSqliteBackupError('INVALID_BACKUP');
  });
  if (sourceIdentityBefore.sha256 !== options.expectedBackupSha256.toLowerCase()) {
    throw new MissionSqliteBackupError('BACKUP_IDENTITY_MISMATCH');
  }
  const source = await openValidatedBackup(sourcePath);
  let stagingDirectory: string | undefined;
  try {
    source.exec('BEGIN');
    const sourceSnapshot = readDatabaseSnapshot(source, 'INVALID_BACKUP');
    stagingDirectory = await makeStagingDirectory(parent);
    const stagingFilePath = join(stagingDirectory, 'mission.sqlite');
    await sqliteBackup(source, stagingFilePath);
    const staged = openReadOnlyDatabase(stagingFilePath, 'INVALID_BACKUP');
    let stagedSnapshot: DatabaseSnapshot;
    try {
      stagedSnapshot = readDatabaseSnapshot(staged, 'INVALID_BACKUP');
    } finally {
      staged.close();
    }
    if (sourceSnapshot.dataSha256 !== stagedSnapshot.dataSha256) {
      throw new MissionSqliteBackupError('INVALID_BACKUP');
    }

    const sourceIdentityAfter = await getFileIdentity(sourcePath);
    if (sourceIdentityAfter.sha256 !== options.expectedBackupSha256.toLowerCase()) {
      throw new MissionSqliteBackupError('BACKUP_IDENTITY_MISMATCH');
    }
    await chmod(stagingFilePath, 0o600);
    const stagedIdentity = await getFileIdentity(stagingFilePath);
    await publishWithoutOverwrite(stagingFilePath, destinationPath);
    validatePublishedFile(destinationPath, sourceSnapshot.dataSha256);
    const fileIdentity = await getFileIdentity(destinationPath);
    if (fileIdentity.sha256 !== stagedIdentity.sha256 || fileIdentity.sizeBytes !== stagedIdentity.sizeBytes) {
      throw new MissionSqliteBackupError('OPERATION_FAILED');
    }
    return {
      databaseFilePath: destinationPath,
      fileIdentity,
      dataSha256: sourceSnapshot.dataSha256,
      householdCount: sourceSnapshot.householdCount,
      submissionCount: sourceSnapshot.submissionCount,
      rewardCount: sourceSnapshot.rewardCount,
    };
  } catch (error) {
    if (error instanceof MissionSqliteBackupError) throw error;
    throw new MissionSqliteBackupError('OPERATION_FAILED');
  } finally {
    if (source.isTransaction) {
      try {
        source.exec('ROLLBACK');
      } catch {
        // Closing the read-only connection releases any remaining read transaction.
      }
    }
    try {
      source.close();
    } catch {
      // Do not leave a task-created staging file behind if closing fails.
    }
    await cleanupStagingDirectory(stagingDirectory);
  }
};
