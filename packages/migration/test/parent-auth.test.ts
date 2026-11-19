import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import * as http from 'node:http';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_REWARDS_API_PATH,
  MISSION_REWARDS_DEMO_API_PATH,
  createMissionServer,
  startMissionServer,
  type MissionServerChild,
  type StartedMissionServer,
} from '../src/mission-flow/mission-server.js';
import {
  createLocalParentPasswordHash,
  type LocalParentCredentialConfig,
} from '../src/mission-flow/local-parent-verifier.js';
import {
  MISSION_CSRF_COOKIE_NAME,
  ParentAuthService,
  PARENT_SESSION_COOKIE_NAME,
} from '../src/mission-flow/parent-auth.js';
import {
  type MissionRewardState,
} from '../src/mission-flow/mission-rewards.js';

interface HttpResult {
  readonly statusCode: number;
  readonly headers: http.IncomingHttpHeaders;
  readonly body: string;
}

interface RewardPayload {
  readonly mode: string;
  readonly familyTimeZone: string;
  readonly persistence: 'sqlite' | 'session-only';
  readonly children: readonly { readonly id: string; readonly approvedXp: number }[];
  readonly rewardState: MissionRewardState;
  readonly error?: string;
}

class TestBrowser {
  readonly cookies = new Map<string, string>();
  csrfToken = '';
}

const children: readonly MissionServerChild[] = [
  { id: 'child-a', name: '合成孩子 A', householdId: 'household-a' },
  { id: 'child-b', name: '合成孩子 B', householdId: 'household-b' },
];

const parentVerifier = async (credentials: unknown): Promise<unknown> => {
  if (typeof credentials !== 'object' || credentials === null || Array.isArray(credentials)) return null;
  const input = credentials as Record<string, unknown>;
  if (input.username === 'synthetic-parent-a' && input.password === 'synthetic-secret-a') {
    return { parentId: 'verified-parent-a', householdId: 'household-a' };
  }
  if (input.username === 'synthetic-parent-b' && input.password === 'synthetic-secret-b') {
    return { parentId: 'verified-parent-b', householdId: 'household-b' };
  }
  return null;
};

