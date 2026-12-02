import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DEFAULT_MISSION_REWARDS,
  DEMO_ONLY_REVIEW_MODE,
  getChildMissionXp,
  getFamilyLocalDate,
  getMissionSubmission,
  LocalMissionRewardStore,
  MISSION_REWARD_STORAGE_KEY,
  migratePersistedMissionRewardStore,
  type MissionStorageAdapter,
  reviewMissionSubmissionDemoOnly,
  submitMissionForReview,
  createMissionRewardState,
} from '../src/mission-flow/mission-rewards.js';

class MemoryStorage implements MissionStorageAdapter {
  readonly #values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.#values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.#values.set(key, value);
  }
}

const approve = (state: ReturnType<typeof createMissionRewardState>, submissionId: string, reviewedAt: string) =>
  reviewMissionSubmissionDemoOnly(state, {
    submissionId,
    decision: 'approved',
    reviewedAt,
    reviewerId: 'synthetic-parent',
    reviewMode: DEMO_ONLY_REVIEW_MODE,
  });

test('default child missions retain the requested titles and XP values', () => {
  assert.deepEqual(DEFAULT_MISSION_REWARDS.map(({ title, xp }) => [title, xp]), [
    ['鞋子回家', 10],
    ['牙齒亮晶晶', 10],
    ['玩具回基地', 15],
    ['書包小隊長', 15],
    ['故事時間', 10],
  ]);
});

test('submission waits for review and does not award XP', () => {
  const initial = createMissionRewardState('Asia/Taipei');
  const submitted = submitMissionForReview(initial, {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });

  assert.equal(submitted.submissions[0]?.status, 'pending');
  assert.equal(submitted.rewards.length, 0);
  assert.equal(getChildMissionXp(submitted, 'kid-a'), 0);
});

test('approval adds one ledger reward and repeated approval or submission is idempotent', () => {
  const submitted = submitMissionForReview(createMissionRewardState('Asia/Taipei'), {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submissionId = submitted.submissions[0]?.id;
  assert.ok(submissionId);

  const approved = approve(submitted, submissionId, '2026-11-17T10:05:00.000Z');
  const reviewedAgain = approve(approved, submissionId, '2026-11-17T10:06:00.000Z');
  const submittedAgain = submitMissionForReview(approved, {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T11:00:00.000Z',
  });

  assert.equal(approved.submissions[0]?.status, 'approved');
  assert.equal(approved.rewards.length, 1);
  assert.equal(approved.rewards[0]?.xp, 10);
  assert.equal(getChildMissionXp(approved, 'kid-a'), 10);
  assert.equal(reviewedAgain, approved);
  assert.equal(submittedAgain, approved);
});

test('retry does not add or remove XP and a later approved attempt awards only once', () => {
  let state = createMissionRewardState('Asia/Taipei');
  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-16T15:00:00.000Z',
  });
  const priorDaySubmission = state.submissions[0];
  assert.ok(priorDaySubmission);
  state = approve(state, priorDaySubmission.id, '2026-11-16T15:05:00.000Z');
  assert.equal(getChildMissionXp(state, 'kid-a'), 10);

  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'toys-to-base',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const retrySubmission = state.submissions.at(-1);
  assert.ok(retrySubmission);
  state = reviewMissionSubmissionDemoOnly(state, {
    submissionId: retrySubmission.id,
    decision: 'needs_retry',
    reviewedAt: '2026-11-17T10:05:00.000Z',
    reviewerId: 'synthetic-parent',
    reviewMode: DEMO_ONLY_REVIEW_MODE,
    retryNote: '再把積木放進盒子裡',
  });
  assert.equal(getChildMissionXp(state, 'kid-a'), 10);
  assert.equal(state.rewards.length, 1);

  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'toys-to-base',
    submittedAt: '2026-11-17T10:10:00.000Z',
  });
  const resubmission = state.submissions.at(-1);
  assert.ok(resubmission);
  assert.equal(resubmission.attempt, 2);
  assert.equal(resubmission.status, 'pending');
  state = approve(state, resubmission.id, '2026-11-17T10:15:00.000Z');
  state = approve(state, resubmission.id, '2026-11-17T10:16:00.000Z');

  assert.equal(getChildMissionXp(state, 'kid-a'), 25);
  assert.equal(state.rewards.filter((reward) => reward.missionId === 'toys-to-base').length, 1);
});

