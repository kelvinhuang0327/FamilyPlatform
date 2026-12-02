import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  stat,
} from 'node:fs/promises';
import * as http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import {
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_PATH,
  MISSION_REWARDS_API_PATH,
  startMissionServer,
  type MissionServerChild,
  type StartedMissionServer,
} from '../src/mission-flow/mission-server.js';
import {
  createLocalParentPasswordHash,
  type LocalParentCredentialConfig,
} from '../src/mission-flow/local-parent-verifier.js';
import { getPetProgress, type PetProgress } from '../src/mission-flow/pet-progression.js';
import {
  SqliteMissionRewardRepository,
  type MissionRewardScope,
} from '../src/mission-flow/mission-sqlite-repository.js';
import type { MissionRewardState } from '../src/mission-flow/mission-rewards.js';
import {
  backupMissionSqliteDatabase,
  restoreMissionSqliteDatabaseToNewPath,
} from '../src/mission-flow/mission-sqlite-backup.js';

const EVIDENCE_ROOT_ENV = 'FP2_PET_13_EVIDENCE_ROOT';
const configuredEvidenceParent = process.env[EVIDENCE_ROOT_ENV]?.trim();
const requestedEvidenceParent = configuredEvidenceParent === undefined
  ? tmpdir()
  : resolve(configuredEvidenceParent);
await mkdir(requestedEvidenceParent, { recursive: true, mode: 0o700 });
const evidenceParent = await realpath(requestedEvidenceParent);
const evidenceRoot = await mkdtemp(join(evidenceParent, 'mission-recovery-integration-'));
await chmod(evidenceRoot, 0o700);

const scope: MissionRewardScope = {
  householdId: 'synthetic-household',
  familyTimeZone: 'Asia/Taipei',
};
const child: MissionServerChild = {
  id: 'synthetic-child',
  name: 'Synthetic child',
  householdId: scope.householdId,
};
const password = 'synthetic parent password for recovery integration';