const request = (
  baseUrl: string,
  path: string,
  method = 'GET',
  input?: unknown,
  extraHeaders: Readonly<Record<string, string>> = {},
  includeOrigin = true,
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
      ...(method === 'POST' && includeOrigin ? { origin: target.origin } : {}),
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

const addResponseCookies = (browser: TestBrowser, response: HttpResult): void => {
  const setCookies = response.headers['set-cookie'] ?? [];
  for (const setCookie of setCookies) {
    const [pair] = setCookie.split(';', 1);
    const separator = pair?.indexOf('=') ?? -1;
    if (pair === undefined || separator < 0) continue;
    const name = pair.slice(0, separator);
    const value = pair.slice(separator + 1);
    if (/;\s*max-age=0/i.test(setCookie)) browser.cookies.delete(name);
    else browser.cookies.set(name, value);
  }
}

const cookieHeader = (browser: TestBrowser): string =>
  [...browser.cookies].map(([name, value]) => `${name}=${value}`).join('; ');

const headersFor = (browser: TestBrowser, overrides: Readonly<Record<string, string>> = {}) => ({
  ...(browser.cookies.size === 0 ? {} : { cookie: cookieHeader(browser) }),
  ...(browser.csrfToken.length === 0 ? {} : { 'x-csrf-token': browser.csrfToken }),
  ...overrides,
});

const openBrowser = async (baseUrl: string): Promise<TestBrowser> => {
  const browser = new TestBrowser();
  const response = await request(baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/session`);
  assert.equal(response.statusCode, 200);
  addResponseCookies(browser, response);
  browser.csrfToken = bodyAs<{ csrfToken: string }>(response).csrfToken;
  return browser;
};

const postWithCsrf = (
  baseUrl: string,
  browser: TestBrowser,
  path: string,
  input: unknown,
  overrides: Readonly<Record<string, string>> = {},
  includeOrigin = true,
) => request(baseUrl, path, 'POST', input, headersFor(browser, overrides), includeOrigin);

const login = async (
  baseUrl: string,
  browser: TestBrowser,
  username = 'synthetic-parent-a',
  password = 'synthetic-secret-a',
) => {
  const response = await postWithCsrf(baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/login`, {
    credentials: { username, password },
  });
  addResponseCookies(browser, response);
  const payload = bodyAs<{ csrfToken?: string }>(response);
  if (payload.csrfToken !== undefined) browser.csrfToken = payload.csrfToken;
  return response;
};

const submitChildTask = async (baseUrl: string, browser: TestBrowser, childId = 'child-a') => {
  const response = await postWithCsrf(baseUrl, browser, `${MISSION_REWARDS_API_PATH}/submit`, {
    childId,
    missionId: 'shoes-home',
  });
  return { response, payload: bodyAs<RewardPayload>(response) };
};

const getRewards = async (baseUrl: string, browser?: TestBrowser): Promise<RewardPayload> => {
  const response = await request(baseUrl, `${MISSION_REWARDS_API_PATH}/state`, 'GET', undefined,
    browser === undefined ? {} : headersFor(browser));
  assert.equal(response.statusCode, 200);
  return bodyAs<RewardPayload>(response);
};

const startTestServer = async (
  t: { after(callback: () => void | Promise<void>): void },
  options: Parameters<typeof startMissionServer>[0] = {},
  verifierConfigured = true,
): Promise<StartedMissionServer> => {
  const defaultParentAuth = verifierConfigured ? { verifyCredentials: parentVerifier } : undefined;
  const started = await startMissionServer({
    port: 0,
    householdId: 'household-a',
    children,
    ...(defaultParentAuth === undefined ? {} : { parentAuth: defaultParentAuth }),
    ...options,
    databaseFilePath: options.databaseFilePath ?? createTestDatabasePath(),
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));
  return started;
};

const persistentTestRoot = process.env.FP2_MISSION_PERSISTENT_TEST_ROOT;
const createTestDatabasePath = (): string => {
  const configuredRoot = persistentTestRoot?.trim();
  const parentRoot = configuredRoot === undefined || configuredRoot.length === 0
    ? tmpdir()
    : configuredRoot;
  mkdirSync(parentRoot, { recursive: true });
  return join(mkdtempSync(join(parentRoot, 'parent-auth-db-')), 'mission.sqlite');
};

const submissionId = (payload: RewardPayload, childId: string): string => {
  const result = payload.rewardState.submissions.find((item) => item.childId === childId && item.status === 'pending');
  assert.ok(result);
  return result.id;
};

test('server sessions use random tokens, rotate on login, expire, and revoke immediately', async () => {
  let now = Date.UTC(2026, 10, 18, 0, 0, 0);
  const auth = new ParentAuthService({
    verifyCredentials: async (credentials) => credentials === 'synthetic credential'
      ? { parentId: 'trusted-parent', householdId: 'trusted-household' }
      : null,
    sessionTtlMs: 60_000,
    now: () => now,
  });
  const first = await auth.login('synthetic credential', '127.0.0.1');
  assert.equal(first.ok, true);
  if (!first.ok) return;
  assert.equal(Buffer.from(first.sessionToken, 'base64url').length, 32);
  assert.equal(Buffer.from(first.csrfToken, 'base64url').length, 32);
  assert.notEqual(first.sessionToken, first.csrfToken);
  assert.deepEqual(auth.getSession(first.sessionToken), {
    parentId: 'trusted-parent',
    householdId: 'trusted-household',
    sessionId: first.context.sessionId,
    expiresAt: new Date(now + 60_000).toISOString(),
  });

  const rotated = await auth.login('synthetic credential', '127.0.0.1', first.sessionToken);
  assert.equal(rotated.ok, true);
  if (!rotated.ok) return;
  assert.notEqual(rotated.sessionToken, first.sessionToken);
  assert.equal(auth.getSession(first.sessionToken), null);
  assert.ok(auth.getSession(rotated.sessionToken));

  now += 60_001;
  assert.equal(auth.getSession(rotated.sessionToken), null);
  auth.revokeSession(rotated.sessionToken);
  assert.equal(auth.getSessionCsrfToken(rotated.sessionToken), null);
});

test('login throttling remains active for the full lockout interval', async () => {
  let now = 0;
  let verifierCalls = 0;
  const auth = new ParentAuthService({
    verifyCredentials: async () => {
      verifierCalls += 1;
      return null;
    },
    now: () => now,
  });
  const expectReason = async (credential: string, expected: string) => {
    const result = await auth.login(credential, '127.0.0.1');
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.reason, expected);
  };
  await expectReason('bad synthetic credential', 'invalid');
  now = 14 * 60 * 1000;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await expectReason('bad synthetic credential', 'invalid');
  }
  await expectReason('bad synthetic credential', 'rate-limited');
  const callsAtLockout = verifierCalls;
  now = 16 * 60 * 1000;
  await expectReason('synthetic valid credential', 'rate-limited');
  assert.equal(verifierCalls, callsAtLockout);
});

