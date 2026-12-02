import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  MISSION_EXPORT_PATH,
  MISSION_PARENT_AUTH_API_PATH,
  MISSION_REWARDS_DEMO_API_PATH,
  MISSION_PATH,
  startMissionServer,
} from '../src/mission-flow/mission-server.js';
import { createLocalParentPasswordHash } from '../src/mission-flow/local-parent-verifier.js';
import { createInitialMissionState } from '../src/mission-flow/mission.js';
import { getPetProgress, type PetProgress } from '../src/mission-flow/pet-progression.js';
import {
  createMissionRewardState,
  type MissionRewardRecord,
  type MissionRewardState,
  type MissionSubmission,
} from '../src/mission-flow/mission-rewards.js';

type Submission = MissionSubmission;
type Reward = MissionRewardRecord;

interface DemoPayload {
  readonly mode: string;
  readonly localDate: string;
  readonly children: readonly {
    readonly id: string;
    readonly approvedXp: number;
    readonly petProgress: PetProgress;
  }[];
  readonly rewardState: MissionRewardState;
  readonly error?: string;
}

interface HttpResult {
  readonly statusCode: number;
  readonly contentType: string;
  readonly body: string;
  readonly setCookies: readonly string[];
}

const request = (
  url: string,
  method = 'GET',
  input?: unknown,
  path?: string,
  extraHeaders: Readonly<Record<string, string>> = {},
): Promise<HttpResult> => new Promise((resolve, reject) => {
  const target = path === undefined ? url : new URL(path, url).toString();
  const body = input === undefined ? undefined : JSON.stringify(input);
  const outgoing = http.request(target, {
    method,
    headers: {
      ...(body === undefined ? {} : {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
      }),
      ...(method === 'POST' ? { origin: new URL(target).origin } : {}),
      ...extraHeaders,
    },
  }, (response) => {
    const chunks: Buffer[] = [];
    response.on('data', (chunk: Buffer) => chunks.push(chunk));
    response.on('end', () => {
      const contentTypeHeader = response.headers['content-type'];
      const setCookieHeader = response.headers['set-cookie'];
      resolve({
        statusCode: response.statusCode ?? 0,
        contentType: Array.isArray(contentTypeHeader) ? contentTypeHeader.join(', ') : contentTypeHeader ?? '',
        body: Buffer.concat(chunks).toString('utf8'),
        setCookies: setCookieHeader ?? [],
      });
    });
  });
  outgoing.on('error', reject);
  if (body !== undefined) outgoing.write(body);
  outgoing.end();
});

const getDemo = async (baseUrl: string): Promise<DemoPayload> => {
  const response = await request(baseUrl, 'GET', undefined, `${MISSION_REWARDS_DEMO_API_PATH}/state`);
  assert.equal(response.statusCode, 200);
  assert.match(response.contentType, /application\/json/);
  return JSON.parse(response.body) as DemoPayload;
};

const csrfByBaseUrl = new Map<string, Readonly<{ token: string; cookie: string }>>();

const getDemoCsrf = async (baseUrl: string): Promise<Readonly<{ token: string; cookie: string }>> => {
  const existing = csrfByBaseUrl.get(baseUrl);
  if (existing !== undefined) return existing;
  const response = await request(baseUrl, 'GET', undefined, `${MISSION_PARENT_AUTH_API_PATH}/session`);
  assert.equal(response.statusCode, 200);
  const payload = JSON.parse(response.body) as { csrfToken: string };
  const value = { token: payload.csrfToken, cookie: `mission_csrf=${payload.csrfToken}` };
  csrfByBaseUrl.set(baseUrl, value);
  return value;
};

const postDemo = async (baseUrl: string, route: 'submit' | 'review', input: unknown) => {
  const csrf = await getDemoCsrf(baseUrl);
  const response = await request(baseUrl, 'POST', input, `${MISSION_REWARDS_DEMO_API_PATH}/${route}`, {
    cookie: csrf.cookie,
    'x-csrf-token': csrf.token,
  });
  return { ...response, payload: JSON.parse(response.body) as DemoPayload };
};