interface HttpResult {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

interface Browser {
  readonly cookies: Map<string, string>;
  csrfToken: string;
}

interface RewardPayload {
  readonly mode: string;
  readonly persistence: 'sqlite' | 'session-only';
  readonly familyTimeZone: string;
  readonly localDate: string;
  readonly children: readonly {
    readonly id: string;
    readonly approvedXp: number;
    readonly petProgress: PetProgress;
  }[];
  readonly rewardState: MissionRewardState;
  readonly authenticated?: boolean;
  readonly parentId?: string;
  readonly code?: string;
}

interface DatabaseSnapshot {
  readonly schemaVersion: number | bigint | undefined;
  readonly householdCount: number;
  readonly familyTimeZone: string | undefined;
  readonly submissions: {
    readonly total: number;
    readonly pending: number;
    readonly approved: number;
    readonly needs_retry: number;
  };
  readonly attempts: readonly {
    readonly missionId: string;
    readonly attempt: number;
    readonly status: string;
  }[];
  readonly rewards: {
    readonly total: number;
    readonly uniqueDailyTotal: number;
    readonly xp: number;
  };
}

const request = (
  baseUrl: string,
  path: string,
  method = 'GET',
  input?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<HttpResult> => new Promise((resolveRequest, reject) => {
  const target = new URL(path, baseUrl);
  const body = input === undefined ? undefined : JSON.stringify(input);
  const outgoing = http.request(target, {
    method,
    headers: {
      ...(body === undefined ? {} : {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      }),
      ...(method === 'POST' ? { origin: target.origin } : {}),
      ...extraHeaders,
    },
  }, (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () => resolveRequest({
      statusCode: response.statusCode ?? 0,
      headers: response.headers,
      body: Buffer.concat(chunks).toString('utf8'),
    }));
  });
  outgoing.on('error', reject);
  if (body !== undefined) outgoing.write(body);
  outgoing.end();
});

const bodyAs = <T>(response: HttpResult): T => JSON.parse(response.body) as T;

const syncBrowser = (browser: Browser, response: HttpResult): void => {
  for (const setCookie of response.headers['set-cookie'] ?? []) {
    const [pair] = setCookie.split(';', 1);
    const separator = pair?.indexOf('=') ?? -1;
    if (pair === undefined || separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (/;\s*max-age=0/i.test(setCookie)) browser.cookies.delete(name);
    else browser.cookies.set(name, value);
  }
  try {
    const payload = bodyAs<{ csrfToken?: unknown }>(response);
    if (typeof payload.csrfToken === 'string') browser.csrfToken = payload.csrfToken;
  } catch {
    // Error responses need not contain JSON.
  }
};

const browserHeaders = (browser: Browser) => ({
  ...(browser.cookies.size === 0 ? {} : {
    cookie: [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
  }),
  ...(browser.csrfToken.length === 0 ? {} : { 'x-csrf-token': browser.csrfToken }),
});

const requestAsBrowser = async (
  baseUrl: string,
  browser: Browser,
  path: string,
  method = 'GET',
  input?: unknown,
): Promise<HttpResult> => {
  const response = await request(baseUrl, path, method, input, browserHeaders(browser));
  syncBrowser(browser, response);
  return response;
};

const openBrowser = async (baseUrl: string): Promise<Browser> => {
  const browser: Browser = { cookies: new Map(), csrfToken: '' };
  const response = await requestAsBrowser(
    baseUrl,
    browser,
    `${MISSION_PARENT_AUTH_API_PATH}/session`,
  );
  assert.equal(response.statusCode, 200);
  assert.equal(typeof bodyAs<{ csrfToken: unknown }>(response).csrfToken, 'string');
  return browser;
};

const login = (baseUrl: string, browser: Browser) => requestAsBrowser(
  baseUrl,
  browser,
  `${MISSION_PARENT_AUTH_API_PATH}/login`,
  'POST',
  { credentials: { username: 'synthetic-parent', password } },
);

const closeServer = async (started: StartedMissionServer): Promise<void> => {
  if (!started.server.listening) return;
  await new Promise<void>((resolveClose, reject) => {
    started.server.close((error) => error === undefined ? resolveClose() : reject(error));
  });
};

const pathExists = async (filePath: string): Promise<boolean> => {
  try {
    await lstat(filePath);
    return true;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
};

const fileIdentity = async (filePath: string) => {
  const fileStat = await stat(filePath);
  const contents = await readFile(filePath);
  return {
    sizeBytes: fileStat.size,
    mode: fileStat.mode & 0o777,
    device: String(fileStat.dev),
    inode: String(fileStat.ino),
    sha256: createHash('sha256').update(contents).digest('hex'),
  };
};

const readRewardState = (databaseFilePath: string): MissionRewardState => {
  const repository = new SqliteMissionRewardRepository(databaseFilePath);
  try {
    return repository.load(scope);
  } finally {
    repository.close();
  }
};

const databaseSnapshot = (databaseFilePath: string): DatabaseSnapshot => {
  const database = new DatabaseSync(databaseFilePath, {
    allowExtension: false,
    defensive: true,
    readOnly: true,
  });
  try {
    const householdRows = database.prepare(`
      SELECT household_id, family_time_zone
      FROM mission_households
      ORDER BY household_id
    `).all() as readonly Record<string, unknown>[];
    const submissionRows = database.prepare(`
      SELECT status, COUNT(*) AS total
      FROM mission_submissions
      WHERE household_id = ?
      GROUP BY status
    `).all(scope.householdId) as readonly Record<string, unknown>[];
    const attempts = database.prepare(`
      SELECT mission_id, attempt, status
      FROM mission_submissions
      WHERE household_id = ?
      ORDER BY mission_id, attempt
    `).all(scope.householdId) as readonly Record<string, unknown>[];
    const rewards = database.prepare(`
      SELECT COUNT(*) AS total,
             COUNT(DISTINCT child_id || char(31) || mission_id || char(31) || local_date) AS unique_daily_total,
             COALESCE(SUM(xp), 0) AS xp
      FROM mission_rewards
      WHERE household_id = ?
    `).get(scope.householdId) as Record<string, unknown>;
    const countByStatus = { pending: 0, approved: 0, needs_retry: 0 };
    for (const row of submissionRows) {
      const status = row.status;
      if (status === 'pending' || status === 'approved' || status === 'needs_retry') {
        countByStatus[status] = Number(row.total);
      }
    }
    return {
      schemaVersion: database.prepare('PRAGMA user_version').get()?.user_version as number | bigint | undefined,
      householdCount: householdRows.length,
      familyTimeZone: householdRows.find((row) => row.household_id === scope.householdId)?.family_time_zone as string | undefined,
      submissions: {
        total: Object.values(countByStatus).reduce((total, count) => total + count, 0),
        ...countByStatus,
      },
      attempts: attempts.map((row) => ({
        missionId: String(row.mission_id),
        attempt: Number(row.attempt),
        status: String(row.status),
      })),
      rewards: {
        total: Number(rewards.total),
        uniqueDailyTotal: Number(rewards.unique_daily_total),
        xp: Number(rewards.xp),
      },
    };
  } finally {
    database.close();
  }
};

const submissionFor = (
  state: MissionRewardState,
  missionId: string,
  attempt: number,
) => state.submissions.find((submission) =>
  submission.childId === child.id
  && submission.missionId === missionId
  && submission.attempt === attempt);

test('HTTP Mission state, parent access, and reward idempotency survive SQLite backup and restore', async (t) => {
  assert.equal(await realpath(evidenceRoot), evidenceRoot);
  assert.equal((await stat(evidenceRoot)).mode & 0o777, 0o700);
  const runRoot = await mkdtemp(join(evidenceRoot, 'mission-recovery-'));
  await chmod(runRoot, 0o700);
  assert.equal((await stat(runRoot)).mode & 0o777, 0o700);

  const sourcePath = join(runRoot, 'source.sqlite');
  const backupPath = join(runRoot, 'backup.sqlite');
  const restoredPath = join(runRoot, 'restored.sqlite');
  const credentialConfig: LocalParentCredentialConfig = {
    parentId: 'trusted-synthetic-parent',
    householdId: scope.householdId,
    passwordHash: await createLocalParentPasswordHash(password),
  };
  const serverOptions = {
    host: '127.0.0.1',
    port: 0,
    databaseFilePath: sourcePath,
    householdId: scope.householdId,
    familyTimeZone: scope.familyTimeZone,
    children: [child],
    localParentCredentialConfig: credentialConfig,
  } as const;
  const activeServers = new Set<StartedMissionServer>();
  t.after(async () => {
    for (const active of [...activeServers]) {
      await closeServer(active);
      activeServers.delete(active);
    }
  });

  assert.equal(await pathExists(sourcePath), false);
  const sourceServer = await startMissionServer(serverOptions);
  activeServers.add(sourceServer);
  await chmod(sourcePath, 0o600);
  assert.equal(sourceServer.server.listening, true);

  const sourcePage = await request(sourceServer.baseUrl, MISSION_PATH);
  assert.equal(sourcePage.statusCode, 200);
  const childBrowser = await openBrowser(sourceServer.baseUrl);
  const parentBrowser = await openBrowser(sourceServer.baseUrl);

  const firstSubmissionResponse = await requestAsBrowser(
    sourceServer.baseUrl,
    childBrowser,
    `${MISSION_REWARDS_API_PATH}/submit`,
    'POST',
    { childId: child.id, missionId: 'shoes-home' },
  );
  assert.equal(firstSubmissionResponse.statusCode, 200);
  const firstPendingState = bodyAs<RewardPayload>(firstSubmissionResponse);
  const firstSubmission = submissionFor(firstPendingState.rewardState, 'shoes-home', 1);
  assert.ok(firstSubmission);
  assert.equal(firstSubmission.status, 'pending');

  const sourceLogin = await login(sourceServer.baseUrl, parentBrowser);
  assert.equal(sourceLogin.statusCode, 200);
  assert.equal(bodyAs<RewardPayload>(sourceLogin).parentId, credentialConfig.parentId);
  const firstApproval = await requestAsBrowser(
    sourceServer.baseUrl,
    parentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    { submissionId: firstSubmission.id, decision: 'approved' },
  );
  assert.equal(firstApproval.statusCode, 200);
  const firstApprovedState = bodyAs<RewardPayload>(firstApproval);
  assert.equal(submissionFor(firstApprovedState.rewardState, 'shoes-home', 1)?.status, 'approved');
  assert.equal(firstApprovedState.rewardState.rewards.length, 1);
  assert.equal(firstApprovedState.children[0]?.approvedXp, 10);

  const retryAttemptOneResponse = await requestAsBrowser(
    sourceServer.baseUrl,
    childBrowser,
    `${MISSION_REWARDS_API_PATH}/submit`,
    'POST',
    { childId: child.id, missionId: 'bright-teeth' },
  );
  assert.equal(retryAttemptOneResponse.statusCode, 200);
  const retryAttemptOne = submissionFor(
    bodyAs<RewardPayload>(retryAttemptOneResponse).rewardState,
    'bright-teeth',
    1,
  );
  assert.ok(retryAttemptOne);
  const markNeedsRetry = await requestAsBrowser(
    sourceServer.baseUrl,
    parentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    { submissionId: retryAttemptOne.id, decision: 'needs_retry' },
  );
  assert.equal(markNeedsRetry.statusCode, 200);
  assert.equal(submissionFor(bodyAs<RewardPayload>(markNeedsRetry).rewardState, 'bright-teeth', 1)?.status, 'needs_retry');

  const retryAttemptTwoResponse = await requestAsBrowser(
    sourceServer.baseUrl,
    childBrowser,
    `${MISSION_REWARDS_API_PATH}/submit`,
    'POST',
    { childId: child.id, missionId: 'bright-teeth' },
  );
  assert.equal(retryAttemptTwoResponse.statusCode, 200);
  const retryAttemptTwo = submissionFor(
    bodyAs<RewardPayload>(retryAttemptTwoResponse).rewardState,
    'bright-teeth',
    2,
  );
  assert.ok(retryAttemptTwo);
  assert.equal(retryAttemptTwo.status, 'pending');

  const backupTimeHttpState = await request(sourceServer.baseUrl, `${MISSION_REWARDS_API_PATH}/state`);
  assert.equal(backupTimeHttpState.statusCode, 200);
  const backupTimePayload = bodyAs<RewardPayload>(backupTimeHttpState);
  assert.equal(backupTimePayload.children[0]?.approvedXp, 10);
  assert.equal(backupTimePayload.rewardState.submissions.filter(({ status }) => status === 'approved').length, 1);
  assert.equal(backupTimePayload.rewardState.submissions.filter(({ status }) => status === 'pending').length, 1);
  assert.equal(backupTimePayload.rewardState.submissions.filter(({ status }) => status === 'needs_retry').length, 1);
  const sourceStateBeforeBackup = readRewardState(sourcePath);
  const sourceSnapshotBeforeBackup = databaseSnapshot(sourcePath);
  const sourceFileBeforeBackup = await fileIdentity(sourcePath);
  assert.deepEqual(sourceSnapshotBeforeBackup, {
    schemaVersion: 1,
    householdCount: 1,
    familyTimeZone: scope.familyTimeZone,
    submissions: { total: 3, pending: 1, approved: 1, needs_retry: 1 },
    attempts: [
      { missionId: 'bright-teeth', attempt: 1, status: 'needs_retry' },
      { missionId: 'bright-teeth', attempt: 2, status: 'pending' },
      { missionId: 'shoes-home', attempt: 1, status: 'approved' },
    ],
    rewards: { total: 1, uniqueDailyTotal: 1, xp: 10 },
  });

  const backupResult = await backupMissionSqliteDatabase({
    sourceDatabaseFilePath: sourcePath,
    destinationBackupFilePath: backupPath,
  });
  assert.equal(sourceServer.server.listening, true);
  assert.equal(backupResult.backupFilePath, backupPath);
  assert.match(backupResult.fileIdentity.sha256, /^[a-f0-9]{64}$/);
  assert.ok(backupResult.pagesCopied > 0);
  assert.equal(backupResult.householdCount, 1);
  assert.equal(backupResult.submissionCount, 3);
  assert.equal(backupResult.rewardCount, 1);
  assert.equal(backupResult.fileIdentity.mode, 0o600);

  const backupState = readRewardState(backupPath);
  const backupSnapshot = databaseSnapshot(backupPath);
  assert.deepEqual(backupState, sourceStateBeforeBackup);
  assert.deepEqual(backupSnapshot, sourceSnapshotBeforeBackup);
  assert.equal(await pathExists(restoredPath), false);
  const restoreResult = await restoreMissionSqliteDatabaseToNewPath({
    sourceBackupFilePath: backupPath,
    destinationDatabaseFilePath: restoredPath,
    expectedBackupSha256: backupResult.fileIdentity.sha256,
  });
  assert.equal(restoreResult.databaseFilePath, restoredPath);
  assert.equal(restoreResult.dataSha256, backupResult.dataSha256);
  assert.equal(restoreResult.householdCount, 1);
  assert.equal(restoreResult.submissionCount, 3);
  assert.equal(restoreResult.rewardCount, 1);
  assert.equal(restoreResult.fileIdentity.mode, 0o600);

  const restoredStateBeforeServer = readRewardState(restoredPath);
  const restoredSnapshotBeforeServer = databaseSnapshot(restoredPath);
  assert.deepEqual(restoredStateBeforeServer, backupState);
  assert.deepEqual(restoredSnapshotBeforeServer, backupSnapshot);
  const sourceFileAfterBackupRestore = await fileIdentity(sourcePath);
  assert.deepEqual(sourceFileAfterBackupRestore, sourceFileBeforeBackup);
  const paths = [sourcePath, backupPath, restoredPath];
  assert.equal(new Set(paths).size, 3);
  for (const filePath of paths) assert.equal(await realpath(filePath), filePath);

  const restoredServer = await startMissionServer({ ...serverOptions, databaseFilePath: restoredPath });
  activeServers.add(restoredServer);
  const restoredPage = await request(restoredServer.baseUrl, MISSION_PATH);
  assert.equal(restoredPage.statusCode, 200);
  const restoredStateResponse = await request(restoredServer.baseUrl, `${MISSION_REWARDS_API_PATH}/state`);
  assert.equal(restoredStateResponse.statusCode, 200);
  const restoredPayloadBeforeReview = bodyAs<RewardPayload>(restoredStateResponse);
  const expectedPetProgress = getPetProgress(child.id, restoredStateBeforeServer);
  assert.equal(restoredPayloadBeforeReview.persistence, 'sqlite');
  assert.equal(restoredPayloadBeforeReview.familyTimeZone, scope.familyTimeZone);
  assert.equal(restoredPayloadBeforeReview.children[0]?.approvedXp, 10);
  assert.deepEqual(
    restoredPayloadBeforeReview.children[0]?.petProgress,
    backupTimePayload.children[0]?.petProgress,
  );
  assert.deepEqual(restoredPayloadBeforeReview.children[0]?.petProgress, expectedPetProgress);
  assert.deepEqual(restoredPayloadBeforeReview.rewardState, backupState);

  const stateBeforeRejectedReview = databaseSnapshot(restoredPath);
  const staleSessionResponse = await requestAsBrowser(
    restoredServer.baseUrl,
    parentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/session`,
  );
  assert.equal(staleSessionResponse.statusCode, 200);
  assert.equal(bodyAs<RewardPayload>(staleSessionResponse).authenticated, false);
  assert.equal(parentBrowser.cookies.has('mission_parent_session'), false);
  const unauthenticatedReview = await requestAsBrowser(
    restoredServer.baseUrl,
    parentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    { submissionId: retryAttemptTwo.id, decision: 'approved' },
  );
  assert.equal(unauthenticatedReview.statusCode, 401);
  assert.deepEqual(databaseSnapshot(restoredPath), stateBeforeRejectedReview);

  const restoredParentBrowser = await openBrowser(restoredServer.baseUrl);
  const restoredLogin = await login(restoredServer.baseUrl, restoredParentBrowser);
  assert.equal(restoredLogin.statusCode, 200);
  assert.equal(bodyAs<RewardPayload>(restoredLogin).parentId, credentialConfig.parentId);
  const authorizedRetry = await requestAsBrowser(
    restoredServer.baseUrl,
    restoredParentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    {
      submissionId: retryAttemptTwo.id,
      decision: 'needs_retry',
      householdId: 'forged-household',
      parentId: 'forged-parent',
      reviewerId: 'forged-reviewer',
      familyTimeZone: 'UTC',
    },
  );
  assert.equal(authorizedRetry.statusCode, 200);
  const authorizedRetryPayload = bodyAs<RewardPayload>(authorizedRetry);
  const restoredAttemptTwo = submissionFor(authorizedRetryPayload.rewardState, 'bright-teeth', 2);
  assert.equal(restoredAttemptTwo?.status, 'needs_retry');
  assert.equal(restoredAttemptTwo?.reviewerId, credentialConfig.parentId);
  assert.equal(authorizedRetryPayload.familyTimeZone, scope.familyTimeZone);
  assert.equal(authorizedRetryPayload.children[0]?.approvedXp, 10);
  assert.equal(authorizedRetryPayload.rewardState.rewards.length, 1);

  const petBeforeRepeatApproval = authorizedRetryPayload.children[0]?.petProgress;
  const repeatedApproval = await requestAsBrowser(
    restoredServer.baseUrl,
    restoredParentBrowser,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    {
      submissionId: firstSubmission.id,
      decision: 'approved',
      householdId: 'forged-household',
      parentId: 'forged-parent',
      reviewerId: 'forged-reviewer',
    },
  );
  assert.equal(repeatedApproval.statusCode, 200);
  const repeatedPayload = bodyAs<RewardPayload>(repeatedApproval);
  assert.equal(repeatedPayload.children[0]?.approvedXp, 10);
  assert.deepEqual(repeatedPayload.children[0]?.petProgress, petBeforeRepeatApproval);
  assert.equal(repeatedPayload.rewardState.rewards.length, 1);
  const finalRestoredState = readRewardState(restoredPath);
  const finalRestoredSnapshot = databaseSnapshot(restoredPath);
  assert.equal(finalRestoredSnapshot.submissions.approved, 1);
  assert.equal(finalRestoredSnapshot.submissions.needs_retry, 2);
  assert.equal(finalRestoredSnapshot.rewards.total, 1);
  assert.equal(finalRestoredSnapshot.rewards.uniqueDailyTotal, 1);
  assert.equal(finalRestoredSnapshot.rewards.xp, 10);
  assert.deepEqual(getPetProgress(child.id, finalRestoredState), expectedPetProgress);
  assert.deepEqual(databaseSnapshot(sourcePath), sourceSnapshotBeforeBackup);

  await closeServer(sourceServer);
  activeServers.delete(sourceServer);
  await closeServer(restoredServer);
  activeServers.delete(restoredServer);
  assert.equal(sourceServer.server.listening, false);
  assert.equal(restoredServer.server.listening, false);

  t.diagnostic(`Recovery evidence ${JSON.stringify({
    servers: {
      sourceStartedOnLoopback: sourceServer.baseUrl.startsWith('http://127.0.0.1:'),
      sourceAndRestoredStopped: !sourceServer.server.listening && !restoredServer.server.listening,
    },
    paths: { sourcePath, backupPath, restoredPath, distinct: new Set(paths).size === 3 },
    backup: {
      sha256: backupResult.fileIdentity.sha256,
      dataSha256: backupResult.dataSha256,
      pagesCopied: backupResult.pagesCopied,
      expectedBackupSha256PassedToRestore: true,
    },
    beforeBackup: {
      httpStatus: backupTimeHttpState.statusCode,
      approved: sourceSnapshotBeforeBackup.submissions.approved,
      pending: sourceSnapshotBeforeBackup.submissions.pending,
      needsRetry: sourceSnapshotBeforeBackup.submissions.needs_retry,
      rewardCount: sourceSnapshotBeforeBackup.rewards.total,
      totalXp: sourceSnapshotBeforeBackup.rewards.xp,
      attempts: sourceSnapshotBeforeBackup.attempts,
    },
    snapshots: {
      source: sourceSnapshotBeforeBackup,
      backup: backupSnapshot,
      restoredBeforeServer: restoredSnapshotBeforeServer,
      restoredAfterChecks: finalRestoredSnapshot,
      sourceFileUnchanged: sourceFileAfterBackupRestore.sha256 === sourceFileBeforeBackup.sha256,
    },
    petProgress: {
      restoredBeforeReview: expectedPetProgress,
      restoredAfterDuplicateApproval: getPetProgress(child.id, finalRestoredState),
    },
    access: {
      staleSessionAuthenticatedAfterRestore: false,
      unauthenticatedReviewStatus: unauthenticatedReview.statusCode,
      unauthenticatedReviewLeftDatabaseUnchanged: true,
      reloginStatus: restoredLogin.statusCode,
      trustedReviewerIdAfterForgedBody: restoredAttemptTwo?.reviewerId,
      trustedTimeZoneAfterForgedBody: authorizedRetryPayload.familyTimeZone,
    },
    idempotency: {
      repeatedApprovalStatus: repeatedApproval.statusCode,
      rewardCountBeforeAndAfter: [backupSnapshot.rewards.total, finalRestoredSnapshot.rewards.total],
      uniqueDailyRewardsBeforeAndAfter: [backupSnapshot.rewards.uniqueDailyTotal, finalRestoredSnapshot.rewards.uniqueDailyTotal],
      totalXpBeforeAndAfter: [backupSnapshot.rewards.xp, finalRestoredSnapshot.rewards.xp],
      progressUnchanged: JSON.stringify(petBeforeRepeatApproval) === JSON.stringify(repeatedPayload.children[0]?.petProgress),
    },
  })}`);
});