test('unauthenticated approval is rejected without changing the XP ledger', async (t) => {
  const started = await startTestServer(t);
  const browser = await openBrowser(started.baseUrl);
  const submitted = await submitChildTask(started.baseUrl, browser);
  assert.equal(submitted.response.statusCode, 200);
  const pendingId = submissionId(submitted.payload, 'child-a');
  const before = await getRewards(started.baseUrl);

  const rejected = await request(started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST', {
    submissionId: pendingId,
    decision: 'approved',
    reviewerId: 'forged-reviewer',
    parentId: 'forged-parent',
    householdId: 'household-a',
  });
  const after = await getRewards(started.baseUrl);
  assert.equal(rejected.statusCode, 401);
  assert.equal(before.rewardState.rewards.length, 0);
  assert.equal(after.rewardState.rewards.length, 0);
  assert.equal(after.rewardState.submissions.find(({ id }) => id === pendingId)?.status, 'pending');
});

test('verified parent approves with the server identity and repeated approval awards XP once', async (t) => {
  const started = await startTestServer(t);
  const page = await request(started.baseUrl, '/mission');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /data-testid="parent-mode-open"/);
  assert.match(page.body, /data-testid="parent-auth-panel" hidden/);
  assert.match(page.body, /data-testid="parent-login-form" method="post" action="\/mission"/);
  assert.match(page.body, /name="username" type="text"/);
  assert.match(page.body, /name="password" type="password"/);
  const browser = await openBrowser(started.baseUrl);
  const submitted = await submitChildTask(started.baseUrl, browser);
  const pendingId = submissionId(submitted.payload, 'child-a');
  const signedIn = await login(started.baseUrl, browser);
  assert.equal(signedIn.statusCode, 200);
  const sessionCookie = signedIn.headers['set-cookie']?.find((cookie) => cookie.startsWith(`${PARENT_SESSION_COOKIE_NAME}=`));
  const csrfCookie = signedIn.headers['set-cookie']?.find((cookie) => cookie.startsWith(`${MISSION_CSRF_COOKIE_NAME}=`));
  assert.match(sessionCookie ?? '', /HttpOnly/);
  assert.match(sessionCookie ?? '', /SameSite=Strict/);
  assert.match(sessionCookie ?? '', /Path=\//);
  assert.ok(csrfCookie);
  assert.equal(signedIn.body.includes('synthetic-secret-a'), false);
  assert.equal(signedIn.body.includes(browser.cookies.get(PARENT_SESSION_COOKIE_NAME) ?? ''), false);

  const approved = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
    reviewerId: 'forged-reviewer',
    parentId: 'forged-parent',
    householdId: 'household-b',
    childId: 'child-b',
  });
  assert.equal(approved.statusCode, 200);
  const approvedPayload = bodyAs<RewardPayload>(approved);
  assert.equal(approvedPayload.mode, 'local-parent-auth');
  assert.equal(approvedPayload.rewardState.submissions.find(({ id }) => id === pendingId)?.reviewerId, 'verified-parent-a');
  assert.equal(approvedPayload.rewardState.rewards.length, 1);
  assert.equal(approvedPayload.children.find(({ id }) => id === 'child-a')?.approvedXp, 10);

  const repeated = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(repeated.statusCode, 200);
  assert.equal(bodyAs<RewardPayload>(repeated).rewardState.rewards.length, 1);
});

