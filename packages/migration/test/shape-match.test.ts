import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  chooseShape,
  createInitialShapeMatchState,
  getShapeMatchStars,
  SHAPE_MATCH_SHAPES,
  SHAPE_MATCH_TOTAL_ROUNDS,
  restartShapeMatch,
} from '../src/kids-zone/shape-match.js';
import { renderShapeMatchPage } from '../src/kids-zone/shape-match-page.js';
import { startKidsZoneStoryServer } from '../src/kids-zone/story-server.js';

const getText = async (url: string): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({
        statusCode: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
  });

test('Shape Match starts with the legacy shape pool and ten rounds', () => {
  const state = createInitialShapeMatchState(() => 0.25);
  assert.equal(SHAPE_MATCH_SHAPES.length, 14);
  assert.equal(state.round, 1);
  assert.equal(state.totalRounds, SHAPE_MATCH_TOTAL_ROUNDS);
  assert.equal(state.shapeCount, 6);
  assert.equal(state.optionIds.length, 6);
  assert.ok(state.optionIds.includes(state.targetId));
  assert.equal(state.score, 0);
  assert.equal(state.completed, false);
});

test('Shape Match preserves the legacy four-option early-learning mode', () => {
  const state = createInitialShapeMatchState(() => 0.25, 4);
  assert.equal(state.shapeCount, 4);
  assert.equal(state.optionIds.length, 4);
  assert.ok(state.optionIds.includes(state.targetId));
});

test('Shape Match keeps the round on a miss and uses the legacy combo score', () => {
  let state = createInitialShapeMatchState(() => 0.1);
  const wrongId = state.optionIds.find((id) => id !== state.targetId);
  assert.notEqual(wrongId, undefined);

  state = chooseShape(state, wrongId!, () => 0.2);
  assert.equal(state.round, 1);
  assert.equal(state.score, 0);
  assert.equal(state.combo, 0);
  assert.equal(state.lastResult, 'incorrect');

  state = chooseShape(state, state.targetId, () => 0.3);
  assert.equal(state.round, 2);
  assert.equal(state.score, 100);
  assert.equal(state.combo, 1);
  assert.equal(state.correctCount, 1);
  assert.equal(state.lastResult, 'correct');
});

test('Shape Match completes after ten correct rounds and awards three stars for a perfect score', () => {
  let state = createInitialShapeMatchState(() => 0.1);
  for (let index = 0; index < SHAPE_MATCH_TOTAL_ROUNDS; index += 1) {
    state = chooseShape(state, state.targetId, () => 0.4);
  }

  assert.equal(state.completed, true);
  assert.equal(state.correctCount, SHAPE_MATCH_TOTAL_ROUNDS);
  assert.equal(state.score, 1900);
  assert.equal(state.stars, 3);
  assert.equal(getShapeMatchStars(state.score), 3);
});

test('Shape Match restart resets all session state', () => {
  let state = createInitialShapeMatchState(() => 0.1);
  state = chooseShape(state, state.targetId, () => 0.2);
  const restarted = restartShapeMatch(() => 0.3);

  assert.equal(restarted.round, 1);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.correctCount, 0);
  assert.equal(restarted.combo, 0);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.lastResult, null);
  assert.equal(restarted.lastSelectedId, null);
  assert.notEqual(restarted.targetId, undefined);
});

test('Shape Match page is session-only and excludes sensitive data dependencies', () => {
  const page = renderShapeMatchPage();
  assert.match(page, /data-testid="shape-match-page"/);
  assert.match(page, /data-testid="shape-match-options"/);
  assert.match(page, /data-testid="shape-match-restart"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/);
});

test('Kids Zone landing and Shape Match route serve browser-visible HTML', async (t) => {
  const started = await startKidsZoneStoryServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const landing = await getText(`${started.baseUrl}/kids-zone`);
  assert.equal(landing.statusCode, 200);
  assert.match(landing.body, /href="\/kids-zone\/game\/story"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/color-match"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/shape-match"/);

  const shapeMatch = await getText(`${started.baseUrl}/kids-zone/game/shape-match`);
  assert.equal(shapeMatch.statusCode, 200);
  assert.match(shapeMatch.body, /data-testid="shape-match-page"/);
  assert.match(shapeMatch.body, /形狀配對/);
});
