import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialMemoryCardState,
  flipMemoryCard,
  getMemoryCardStars,
  MEMORY_CARD_DEFAULT_PAIR_COUNT,
  MEMORY_CARD_EMOJIS,
  resolveMemoryCardTurn,
  restartMemoryCard,
} from '../src/kids-zone/memory-card.js';
import { renderMemoryCardPage } from '../src/kids-zone/memory-card-page.js';

const findPair = (state: ReturnType<typeof createInitialMemoryCardState>): [number, number] => {
  const first = state.cards[0];
  if (first === undefined) throw new Error('Memory state did not contain a first card.');
  const second = state.cards.find((card) => card.id !== first.id && card.emoji === first.emoji);
  if (second === undefined) throw new Error('Memory state did not contain a matching pair.');
  return [first.id, second.id];
};

test('Memory Card starts with eight legacy pairs and clean session state', () => {
  const state = createInitialMemoryCardState(() => 0.25);
  assert.equal(MEMORY_CARD_DEFAULT_PAIR_COUNT, 8);
  assert.equal(MEMORY_CARD_EMOJIS.length, 22);
  assert.equal(state.cards.length, 16);
  assert.equal(new Set(state.cards.map((card) => card.emoji)).size, 8);
  assert.equal(state.moves, 0);
  assert.equal(state.matches, 0);
  assert.equal(state.score, 0);
  assert.equal(state.completed, false);
  assert.equal(state.pendingResolution, false);
});

test('Memory Card keeps mismatches visible until resolution and resets combo', () => {
  let state = createInitialMemoryCardState(() => 0.25);
  const first = state.cards[0];
  const wrong = state.cards.find((card) => card.emoji !== first?.emoji);
  assert.notEqual(first, undefined);
  assert.notEqual(wrong, undefined);

  state = flipMemoryCard(state, first!.id);
  state = flipMemoryCard(state, wrong!.id);
  assert.equal(state.pendingResolution, true);
  assert.equal(state.moves, 1);
  assert.deepEqual(state.flippedCardIds, [first!.id, wrong!.id]);

  state = resolveMemoryCardTurn(state);
  assert.equal(state.pendingResolution, false);
  assert.equal(state.lastResult, 'incorrect');
  assert.equal(state.combo, 0);
  assert.equal(state.matches, 0);
  assert.deepEqual(state.flippedCardIds, []);
  assert.equal(state.cards.every((card) => !card.isFlipped), true);
});

test('Memory Card scores combo matches and completes after every pair', () => {
  let state = createInitialMemoryCardState(() => 0.25, 2);
  for (let pair = 0; pair < 2; pair += 1) {
    const firstUnmatched = state.cards.find((card) => !card.isMatched);
    assert.notEqual(firstUnmatched, undefined);
    const second = state.cards.find((card) =>
      !card.isMatched && card.id !== firstUnmatched!.id && card.emoji === firstUnmatched!.emoji,
    );
    assert.notEqual(second, undefined);
    state = resolveMemoryCardTurn(flipMemoryCard(flipMemoryCard(state, firstUnmatched!.id), second!.id));
  }

  assert.equal(state.completed, true);
  assert.equal(state.matches, 2);
  assert.equal(state.score, 250);
  assert.equal(state.combo, 2);
  assert.equal(state.stars, 3);
  assert.equal(getMemoryCardStars(2, 2), 3);
  assert.equal(getMemoryCardStars(5, 2), 2);
  assert.equal(getMemoryCardStars(7, 2), 1);
});

test('Memory Card restart returns a fresh session', () => {
  const state = createInitialMemoryCardState(() => 0.1, 2);
  const [first, second] = findPair(state);
  const completedPair = resolveMemoryCardTurn(flipMemoryCard(flipMemoryCard(state, first), second));
  const restarted = restartMemoryCard(() => 0.3, 2);
  assert.equal(completedPair.matches, 1);
  assert.equal(restarted.moves, 0);
  assert.equal(restarted.matches, 0);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.flippedCardIds.length, 0);
});

test('Memory Card page is session-only and exposes keyboard controls, restart, and back navigation', () => {
  const page = renderMemoryCardPage();
  assert.match(page, /data-testid="memory-card-page"/);
  assert.match(page, /data-testid="memory-card-options"/);
  assert.match(page, /data-testid="memory-card-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/);
});