test('trusted local credentials drive the HTTP parent workflow and remain isolated from demo review', async (t) => {
  const password = 'synthetic local parent password';
  const localParentCredentialConfig: LocalParentCredentialConfig = {
    parentId: 'host-parent-a',
    householdId: 'household-a',
    passwordHash: await createLocalParentPasswordHash(password),
  };
  assert.throws(() => createMissionServer({
    localParentCredentialConfig,
    parentAuth: { verifyCredentials: parentVerifier },
  }), /either local parent credentials or a host verifier/);
  assert.throws(() => createMissionServer({
    localParentCredentialConfig,
    enableDemoOnlyMode: true,
  }), /Demo-only mode cannot be combined/);

  const started = await startTestServer(t, {
    localParentCredentialConfig,
  }, false);
  const browser = await openBrowser(started.baseUrl);
  const shoes = await submitChildTask(started.baseUrl, browser);
  assert.equal(shoes.response.statusCode, 200);
  const shoesPendingId = submissionId(shoes.payload, 'child-a');
  const teeth = await postWithCsrf(started.baseUrl, browser, `${MISSION_REWARDS_API_PATH}/submit`, {
    childId: 'child-a',
    missionId: 'bright-teeth',
  });
  assert.equal(teeth.statusCode, 200);
  const teethPendingId = bodyAs<RewardPayload>(teeth).rewardState.submissions
    .find(({ childId, missionId }) => childId === 'child-a' && missionId === 'bright-teeth')?.id;
  assert.ok(teethPendingId);
  const beforeLoginFailures = await getRewards(started.baseUrl, browser);

  const wrongPassword = await login(started.baseUrl, browser, 'forged-parent', 'wrong synthetic password');
  assert.equal(wrongPassword.statusCode, 401);
  const emptyPassword = await login(started.baseUrl, browser, 'forged-parent', '');
  assert.equal(emptyPassword.statusCode, 401);
  assert.equal(browser.cookies.has(PARENT_SESSION_COOKIE_NAME), false);
  const anonymousSession = await request(started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/session`, 'GET', undefined,
    headersFor(browser));
  assert.equal(anonymousSession.statusCode, 200);
  assert.equal(bodyAs<{ authenticated: boolean }>(anonymousSession).authenticated, false);
  addResponseCookies(browser, anonymousSession);
  browser.csrfToken = bodyAs<{ csrfToken: string }>(anonymousSession).csrfToken;

  const unauthenticatedApproval = await postWithCsrf(
    started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`,
    { submissionId: shoesPendingId, decision: 'approved' },
  );
  const unauthenticatedRetry = await postWithCsrf(
    started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`,
    { submissionId: teethPendingId, decision: 'needs_retry' },
  );
  assert.equal(unauthenticatedApproval.statusCode, 401);
  assert.equal(unauthenticatedRetry.statusCode, 401);

  const demoBypass = await postWithCsrf(started.baseUrl, browser, `${MISSION_REWARDS_DEMO_API_PATH}/review`, {
    submissionId: shoesPendingId,
    decision: 'approved',
  });
  assert.equal(demoBypass.statusCode, 404);
  assert.deepEqual((await getRewards(started.baseUrl, browser)).rewardState, beforeLoginFailures.rewardState);

  const signedIn = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/login`, {
    credentials: {
      username: 'ignored synthetic username',
      password,
      parentId: 'forged-parent',
      householdId: 'household-b',
      reviewerId: 'forged-reviewer',
    },
  });
  assert.equal(signedIn.statusCode, 200);
  addResponseCookies(browser, signedIn);
  browser.csrfToken = bodyAs<{ csrfToken: string }>(signedIn).csrfToken;
  const session = await request(started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/session`, 'GET', undefined,
    headersFor(browser));
  assert.equal(session.statusCode, 200);
  const sessionPayload = bodyAs<{ authenticated: boolean; parentId?: string }>(session);
  assert.equal(sessionPayload.authenticated, true);
  assert.equal(sessionPayload.parentId, 'host-parent-a');
  addResponseCookies(browser, session);
  browser.csrfToken = bodyAs<{ csrfToken: string }>(session).csrfToken;

  const parentAView = await getRewards(started.baseUrl, browser);
  assert.deepEqual(parentAView.children.map(({ id }) => id), ['child-a']);
  assert.equal(parentAView.rewardState.submissions.some(({ childId }) => childId === 'child-b'), false);
  const approved = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: shoesPendingId,
    decision: 'approved',
    parentId: 'forged-parent',
    householdId: 'household-b',
    reviewerId: 'forged-reviewer',
    childId: 'child-b',
  });
  assert.equal(approved.statusCode, 200);
  const approvedPayload = bodyAs<RewardPayload>(approved);
  assert.equal(approvedPayload.rewardState.submissions.find(({ id }) => id === shoesPendingId)?.status, 'approved');
  assert.equal(approvedPayload.rewardState.submissions.find(({ id }) => id === shoesPendingId)?.reviewerId, 'host-parent-a');
  assert.equal(approvedPayload.rewardState.rewards.length, 1);
  assert.equal(approvedPayload.children.find(({ id }) => id === 'child-a')?.approvedXp, 10);
  const repeatedApproval = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: shoesPendingId,
    decision: 'approved',
  });
  assert.equal(repeatedApproval.statusCode, 200);
  assert.equal(bodyAs<RewardPayload>(repeatedApproval).rewardState.rewards.length, 1);
  assert.equal(bodyAs<RewardPayload>(repeatedApproval).children.find(({ id }) => id === 'child-a')?.approvedXp, 10);

  const needsRetry = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: teethPendingId,
    decision: 'needs_retry',
    reviewerId: 'forged-reviewer',
  });
  assert.equal(needsRetry.statusCode, 200);
  const retriedPayload = bodyAs<RewardPayload>(needsRetry);
  assert.equal(retriedPayload.rewardState.submissions.find(({ id }) => id === teethPendingId)?.status, 'needs_retry');
  assert.equal(retriedPayload.rewardState.submissions.find(({ id }) => id === teethPendingId)?.reviewerId, 'host-parent-a');
  assert.equal(retriedPayload.rewardState.rewards.length, 1);
  assert.equal(retriedPayload.children.find(({ id }) => id === 'child-a')?.approvedXp, 10);
});

test('malformed local credentials keep login and review fail closed over HTTP', async (t) => {
  const invalidConfig = {
    parentId: 'synthetic-parent',
    householdId: 'household-a',
    passwordHash: {} as LocalParentCredentialConfig['passwordHash'],
  };
  const started = await startTestServer(t, { localParentCredentialConfig: invalidConfig }, false);
  const browser = await openBrowser(started.baseUrl);
  const failedLogin = await login(started.baseUrl, browser, 'synthetic-parent', 'synthetic password');
  assert.equal(failedLogin.statusCode, 503);
  assert.equal(browser.cookies.has(PARENT_SESSION_COOKIE_NAME), false);
  const pending = await submitChildTask(started.baseUrl, browser);
  assert.equal(pending.response.statusCode, 200);
  const pendingId = submissionId(pending.payload, 'child-a');
  const before = await getRewards(started.baseUrl);
  const failedReview = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(failedReview.statusCode, 503);
  const after = await getRewards(started.baseUrl);
  assert.deepEqual(after.rewardState, before.rewardState);
  assert.equal(after.rewardState.submissions.find(({ id }) => id === pendingId)?.status, 'pending');
  assert.equal(after.rewardState.rewards.length, 0);
});

test('forged, expired, logged-out, and rotated session cookies cannot approve', async (t) => {
  let now = Date.now();
  const started = await startTestServer(t, { parentAuth: { verifyCredentials: parentVerifier, now: () => now, sessionTtlMs: 60_000 } });
  const browser = await openBrowser(started.baseUrl);
  const submitted = await submitChildTask(started.baseUrl, browser);
  const pendingId = submissionId(submitted.payload, 'child-a');
  await login(started.baseUrl, browser);
  const oldSession = browser.cookies.get(PARENT_SESSION_COOKIE_NAME);
  const oldCsrf = browser.cookies.get(MISSION_CSRF_COOKIE_NAME);
  assert.ok(oldSession);
  assert.ok(oldCsrf);

  const forgedBrowser = new TestBrowser();
  forgedBrowser.cookies.set(PARENT_SESSION_COOKIE_NAME, 'A'.repeat(43));
  forgedBrowser.cookies.set(MISSION_CSRF_COOKIE_NAME, oldCsrf);
  forgedBrowser.csrfToken = oldCsrf;
  const forged = await postWithCsrf(started.baseUrl, forgedBrowser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(forged.statusCode, 401);

  const rotated = await login(started.baseUrl, browser);
  assert.equal(rotated.statusCode, 200);
  const newSession = browser.cookies.get(PARENT_SESSION_COOKIE_NAME);
  assert.ok(newSession);
  assert.notEqual(newSession, oldSession);
  const oldCookieBrowser = new TestBrowser();
  oldCookieBrowser.cookies.set(PARENT_SESSION_COOKIE_NAME, oldSession);
  oldCookieBrowser.cookies.set(MISSION_CSRF_COOKIE_NAME, oldCsrf);
  oldCookieBrowser.csrfToken = oldCsrf;
  const rotatedOut = await postWithCsrf(started.baseUrl, oldCookieBrowser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(rotatedOut.statusCode, 401);

  now += 60_001;
  const expired = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(expired.statusCode, 401);
  const afterExpiry = await getRewards(started.baseUrl);
  assert.equal(afterExpiry.rewardState.rewards.length, 0);

  const refreshed = await openBrowser(started.baseUrl);
  await login(started.baseUrl, refreshed);
  const logoutSession = refreshed.cookies.get(PARENT_SESSION_COOKIE_NAME);
  const logoutCsrf = refreshed.cookies.get(MISSION_CSRF_COOKIE_NAME);
  assert.ok(logoutSession);
  assert.ok(logoutCsrf);
  const logout = await postWithCsrf(started.baseUrl, refreshed, `${MISSION_PARENT_AUTH_API_PATH}/logout`, {});
  assert.equal(logout.statusCode, 200);
  const afterLogout = await postWithCsrf(started.baseUrl, refreshed, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(afterLogout.statusCode, 401);
  const revokedBrowser = new TestBrowser();
  revokedBrowser.cookies.set(PARENT_SESSION_COOKIE_NAME, logoutSession);
  revokedBrowser.cookies.set(MISSION_CSRF_COOKIE_NAME, logoutCsrf);
  revokedBrowser.csrfToken = logoutCsrf;
  const revoked = await postWithCsrf(started.baseUrl, revokedBrowser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(revoked.statusCode, 401);
});

test('Origin, Host, CSRF, and repeated login failures are enforced', async (t) => {
  const started = await startTestServer(t);
  const browser = await openBrowser(started.baseUrl);
  const submitted = await submitChildTask(started.baseUrl, browser);
  const pendingId = submissionId(submitted.payload, 'child-a');
  const credentials = { credentials: { username: 'synthetic-parent-a', password: 'synthetic-secret-a' } };
  const wrongLoginOrigin = await postWithCsrf(
    started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/login`, credentials,
    { origin: 'https://attacker.invalid' },
  );
  assert.equal(wrongLoginOrigin.statusCode, 403);
  const missingLoginOrigin = await request(
    started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/login`, 'POST', credentials,
    headersFor(browser), false,
  );
  assert.equal(missingLoginOrigin.statusCode, 403);
  const missingLoginCsrf = await request(
    started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/login`, 'POST', credentials,
    { cookie: cookieHeader(browser) },
  );
  assert.equal(missingLoginCsrf.statusCode, 403);
  const wrongLoginCsrf = await postWithCsrf(
    started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/login`, credentials,
    { 'x-csrf-token': 'wrong-proof' },
  );
  assert.equal(wrongLoginCsrf.statusCode, 403);
  const signedIn = await login(started.baseUrl, browser);
  assert.equal(signedIn.statusCode, 200);

  const wrongOrigin = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  }, { origin: 'https://attacker.invalid' });
  assert.equal(wrongOrigin.statusCode, 403);
  const missingOrigin = await request(started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/review`, 'POST', {
    submissionId: pendingId,
    decision: 'approved',
  }, headersFor(browser), false);
  assert.equal(missingOrigin.statusCode, 403);
  const wrongHost = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  }, { host: 'attacker.invalid' });
  assert.equal(wrongHost.statusCode, 403);
  const wrongCsrf = await postWithCsrf(started.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  }, { 'x-csrf-token': 'wrong-proof' });
  assert.equal(wrongCsrf.statusCode, 403);
  const stateAfterDenials = await getRewards(started.baseUrl);
  assert.equal(stateAfterDenials.rewardState.rewards.length, 0);

  const badLoginBrowser = await openBrowser(started.baseUrl);
  let lastStatus = 0;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const badLogin = await login(started.baseUrl, badLoginBrowser, 'synthetic-parent-a', 'wrong synthetic secret');
    lastStatus = badLogin.statusCode;
    assert.equal(badLogin.body.includes('wrong synthetic secret'), false);
    if (lastStatus !== 429) {
      const refreshed = await request(started.baseUrl, `${MISSION_PARENT_AUTH_API_PATH}/session`);
      addResponseCookies(badLoginBrowser, refreshed);
      badLoginBrowser.csrfToken = bodyAs<{ csrfToken: string }>(refreshed).csrfToken;
    }
  }
  assert.equal(lastStatus, 429);

  const secureServer = await startTestServer(t, { secureCookies: true });
  const secureBrowser = await openBrowser(secureServer.baseUrl);
  const secureLogin = await login(secureServer.baseUrl, secureBrowser);
  assert.equal(secureLogin.statusCode, 200);
  assert.match(secureLogin.headers['set-cookie']?.find((cookie) => cookie.startsWith(`${PARENT_SESSION_COOKIE_NAME}=`)) ?? '', /; Secure/);
});

