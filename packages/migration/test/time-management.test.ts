import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialTimeManagementState,
  executeTimeManagementTask,
  restartTimeManagement,
  selectTimeManagementTask,
  skipTimeManagementTask,
  type TimeManagementState,
  type TimeManagementTask,
} from '../src/kids-zone/time-management.js';
import { renderTimeManagementPage } from '../src/kids-zone/time-management-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|savedProgress/;

const task = (
  id: number,
  overrides: Partial<TimeManagementTask> = {},
): TimeManagementTask => ({
  id,
  name: `Task ${id}`,
  duration: 5,
  priority: 'low',
  deadline: 40,
  points: 30,
  emoji: '📝',
  completed: false,
  ...overrides,
});

const withTasks = (
  tasks: readonly TimeManagementTask[],
  overrides: Partial<TimeManagementState> = {},
): TimeManagementState => ({
  ...createInitialTimeManagementState(() => 0.5),
  tasks,
  ...overrides,
});

const selected = (state: TimeManagementState, taskId: number): TimeManagementState =>
  selectTimeManagementTask(state, taskId);

test('Time Management starts with the legacy 60-minute, three-round contract and exact deterministic task shape', () => {
  const state = createInitialTimeManagementState(() => 0.5);
  assert.equal(state.round, 1);
  assert.equal(state.maxRounds, 3);
  assert.equal(state.totalTime, 60);
  assert.equal(state.currentTime, 0);
  assert.equal(state.tasks.length, 6);
  assert.deepEqual(state.tasks, [
    { id: 0, name: '拯救數學作業', duration: 15, priority: 'high', deadline: 27, points: 100, emoji: '📐', completed: false },
    { id: 1, name: '閱讀魔法書', duration: 20, priority: 'medium', deadline: 40, points: 60, emoji: '📚', completed: false },
    { id: 2, name: '清理基地', duration: 10, priority: 'low', deadline: 50, points: 30, emoji: '🧹', completed: false },
    { id: 3, name: '裝備檢查', duration: 5, priority: 'high', deadline: 27, points: 100, emoji: '🎒', completed: false },
    { id: 4, name: '手指靈活訓練', duration: 30, priority: 'medium', deadline: 40, points: 60, emoji: '🎹', completed: false },
    { id: 5, name: '撰寫英雄日誌', duration: 10, priority: 'low', deadline: 50, points: 30, emoji: '✍️', completed: false },
  ]);
  assert.deepEqual(createInitialTimeManagementState(() => 0.5), state);
});

test('Time Management selects a task, executes it once, advances logical time, and records completion', () => {
  const initial = withTasks([
    task(0, { name: '快手任務', duration: 10, deadline: 30, priority: 'high', points: 100, emoji: '⚡' }),
    task(1),
  ]);
  const chosen = selected(initial, 0);
  assert.equal(chosen.selectedTaskId, 0);

  const executed = executeTimeManagementTask(chosen, () => 0.5);
  assert.equal(executed.currentTime, 10);
  assert.equal(executed.score, 120);
  assert.equal(executed.combo, 1);
  assert.equal(executed.feedback.kind, 'speedy');
  assert.equal(executed.tasks.some((candidate) => candidate.id === 0), false);
  assert.deepEqual(executed.completedTasks, [{ ...initial.tasks[0], completed: true }]);
  assert.equal(executed.selectedTaskId, null);

  const staleSelection = selectTimeManagementTask(executed, 0);
  assert.equal(staleSelection.selectedTaskId, null);
  assert.deepEqual(executeTimeManagementTask(staleSelection, () => 0.5), staleSelection);
});

test('Time Management skip costs exactly five minutes, keeps the task available, and marks overdue presentation state', () => {
  const initial = withTasks([
    task(0, { deadline: 3 }),
  ], { score: 25, combo: 2 });
  const skipped = skipTimeManagementTask(selected(initial, 0));
  assert.equal(skipped.currentTime, 5);
  assert.equal(skipped.score, 25);
  assert.equal(skipped.combo, 0);
  assert.equal(skipped.selectedTaskId, null);
  assert.equal(skipped.tasks.length, 1);
  assert.deepEqual(skipped.overdueTaskIds, [0]);
  assert.equal(skipped.feedback.kind, 'skipped');

  const exhausted = skipTimeManagementTask(selected({ ...skipped, currentTime: 60 }, 0));
  assert.equal(exhausted.status, 'game-over');
  assert.equal(exhausted.failureReason, 'time-exhausted');
  assert.equal(exhausted.gameOverReason, '時間耗盡！');
  assert.equal(exhausted.currentTime, 60);
  assert.equal(exhausted.tasks.length, 1);
});

