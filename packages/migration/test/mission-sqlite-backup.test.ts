import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { backup as sqliteBackup, DatabaseSync } from 'node:sqlite';
import {
  DEMO_ONLY_REVIEW_MODE,
  DEFAULT_MISSION_REWARDS,
  getChildMissionXp,
} from '../src/mission-flow/mission-rewards.js';
import {
  SqliteMissionRewardRepository,
  type MissionRewardScope,
} from '../src/mission-flow/mission-sqlite-repository.js';
import { getPetProgress } from '../src/mission-flow/pet-progression.js';
import {
  backupMissionSqliteDatabase,
  MissionSqliteBackupError,
  restoreMissionSqliteDatabaseToNewPath,
} from '../src/mission-flow/mission-sqlite-backup.js';

const EVIDENCE_ROOT_ENV = 'FP2_PET_11_EVIDENCE_ROOT';
const ALPHA_SCOPE: MissionRewardScope = {
  householdId: 'household-alpha',
  familyTimeZone: 'America/Los_Angeles',
};
const BETA_SCOPE: MissionRewardScope = {
  householdId: 'household-beta',
  familyTimeZone: 'Asia/Taipei',
};

const hashFile = async (filePath: string): Promise<string> => new Promise((resolveHash, reject) => {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  stream.on('data', (chunk: Buffer | string) => hash.update(chunk));
  stream.on('error', reject);
  stream.on('end', () => resolveHash(hash.digest('hex')));
});

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
};

const assertBackupError = async (
  operation: Promise<unknown>,
  code: MissionSqliteBackupError['code'],
): Promise<void> => {
  await assert.rejects(operation, (error: unknown) =>
    error instanceof MissionSqliteBackupError && error.code === code);
};

const createMissionSubmission = (
  repository: SqliteMissionRewardRepository,
  scope: MissionRewardScope,
  childId: string,
  missionId: string,
  date: string,
): string => {
  const state = repository.submit(scope, {
    childId,
    missionId,
    submittedAt: `${date}T20:00:00.000Z`,
  });
  const submission = state.submissions.at(-1);
  assert.ok(submission);
  return submission.id;
};

const reviewSubmission = (
  repository: SqliteMissionRewardRepository,
  scope: MissionRewardScope,
  submissionId: string,
  decision: 'approved' | 'needs_retry',
  date: string,
): void => {
  repository.review(scope, {
    submissionId,
    decision,
    reviewedAt: `${date}T21:00:00.000Z`,
    reviewerId: 'synthetic-reviewer',
    reviewMode: DEMO_ONLY_REVIEW_MODE,
    ...(decision === 'needs_retry' ? { retryNote: 'synthetic retry note' } : {}),
  });
};

const readCounts = (filePath: string): {
  userVersion: number | bigint | undefined;
  householdCount: number;
  submissionCount: number;
  rewardCount: number;
} => {
  const database = new DatabaseSync(filePath, {
    allowExtension: false,
    defensive: true,
    readOnly: true,
  });
  try {
    return {
      userVersion: database.prepare('PRAGMA user_version').get()?.user_version as number | bigint | undefined,
      householdCount: Number(database.prepare('SELECT count(*) AS count FROM mission_households').get()?.count),
      submissionCount: Number(database.prepare('SELECT count(*) AS count FROM mission_submissions').get()?.count),
      rewardCount: Number(database.prepare('SELECT count(*) AS count FROM mission_rewards').get()?.count),
    };
  } finally {
    database.close();
  }
};

const createBackupCopy = async (sourcePath: string, destinationPath: string): Promise<void> => {
  const source = new DatabaseSync(sourcePath, { readOnly: true, defensive: true, allowExtension: false });
  try {
    await sqliteBackup(source, destinationPath);
  } finally {
    source.close();
  }
  await chmod(destinationPath, 0o600);
};

