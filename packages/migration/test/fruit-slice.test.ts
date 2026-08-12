import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialFruitSliceState,
  endFruitSlice,
  getFruitSliceGameDuration,
  getFruitSliceStars,
  pointLineDistance,
  restartFruitSlice,
  sliceAlongPath,
  sliceFruit,
  spawnFruit,
  startFruitSlice,
  tickFruitSlice,
} from '../src/kids-zone/fruit-slice.js';
import { renderFruitSlicePage } from '../src/kids-zone/fruit-slice-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/;

test('Fruit Slice preserves the legacy age durations and clean session state', () => {
  const toddler = createInitialFruitSliceState('4-6');
  const older = createInitialFruitSliceState('7-13');
  assert.equal(getFruitSliceGameDuration('4-6'), 45);
  assert.equal(getFruitSliceGameDuration('7-13'), 60);
  assert.equal(toddler.gameDuration, 45);
  assert.equal(toddler.timeLeft, 45);
  assert.equal(older.gameDuration, 60);
  assert.equal(older.fruits.length, 0);
  assert.equal(older.isPlaying, false);
  assert.equal(older.score, 0);
});

test('Fruit Slice spawns legacy fruit physics and scores a sliced normal fruit', () => {
  let state = startFruitSlice(createInitialFruitSliceState('7-13'));
  state = spawnFruit(state, 400, () => 0);
  const fruit = state.fruits[0];
  assert.notEqual(fruit, undefined);
  assert.equal(fruit!.type, 'normal');
  assert.equal(fruit!.emoji, '🍎');
  assert.equal(fruit!.y, 600);
  assert.equal(fruit!.isSliced, false);
  assert.equal(pointLineDistance(fruit!, { x: 0, y: 600 }, { x: 100, y: 600 }), 0);

  state = sliceAlongPath(state, { x: 0, y: 600 }, { x: 100, y: 600 });
  assert.equal(state.fruits[0]!.isSliced, true);
  assert.equal(state.score, 15);
  assert.equal(state.combo, 1);
  assert.equal(state.maxCombo, 1);
});

test('Fruit Slice preserves bomb, freeze, and frenzy mechanics', () => {
  let state = startFruitSlice(createInitialFruitSliceState('7-13'));
  state = spawnFruit(state, 400, () => 0.95);
  state = sliceFruit(state, state.fruits[0]!.id);
  assert.equal(state.lastEvent, 'bomb');
  assert.equal(state.score, 0);
  assert.equal(state.combo, 0);

  state = startFruitSlice(state);
  state = spawnFruit(state, 400, () => 0.86);
  state = sliceFruit(state, state.fruits[0]!.id);
  assert.equal(state.lastEvent, 'freeze');
  assert.equal(state.isFrozen, true);
  assert.equal(state.freezeRemainingMs, 5000);
  assert.equal(state.score, 15);

  state = startFruitSlice(state);
  state = spawnFruit(state, 400, () => 0.82);
  state = sliceFruit(state, state.fruits[0]!.id);
  assert.equal(state.lastEvent, 'frenzy');
  assert.equal(state.score, 65);
  assert.equal(state.combo, 1);
});

test('Fruit Slice ticks, completes on time, awards score-based stars, and restarts', () => {
  let state = startFruitSlice(createInitialFruitSliceState('7-13'));
  state = tickFruitSlice(state, 1, 400, () => 0);
  assert.equal(state.timeLeft, 59);
  assert.equal(state.fruits.length, 1);
  assert.equal(state.isPlaying, true);

  assert.equal(getFruitSliceStars(0), 1);
  assert.equal(getFruitSliceStars(600), 2);
  assert.equal(getFruitSliceStars(1200), 3);
  assert.equal(getFruitSliceStars(900, 45), 3);

  const completed = endFruitSlice(state);
  assert.equal(completed.completed, true);
  assert.equal(completed.isPlaying, false);
  assert.equal(completed.timeLeft, 0);
  const restarted = restartFruitSlice('4-6');
  assert.equal(restarted.completed, false);
  assert.equal(restarted.gameDuration, 45);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.fruits.length, 0);
});

test('Fruit Slice page exposes pointer gameplay and remains session-only', () => {
  const page = renderFruitSlicePage();
  assert.match(page, /data-testid="fruit-slice-page"/);
  assert.match(page, /data-testid="fruit-slice-start"/);
  assert.match(page, /data-testid="fruit-slice-arena"/);
  assert.match(page, /data-testid="fruit-slice-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