test('XP and daily reward keys are isolated by child', () => {
  let state = createMissionRewardState('Asia/Taipei');
  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'bright-teeth',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  state = submitMissionForReview(state, {
    childId: 'kid-b',
    missionId: 'bright-teeth',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const first = state.submissions[0];
  const second = state.submissions[1];
  assert.ok(first);
  assert.ok(second);
  state = approve(state, first.id, '2026-11-17T10:05:00.000Z');
  state = approve(state, second.id, '2026-11-17T10:06:00.000Z');

  assert.equal(getChildMissionXp(state, 'kid-a'), 10);
  assert.equal(getChildMissionXp(state, 'kid-b'), 10);
  assert.equal(getChildMissionXp(state, 'kid-c'), 0);
  assert.notEqual(state.rewards[0]?.id, state.rewards[1]?.id);
});

test('family-local date crosses midnight independently of UTC date', () => {
  const beforeMidnight = '2026-11-17T15:59:00.000Z';
  const afterMidnight = '2026-11-17T16:01:00.000Z';
  assert.equal(getFamilyLocalDate(beforeMidnight, 'Asia/Taipei'), '2026-11-17');
  assert.equal(getFamilyLocalDate(afterMidnight, 'Asia/Taipei'), '2026-11-18');
  assert.equal(getFamilyLocalDate(afterMidnight, 'UTC'), '2026-11-17');
  assert.throws(() => getFamilyLocalDate('2026-11-17T16:01:00', 'Asia/Taipei'), /time-zone offset/);

  let state = createMissionRewardState('Asia/Taipei');
  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'story-time',
    submittedAt: beforeMidnight,
  });
  state = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'story-time',
    submittedAt: afterMidnight,
  });
  assert.equal(state.submissions.length, 2);
  assert.deepEqual(state.submissions.map(({ localDate }) => localDate), ['2026-11-17', '2026-11-18']);
});

