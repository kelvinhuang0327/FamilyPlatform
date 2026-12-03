import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import {
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_PATH,
  MISSION_REWARDS_API_PATH,
  startMissionServer,
  type MissionServerChild,
  type MissionServerHousehold,
  type StartedMissionServer,
} from '../src/mission-flow/mission-server.js';
import {
  backupMissionSqliteDatabase,
  MissionSqliteBackupError,
  restoreMissionSqliteDatabaseToNewPath,
} from '../src/mission-flow/mission-sqlite-backup.js';
import {
  SqliteMissionRewardRepository,
  type MissionRewardScope,
} from '../src/mission-flow/mission-sqlite-repository.js';
import type { MissionRewardState } from '../src/mission-flow/mission-rewards.js';

const TEST_ROOT_ENV = 'FP2_SYNTHETIC_STAGING_ROOT';
const HOUSEHOLD_A: MissionRewardScope = {
  householdId: 'synthetic-staging-household-a',
  familyTimeZone: 'Asia/Taipei',
};
const HOUSEHOLD_B: MissionRewardScope = {
  householdId: 'synthetic-staging-household-b',
  familyTimeZone: 'America/Los_Angeles',
};
const CHILDREN: readonly MissionServerChild[] = [
  { id: 'synthetic-staging-child-a', name: 'Synthetic child A', householdId: HOUSEHOLD_A.householdId },
  { id: 'synthetic-staging-child-b', name: 'Synthetic child B', householdId: HOUSEHOLD_B.householdId },
];
const HOUSEHOLDS: readonly MissionServerHousehold[] = [HOUSEHOLD_A, HOUSEHOLD_B];

interface RewardPayload {
  readonly persistence: 'sqlite' | 'session-only';
  readonly rewardState: MissionRewardState;
}

const fileSha256 = async (filePath: string): Promise<string> => new Promise((resolveHash, reject) => {
  const hash = createHash('sha256');
  const stream = createReadStream(filePath);
  stream.on('data', (chunk: Buffer | string) => hash.update(chunk));
  stream.on('error', reject);
  stream.on('end', () => resolveHash(hash.digest('hex')));
});

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
};

const getRewardState = async (baseUrl: string): Promise<MissionRewardState> => {
  const response = await fetch(`${baseUrl}${MISSION_REWARDS_API_PATH}/state`);
  assert.equal(response.status, 200);
  const payload = await response.json() as RewardPayload;
  assert.equal(payload.persistence, 'sqlite');
  return payload.rewardState;
};

const submitMission = async (
  baseUrl: string,
  childId: string,
): Promise<Response> => {
  const sessionResponse = await fetch(`${baseUrl}${MISSION_PARENT_AUTH_API_PATH}/session`);
  assert.equal(sessionResponse.status, 200);
  const session = await sessionResponse.json() as { readonly csrfToken: string };
  const setCookies = sessionResponse.headers.getSetCookie();
  const csrfCookie = setCookies
    .map((cookie) => cookie.split(';', 1)[0])
    .find((cookie) => cookie?.startsWith('mission_csrf='));
  assert.ok(csrfCookie);
  return fetch(`${baseUrl}${MISSION_REWARDS_API_PATH}/submit`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: baseUrl,
      cookie: csrfCookie,
      'x-csrf-token': session.csrfToken,
    },
    body: JSON.stringify({ childId, missionId: 'shoes-home' }),
  });
};

const closeServer = async (started: StartedMissionServer): Promise<void> => {
  if (!started.server.listening) return;
  await new Promise<void>((resolveClose, reject) => {
    started.server.close((error) => error === undefined ? resolveClose() : reject(error));
  });
};