test('household scope comes from the verified parent and trusted child mapping', async (t) => {
  const started = await startTestServer(t, {
    households: [
      { householdId: 'household-a', familyTimeZone: 'Asia/Taipei' },
      { householdId: 'household-b', familyTimeZone: 'America/Los_Angeles' },
    ],
  });
  const childPage = await request(started.baseUrl, '/mission');
  assert.equal(childPage.statusCode, 200);
  assert.match(childPage.body, /合成孩子 A/);
  assert.doesNotMatch(childPage.body, /合成孩子 B|child-b/);
  const browserA = await openBrowser(started.baseUrl);
  await login(started.baseUrl, browserA);
  const crossHouseholdSubmit = await postWithCsrf(
    started.baseUrl, browserA, `${MISSION_REWARDS_API_PATH}/submit`,
    { childId: 'child-b', missionId: 'shoes-home' },
  );
  assert.equal(crossHouseholdSubmit.statusCode, 400);

  const browserB = await openBrowser(started.baseUrl);
  const parentBLogin = await login(
    started.baseUrl, browserB, 'synthetic-parent-b', 'synthetic-secret-b',
  );
  assert.equal(parentBLogin.statusCode, 200);
  const pendingResponse = await postWithCsrf(
    started.baseUrl, browserB, `${MISSION_REWARDS_API_PATH}/submit`,
    { childId: 'child-b', missionId: 'shoes-home' },
  );
  assert.equal(pendingResponse.statusCode, 200);
  const pendingPayload = bodyAs<RewardPayload>(pendingResponse);
  assert.deepEqual(pendingPayload.children.map(({ id }) => id), ['child-b']);
  assert.equal(pendingPayload.familyTimeZone, 'America/Los_Angeles');
  const pendingB = submissionId(pendingPayload, 'child-b');

  const forged = await postWithCsrf(started.baseUrl, browserA, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingB,
    decision: 'approved',
    householdId: 'household-a',
    parentId: 'verified-parent-b',
    reviewerId: 'verified-parent-b',
    childId: 'child-a',
  });
  assert.equal(forged.statusCode, 404);
  const parentAView = await getRewards(started.baseUrl, browserA);
  assert.equal(parentAView.rewardState.submissions.some(({ childId }) => childId === 'child-b'), false);
  assert.equal(parentAView.rewardState.rewards.length, 0);

  const parentBView = await getRewards(started.baseUrl, browserB);
  assert.deepEqual(parentBView.children.map(({ id }) => id), ['child-b']);
  assert.equal(parentBView.familyTimeZone, 'America/Los_Angeles');
  assert.equal(parentBView.rewardState.submissions.some(({ id }) => id === pendingB), true);
  assert.equal(parentBView.rewardState.submissions.some(({ childId }) => childId === 'child-a'), false);
});

