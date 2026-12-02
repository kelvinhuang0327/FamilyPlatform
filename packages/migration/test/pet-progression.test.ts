import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createMissionRewardState,
  DEMO_ONLY_REVIEW_MODE,
  getChildMissionXp,
  reviewMissionSubmissionDemoOnly,
  submitMissionForReview,
  type MissionRewardRecord,
  type MissionRewardState,
  type MissionSubmission,
} from '../src/mission-flow/mission-rewards.js';
import { getPetProgress } from '../src/mission-flow/pet-progression.js';

const isoTime = '2026-11-17T10:00:00.000Z';
const localDate = '2026-11-17';

type SyntheticReward = {
  readonly childId: string;
  readonly missionId: string;
  readonly xp: number;
};

const makeLedger = (entries: readonly SyntheticReward[]): MissionRewardState => {
  const base = createMissionRewardState('Asia/Taipei');
  const submissions: MissionSubmission[] = [];
  const rewards: MissionRewardRecord[] = [];

  entries.forEach(({ childId, missionId, xp }, index) => {
    const submissionId = `synthetic-submission-${index}`;
    submissions.push({
      id: submissionId,
      childId,
      missionId,
      missionTitle: missionId,
      localDate,
      xp,
      attempt: 1,
      status: 'approved',
      submittedAt: isoTime,
      reviewedAt: isoTime,
      reviewerId: 'synthetic-parent',
    });
    rewards.push({
      id: `mission-reward:${JSON.stringify([childId, missionId, localDate])}`,
      childId,
      missionId,
      missionTitle: missionId,
      localDate,
      xp,
      submissionId,
      approvedAt: isoTime,
    });
  });

  return { ...base, submissions, rewards };
};

const review = (
  state: MissionRewardState,
  submissionId: string,
  decision: 'approved' | 'needs_retry',
) => reviewMissionSubmissionDemoOnly(state, {
  submissionId,
  decision,
  reviewedAt: isoTime,
  reviewerId: 'synthetic-parent',
  reviewMode: DEMO_ONLY_REVIEW_MODE,
});

test('level boundaries map to the fixed 70 XP progression rules', () => {
  const cases = [
    { xp: 0, level: 1, inLevel: 0 },
    { xp: 69, level: 1, inLevel: 69 },
    { xp: 70, level: 2, inLevel: 0 },
    { xp: 139, level: 2, inLevel: 69 },
    { xp: 140, level: 3, inLevel: 0 },
    { xp: 210, level: 4, inLevel: 0 },
  ] as const;

  for (const { xp, level, inLevel } of cases) {
    const result = getPetProgress('kid-a', makeLedger(
      xp === 0 ? [] : [{ childId: 'kid-a', missionId: `xp-${xp}`, xp }],
    ));
    assert.deepEqual(result, {
      childId: 'kid-a',
      totalXp: xp,
      level,
      xpInCurrentLevel: inLevel,
      xpNeededForNextLevel: 70 - inLevel,
      progressPercent: Math.min(100, Math.max(0, (inLevel / 70) * 100)),
    });
  }
});

test('pending and needs_retry submissions award no XP; approved PET-01 rewards do', () => {
  let ledger = submitMissionForReview(createMissionRewardState('Asia/Taipei'), {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: isoTime,
  });
  const pending = ledger.submissions[0];
  assert.ok(pending);
  assert.equal(getPetProgress('kid-a', ledger).totalXp, 0);

  ledger = review(ledger, pending.id, 'needs_retry');
  assert.equal(getPetProgress('kid-a', ledger).totalXp, 0);

  ledger = submitMissionForReview(ledger, {
    childId: 'kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:10:00.000Z',
  });
  const resubmission = ledger.submissions.at(-1);
  assert.ok(resubmission);
  const approved = review(ledger, resubmission.id, 'approved');
  const repeatedApproval = review(approved, resubmission.id, 'approved');

  assert.equal(getChildMissionXp(approved, 'kid-a'), 10);
  assert.equal(getPetProgress('kid-a', approved).totalXp, 10);
  assert.equal(getPetProgress('kid-a', repeatedApproval).totalXp, 10);
  assert.equal(approved.rewards.length, 1);
});

test('duplicate reward records are rejected instead of being counted twice', () => {
  const ledger = makeLedger([{ childId: 'kid-a', missionId: 'shoes-home', xp: 10 }]);
  const duplicateLedger = { ...ledger, rewards: [...ledger.rewards, ...ledger.rewards] };
  assert.throws(() => getPetProgress('kid-a', duplicateLedger), /valid PET-01 mission reward ledger/);
});

test('XP totals are isolated by child, including the same mission and date', () => {
  const ledger = makeLedger([
    { childId: 'kid-a', missionId: 'shoes-home', xp: 10 },
    { childId: 'kid-b', missionId: 'shoes-home', xp: 25 },
  ]);

  assert.equal(getPetProgress('kid-a', ledger).totalXp, 10);
  assert.equal(getPetProgress('kid-b', ledger).totalXp, 25);
  assert.equal(getPetProgress('kid-c', ledger).totalXp, 0);
  assert.equal(getPetProgress('kid-c', createMissionRewardState('Asia/Taipei')).level, 1);
});

test('calculations are deterministic, do not mutate the ledger, and keep progress bounded', () => {
  const source = makeLedger([
    { childId: 'kid-a', missionId: 'shoes-home', xp: 69 },
  ]);
  const ledger: MissionRewardState = Object.freeze({
    ...source,
    submissions: Object.freeze(source.submissions.map((submission) => Object.freeze({ ...submission }))),
    rewards: Object.freeze(source.rewards.map((reward) => Object.freeze({ ...reward }))),
  });
  const before = structuredClone(ledger);
  const first = getPetProgress('kid-a', ledger);
  const second = getPetProgress('kid-a', ledger);

  assert.deepEqual(first, second);
  assert.deepEqual(ledger, before);
  assert.ok(first.progressPercent >= 0 && first.progressPercent <= 100);
});

test('invalid XP values and totals fail closed without emitting invalid progress', () => {
  for (const xp of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.throws(() => getPetProgress('kid-a', makeLedger([
      { childId: 'kid-a', missionId: `invalid-${String(xp)}`, xp },
    ])), /valid PET-01 mission reward ledger/);
  }

  assert.throws(() => getPetProgress('', createMissionRewardState('Asia/Taipei')), /child id/);
  assert.throws(() => getPetProgress('kid-a', makeLedger([
    { childId: 'kid-a', missionId: 'large-a', xp: Number.MAX_SAFE_INTEGER },
    { childId: 'kid-a', missionId: 'large-b', xp: Number.MAX_SAFE_INTEGER },
  ])), /safe non-negative integer/);
});
