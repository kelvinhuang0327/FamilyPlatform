import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEMO_ONLY_REVIEW_MODE,
  type DemoOnlyMissionReviewInput,
} from '../src/mission-flow/mission-rewards.js';
import {
  MissionSqliteRepositoryError,
  SqliteMissionRewardRepository,
  type MissionRewardScope,
} from '../src/mission-flow/mission-sqlite-repository.js';
import { getPetProgress } from '../src/mission-flow/pet-progression.js';

const configuredTestRoot = process.env.FP2_MISSION_SQLITE_TEST_ROOT?.trim();
const TEST_ROOT = configuredTestRoot || mkdtempSync(join(tmpdir(), 'fp2-mission-sqlite-'));
mkdirSync(TEST_ROOT, { recursive: true });
const RUN_ROOT = join(TEST_ROOT, `synthetic-db-${Date.now()}-${process.pid}`);
mkdirSync(RUN_ROOT, { recursive: true });

const taipei = (householdId: string): MissionRewardScope => ({
  householdId,
  familyTimeZone: 'Asia/Taipei',
});

const review = (
  submissionId: string,
  decision: 'approved' | 'needs_retry',
  reviewedAt: string,
): DemoOnlyMissionReviewInput => ({
  submissionId,
  decision,
  reviewedAt,
  reviewerId: 'synthetic-parent',
  reviewMode: DEMO_ONLY_REVIEW_MODE,
  ...(decision === 'needs_retry' ? { retryNote: 'synthetic retry note' } : {}),
});

const databasePath = (name: string): string => join(RUN_ROOT, `${name}.sqlite`);

const expectRepositoryError = (
  operation: () => unknown,
  code: MissionSqliteRepositoryError['code'],
): void => {
  assert.throws(operation, (error: unknown) =>
    error instanceof MissionSqliteRepositoryError && error.code === code);
};

test('uses Node 24.18.0 and creates a verified version 1 schema that survives reopen', () => {
  assert.equal(process.versions.node, '24.18.0');
  const path = databasePath('schema');
  const repository = new SqliteMissionRewardRepository(path);
  repository.close();

  const database = new DatabaseSync(path);
  assert.equal(database.prepare('PRAGMA user_version').get()?.user_version, 1);
  assert.deepEqual(
    database.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all().map((row) => row.name),
    ['mission_households', 'mission_rewards', 'mission_submissions'],
  );
  database.close();

  const reopened = new SqliteMissionRewardRepository(path);
  assert.deepEqual(reopened.load(taipei('schema-household')), {
    schemaVersion: 1,
    familyTimeZone: 'Asia/Taipei',
    submissions: [],
    rewards: [],
  });
  reopened.close();
});

test('pending, retry attempts, approval, XP, and pet progress persist through close and reopen', () => {
  const path = databasePath('restart-lifecycle');
  const scope = taipei('restart-household');
  const first = new SqliteMissionRewardRepository(path);
  let state = first.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const pending = state.submissions[0];
  assert.ok(pending);
  state = first.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'toys-to-base',
    submittedAt: '2026-11-17T10:01:00.000Z',
  });
  const retry = state.submissions[1];
  assert.ok(retry);
  state = first.review(scope, review(retry.id, 'needs_retry', '2026-11-17T10:02:00.000Z'));
  first.close();

  const second = new SqliteMissionRewardRepository(path);
  const afterFirstReopen = second.load(scope);
  assert.deepEqual(afterFirstReopen.submissions.map(({ status, attempt }) => ({ status, attempt })), [
    { status: 'pending', attempt: 1 },
    { status: 'needs_retry', attempt: 1 },
  ]);
  assert.equal(afterFirstReopen.rewards.length, 0);
  assert.equal(getPetProgress('synthetic-kid-a', afterFirstReopen).totalXp, 0);

  state = second.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'toys-to-base',
    submittedAt: '2026-11-17T10:03:00.000Z',
  });
  const resubmission = state.submissions[2];
  assert.equal(resubmission?.attempt, 2);
  assert.equal(resubmission?.status, 'pending');
  state = second.review(scope, review(pending.id, 'approved', '2026-11-17T10:04:00.000Z'));
  state = second.review(scope, review(resubmission!.id, 'approved', '2026-11-17T10:05:00.000Z'));
  const progressBeforeSecondReopen = getPetProgress('synthetic-kid-a', state);
  assert.equal(progressBeforeSecondReopen.totalXp, 25);
  second.close();

  const third = new SqliteMissionRewardRepository(path);
  const afterSecondReopen = third.load(scope);
  const progressAfterSecondReopen = getPetProgress('synthetic-kid-a', afterSecondReopen);
  assert.deepEqual(progressAfterSecondReopen, progressBeforeSecondReopen);
  assert.deepEqual(afterSecondReopen.submissions.map(({ status, attempt }) => ({ status, attempt })), [
    { status: 'approved', attempt: 1 },
    { status: 'needs_retry', attempt: 1 },
    { status: 'approved', attempt: 2 },
  ]);
  assert.equal(afterSecondReopen.rewards.length, 2);
  assert.equal(progressAfterSecondReopen.totalXp, 25);
  assert.equal(progressAfterSecondReopen.level, 1);
  assert.equal(progressAfterSecondReopen.xpInCurrentLevel, 25);
  assert.equal(progressAfterSecondReopen.progressPercent, (25 / 70) * 100);
  third.close();

  writeFileSync(join(RUN_ROOT, 'restart-observation.json'), `${JSON.stringify({
    database: path,
    first_close: { submissions: ['pending/attempt-1', 'needs_retry/attempt-1'], reward_count: 0, xp: 0 },
    first_reopen: { submissions: afterFirstReopen.submissions.map(({ status, attempt }) => `${status}/attempt-${attempt}`), reward_count: afterFirstReopen.rewards.length, xp: 0 },
    second_close: { submissions: ['approved/attempt-1', 'needs_retry/attempt-1', 'approved/attempt-2'], reward_count: 2, xp: 25 },
    second_reopen: { submissions: afterSecondReopen.submissions.map(({ status, attempt }) => `${status}/attempt-${attempt}`), reward_count: afterSecondReopen.rewards.length, xp: progressAfterSecondReopen.totalXp, pet_progress_equal: true },
  }, null, 2)}\n`);
});