test('Mission SQLite backup and restore acceptance', async (t) => {
  const configuredRoot = process.env[EVIDENCE_ROOT_ENV]?.trim();
  const requestedParent = configuredRoot === undefined ? tmpdir() : resolve(configuredRoot);
  await mkdir(requestedParent, { recursive: true, mode: 0o700 });
  const evidenceParent = await realpath(requestedParent);
  const runRoot = await mkdtemp(join(evidenceParent, 'synthetic-run-'));
  const evidenceRoot = runRoot;
  assert.equal(await realpath(evidenceRoot), evidenceRoot);
  await chmod(runRoot, 0o700);

  const sourcePath = join(runRoot, 'source.sqlite');
  const backupPath = join(runRoot, 'backup.sqlite');
  const restorePath = join(runRoot, 'restored.sqlite');
  const sourceRepository = new SqliteMissionRewardRepository(sourcePath);
  await chmod(sourcePath, 0o600);

  for (const day of ['2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']) {
    const approvedId = createMissionSubmission(
      sourceRepository,
      ALPHA_SCOPE,
      'child-alpha',
      'toys-to-base',
      day,
    );
    reviewSubmission(sourceRepository, ALPHA_SCOPE, approvedId, 'approved', day);
  }

  const retryDate = '2026-11-06';
  const retryId = createMissionSubmission(
    sourceRepository,
    ALPHA_SCOPE,
    'child-alpha',
    'bright-teeth',
    retryDate,
  );
  reviewSubmission(sourceRepository, ALPHA_SCOPE, retryId, 'needs_retry', retryDate);
  const pendingRetryId = createMissionSubmission(
    sourceRepository,
    ALPHA_SCOPE,
    'child-alpha',
    'bright-teeth',
    retryDate,
  );

  const betaDate = '2026-11-07';
  const betaApprovedId = createMissionSubmission(
    sourceRepository,
    BETA_SCOPE,
    'child-beta',
    'story-time',
    betaDate,
  );
  reviewSubmission(sourceRepository, BETA_SCOPE, betaApprovedId, 'approved', betaDate);

  const sourceBefore = {
    alpha: sourceRepository.load(ALPHA_SCOPE),
    beta: sourceRepository.load(BETA_SCOPE),
    fileSha256: await hashFile(sourcePath),
    counts: readCounts(sourcePath),
  };
  let backupResult!: Awaited<ReturnType<typeof backupMissionSqliteDatabase>>;

  await t.test('backs up a live source without changing source business data', async () => {
    backupResult = await backupMissionSqliteDatabase({
      sourceDatabaseFilePath: sourcePath,
      destinationBackupFilePath: backupPath,
    });
    const sourceAfter = {
      alpha: sourceRepository.load(ALPHA_SCOPE),
      beta: sourceRepository.load(BETA_SCOPE),
      fileSha256: await hashFile(sourcePath),
      counts: readCounts(sourcePath),
    };
    assert.deepEqual(sourceAfter.alpha, sourceBefore.alpha);
    assert.deepEqual(sourceAfter.beta, sourceBefore.beta);
    assert.deepEqual(sourceAfter.counts, sourceBefore.counts);
    assert.equal(sourceAfter.fileSha256, sourceBefore.fileSha256);
    assert.equal(backupResult.backupFilePath, backupPath);
    assert.equal(backupResult.householdCount, 2);
    assert.equal(backupResult.submissionCount, 8);
    assert.equal(backupResult.rewardCount, 6);
    assert.equal(backupResult.fileIdentity.mode, 0o600);
    assert.equal((await stat(runRoot)).mode & 0o777, 0o700);
    assert.deepEqual(readCounts(backupPath), sourceBefore.counts);
  });

  sourceRepository.close();

  await t.test('restores to a new path with the same household data and PET progress', async () => {
    const restoreResult = await restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: backupPath,
      destinationDatabaseFilePath: restorePath,
      expectedBackupSha256: backupResult.fileIdentity.sha256,
    });
    const backupRepository = new SqliteMissionRewardRepository(backupPath);
    const restoredRepository = new SqliteMissionRewardRepository(restorePath);
    try {
      const backupAlpha = backupRepository.load(ALPHA_SCOPE);
      const restoredAlpha = restoredRepository.load(ALPHA_SCOPE);
      const backupBeta = backupRepository.load(BETA_SCOPE);
      const restoredBeta = restoredRepository.load(BETA_SCOPE);
      assert.deepEqual(restoredAlpha, sourceBefore.alpha);
      assert.deepEqual(restoredBeta, sourceBefore.beta);
      assert.deepEqual(backupAlpha, restoredAlpha);
      assert.deepEqual(backupBeta, restoredBeta);
      assert.equal(restoreResult.dataSha256, backupResult.dataSha256);
      assert.equal(restoreResult.householdCount, 2);
      assert.equal(restoreResult.submissionCount, 8);
      assert.equal(restoreResult.rewardCount, 6);
      assert.equal(restoreResult.fileIdentity.mode, 0o600);
      assert.deepEqual(readCounts(restorePath), sourceBefore.counts);

      const alphaSubmissions = restoredAlpha.submissions;
      assert.equal(alphaSubmissions.filter(({ status }) => status === 'pending').length, 1);
      assert.equal(alphaSubmissions.filter(({ status }) => status === 'needs_retry').length, 1);
      assert.equal(alphaSubmissions.filter(({ status }) => status === 'approved').length, 5);
      assert.deepEqual(alphaSubmissions.filter(({ missionId }) => missionId === 'bright-teeth')
        .map(({ attempt, status }) => ({ attempt, status })), [
        { attempt: 1, status: 'needs_retry' },
        { attempt: 2, status: 'pending' },
      ]);

      const alphaXp = getChildMissionXp(restoredAlpha, 'child-alpha');
      const betaXp = getChildMissionXp(restoredBeta, 'child-beta');
      const alphaProgress = getPetProgress('child-alpha', restoredAlpha);
      const betaProgress = getPetProgress('child-beta', restoredBeta);
      assert.equal(alphaXp, 75);
      assert.equal(betaXp, DEFAULT_MISSION_REWARDS.find(({ id }) => id === 'story-time')?.xp);
      assert.deepEqual(alphaProgress, getPetProgress('child-alpha', sourceBefore.alpha));
      assert.deepEqual(betaProgress, getPetProgress('child-beta', sourceBefore.beta));
      assert.equal(alphaProgress.level, 2);
      assert.equal(alphaProgress.xpInCurrentLevel, 5);
      assert.equal(alphaProgress.progressPercent, (5 / 70) * 100);
      assert.equal(betaProgress.level, 1);
      assert.equal(betaProgress.xpInCurrentLevel, 10);
      assert.equal(betaProgress.progressPercent, (10 / 70) * 100);
    } finally {
      backupRepository.close();
      restoredRepository.close();
    }
  });

  await t.test('rejects existing destinations without changing their bytes or contents', async () => {
    const sentinelPath = join(runRoot, 'sentinel.sqlite');
    const sentinel = new DatabaseSync(sentinelPath);
    sentinel.exec('CREATE TABLE sentinel (value TEXT NOT NULL); INSERT INTO sentinel VALUES (\'preserve\');');
    sentinel.close();
    await chmod(sentinelPath, 0o600);
    const beforeSha256 = await hashFile(sentinelPath);

    await assertBackupError(backupMissionSqliteDatabase({
      sourceDatabaseFilePath: sourcePath,
      destinationBackupFilePath: sentinelPath,
    }), 'PATH_EXISTS');
    await assertBackupError(restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: backupPath,
      destinationDatabaseFilePath: sentinelPath,
      expectedBackupSha256: backupResult.fileIdentity.sha256,
    }), 'PATH_EXISTS');

    assert.equal(await hashFile(sentinelPath), beforeSha256);
    const check = new DatabaseSync(sentinelPath, { readOnly: true });
    try {
      assert.equal(check.prepare('SELECT value FROM sentinel').get()?.value, 'preserve');
    } finally {
      check.close();
    }
  });

  await t.test('rejects malformed, incompatible, and incomplete reward backups', async () => {
    const invalidFiles: string[] = [];
    const nonSqlitePath = join(runRoot, 'invalid-non-sqlite.db');
    await writeFile(nonSqlitePath, 'not a SQLite database', { mode: 0o600, flag: 'wx' });
    invalidFiles.push(nonSqlitePath);

    const wrongVersionPath = join(runRoot, 'invalid-schema-version.sqlite');
    await createBackupCopy(backupPath, wrongVersionPath);
    const wrongVersion = new DatabaseSync(wrongVersionPath);
    wrongVersion.exec('PRAGMA user_version = 999');
    wrongVersion.close();
    invalidFiles.push(wrongVersionPath);

    const missingRewardPath = join(runRoot, 'invalid-approved-without-reward.sqlite');
    await createBackupCopy(backupPath, missingRewardPath);
    const missingReward = new DatabaseSync(missingRewardPath);
    missingReward.prepare('DELETE FROM mission_rewards WHERE household_id = ?').run(ALPHA_SCOPE.householdId);
    missingReward.close();
    invalidFiles.push(missingRewardPath);

    for (const [index, invalidFilePath] of invalidFiles.entries()) {
      const destinationPath = join(runRoot, `rejected-restore-${index}.sqlite`);
      const shaBefore = await hashFile(invalidFilePath);
      await assertBackupError(restoreMissionSqliteDatabaseToNewPath({
        sourceBackupFilePath: invalidFilePath,
        destinationDatabaseFilePath: destinationPath,
        expectedBackupSha256: shaBefore,
      }), 'INVALID_BACKUP');
      assert.equal(await pathExists(destinationPath), false);
      assert.equal(await hashFile(invalidFilePath), shaBefore);
    }

    const mismatchDestination = join(runRoot, 'rejected-identity-mismatch.sqlite');
    await assertBackupError(restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: backupPath,
      destinationDatabaseFilePath: mismatchDestination,
      expectedBackupSha256: '0'.repeat(64),
    }), 'BACKUP_IDENTITY_MISMATCH');
    assert.equal(await pathExists(mismatchDestination), false);
  });

  await t.test('rejects unsafe symlinks and source/destination identity collisions', async () => {
    await assertBackupError(backupMissionSqliteDatabase({
      sourceDatabaseFilePath: sourcePath,
      destinationBackupFilePath: sourcePath,
    }), 'SAME_FILE');
    await assertBackupError(restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: backupPath,
      destinationDatabaseFilePath: backupPath,
      expectedBackupSha256: backupResult.fileIdentity.sha256,
    }), 'SAME_FILE');

    const symlinkDestination = join(runRoot, 'symlink-destination.sqlite');
    await symlink(backupPath, symlinkDestination);
    await assertBackupError(backupMissionSqliteDatabase({
      sourceDatabaseFilePath: sourcePath,
      destinationBackupFilePath: symlinkDestination,
    }), 'UNSAFE_PATH');

    const symlinkSource = join(runRoot, 'symlink-source.sqlite');
    await symlink(backupPath, symlinkSource);
    await assertBackupError(restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: symlinkSource,
      destinationDatabaseFilePath: join(runRoot, 'symlink-rejected.sqlite'),
      expectedBackupSha256: backupResult.fileIdentity.sha256,
    }), 'INVALID_BACKUP');
    assert.equal(await pathExists(join(runRoot, 'symlink-rejected.sqlite')), false);

    const permissiveDirectory = join(runRoot, 'permissive-directory');
    await mkdir(permissiveDirectory, { mode: 0o755 });
    await chmod(permissiveDirectory, 0o755);
    const permissiveDestination = join(permissiveDirectory, 'refused.sqlite');
    await assertBackupError(backupMissionSqliteDatabase({
      sourceDatabaseFilePath: sourcePath,
      destinationBackupFilePath: permissiveDestination,
    }), 'UNSAFE_PATH');
    assert.equal(await pathExists(permissiveDestination), false);
  });

  await t.test('keeps every synthetic database inside the configured private evidence root', async () => {
    for (const filePath of [sourcePath, backupPath, restorePath]) {
      assert.equal(await realpath(filePath), filePath);
      assert.ok(filePath.startsWith(`${evidenceRoot}/`));
      assert.equal((await stat(filePath)).mode & 0o777, 0o600);
    }
    assert.equal((await stat(runRoot)).mode & 0o777, 0o700);
    assert.equal(await readFile(backupPath).then((contents) => contents.subarray(0, 15).toString()), 'SQLite format 3');
  });
});