test('local synthetic staging smoke keeps household data isolated and SQLite recovery safe', async (t) => {
  const configuredRoot = process.env[TEST_ROOT_ENV]?.trim();
  assert.ok(configuredRoot, `set ${TEST_ROOT_ENV} to an owned temporary root`);
  const evidenceParent = resolve(configuredRoot ?? tmpdir());
  const evidenceParentStat = await stat(evidenceParent);
  assert.equal(evidenceParentStat.isDirectory(), true);
  const runRoot = await mkdtemp(join(evidenceParent, 'family-platform-synthetic-staging-'));
  await chmod(runRoot, 0o700);

  const activeServers = new Set<StartedMissionServer>();
  t.after(async () => {
    for (const started of [...activeServers]) {
      await closeServer(started);
      activeServers.delete(started);
    }
    const entries = await readdir(runRoot, { withFileTypes: true });
    console.log(`SYNTHETIC_STAGING_TEMP_PATHS ${JSON.stringify(entries.map(({ name }) => join(runRoot, name)).sort())}`);
    await rm(runRoot, { recursive: true, force: true });
  });

  const sourcePath = join(runRoot, 'source.sqlite');
  const backupPath = join(runRoot, 'backup.sqlite');
  const restoredPath = join(runRoot, 'restored.sqlite');
  const rejectedRestorePath = join(runRoot, 'rejected-restore.sqlite');
  const serverOptions = {
    host: '127.0.0.1',
    port: 0,
    databaseFilePath: sourcePath,
    familyTimeZone: HOUSEHOLD_A.familyTimeZone,
    children: CHILDREN,
    households: HOUSEHOLDS,
  } as const;

  assert.equal(await pathExists(sourcePath), false);
  const serverA = await startMissionServer({ ...serverOptions, householdId: HOUSEHOLD_A.householdId });
  activeServers.add(serverA);
  const addressA = serverA.server.address();
  assert.ok(addressA && typeof addressA !== 'string');
  assert.equal(addressA.address, '127.0.0.1');
  assert.ok(addressA.port > 0);
  const healthA = await fetch(`${serverA.baseUrl}${MISSION_PATH}`);
  assert.equal(healthA.status, 200);
  assert.match(healthA.headers.get('content-type') ?? '', /text\/html/);

  const submitA = await submitMission(serverA.baseUrl, CHILDREN[0]!.id);
  assert.equal(submitA.status, 200);
  const stateA = await getRewardState(serverA.baseUrl);
  assert.deepEqual(stateA.submissions.map(({ childId }) => childId), [CHILDREN[0]!.id]);

  const rejectedCrossHouseholdWrite = await submitMission(serverA.baseUrl, CHILDREN[1]!.id);
  assert.equal(rejectedCrossHouseholdWrite.status, 400);
  assert.deepEqual(await getRewardState(serverA.baseUrl), stateA);
  await closeServer(serverA);
  activeServers.delete(serverA);

  const serverB = await startMissionServer({ ...serverOptions, householdId: HOUSEHOLD_B.householdId });
  activeServers.add(serverB);
  const healthB = await fetch(`${serverB.baseUrl}${MISSION_PATH}`);
  assert.equal(healthB.status, 200);
  assert.match(healthB.headers.get('content-type') ?? '', /text\/html/);
  assert.deepEqual((await getRewardState(serverB.baseUrl)).submissions, []);

  const submitB = await submitMission(serverB.baseUrl, CHILDREN[1]!.id);
  assert.equal(submitB.status, 200);
  const stateB = await getRewardState(serverB.baseUrl);
  assert.deepEqual(stateB.submissions.map(({ childId }) => childId), [CHILDREN[1]!.id]);
  await closeServer(serverB);
  activeServers.delete(serverB);

  const sourceRepository = new SqliteMissionRewardRepository(sourcePath);
  let sourceStateBefore: { readonly householdA: MissionRewardState; readonly householdB: MissionRewardState };
  try {
    sourceStateBefore = {
      householdA: sourceRepository.load(HOUSEHOLD_A)!,
      householdB: sourceRepository.load(HOUSEHOLD_B)!,
    };
  } finally {
    sourceRepository.close();
  }
  assert.deepEqual(sourceStateBefore.householdA, stateA);
  assert.deepEqual(sourceStateBefore.householdB, stateB);
  const sourceHashBefore = await fileSha256(sourcePath);

  const backup = await backupMissionSqliteDatabase({
    sourceDatabaseFilePath: sourcePath,
    destinationBackupFilePath: backupPath,
  });
  assert.match(backup.fileIdentity.sha256, /^[a-f0-9]{64}$/);
  assert.equal(backup.householdCount, 2);
  assert.equal(backup.submissionCount, 2);
  assert.equal(backup.dataSha256.length, 64);
  assert.equal(await fileSha256(sourcePath), sourceHashBefore);

  const restore = await restoreMissionSqliteDatabaseToNewPath({
    sourceBackupFilePath: backupPath,
    destinationDatabaseFilePath: restoredPath,
    expectedBackupSha256: backup.fileIdentity.sha256,
  });
  assert.equal(restore.dataSha256, backup.dataSha256);
  assert.equal(restore.householdCount, 2);
  assert.equal(restore.submissionCount, 2);
  const restoredRepository = new SqliteMissionRewardRepository(restoredPath);
  try {
    assert.deepEqual(restoredRepository.load(HOUSEHOLD_A), sourceStateBefore.householdA);
    assert.deepEqual(restoredRepository.load(HOUSEHOLD_B), sourceStateBefore.householdB);
  } finally {
    restoredRepository.close();
  }

  const incorrectHash = backup.fileIdentity.sha256 === '0'.repeat(64) ? '1'.repeat(64) : '0'.repeat(64);
  await assert.rejects(
    restoreMissionSqliteDatabaseToNewPath({
      sourceBackupFilePath: backupPath,
      destinationDatabaseFilePath: rejectedRestorePath,
      expectedBackupSha256: incorrectHash,
    }),
    (error: unknown) => error instanceof MissionSqliteBackupError
      && error.code === 'BACKUP_IDENTITY_MISMATCH',
  );
  assert.equal(await pathExists(rejectedRestorePath), false);
  assert.equal(await fileSha256(sourcePath), sourceHashBefore);
  const afterFailureRepository = new SqliteMissionRewardRepository(sourcePath);
  try {
    assert.deepEqual(afterFailureRepository.load(HOUSEHOLD_A), sourceStateBefore.householdA);
    assert.deepEqual(afterFailureRepository.load(HOUSEHOLD_B), sourceStateBefore.householdB);
  } finally {
    afterFailureRepository.close();
  }
});