test('repeated approvals from separate connections and after reopen produce one reward', () => {
  const path = databasePath('duplicate-approval');
  const scope = taipei('duplicate-household');
  const first = new SqliteMissionRewardRepository(path);
  const otherConnection = new SqliteMissionRewardRepository(path);
  const submitted = first.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'bright-teeth',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submissionId = submitted.submissions[0]?.id;
  assert.ok(submissionId);

  const approved = otherConnection.review(scope, review(submissionId, 'approved', '2026-11-17T10:05:00.000Z'));
  assert.equal(approved.rewards.length, 1);
  assert.equal(getPetProgress('synthetic-kid-a', approved).totalXp, 10);
  assert.deepEqual(first.review(scope, review(submissionId, 'approved', '2026-11-17T10:06:00.000Z')), approved);
  first.close();
  otherConnection.close();

  const reopened = new SqliteMissionRewardRepository(path);
  const repeated = reopened.review(scope, review(submissionId, 'approved', '2026-11-17T10:07:00.000Z'));
  assert.equal(repeated.rewards.length, 1);
  assert.equal(getPetProgress('synthetic-kid-a', repeated).totalXp, 10);
  reopened.close();

  const database = new DatabaseSync(path);
  assert.equal(database.prepare('SELECT count(*) AS count FROM mission_rewards').get()?.count, 1);
  const reward = database.prepare(`
    SELECT household_id, child_id, mission_id, mission_title, local_date, xp, submission_id, approved_at
    FROM mission_rewards
  `).get();
  assert.ok(reward);
  const rewardText = (key: string): string => {
    const value = reward[key];
    assert.equal(typeof value, 'string');
    return value as string;
  };
  const rewardXp = reward.xp;
  assert.equal(typeof rewardXp, 'number');
  assert.throws(() => database.prepare(`
    INSERT INTO mission_rewards (
      household_id, reward_id, child_id, mission_id, mission_title, local_date,
      xp, submission_id, approved_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    rewardText('household_id'),
    'synthetic-duplicate-reward-id',
    rewardText('child_id'),
    rewardText('mission_id'),
    rewardText('mission_title'),
    rewardText('local_date'),
    rewardXp as number,
    rewardText('submission_id'),
    rewardText('approved_at'),
  ));
  assert.equal(database.prepare('SELECT count(*) AS count FROM mission_rewards').get()?.count, 1);
  database.close();
});

test('multiple approved attempts for one daily key share one effective reward', () => {
  const path = databasePath('same-day-approved-attempts');
  const scope = taipei('same-day-approved-household');
  const repository = new SqliteMissionRewardRepository(path);
  const submitted = repository.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const first = submitted.submissions[0];
  assert.ok(first);
  repository.review(scope, review(first.id, 'approved', '2026-11-17T10:05:00.000Z'));
  repository.close();

  const staleAttemptWriter = new DatabaseSync(path);
  staleAttemptWriter.prepare(`
    INSERT INTO mission_submissions (
      household_id, submission_id, child_id, mission_id, mission_title, local_date,
      xp, attempt, status, submitted_at, reviewed_at, reviewer_id
    )
    SELECT household_id, ?, child_id, mission_id, mission_title, local_date,
           xp, 2, 'approved', ?, ?, 'synthetic-parent'
    FROM mission_submissions
    WHERE household_id = ? AND submission_id = ?
  `).run(
    'synthetic-stale-approved-attempt-2',
    '2026-11-17T10:01:00.000Z',
    '2026-11-17T10:06:00.000Z',
    scope.householdId,
    first.id,
  );
  staleAttemptWriter.close();

  const reopened = new SqliteMissionRewardRepository(path);
  const loaded = reopened.load(scope);
  assert.deepEqual(loaded.submissions.map(({ status, attempt }) => ({ status, attempt })), [
    { status: 'approved', attempt: 1 },
    { status: 'approved', attempt: 2 },
  ]);
  assert.equal(loaded.rewards.length, 1);
  assert.equal(getPetProgress('synthetic-kid-a', loaded).totalXp, 10);
  reopened.close();
});

test('approval state and reward insert roll back together when the ledger insert fails', () => {
  const path = databasePath('rollback');
  const scope = taipei('rollback-household');
  const repository = new SqliteMissionRewardRepository(path);
  const pending = repository.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  }).submissions[0];
  assert.ok(pending);

  const injector = new DatabaseSync(path);
  injector.exec(`CREATE TRIGGER synthetic_failure BEFORE INSERT ON mission_rewards
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  injector.close();

  expectRepositoryError(
    () => repository.review(scope, review(pending.id, 'approved', '2026-11-17T10:05:00.000Z')),
    'OPERATION_FAILED',
  );
  const afterRollback = repository.load(scope);
  assert.equal(afterRollback.submissions[0]?.status, 'pending');
  assert.equal(afterRollback.rewards.length, 0);
  assert.equal(getPetProgress('synthetic-kid-a', afterRollback).totalXp, 0);
  repository.close();

  const triggerDropper = new DatabaseSync(path);
  triggerDropper.exec('DROP TRIGGER synthetic_failure');
  triggerDropper.close();
  const reopened = new SqliteMissionRewardRepository(path);
  const afterReopen = reopened.load(scope);
  assert.equal(afterReopen.submissions[0]?.status, 'pending');
  assert.equal(afterReopen.rewards.length, 0);
  assert.equal(getPetProgress('synthetic-kid-a', afterReopen).totalXp, 0);
  reopened.close();
});

test('households and children remain isolated in the same database', () => {
  const path = databasePath('household-isolation');
  const repository = new SqliteMissionRewardRepository(path);
  const householdX = taipei('synthetic-household-x');
  const householdY = taipei('synthetic-household-y');

  let stateX = repository.submit(householdX, {
    childId: 'synthetic-kid-a', missionId: 'shoes-home', submittedAt: '2026-11-17T10:00:00.000Z',
  });
  stateX = repository.submit(householdX, {
    childId: 'synthetic-kid-b', missionId: 'shoes-home', submittedAt: '2026-11-17T10:00:00.000Z',
  });
  let stateY = repository.submit(householdY, {
    childId: 'synthetic-kid-a', missionId: 'toys-to-base', submittedAt: '2026-11-17T10:00:00.000Z',
  });

  stateX = repository.review(householdX, review(stateX.submissions[0]!.id, 'approved', '2026-11-17T10:05:00.000Z'));
  stateX = repository.review(householdX, review(stateX.submissions[1]!.id, 'approved', '2026-11-17T10:06:00.000Z'));
  stateY = repository.review(householdY, review(stateY.submissions[0]!.id, 'approved', '2026-11-17T10:07:00.000Z'));

  const loadedX = repository.load(householdX);
  const loadedY = repository.load(householdY);
  assert.deepEqual(loadedX.submissions.map(({ childId }) => childId), ['synthetic-kid-a', 'synthetic-kid-b']);
  assert.deepEqual(loadedY.submissions.map(({ missionId }) => missionId), ['toys-to-base']);
  assert.equal(getPetProgress('synthetic-kid-a', loadedX).totalXp, 10);
  assert.equal(getPetProgress('synthetic-kid-b', loadedX).totalXp, 10);
  assert.equal(getPetProgress('synthetic-kid-a', loadedY).totalXp, 15);
  assert.equal(loadedX.familyTimeZone, 'Asia/Taipei');
  repository.close();

  const wrongTimeZone = new SqliteMissionRewardRepository(path);
  expectRepositoryError(() => wrongTimeZone.load({
    householdId: householdX.householdId,
    familyTimeZone: 'UTC',
  }), 'SCOPE_MISMATCH');
  wrongTimeZone.close();
});

test('Asia/Taipei midnight determines separate daily keys and rejects a repeated same-day reward', () => {
  const path = databasePath('timezone-boundary');
  const scope = taipei('timezone-household');
  const repository = new SqliteMissionRewardRepository(path);
  let state = repository.submit(scope, {
    childId: 'synthetic-kid-a', missionId: 'story-time', submittedAt: '2026-11-17T15:59:00.000Z',
  });
  state = repository.submit(scope, {
    childId: 'synthetic-kid-a', missionId: 'story-time', submittedAt: '2026-11-17T16:01:00.000Z',
  });
  assert.deepEqual(state.submissions.map(({ localDate }) => localDate), ['2026-11-17', '2026-11-18']);

  state = repository.review(scope, review(state.submissions[0]!.id, 'approved', '2026-11-17T16:02:00.000Z'));
  state = repository.review(scope, review(state.submissions[1]!.id, 'approved', '2026-11-17T16:03:00.000Z'));
  const rewardCount = state.rewards.length;
  const afterSameDateSubmission = repository.submit(scope, {
    childId: 'synthetic-kid-a', missionId: 'story-time', submittedAt: '2026-11-17T16:04:00.000Z',
  });
  assert.equal(rewardCount, 2);
  assert.equal(afterSameDateSubmission.rewards.length, 2);
  assert.equal(afterSameDateSubmission.submissions.length, 2);
  assert.deepEqual(afterSameDateSubmission.rewards.map(({ localDate }) => localDate), ['2026-11-17', '2026-11-18']);
  repository.close();

  const invalidScopeRepository = new SqliteMissionRewardRepository(databasePath('invalid-timezone'));
  expectRepositoryError(() => invalidScopeRepository.load({ householdId: 'synthetic-household', familyTimeZone: '' }), 'INVALID_SCOPE');
  expectRepositoryError(() => invalidScopeRepository.load({ householdId: 'synthetic-household', familyTimeZone: 'Mars/Nope' }), 'INVALID_SCOPE');
  invalidScopeRepository.close();
});

test('future schema versions are rejected without rewriting the database', () => {
  const path = databasePath('future-version');
  const repository = new SqliteMissionRewardRepository(path);
  repository.submit(taipei('future-household'), {
    childId: 'synthetic-kid-a', missionId: 'shoes-home', submittedAt: '2026-11-17T10:00:00.000Z',
  });
  repository.close();

  const versionWriter = new DatabaseSync(path);
  versionWriter.exec('PRAGMA user_version = 88');
  versionWriter.close();
  expectRepositoryError(() => new SqliteMissionRewardRepository(path), 'INCOMPATIBLE_SCHEMA');

  const verifier = new DatabaseSync(path);
  assert.equal(verifier.prepare('PRAGMA user_version').get()?.user_version, 88);
  assert.equal(verifier.prepare('SELECT count(*) AS count FROM mission_submissions').get()?.count, 1);
  verifier.close();
});

test('semantically corrupt reward dates fail closed instead of becoming zero XP', () => {
  const path = databasePath('corrupt-reward');
  const scope = taipei('corrupt-household');
  const repository = new SqliteMissionRewardRepository(path);
  let state = repository.submit(scope, {
    childId: 'synthetic-kid-a', missionId: 'shoes-home', submittedAt: '2026-11-17T10:00:00.000Z',
  });
  state = repository.review(scope, review(state.submissions[0]!.id, 'approved', '2026-11-17T10:05:00.000Z'));
  assert.equal(getPetProgress('synthetic-kid-a', state).totalXp, 10);
  repository.close();

  const corruptor = new DatabaseSync(path);
  corruptor.prepare(`
    UPDATE mission_submissions SET local_date = '2026-11-18' WHERE household_id = ?
  `).run(scope.householdId);
  corruptor.prepare(`
    UPDATE mission_rewards SET local_date = '2026-11-18', reward_id = ? WHERE household_id = ?
  `).run(
    `mission-reward:${JSON.stringify(['synthetic-kid-a', 'shoes-home', '2026-11-18'])}`,
    scope.householdId,
  );
  corruptor.close();
  const reopened = new SqliteMissionRewardRepository(path);
  expectRepositoryError(() => reopened.load(scope), 'INVALID_DATA');
  reopened.close();

  const verifier = new DatabaseSync(path);
  assert.equal(verifier.prepare('SELECT xp FROM mission_rewards').get()?.xp, 10);
  assert.equal(verifier.prepare('SELECT local_date FROM mission_rewards').get()?.local_date, '2026-11-18');
  verifier.close();
});

test('approved submissions with a missing daily reward fail closed without rewriting the database', () => {
  const path = databasePath('missing-approved-reward');
  const scope = taipei('missing-reward-household');
  const repository = new SqliteMissionRewardRepository(path);
  const submitted = repository.submit(scope, {
    childId: 'synthetic-kid-a',
    missionId: 'shoes-home',
    submittedAt: '2026-11-17T10:00:00.000Z',
  });
  const submission = submitted.submissions[0];
  assert.ok(submission);
  const approved = repository.review(scope, review(submission.id, 'approved', '2026-11-17T10:05:00.000Z'));
  assert.equal(approved.rewards.length, 1);
  assert.equal(getPetProgress('synthetic-kid-a', approved).totalXp, 10);
  repository.close();

  const readDatabaseSnapshot = (database: DatabaseSync) => ({
    schemaVersion: database.prepare('PRAGMA user_version').get()?.user_version,
    schema: database.prepare(`
      SELECT type, name, sql FROM sqlite_schema
      WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name
    `).all(),
    households: database.prepare(`
      SELECT household_id, family_time_zone FROM mission_households ORDER BY household_id
    `).all(),
    submissions: database.prepare(`
      SELECT household_id, submission_id, child_id, mission_id, mission_title, local_date,
             xp, attempt, status, submitted_at, reviewed_at, reviewer_id, retry_note
      FROM mission_submissions ORDER BY entry_order
    `).all(),
    rewards: database.prepare(`
      SELECT household_id, reward_id, child_id, mission_id, mission_title, local_date,
             xp, submission_id, approved_at
      FROM mission_rewards ORDER BY entry_order
    `).all(),
  });

  const corruptor = new DatabaseSync(path);
  assert.equal(corruptor.prepare('SELECT count(*) AS count FROM mission_rewards').get()?.count, 1);
  assert.equal(corruptor.prepare(`
    DELETE FROM mission_rewards WHERE household_id = ? AND submission_id = ?
  `).run(scope.householdId, submission.id).changes, 1);
  const stateAfterDeletion = readDatabaseSnapshot(corruptor);
  corruptor.close();
  assert.equal(stateAfterDeletion.submissions[0]?.status, 'approved');
  assert.equal(stateAfterDeletion.rewards.length, 0);

  const reopened = new SqliteMissionRewardRepository(path);
  let observedError: unknown;
  try {
    reopened.load(scope);
  } catch (error) {
    observedError = error;
  }
  assert.ok(observedError instanceof MissionSqliteRepositoryError);
  assert.equal(observedError.code, 'INVALID_DATA');
  reopened.close();

  const verifier = new DatabaseSync(path);
  const stateAfterFailedLoad = readDatabaseSnapshot(verifier);
  verifier.close();
  assert.deepEqual(stateAfterFailedLoad, stateAfterDeletion);
  assert.equal(stateAfterFailedLoad.submissions[0]?.status, 'approved');
  assert.equal(stateAfterFailedLoad.rewards.length, 0);

  const observation = {
    database: path,
    repository_load_error: observedError.code,
    approved_submission_count: stateAfterFailedLoad.submissions.filter(({ status }) => status === 'approved').length,
    reward_count_before_load: stateAfterDeletion.rewards.length,
    reward_count_after_failed_load: stateAfterFailedLoad.rewards.length,
    user_version: stateAfterFailedLoad.schemaVersion,
    schema_unchanged: JSON.stringify(stateAfterFailedLoad.schema) === JSON.stringify(stateAfterDeletion.schema),
    database_state_unchanged_by_failed_load: createHash('sha256')
      .update(JSON.stringify(stateAfterFailedLoad)).digest('hex')
      === createHash('sha256').update(JSON.stringify(stateAfterDeletion)).digest('hex'),
  };
  assert.equal(observation.database_state_unchanged_by_failed_load, true);
  writeFileSync(join(RUN_ROOT, 'missing-approved-reward-observation.json'), `${JSON.stringify(observation, null, 2)}\n`);
});
