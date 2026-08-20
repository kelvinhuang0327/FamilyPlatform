import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialMagicBubbleState,
  finishMagicBubble,
  getMagicBubbleStars,
  MAGIC_BUBBLE_COLORS,
  moveMagicBubbles,
  popMagicBubble,
  restartMagicBubble,
  spawnMagicBubble,
  startMagicBubble,
  tickMagicBubble,
} from '../src/kids-zone/magic-bubble.js';
import { renderMagicBubblePage } from '../src/kids-zone/magic-bubble-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|savedProgress/;

const sequence = (...values: number[]) => {
  let index = 0;
  return (): number => values[Math.min(index++, values.length - 1)]!;
};

test('Magic Bubble initial state preserves the two legacy age-group timings', () => {
  const younger = createInitialMagicBubbleState('4-6');
  assert.equal(younger.gameDuration, 30);
  assert.equal(younger.spawnIntervalMs, 1200);
  assert.equal(younger.timeLeft, 30);
  assert.equal(younger.isPlaying, false);
  assert.equal(younger.isComplete, false);
  assert.equal(younger.targetColor, null);
  assert.deepEqual(younger.bubbles, []);

  const older = createInitialMagicBubbleState('7-13');
  assert.equal(older.gameDuration, 60);
  assert.equal(older.spawnIntervalMs, 800);
  assert.equal(older.score, 0);
  assert.equal(older.correctPops, 0);
  assert.equal(older.wrongPops, 0);
  assert.equal(older.combo, 0);
});

test('Starting a session selects a target and a matching bubble awards combo-scored points', () => {
  let state = startMagicBubble(createInitialMagicBubbleState('7-13'), () => 0);
  assert.deepEqual(state.targetColor, MAGIC_BUBBLE_COLORS[0]);
  assert.equal(state.isPlaying, true);
  assert.equal(state.timeLeft, 60);

  state = spawnMagicBubble(state, sequence(0, 0, 0.25, 0.5, 0));
  const bubble = state.bubbles[0]!;
  assert.equal(bubble.type, 'normal');
  assert.equal(bubble.x, 25);
  assert.equal(bubble.size, 65);
  assert.equal(bubble.speed, 1);

  state = popMagicBubble(state, bubble.id, () => 0);
  assert.equal(state.score, 10);
  assert.equal(state.correctPops, 1);
  assert.equal(state.combo, 1);
  assert.equal(state.wrongPops, 0);
  assert.equal(state.bubbles[0]?.isPopped, true);
  assert.match(state.feedback ?? '', /分數 \+10/);
});

test('Invalid, repeated, and inactive interactions are no-ops', () => {
  const initial = createInitialMagicBubbleState();
  assert.deepEqual(popMagicBubble(initial, 99, () => 0), initial);

  let state = startMagicBubble(initial, () => 0);
  assert.deepEqual(popMagicBubble(state, 99, () => 0), state);
  state = spawnMagicBubble(state, () => 0);
  const popped = popMagicBubble(state, 0, () => 0);
  assert.deepEqual(popMagicBubble(popped, 0, () => 0), popped);
  assert.deepEqual(moveMagicBubbles(initial), initial);
});

test('Bomb, clock, wrong-color, and rainbow rules preserve legacy score effects', () => {
  let state = startMagicBubble(createInitialMagicBubbleState(), () => 0);

  state = spawnMagicBubble(state, sequence(0.95, 0, 0, 0, 0, 0));
  state = popMagicBubble(state, 0, () => 0);
  assert.equal(state.score, 0);
  assert.equal(state.wrongPops, 1);
  assert.equal(state.combo, 0);

  state = spawnMagicBubble(state, sequence(0.95, 0, 0.5, 0, 0, 0));
  assert.equal(state.bubbles[1]?.type, 'clock');
  state = popMagicBubble(state, 1, () => 0);
  assert.equal(state.score, 5);
  assert.equal(state.timeLeft, 65);
  assert.equal(state.wrongPops, 1);

  state = spawnMagicBubble(state, sequence(0, 0.5, 0, 0, 0));
  state = popMagicBubble(state, 2, () => 0);
  assert.equal(state.score, 0);
  assert.equal(state.wrongPops, 2);

  state = spawnMagicBubble(state, sequence(0.95, 0, 0.7, 0, 0, 0));
  assert.equal(state.bubbles[3]?.type, 'rainbow');
  state = popMagicBubble(state, 3, () => 0);
  assert.equal(state.score, 10);
  assert.equal(state.correctPops, 1);
  assert.equal(state.combo, 1);
  assert.match(state.feedback ?? '', /彩虹泡泡/);
});