test('Time Management priority and deadline rules produce the legacy on-time bonus and late penalty', () => {
  const speedy = executeTimeManagementTask(selected(withTasks([
    task(0, { duration: 5, deadline: 20, priority: 'high', points: 100 }),
    task(1),
  ]), 0), () => 0.5);
  assert.equal(speedy.score, 120);
  assert.equal(speedy.feedback.kind, 'speedy');

  const late = executeTimeManagementTask(selected(withTasks([
    task(0, { duration: 10, deadline: 5, priority: 'low', points: 30 }),
    task(1),
  ]), 0), () => 0.5);
  assert.equal(late.currentTime, 10);
  assert.equal(late.score, 20);
  assert.equal(late.combo, 0);
  assert.equal(late.feedback.kind, 'late');
});

test('Time Management fails when remaining urgent work becomes overdue, excluding the task just executed', () => {
  const urgentFailure = executeTimeManagementTask(selected(withTasks([
    task(0, { duration: 10, deadline: 40, priority: 'low', points: 30 }),
    task(1, { duration: 5, deadline: 8, priority: 'high', points: 100 }),
  ]), 0), () => 0.5);
  assert.equal(urgentFailure.status, 'game-over');
  assert.equal(urgentFailure.failureReason, 'urgent-overdue');
  assert.equal(urgentFailure.gameOverReason, '緊急任務失敗！世界陷入危機！');
  assert.equal(urgentFailure.currentTime, 10);
  assert.deepEqual(urgentFailure.overdueTaskIds, [1]);

  const lateFinalHigh = executeTimeManagementTask(selected(withTasks([
    task(0, { duration: 10, deadline: 5, priority: 'high', points: 100 }),
  ], { round: 3 }), 0), () => 0.5);
  assert.equal(lateFinalHigh.status, 'success');
  assert.equal(lateFinalHigh.failureReason, null);
});

test('Time Management fails on task execution when the remaining budget cannot cover the duration', () => {
  const initial = withTasks([
    task(0, { duration: 10, deadline: 100 }),
  ], { currentTime: 55, score: 80 });
  const failed = executeTimeManagementTask(selected(initial, 0), () => 0.5);
  assert.equal(failed.status, 'game-over');
  assert.equal(failed.isComplete, true);
  assert.equal(failed.failureReason, 'time-exhausted');
  assert.equal(failed.gameOverReason, '時間耗盡！任務失敗！');
  assert.equal(failed.currentTime, 55);
  assert.equal(failed.score, 80);
  assert.equal(failed.tasks.length, 1);
});

test('Time Management carries score and progresses from round one to two to three, then succeeds only after round three', () => {
  let state = withTasks([
    task(0, { duration: 5, deadline: 20, priority: 'high', points: 100 }),
  ]);
  state = executeTimeManagementTask(selected(state, 0), () => 0.5);
  assert.equal(state.round, 2);
  assert.equal(state.status, 'active');
  assert.equal(state.isComplete, false);
  assert.equal(state.currentTime, 0);
  assert.equal(state.score, 120);
  assert.equal(state.completedTasks.length, 0);
  assert.equal(state.tasks.length, 6);
  assert.equal(state.feedback.kind, 'round-clear');

  state = executeTimeManagementTask(selected({
    ...state,
    tasks: [task(0, { duration: 5, deadline: 20, priority: 'high', points: 100 })],
  }, 0), () => 0.5);
  assert.equal(state.round, 3);
  assert.equal(state.status, 'active');
  assert.equal(state.currentTime, 0);
  assert.equal(state.score, 240);

  state = executeTimeManagementTask(selected({
    ...state,
    tasks: [task(0, { duration: 5, deadline: 20, priority: 'high', points: 100 })],
  }, 0), () => 0.5);
  assert.equal(state.round, 3);
  assert.equal(state.status, 'success');
  assert.equal(state.isComplete, true);
  assert.equal(state.score, 360);
  assert.equal(state.failureReason, null);
});

test('Time Management restart clears terminal/session state and regenerates the deterministic first round', () => {
  const initial = createInitialTimeManagementState(() => 0.5);
  const active = skipTimeManagementTask(selected(initial, 0));
  const restarted = restartTimeManagement(() => 0.5);
  assert.deepEqual(restarted, initial);
  assert.notEqual(active.currentTime, restarted.currentTime);
  assert.equal(restarted.round, 1);
  assert.equal(restarted.status, 'active');
  assert.equal(restarted.isComplete, false);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.selectedTaskId, null);
  assert.equal(restarted.completedTasks.length, 0);
  assert.deepEqual(restarted.overdueTaskIds, []);
});

test('Time Management page exposes stable HUD, task actions, outcomes, Back navigation, and session-only state', () => {
  const page = renderTimeManagementPage();
  assert.match(page, /data-testid="time-management-page"/);
  assert.match(page, /data-testid="time-management-round"/);
  assert.match(page, /data-testid="time-management-remaining-time"/);
  assert.match(page, /data-testid="time-management-tasks"/);
  assert.match(page, /data-testid="time-management-execute"/);
  assert.match(page, /data-testid="time-management-skip"/);
  assert.match(page, /data-testid="time-management-feedback"/);
  assert.match(page, /data-testid="time-management-success"/);
  assert.match(page, /data-testid="time-management-failure"/);
  assert.match(page, /data-testid="time-management-restart"/);
  assert.match(page, /priority|截止|耗時/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