test('missing verifier fails closed and the server refuses a non-loopback listener', async (t) => {
  const noVerifier = await startTestServer(t, {}, false);
  const page = await request(noVerifier.baseUrl, '/mission');
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /家長驗證尚未設定，核准功能已關閉/);
  assert.match(page.body, /data-testid="parent-auth-panel" hidden/);
  assert.doesNotMatch(page.body, /type="password"/);
  const disabledDemo = await request(noVerifier.baseUrl, '/mission/api/demo/state');
  assert.equal(disabledDemo.statusCode, 404);
  const browser = await openBrowser(noVerifier.baseUrl);
  const loginResponse = await login(noVerifier.baseUrl, browser);
  assert.equal(loginResponse.statusCode, 503);
  const pending = await submitChildTask(noVerifier.baseUrl, browser);
  assert.equal(pending.response.statusCode, 200);
  const pendingId = submissionId(pending.payload, 'child-a');
  const approval = await postWithCsrf(noVerifier.baseUrl, browser, `${MISSION_PARENT_AUTH_API_PATH}/review`, {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(approval.statusCode, 503);
  const after = await getRewards(noVerifier.baseUrl);
  assert.equal(after.rewardState.rewards.length, 0);
  assert.equal(after.rewardState.submissions.find(({ id }) => id === pendingId)?.status, 'pending');

  await assert.rejects(startMissionServer({ host: '0.0.0.0', port: 0 }), /loopback host/);
  const unboundServer = createMissionServer();
  assert.throws(() => unboundServer.listen(0, '0.0.0.0'), /loopback host/);
});