test('Every fifth correct pop selects a new target and combo bonus uses the prior combo', () => {
  let state = startMagicBubble(createInitialMagicBubbleState(), () => 0);
  for (let index = 0; index < 5; index += 1) {
    state = spawnMagicBubble(state, () => 0);
    state = popMagicBubble(state, index, () => 0);
  }

  assert.equal(state.correctPops, 5);
  assert.equal(state.combo, 5);
  assert.equal(state.score, 100);
  assert.deepEqual(state.targetColor, MAGIC_BUBBLE_COLORS[0]);
  assert.equal(state.reward?.text, '5 連擊！');
});

test('Timer, movement, completion, and star thresholds are deterministic', () => {
  let state = startMagicBubble(createInitialMagicBubbleState('4-6'), () => 0);
  state = tickMagicBubble(state);
  assert.equal(state.timeLeft, 29);

  state = spawnMagicBubble(state, () => 0);
  const moved = moveMagicBubbles(state);
  assert.equal(moved.bubbles[0]?.y, 109);

  state = { ...state, timeLeft: 1, score: 450 };
  state = tickMagicBubble(state);
  assert.equal(state.timeLeft, 0);
  assert.equal(state.isPlaying, false);
  assert.equal(state.isComplete, true);
  assert.equal(state.stars, 3);

  assert.equal(getMagicBubbleStars(450, 30), 3);
  assert.equal(getMagicBubbleStars(225, 30), 2);
  assert.equal(getMagicBubbleStars(224, 30), 1);
});

test('Restart returns a clean session and explicit finish calculates stars', () => {
  let state = startMagicBubble(createInitialMagicBubbleState('7-13'), () => 0);
  state = spawnMagicBubble(state, () => 0);
  state = popMagicBubble(state, 0, () => 0);
  const finished = finishMagicBubble({ ...state, score: 900 });
  assert.equal(finished.isComplete, true);
  assert.equal(finished.stars, 3);

  const restarted = restartMagicBubble('4-6');
  assert.equal(restarted.ageGroup, '4-6');
  assert.equal(restarted.timeLeft, 30);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.correctPops, 0);
  assert.equal(restarted.isPlaying, false);
  assert.equal(restarted.isComplete, false);
  assert.deepEqual(restarted.bubbles, []);
  assert.equal(restarted.targetColor, null);
});

test('Random boundaries keep the final color and treat exactly 0.9 as a normal bubble', () => {
  let state = startMagicBubble(createInitialMagicBubbleState(), () => 0.999999);
  assert.deepEqual(state.targetColor, MAGIC_BUBBLE_COLORS.at(-1));

  state = spawnMagicBubble(state, sequence(0.9, 0.999999, 0.999999, 0.999999, 0.999999));
  assert.equal(state.bubbles[0]?.type, 'normal');
  assert.deepEqual(state.bubbles[0]?.color, MAGIC_BUBBLE_COLORS.at(-1)?.color);

  state = spawnMagicBubble(state, sequence(0.900001, 0, 0.7, 0, 0, 0));
  assert.equal(state.bubbles[1]?.type, 'rainbow');
});

test('Magic Bubble page exposes stable markers, Back navigation, and no persistence dependency', () => {
  const page = renderMagicBubblePage();
  assert.match(page, /data-testid="magic-bubble-page"/);
  assert.match(page, /data-testid="magic-bubble-entry"|data-testid="magic-bubble-start"/);
  assert.match(page, /data-testid="magic-bubble-field"/);
  assert.match(page, /data-testid="magic-bubble-completion"/);
  assert.match(page, /data-testid="magic-bubble-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