const startServerForTest = async (
  t: { after(callback: () => void | Promise<void>): void },
  initialDemoRewardState?: MissionRewardState,
) => {
  const started = await startMissionServer({
    port: 0,
    enableDemoOnlyMode: true,
    ...(initialDemoRewardState === undefined ? {} : { initialDemoRewardState }),
  });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));
  return started;
};

const findSubmission = (payload: DemoPayload, childId: string, missionId: string): Submission | undefined =>
  payload.rewardState.submissions
    .filter((submission) => submission.childId === childId && submission.missionId === missionId)
    .sort((left, right) => right.attempt - left.attempt)[0];

const childXp = (payload: DemoPayload, childId: string): number =>
  payload.children.find((child) => child.id === childId)?.approvedXp ?? -1;

const childProgress = (payload: DemoPayload, childId: string): PetProgress | undefined =>
  payload.children.find((child) => child.id === childId)?.petProgress;

test('demo-only mode cannot replace an explicitly configured local parent verifier', async () => {
  await assert.rejects(startMissionServer({
    enableDemoOnlyMode: true,
    localParentCredentialConfig: {
      parentId: 'synthetic-demo-parent',
      householdId: 'synthetic-demo-household',
      passwordHash: await createLocalParentPasswordHash('synthetic demo separation password'),
    },
  }), /Demo-only mode cannot be combined with trusted parent authentication/);
});

const makeSeedRewardState = (childId: string, xp: number): MissionRewardState => {
  const base = createMissionRewardState('Asia/Taipei');
  const missionId = 'synthetic-level-seed';
  const localDate = '2026-11-16';
  const submissionId = 'synthetic-level-seed-submission';
  const submittedAt = '2026-11-16T10:00:00.000Z';
  const submission: MissionSubmission = {
    id: submissionId,
    childId,
    missionId,
    missionTitle: 'synthetic-level-seed',
    localDate,
    xp,
    attempt: 1,
    status: 'approved',
    submittedAt,
    reviewedAt: submittedAt,
    reviewerId: 'synthetic-parent',
  };
  const reward: MissionRewardRecord = {
    id: `mission-reward:${JSON.stringify([childId, missionId, localDate])}`,
    childId,
    missionId,
    missionTitle: submission.missionTitle,
    localDate,
    xp,
    submissionId,
    approvedAt: submittedAt,
  };
  return { ...base, submissions: [submission], rewards: [reward] };
};