test('reload through a new store instance preserves pending and approved records', () => {
  const storage = new MemoryStorage();
  const firstRun = new LocalMissionRewardStore(storage, 'Asia/Taipei');
  const pending = firstRun.submit({
    childId: 'kid-a',
    missionId: 'backpack-captain',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  assert.ok(pending);
  assert.equal(pending.state.missionRewardState.submissions[0]?.status, 'pending');

  const afterRefresh = new LocalMissionRewardStore(storage, 'Asia/Taipei');
  const restoredPending = afterRefresh.load();
  assert.ok(restoredPending);
  assert.equal(restoredPending.state.missionRewardState.submissions[0]?.status, 'pending');
  assert.equal(getChildMissionXp(restoredPending.state.missionRewardState, 'kid-a'), 0);

  const submissionId = restoredPending.state.missionRewardState.submissions[0]?.id;
  assert.ok(submissionId);
  const approved = afterRefresh.review({
    submissionId,
    decision: 'approved',
    reviewedAt: '2026-11-17T10:05:00.000Z',
    reviewerId: 'synthetic-parent',
    reviewMode: DEMO_ONLY_REVIEW_MODE,
  });
  assert.ok(approved);
  const secondRefresh = new LocalMissionRewardStore(storage, 'Asia/Taipei').load();
  assert.ok(secondRefresh);
  assert.equal(secondRefresh.state.missionRewardState.submissions[0]?.status, 'approved');
  assert.equal(getChildMissionXp(secondRefresh.state.missionRewardState, 'kid-a'), 15);
});

test('synthetic Zustand v0 migration preserves profiles, missions, stars, stickers, streaks, and weekly progress', () => {
  const legacyState = {
    children: [{ id: 'synthetic-kid', name: '測試孩子' }],
    missions: [{ id: 'legacy-mission', completed: true }],
    stars: { 'synthetic-kid': 7 },
    stickers: { 'synthetic-kid': ['🌟'] },
    streak: { 'synthetic-kid': 4 },
    weeklyProgress: { 'synthetic-kid': { completed: 3, total: 5 } },
    futureLegacyField: { keep: true },
  };
  const migrated = migratePersistedMissionRewardStore({ version: 0, state: legacyState }, 'Asia/Taipei');

  assert.ok(migrated);
  for (const [key, value] of Object.entries(legacyState)) {
    assert.deepEqual(migrated.state[key], value);
  }
  assert.equal(migrated.state.missionRewardState.familyTimeZone, 'Asia/Taipei');
  assert.equal(migrated.state.missionRewardState.submissions.length, 0);
  assert.equal(migrated.state.missionRewardState.rewards.length, 0);
});

test('future or malformed persisted data is left untouched', () => {
  assert.equal(migratePersistedMissionRewardStore({ version: 2, state: {} }, 'Asia/Taipei'), null);
  assert.equal(migratePersistedMissionRewardStore({ version: 0, state: [] }, 'Asia/Taipei'), null);

  const storage = new MemoryStorage();
  const futureValue = JSON.stringify({ version: 2, state: { future: true } });
  storage.setItem(MISSION_REWARD_STORAGE_KEY, futureValue);
  assert.equal(new LocalMissionRewardStore(storage, 'Asia/Taipei').load(), null);
  assert.equal(storage.getItem(MISSION_REWARD_STORAGE_KEY), futureValue);
});

test('persisted ledger validation rejects duplicate daily rewards instead of counting them twice', () => {
  let state = submitMissionForReview(createMissionRewardState('Asia/Taipei'), {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submission = state.submissions[0];
  assert.ok(submission);
  state = approve(state, submission.id, '2026-11-17T10:05:00.000Z');
  const reward = state.rewards[0];
  assert.ok(reward);

  const malformedStore = {
    version: 1,
    state: {
      missionRewardState: { ...state, rewards: [reward, reward] },
    },
  };
  assert.equal(migratePersistedMissionRewardStore(malformedStore, 'Asia/Taipei'), null);
});

test('duplicate pending approvals imported from a stale snapshot still create one effective reward', () => {
  const submitted = submitMissionForReview(createMissionRewardState('Asia/Taipei'), {
    childId: 'kid-a',
    missionId: 'story-time',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const original = submitted.submissions[0];
  assert.ok(original);
  const duplicate = { ...original, id: `${original.id}:stale-tab`, attempt: 2 };
  const staleSnapshot = { ...submitted, submissions: [...submitted.submissions, duplicate] };
  const firstApproval = approve(staleSnapshot, original.id, '2026-11-17T10:05:00.000Z');
  const secondApproval = approve(firstApproval, duplicate.id, '2026-11-17T10:06:00.000Z');

  assert.equal(secondApproval.rewards.length, 1);
  assert.equal(getChildMissionXp(secondApproval, 'kid-a'), 10);
  assert.deepEqual(secondApproval.submissions.map(({ status }) => status), ['approved', 'approved']);
});

test('review contract advertises its demo-only boundary and does not require a fixed PIN', () => {
  assert.equal(DEMO_ONLY_REVIEW_MODE, 'demo-only');
  const state = createMissionRewardState('Asia/Taipei');
  const submitted = submitMissionForReview(state, {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submissionId = getMissionSubmission(submitted, 'kid-a', 'shoes-home', '2026-11-17')?.id;
  assert.ok(submissionId);
  assert.equal(submitted.submissions[0]?.status, 'pending');
});
