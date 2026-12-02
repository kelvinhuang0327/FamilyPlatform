import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { join, resolve } from 'node:path';
import {
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_REWARDS_API_PATH,
  MISSION_REWARDS_DEMO_API_PATH,
  MISSION_PATH,
  createMissionServer,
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

const configuredEvidenceParent = process.env.FP2_MISSION_PERSISTENT_TEST_ROOT?.trim();
const requestedEvidenceParent = configuredEvidenceParent === undefined
  ? tmpdir()
  : resolve(configuredEvidenceParent);
mkdirSync(requestedEvidenceParent, { recursive: true, mode: 0o700 });
const evidenceParent = realpathSync(requestedEvidenceParent);
const evidenceRoot = mkdtempSync(join(evidenceParent, 'mission-persistent-integration-'));
chmodSync(evidenceRoot, 0o700);

const databasePath = (prefix: string): string => {
  mkdirSync(evidenceRoot, { recursive: true });
  return join(mkdtempSync(join(evidenceRoot, `${prefix}-`)), 'mission.sqlite');
};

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
  readonly error?: string;
  readonly code?: string;
}

const children: readonly MissionServerChild[] = [
  { id: 'child-a', name: '合成孩子 A', householdId: 'household-a' },
];

const request = (
  baseUrl: string,
  path: string,
  method = 'GET',
  input?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<HttpResult> => new Promise((resolve, reject) => {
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
    response.on('end', () => resolve({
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

const browserHeaders = (browser: Browser, extra: Readonly<Record<string, string>> = {}) => ({
  ...(browser.cookies.size === 0 ? {} : {
    cookie: [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
  }),
  ...(browser.csrfToken.length === 0 ? {} : { 'x-csrf-token': browser.csrfToken }),
  ...extra,
});

const requestAsBrowser = async (
  baseUrl: string,
  browser: Browser,
  path: string,
  method = 'GET',
  input?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<HttpResult> => {
  const response = await request(baseUrl, path, method, input, browserHeaders(browser, extraHeaders));
  syncBrowser(browser, response);
  return response;
};

const openBrowser = async (baseUrl: string): Promise<Browser> => {
  const browser: Browser = { cookies: new Map(), csrfToken: '' };
  const response = await requestAsBrowser(baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/session`);
  assert.equal(response.statusCode, 200);
  assert.equal(typeof bodyAs<{ csrfToken: unknown }>(response).csrfToken, 'string');
  return browser;
};

const login = (
  baseUrl: string,
  browser: Browser,
  password: string,
  username = 'synthetic-parent',
) => requestAsBrowser(
  baseUrl,
  browser,
  `${MISSION_PARENT_AUTH_API_PATH}/login`,
  'POST',
  { credentials: { username, password } },
);

const getRewardState = async (baseUrl: string, browser?: Browser) => {
  const response = browser === undefined
    ? await request(baseUrl, `${MISSION_REWARDS_API_PATH}/state`)
    : await requestAsBrowser(baseUrl, browser, `${MISSION_REWARDS_API_PATH}/state`);
  return { response, payload: response.statusCode === 200 ? bodyAs<RewardPayload>(response) : undefined };
};

const closeServer = async (started: StartedMissionServer): Promise<void> => new Promise((resolve, reject) => {
  started.server.close((error) => error === undefined ? resolve() : reject(error));
});

const readStateFromDb = (databaseFilePath: string, scope: MissionRewardScope): MissionRewardState => {
  const repository = new SqliteMissionRewardRepository(databaseFilePath);
  try {
    return repository.load(scope);
  } finally {
    repository.close();
  }
};

const databaseSnapshot = (databaseFilePath: string, householdIds: readonly string[]) => {
  const database = new DatabaseSync(databaseFilePath);
  try {
    return householdIds.map((householdId) => {
      const submissions = database.prepare(`
        SELECT COUNT(*) AS total,
               SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
               SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved,
               SUM(CASE WHEN status = 'needs_retry' THEN 1 ELSE 0 END) AS needs_retry
        FROM mission_submissions WHERE household_id = ?
      `).get(householdId) as Record<string, unknown>;
      const rewards = database.prepare(`
        SELECT COUNT(*) AS total, COUNT(DISTINCT reward_id) AS unique_total,
               COALESCE(SUM(xp), 0) AS xp
        FROM mission_rewards WHERE household_id = ?
      `).get(householdId) as Record<string, unknown>;
      return {
        householdId,
        submissions: Object.fromEntries(Object.entries(submissions).map(([key, value]) => [key, Number(value)])),
        rewards: Object.fromEntries(Object.entries(rewards).map(([key, value]) => [key, Number(value)])),
      };
    });
  } finally {
    database.close();
  }
};

const closeAfterTest = (t: { after(callback: () => void | Promise<void>): void }, getOpenServer: () => StartedMissionServer | undefined) => {
  t.after(async () => {
    const active = getOpenServer();
    if (active !== undefined) await closeServer(active);
  });
};

test('Mission pending and XP survive Server A, B, and C restarts with one durable reward', async (t) => {
  const dbFile = databasePath('ac1-ac3-restart');
  const password = 'synthetic parent password for persistence';
  const localParentCredentialConfig: LocalParentCredentialConfig = {
    parentId: 'trusted-parent-a',
    householdId: 'household-a',
    passwordHash: await createLocalParentPasswordHash(password),
  };
  const options = {
    host: '127.0.0.1',
    port: 0,
    databaseFilePath: dbFile,
    householdId: 'household-a',
    familyTimeZone: 'Asia/Taipei',
    children,
    localParentCredentialConfig,
  } as const;
  let activeServer: StartedMissionServer | undefined;
  closeAfterTest(t, () => activeServer);

  const serverA = await startMissionServer(options);
  activeServer = serverA;
  const page = await request(serverA.baseUrl, MISSION_PATH);
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /星星資料存放在本機伺服器 SQLite/);
  const childBrowserA = await openBrowser(serverA.baseUrl);
  const initial = await getRewardState(serverA.baseUrl, childBrowserA);
  assert.equal(initial.response.statusCode, 200);
  assert.equal(initial.payload?.persistence, 'sqlite');
  assert.equal(initial.payload?.children[0]?.approvedXp, 0);
  const submitA = await requestAsBrowser(
    serverA.baseUrl,
    childBrowserA,
    `${MISSION_REWARDS_API_PATH}/submit`,
    'POST',
    { childId: 'child-a', missionId: 'shoes-home' },
  );
  assert.equal(submitA.statusCode, 200);
  const pendingA = bodyAs<RewardPayload>(submitA);
  const pendingSubmission = pendingA.rewardState.submissions.find(({ childId, missionId }) =>
    childId === 'child-a' && missionId === 'shoes-home');
  assert.ok(pendingSubmission);
  assert.equal(pendingSubmission.status, 'pending');
  assert.equal(pendingSubmission.attempt, 1);
  assert.equal(pendingA.children[0]?.approvedXp, 0);
  const preRestartDbState = readStateFromDb(dbFile, { householdId: 'household-a', familyTimeZone: 'Asia/Taipei' });
  assert.equal(preRestartDbState.submissions.length, 1);
  assert.equal(preRestartDbState.rewards.length, 0);
  const preRestartDbSnapshot = databaseSnapshot(dbFile, ['household-a']);

  await closeServer(serverA);
  activeServer = undefined;

  const serverB = await startMissionServer(options);
  activeServer = serverB;
  const loadedB = await getRewardState(serverB.baseUrl);
  assert.equal(loadedB.response.statusCode, 200);
  assert.equal(loadedB.payload?.rewardState.submissions.length, 1);
  assert.equal(loadedB.payload?.rewardState.submissions[0]?.id, pendingSubmission.id);
  assert.equal(loadedB.payload?.rewardState.submissions[0]?.attempt, 1);
  assert.equal(loadedB.payload?.children[0]?.approvedXp, 0);
  const parentBrowserB = await openBrowser(serverB.baseUrl);
  const signedInB = await login(serverB.baseUrl, parentBrowserB, password);
  assert.equal(signedInB.statusCode, 200);
  const approvedB = await requestAsBrowser(
    serverB.baseUrl,
    parentBrowserB,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    {
      submissionId: pendingSubmission.id,
      decision: 'approved',
      householdId: 'forged-household',
      parentId: 'forged-parent',
      reviewerId: 'forged-reviewer',
      familyTimeZone: 'UTC',
    },
  );
  assert.equal(approvedB.statusCode, 200);
  const approvedPayloadB = bodyAs<RewardPayload>(approvedB);
  assert.equal(approvedPayloadB.rewardState.submissions[0]?.status, 'approved');
  assert.equal(approvedPayloadB.rewardState.submissions[0]?.reviewerId, 'trusted-parent-a');
  assert.equal(approvedPayloadB.rewardState.rewards.length, 1);
  assert.equal(approvedPayloadB.children[0]?.approvedXp, 10);
  const approvedStateB = readStateFromDb(dbFile, { householdId: 'household-a', familyTimeZone: 'Asia/Taipei' });
  assert.equal(getPetProgress('child-a', approvedStateB).totalXp, 10);
  assert.deepEqual(approvedPayloadB.children[0]?.petProgress, getPetProgress('child-a', approvedStateB));
  assert.deepEqual(databaseSnapshot(dbFile, ['household-a']), [{
    householdId: 'household-a',
    submissions: { total: 1, pending: 0, approved: 1, needs_retry: 0 },
    rewards: { total: 1, unique_total: 1, xp: 10 },
  }]);

  await closeServer(serverB);
  activeServer = undefined;

  const serverC = await startMissionServer(options);
  activeServer = serverC;
  const staleSession = await requestAsBrowser(
    serverC.baseUrl,
    parentBrowserB,
    `${MISSION_PARENT_AUTH_API_PATH}/session`,
  );
  assert.equal(staleSession.statusCode, 200);
  assert.equal(bodyAs<{ authenticated: boolean }>(staleSession).authenticated, false);
  assert.equal(parentBrowserB.cookies.has('mission_parent_session'), false);
  const loadedC = await getRewardState(serverC.baseUrl);
  assert.equal(loadedC.response.statusCode, 200);
  assert.equal(loadedC.payload?.children[0]?.approvedXp, 10);
  assert.deepEqual(loadedC.payload?.children[0]?.petProgress, getPetProgress('child-a', approvedStateB));
  assert.equal(loadedC.payload?.rewardState.rewards.length, 1);

  const parentBrowserC = await openBrowser(serverC.baseUrl);
  assert.equal((await login(serverC.baseUrl, parentBrowserC, password)).statusCode, 200);
  const repeatedReview = await requestAsBrowser(
    serverC.baseUrl,
    parentBrowserC,
    `${MISSION_PARENT_AUTH_API_PATH}/review`,
    'POST',
    { submissionId: pendingSubmission.id, decision: 'approved' },
  );
  assert.equal(repeatedReview.statusCode, 200);
  const repeatedPayload = bodyAs<RewardPayload>(repeatedReview);
  assert.equal(repeatedPayload.children[0]?.approvedXp, 10);
  assert.equal(repeatedPayload.rewardState.rewards.length, 1);
  assert.deepEqual(databaseSnapshot(dbFile, ['household-a']), [{
    householdId: 'household-a',
    submissions: { total: 1, pending: 0, approved: 1, needs_retry: 0 },
    rewards: { total: 1, unique_total: 1, xp: 10 },
  }]);
  t.diagnostic(`AC1-AC3 evidence ${JSON.stringify({
    serverA: { submit: submitA.statusCode, pending: pendingSubmission.status, attempt: pendingSubmission.attempt, xp: 0 },
    preRestartSqlite: preRestartDbSnapshot,
    serverB: { reload: loadedB.response.statusCode, approve: approvedB.statusCode, reviewerId: 'trusted-parent-a', rewardCount: 1, xp: 10 },
    serverC: { reload: loadedC.response.statusCode, expiredSessionAuthenticated: false, repeatApprove: repeatedReview.statusCode, rewardCount: 1, xp: 10, petProgress: loadedC.payload?.children[0]?.petProgress },
    sqlite: databaseSnapshot(dbFile, ['household-a']),
  })}`);
});

test('trusted sessions, CSRF boundaries, and SQLite scopes reject cross-household access', async (t) => {
  const dbFile = databasePath('ac4-ac5-security-scope');
  let now = Date.now();
  const multiHouseholdChildren: readonly MissionServerChild[] = [
    { id: 'child-a', name: '合成孩子 A', householdId: 'household-a' },
    { id: 'child-b', name: '合成孩子 B', householdId: 'household-b' },
  ];
  const verifyCredentials = async (credentials: unknown): Promise<unknown> => {
    if (typeof credentials !== 'object' || credentials === null || Array.isArray(credentials)) return null;
    const password = (credentials as Record<string, unknown>).password;
    if (password === 'synthetic-password-a') return { parentId: 'trusted-parent-a', householdId: 'household-a' };
    if (password === 'synthetic-password-b') return { parentId: 'trusted-parent-b', householdId: 'household-b' };
    return null;
  };
  const options = {
    host: '127.0.0.1',
    port: 0,
    databaseFilePath: dbFile,
    householdId: 'household-a',
    households: [
      { householdId: 'household-a', familyTimeZone: 'Asia/Taipei' },
      { householdId: 'household-b', familyTimeZone: 'America/Los_Angeles' },
    ],
    children: multiHouseholdChildren,
    parentAuth: { verifyCredentials, now: () => now, sessionTtlMs: 60_000 },
  } as const;
  let activeServer: StartedMissionServer | undefined;
  closeAfterTest(t, () => activeServer);
  const server = await startMissionServer(options);
  activeServer = server;

  const childBrowser = await openBrowser(server.baseUrl);
  const pendingAResponse = await requestAsBrowser(
    server.baseUrl, childBrowser, `${MISSION_REWARDS_API_PATH}/submit`, 'POST',
    { childId: 'child-a', missionId: 'shoes-home' },
  );
  assert.equal(pendingAResponse.statusCode, 200);
  const pendingA = bodyAs<RewardPayload>(pendingAResponse).rewardState.submissions[0];
  assert.ok(pendingA);

  const browserB = await openBrowser(server.baseUrl);
  assert.equal((await login(server.baseUrl, browserB, 'synthetic-password-b')).statusCode, 200);
  const pendingBResponse = await requestAsBrowser(
    server.baseUrl, browserB, `${MISSION_REWARDS_API_PATH}/submit`, 'POST',
    { childId: 'child-b', missionId: 'shoes-home' },
  );
  assert.equal(pendingBResponse.statusCode, 200);
  const pendingB = bodyAs<RewardPayload>(pendingBResponse).rewardState.submissions[0];
  assert.ok(pendingB);
  assert.equal(bodyAs<RewardPayload>(pendingBResponse).familyTimeZone, 'America/Los_Angeles');

  const browserA = await openBrowser(server.baseUrl);
  assert.equal((await login(server.baseUrl, browserA, 'synthetic-password-a')).statusCode, 200);
  const viewA = await getRewardState(server.baseUrl, browserA);
  assert.deepEqual(viewA.payload?.children.map(({ id }) => id), ['child-a']);
  assert.equal(viewA.payload?.rewardState.submissions.some(({ childId }) => childId === 'child-b'), false);
  const viewB = await getRewardState(server.baseUrl, browserB);
  assert.deepEqual(viewB.payload?.children.map(({ id }) => id), ['child-b']);
  assert.equal(viewB.payload?.rewardState.submissions.some(({ childId }) => childId === 'child-a'), false);

  const beforeRejectedRequests = databaseSnapshot(dbFile, ['household-a', 'household-b']);
  const anonymousReviewBrowser = await openBrowser(server.baseUrl);
  const unauthenticated = await requestAsBrowser(
    server.baseUrl, anonymousReviewBrowser, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' },
  );
  const wrongPasswordBrowser = await openBrowser(server.baseUrl);
  const wrongPassword = await login(server.baseUrl, wrongPasswordBrowser, 'wrong synthetic password');
  const forgedBrowser = await openBrowser(server.baseUrl);
  forgedBrowser.cookies.set('mission_parent_session', 'A'.repeat(43));
  const forgedCookie = await requestAsBrowser(
    server.baseUrl, forgedBrowser, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' },
  );
  const wrongOrigin = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' }, { origin: 'https://invalid.example' },
  );
  const wrongHost = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' }, { host: 'invalid.example' },
  );
  const wrongCsrf = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' }, { 'x-csrf-token': 'forged-csrf-token' },
  );
  const crossHouseholdSubmit = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_REWARDS_API_PATH}/submit`, 'POST',
    { childId: 'child-b', missionId: 'shoes-home', householdId: 'household-b' },
  );
  const crossHouseholdReview = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    {
      submissionId: pendingB.id,
      decision: 'approved',
      householdId: 'household-b',
      parentId: 'trusted-parent-b',
      reviewerId: 'trusted-parent-b',
      childId: 'child-b',
    },
  );
  const demoBypass = await requestAsBrowser(
    server.baseUrl, browserA, `${MISSION_REWARDS_DEMO_API_PATH}/review`, 'POST',
    { submissionId: pendingA.id, decision: 'approved' },
  );

  now += 60_001;
  const expiredSession = await requestAsBrowser(
    server.baseUrl, browserB, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pendingB.id, decision: 'approved' },
  );
  assert.deepEqual([
    unauthenticated.statusCode,
    wrongPassword.statusCode,
    forgedCookie.statusCode,
    wrongOrigin.statusCode,
    wrongHost.statusCode,
    wrongCsrf.statusCode,
    crossHouseholdSubmit.statusCode,
    crossHouseholdReview.statusCode,
    demoBypass.statusCode,
    expiredSession.statusCode,
  ], [401, 401, 401, 403, 403, 403, 400, 404, 404, 401]);
  const afterRejectedRequests = databaseSnapshot(dbFile, ['household-a', 'household-b']);
  assert.deepEqual(afterRejectedRequests, beforeRejectedRequests);

  const freshBrowserA = await openBrowser(server.baseUrl);
  assert.equal((await login(server.baseUrl, freshBrowserA, 'synthetic-password-a')).statusCode, 200);
  const trustedRetry = await requestAsBrowser(
    server.baseUrl, freshBrowserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    {
      submissionId: pendingA.id,
      decision: 'needs_retry',
      householdId: 'household-b',
      parentId: 'forged-parent',
      reviewerId: 'forged-reviewer',
      familyTimeZone: 'UTC',
    },
  );
  assert.equal(trustedRetry.statusCode, 200);
  const retryPayload = bodyAs<RewardPayload>(trustedRetry);
  assert.equal(retryPayload.rewardState.submissions.find(({ id }) => id === pendingA.id)?.status, 'needs_retry');
  assert.equal(retryPayload.rewardState.submissions.find(({ id }) => id === pendingA.id)?.reviewerId, 'trusted-parent-a');
  assert.equal(retryPayload.rewardState.rewards.length, 0);
  const attemptTwoResponse = await requestAsBrowser(
    server.baseUrl, freshBrowserA, `${MISSION_REWARDS_API_PATH}/submit`, 'POST',
    { childId: 'child-a', missionId: 'shoes-home' },
  );
  assert.equal(attemptTwoResponse.statusCode, 200);
  const attemptTwo = bodyAs<RewardPayload>(attemptTwoResponse).rewardState.submissions.find(({ childId, missionId, attempt }) =>
    childId === 'child-a' && missionId === 'shoes-home' && attempt === 2);
  assert.ok(attemptTwo);
  assert.equal(attemptTwo.status, 'pending');
  const approveAttemptTwo = await requestAsBrowser(
    server.baseUrl, freshBrowserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: attemptTwo.id, decision: 'approved' },
  );
  assert.equal(approveAttemptTwo.statusCode, 200);
  const attemptTwoPayload = bodyAs<RewardPayload>(approveAttemptTwo);
  assert.equal(attemptTwoPayload.rewardState.rewards.length, 1);
  assert.equal(attemptTwoPayload.children.find(({ id }) => id === 'child-a')?.approvedXp, 10);
  const logout = await requestAsBrowser(
    server.baseUrl, freshBrowserA, `${MISSION_PARENT_AUTH_API_PATH}/logout`, 'POST', {},
  );
  assert.equal(logout.statusCode, 200);
  const afterLogoutReview = await requestAsBrowser(
    server.baseUrl, freshBrowserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: attemptTwo.id, decision: 'approved' },
  );
  assert.equal(afterLogoutReview.statusCode, 401);
  const afterLogoutSnapshot = databaseSnapshot(dbFile, ['household-a', 'household-b']);
  assert.deepEqual(afterLogoutSnapshot, [{
    householdId: 'household-a',
    submissions: { total: 2, pending: 0, approved: 1, needs_retry: 1 },
    rewards: { total: 1, unique_total: 1, xp: 10 },
  }, {
    householdId: 'household-b',
    submissions: { total: 1, pending: 1, approved: 0, needs_retry: 0 },
    rewards: { total: 0, unique_total: 0, xp: 0 },
  }]);
  t.diagnostic(`AC4-AC5 evidence ${JSON.stringify({
    rejectedHttp: {
      unauthenticated: unauthenticated.statusCode,
      wrongPassword: wrongPassword.statusCode,
      forgedCookie: forgedCookie.statusCode,
      wrongOrigin: wrongOrigin.statusCode,
      wrongHost: wrongHost.statusCode,
      wrongCsrf: wrongCsrf.statusCode,
      crossHouseholdSubmit: crossHouseholdSubmit.statusCode,
      crossHouseholdReview: crossHouseholdReview.statusCode,
      demoBypass: demoBypass.statusCode,
      expiredSession: expiredSession.statusCode,
      afterLogoutReview: afterLogoutReview.statusCode,
    },
    authorizedNeedsRetry: { status: trustedRetry.statusCode, reviewerId: 'trusted-parent-a', xp: 0 },
    legalSameDayRetry: { attempt: attemptTwo.attempt, approvalStatus: approveAttemptTwo.statusCode, xp: 10 },
    beforeRejectedRequests,
    afterRejectedRequests,
    finalDatabase: afterLogoutSnapshot,
  })}`);
});

test('corrupt approved state fails closed without rebuilding or clearing SQLite', async (t) => {
  const dbFile = databasePath('ac6-corrupt-ledger');
  const password = 'synthetic parent password for corruption';
  const localParentCredentialConfig: LocalParentCredentialConfig = {
    parentId: 'trusted-parent-a',
    householdId: 'household-a',
    passwordHash: await createLocalParentPasswordHash(password),
  };
  const options = {
    host: '127.0.0.1',
    port: 0,
    databaseFilePath: dbFile,
    householdId: 'household-a',
    familyTimeZone: 'Asia/Taipei',
    children,
    localParentCredentialConfig,
  } as const;
  let activeServer: StartedMissionServer | undefined;
  closeAfterTest(t, () => activeServer);
  const serverA = await startMissionServer(options);
  activeServer = serverA;
  const browser = await openBrowser(serverA.baseUrl);
  const pendingResponse = await requestAsBrowser(
    serverA.baseUrl, browser, `${MISSION_REWARDS_API_PATH}/submit`, 'POST',
    { childId: 'child-a', missionId: 'shoes-home' },
  );
  const pending = bodyAs<RewardPayload>(pendingResponse).rewardState.submissions[0];
  assert.ok(pending);
  assert.equal((await login(serverA.baseUrl, browser, password)).statusCode, 200);
  const approved = await requestAsBrowser(
    serverA.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST',
    { submissionId: pending.id, decision: 'approved' },
  );
  assert.equal(approved.statusCode, 200);
  await closeServer(serverA);
  activeServer = undefined;

  const database = new DatabaseSync(dbFile);
  try {
    database.prepare('DELETE FROM mission_rewards WHERE household_id = ?').run('household-a');
  } finally {
    database.close();
  }
  const corruptSnapshot = databaseSnapshot(dbFile, ['household-a']);
  assert.deepEqual(corruptSnapshot, [{
    householdId: 'household-a',
    submissions: { total: 1, pending: 0, approved: 1, needs_retry: 0 },
    rewards: { total: 0, unique_total: 0, xp: 0 },
  }]);

  const serverB = await startMissionServer(options);
  activeServer = serverB;
  const failedRead = await request(serverB.baseUrl, `${MISSION_REWARDS_API_PATH}/state`);
  assert.equal(failedRead.statusCode, 503);
  assert.equal(bodyAs<RewardPayload>(failedRead).code, 'MISSION_STATE_UNAVAILABLE');
  assert.equal(failedRead.body.includes('child-a'), false);
  assert.deepEqual(databaseSnapshot(dbFile, ['household-a']), corruptSnapshot);
  t.diagnostic(`AC6 evidence ${JSON.stringify({
    approvalStatus: approved.statusCode,
    corruptSnapshot,
    restartedReadStatus: failedRead.statusCode,
    safeErrorCode: bodyAs<RewardPayload>(failedRead).code,
    databaseAfterFailedRead: databaseSnapshot(dbFile, ['household-a']),
  })}`);
});

test('trusted mode requires a database path and session-only mode is labeled accurately', async (t) => {
  const passwordHash = await createLocalParentPasswordHash('synthetic parent password for configuration');
  const localParentCredentialConfig: LocalParentCredentialConfig = {
    parentId: 'trusted-parent-a',
    householdId: 'demo-household',
    passwordHash,
  };
  assert.throws(() => createMissionServer({ localParentCredentialConfig }), /explicit databaseFilePath/);
  assert.throws(() => createMissionServer({
    parentAuth: { verifyCredentials: async () => ({ parentId: 'trusted-parent-a', householdId: 'demo-household' }) },
  }), /explicit databaseFilePath/);

  let activeServer: StartedMissionServer | undefined;
  closeAfterTest(t, () => activeServer);
  const sessionOnly = await startMissionServer({ host: '127.0.0.1', port: 0 });
  activeServer = sessionOnly;
  const state = await getRewardState(sessionOnly.baseUrl);
  assert.equal(state.response.statusCode, 200);
  assert.equal(state.payload?.persistence, 'session-only');
  assert.equal(state.payload?.mode, 'local-parent-auth');
  const page = await request(sessionOnly.baseUrl, MISSION_PATH);
  assert.match(page.body, /星星資料留在本機伺服器記憶體/);
  const demoReview = await request(
    sessionOnly.baseUrl,
    `${MISSION_REWARDS_DEMO_API_PATH}/review`,
    'POST',
    { submissionId: 'synthetic-none', decision: 'approved' },
  );
  assert.equal(demoReview.statusCode, 404);
  t.diagnostic('AC7 evidence trusted-without-path=REJECTED; no-verifier persistence=session-only; trusted demo route=404');
});