test('Mission page keeps the legacy checklist, editor, and PDF while showing the six-year-old demo tasks', async (t) => {
  const started = await startServerForTest(t);
  const response = await request(started.baseUrl, 'GET', undefined, MISSION_PATH);
  assert.equal(response.statusCode, 200);
  assert.match(response.body, /data-testid="mission-adventure"/);
  assert.match(response.body, /小小冒險家/);
  assert.match(response.body, /六歲生活任務/);
  assert.match(response.body, /模擬家長確認（僅展示）/);
  assert.match(response.body, /data-testid="demo-child-select"/);
  assert.match(response.body, /mission-reward-list/);
  assert.match(response.body, /data-testid="pet-progress-card"/);
  assert.match(response.body, /class="pet-progress-host" data-testid="pet-progress-card"/);
  assert.match(response.body, /<div class="pet-card" data-testid="pet-progress"/);
  assert.match(response.body, /data-testid="pet-progress"/);
  assert.match(response.body, /data-testid="pet-level"/);
  assert.match(response.body, /role="progressbar" aria-label="小龍升級進度"/);
  assert.match(response.body, /petStageForLevel/);
  assert.match(response.body, /level >= 5/);
  assert.match(response.body, /level >= 3/);
  assert.match(response.body, /探險小龍/);
  assert.match(response.body, /成長小龍/);
  assert.match(response.body, /小龍寶寶/);
  for (const field of ['totalXp', 'level', 'xpInCurrentLevel', 'xpNeededForNextLevel', 'progressPercent']) {
    assert.match(response.body, new RegExp('progress\\.' + field));
  }
  assert.match(response.body, /\.editor-delete, \.reward-button \{ min-height: 44px/);
  assert.match(response.body, /@media \(max-width: 520px\)/);
  assert.match(response.body, /body \{ min-width: 0; \}/);
  assert.match(response.body, /body \{ margin: 0; min-width: 320px/);
  assert.match(response.body, /\.page \{ width: min\(calc\(100% - 1rem\), 70rem\)/);
  assert.match(response.body, /\.pet-card \{ grid-template-columns: 1fr/);
  assert.match(response.body, /\.mission-card \{ grid-template-columns: 1fr/);
  assert.match(response.body, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(response.body, /updatedChild\.petProgress\.level > previousLevel/);
  assert.match(response.body, /太棒了！/);
  assert.doesNotMatch(response.body, /失去小龍|小龍死亡|扣除 XP|負 XP|懲罰/);
  assert.match(response.body, /鞋子回家/);
  assert.match(response.body, /牙齒亮晶晶/);
  assert.match(response.body, /玩具回基地/);
  assert.match(response.body, /書包小隊長/);
  assert.match(response.body, /故事時間/);
  assert.match(response.body, /"xp":10/);
  assert.match(response.body, /"xp":15/);
  assert.match(response.body, /data-testid="mission-add"/);
  assert.match(response.body, /data-testid="mission-editor"/);
  assert.match(response.body, /data-testid="mission-export-pdf"/);
  assert.match(response.body, /\/mission\/export\.pdf/);
  const initialMarkup = response.body.slice(0, response.body.indexOf('<script>'));
  assert.equal((initialMarkup.match(/<article class="mission-card/g) ?? []).length, 9);
  assert.doesNotMatch(response.body, /localStorage|sessionStorage|indexedDB|parentPin/i);
  assert.doesNotMatch(response.body, /type="password"/);

  const pdf = await request(started.baseUrl, 'POST', createInitialMissionState(), MISSION_EXPORT_PATH);
  assert.equal(pdf.statusCode, 200);
  assert.match(pdf.contentType, /application\/pdf/);
  assert.ok(pdf.body.length > 1000);
});

test('Child submission stays pending until demo review, approval is idempotent, children are isolated, and reload reads the same store', async (t) => {
  const started = await startServerForTest(t);
  const initial = await getDemo(started.baseUrl);
  assert.equal(initial.mode, 'demo-only');
  assert.equal(childXp(initial, 'demo-child-a'), 0);
  assert.equal(childXp(initial, 'demo-child-b'), 0);
  assert.deepEqual(childProgress(initial, 'demo-child-a'), getPetProgress('demo-child-a', initial.rewardState));
  assert.deepEqual(childProgress(initial, 'demo-child-b'), getPetProgress('demo-child-b', initial.rewardState));
  assert.equal(childProgress(initial, 'demo-child-a')?.level, 1);
  assert.equal(childProgress(initial, 'demo-child-a')?.totalXp, childXp(initial, 'demo-child-a'));
  assert.equal(initial.rewardState.rewards.length, 0);

  const submission = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'shoes-home',
  });
  assert.equal(submission.statusCode, 200);
  assert.equal(submission.payload.mode, 'demo-only');
  assert.equal(findSubmission(submission.payload, 'demo-child-a', 'shoes-home')?.status, 'pending');
  assert.equal(submission.payload.rewardState.rewards.length, 0);
  assert.equal(childXp(submission.payload, 'demo-child-a'), 0);
  assert.deepEqual(childProgress(submission.payload, 'demo-child-a'), getPetProgress('demo-child-a', submission.payload.rewardState));
  assert.equal(childProgress(submission.payload, 'demo-child-a')?.level, 1);

  const pendingId = findSubmission(submission.payload, 'demo-child-a', 'shoes-home')?.id;
  assert.ok(pendingId);
  const reloadedPage = await request(started.baseUrl, 'GET', undefined, MISSION_PATH);
  assert.equal(reloadedPage.statusCode, 200);
  const afterReload = await getDemo(started.baseUrl);
  assert.equal(findSubmission(afterReload, 'demo-child-a', 'shoes-home')?.status, 'pending');
  assert.equal(childXp(afterReload, 'demo-child-a'), 0);
  assert.deepEqual(childProgress(afterReload, 'demo-child-a'), childProgress(submission.payload, 'demo-child-a'));

  const approval = await postDemo(started.baseUrl, 'review', {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(approval.statusCode, 200);
  assert.equal(findSubmission(approval.payload, 'demo-child-a', 'shoes-home')?.status, 'approved');
  assert.deepEqual(approval.payload.rewardState.rewards.map(({ childId, missionId, xp }) => [childId, missionId, xp]), [
    ['demo-child-a', 'shoes-home', 10],
  ]);
  assert.equal(childXp(approval.payload, 'demo-child-a'), 10);
  assert.deepEqual(childProgress(approval.payload, 'demo-child-a'), getPetProgress('demo-child-a', approval.payload.rewardState));

  const repeatedApproval = await postDemo(started.baseUrl, 'review', {
    submissionId: pendingId,
    decision: 'approved',
  });
  assert.equal(repeatedApproval.statusCode, 200);
  assert.equal(repeatedApproval.payload.rewardState.rewards.length, 1);
  assert.equal(childXp(repeatedApproval.payload, 'demo-child-a'), 10);
  assert.deepEqual(childProgress(repeatedApproval.payload, 'demo-child-a'), childProgress(approval.payload, 'demo-child-a'));

  const childBSubmission = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-b',
    missionId: 'shoes-home',
  });
  const childBPending = findSubmission(childBSubmission.payload, 'demo-child-b', 'shoes-home');
  assert.equal(childBSubmission.statusCode, 200);
  assert.equal(childBPending?.status, 'pending');
  assert.ok(childBPending);
  const childBApproval = await postDemo(started.baseUrl, 'review', {
    submissionId: childBPending.id,
    decision: 'approved',
  });
  assert.equal(childBApproval.statusCode, 200);
  assert.equal(childXp(childBApproval.payload, 'demo-child-a'), 10);
  assert.equal(childXp(childBApproval.payload, 'demo-child-b'), 10);
  assert.deepEqual(childProgress(childBApproval.payload, 'demo-child-a'), getPetProgress('demo-child-a', childBApproval.payload.rewardState));
  assert.deepEqual(childProgress(childBApproval.payload, 'demo-child-b'), getPetProgress('demo-child-b', childBApproval.payload.rewardState));
  assert.equal(childProgress(childBApproval.payload, 'demo-child-a')?.totalXp, 10);
  assert.equal(childProgress(childBApproval.payload, 'demo-child-b')?.totalXp, 10);
  assert.equal(childBApproval.payload.rewardState.rewards.length, 2);

  const afterFinalReloadPage = await request(started.baseUrl, 'GET', undefined, MISSION_PATH);
  assert.equal(afterFinalReloadPage.statusCode, 200);
  const afterFinalReload = await getDemo(started.baseUrl);
  assert.equal(findSubmission(afterFinalReload, 'demo-child-a', 'shoes-home')?.status, 'approved');
  assert.equal(findSubmission(afterFinalReload, 'demo-child-b', 'shoes-home')?.status, 'approved');
  assert.equal(afterFinalReload.rewardState.rewards.length, 2);
  assert.deepEqual(childProgress(afterFinalReload, 'demo-child-a'), childProgress(childBApproval.payload, 'demo-child-a'));
  assert.deepEqual(childProgress(afterFinalReload, 'demo-child-b'), childProgress(childBApproval.payload, 'demo-child-b'));
});

test('approval crossing a PET-03 boundary updates pet progress from the same reward ledger', async (t) => {
  const seed = makeSeedRewardState('demo-child-a', 130);
  const started = await startServerForTest(t, seed);
  const initial = await getDemo(started.baseUrl);
  assert.deepEqual(childProgress(initial, 'demo-child-a'), getPetProgress('demo-child-a', seed));
  assert.equal(childProgress(initial, 'demo-child-a')?.level, 2);

  const pending = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'shoes-home',
  });
  const pendingSubmission = findSubmission(pending.payload, 'demo-child-a', 'shoes-home');
  assert.ok(pendingSubmission);
  assert.equal(childProgress(pending.payload, 'demo-child-a')?.totalXp, 130);
  assert.equal(childProgress(pending.payload, 'demo-child-a')?.level, 2);

  const approved = await postDemo(started.baseUrl, 'review', {
    submissionId: pendingSubmission.id,
    decision: 'approved',
  });
  const progress = childProgress(approved.payload, 'demo-child-a');
  assert.deepEqual(progress, getPetProgress('demo-child-a', approved.payload.rewardState));
  assert.equal(progress?.totalXp, 140);
  assert.equal(progress?.level, 3);
  assert.equal(progress?.xpInCurrentLevel, 0);
  assert.equal(progress?.xpNeededForNextLevel, 70);
  assert.equal(progress?.progressPercent, 0);

  const page = await request(started.baseUrl, 'GET', undefined, MISSION_PATH);
  assert.match(page.body, /level >= 3/);
  assert.match(page.body, /updatedChild\.petProgress\.level > previousLevel/);
  assert.match(page.body, /太棒了！/);
});

test('needs_retry does not change existing XP, permits attempt two, and still enforces one daily reward', async (t) => {
  const started = await startServerForTest(t);
  let payload = await getDemo(started.baseUrl);

  const firstTask = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'shoes-home',
  });
  const firstPending = findSubmission(firstTask.payload, 'demo-child-a', 'shoes-home');
  assert.ok(firstPending);
  const firstApproval = await postDemo(started.baseUrl, 'review', {
    submissionId: firstPending.id,
    decision: 'approved',
  });
  payload = firstApproval.payload;
  assert.equal(childXp(payload, 'demo-child-a'), 10);

  const retryTask = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'bright-teeth',
  });
  const retryPending = findSubmission(retryTask.payload, 'demo-child-a', 'bright-teeth');
  assert.ok(retryPending);
  const needsRetry = await postDemo(started.baseUrl, 'review', {
    submissionId: retryPending.id,
    decision: 'needs_retry',
  });
  assert.equal(findSubmission(needsRetry.payload, 'demo-child-a', 'bright-teeth')?.status, 'needs_retry');
  assert.equal(needsRetry.payload.rewardState.rewards.length, 1);
  assert.equal(childXp(needsRetry.payload, 'demo-child-a'), 10);
  assert.deepEqual(childProgress(needsRetry.payload, 'demo-child-a'), childProgress(payload, 'demo-child-a'));

  const resubmission = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'bright-teeth',
  });
  const secondAttempt = findSubmission(resubmission.payload, 'demo-child-a', 'bright-teeth');
  assert.equal(resubmission.statusCode, 200);
  assert.equal(secondAttempt?.attempt, 2);
  assert.equal(secondAttempt?.status, 'pending');
  assert.ok(secondAttempt);

  const secondApproval = await postDemo(started.baseUrl, 'review', {
    submissionId: secondAttempt.id,
    decision: 'approved',
  });
  assert.equal(secondApproval.payload.rewardState.rewards.length, 2);
  assert.equal(childXp(secondApproval.payload, 'demo-child-a'), 20);
  assert.deepEqual(secondApproval.payload.rewardState.rewards.map(({ missionId, xp }) => [missionId, xp]), [
    ['shoes-home', 10],
    ['bright-teeth', 10],
  ]);

  const duplicateDailySubmission = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'bright-teeth',
  });
  assert.equal(duplicateDailySubmission.statusCode, 409);
  assert.equal(duplicateDailySubmission.payload.rewardState.rewards.length, 2);
  assert.equal(childXp(duplicateDailySubmission.payload, 'demo-child-a'), 20);
  payload = await getDemo(started.baseUrl);
  assert.equal(payload.rewardState.rewards.length, 2);
});

test('demo HTTP boundary rejects unknown children, legacy mission ids, and non-demo write routes', async (t) => {
  const started = await startServerForTest(t);
  const fakeChild = await postDemo(started.baseUrl, 'submit', {
    childId: 'real-family-child',
    missionId: 'shoes-home',
  });
  assert.equal(fakeChild.statusCode, 400);

  const legacyMission = await postDemo(started.baseUrl, 'submit', {
    childId: 'demo-child-a',
    missionId: 'mission-1',
  });
  assert.equal(legacyMission.statusCode, 400);

  const nonDemoWrite = await request(started.baseUrl, 'POST', { childId: 'demo-child-a' }, '/mission/api/v1/rewards');
  assert.equal(nonDemoWrite.statusCode, 405);
  const state = await getDemo(started.baseUrl);
  assert.equal(state.rewardState.submissions.length, 0);
  assert.equal(state.rewardState.rewards.length, 0);
});
