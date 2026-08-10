import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  chooseColor,
  COLOR_MATCH_COLORS,
  COLOR_MATCH_TOTAL_ROUNDS,
  createInitialColorMatchState,
  getColorMatchStars,
} from '../src/kids-zone/color-match.js';
import { renderColorMatchPage } from '../src/kids-zone/color-match-page.js';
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

test('Color Match starts with six local colors and ten rounds', () => {
  const state = createInitialColorMatchState(() => 0.25);
  assert.equal(COLOR_MATCH_COLORS.length, 6);
  assert.equal(state.round, 1);
  assert.equal(state.totalRounds, COLOR_MATCH_TOTAL_ROUNDS);
  assert.equal(state.optionIds.length, COLOR_MATCH_COLORS.length);
  assert.ok(state.optionIds.includes(state.targetId));
  assert.equal(state.score, 0);
  assert.equal(state.completed, false);
});

test('Color Match keeps the round on a miss and scores combo-correct answers', () => {
  let state = createInitialColorMatchState(() => 0.1);
  const wrongId = state.optionIds.find((id) => id !== state.targetId);
  assert.notEqual(wrongId, undefined);

  state = chooseColor(state, wrongId!, () => 0.2);
  assert.equal(state.round, 1);
  assert.equal(state.score, 0);
  assert.equal(state.combo, 0);
  assert.equal(state.lastResult, 'incorrect');

  state = chooseColor(state, state.targetId, () => 0.3);
  assert.equal(state.round, 2);
  assert.equal(state.score, 100);
  assert.equal(state.combo, 1);
  assert.equal(state.correctCount, 1);
  assert.equal(state.lastResult, 'correct');
});

test('Color Match completes after ten correct rounds and awards three stars for a perfect score', () => {
  let state = createInitialColorMatchState(() => 0.1);
  for (let index = 0; index < COLOR_MATCH_TOTAL_ROUNDS; index += 1) {
    state = chooseColor(state, state.targetId, () => 0.4);
  }

  assert.equal(state.completed, true);
  assert.equal(state.correctCount, COLOR_MATCH_TOTAL_ROUNDS);
  assert.equal(state.score, 3250);
  assert.equal(getColorMatchStars(state.score), 3);
});

test('Color Match page is session-only and excludes sensitive data dependencies', () => {
  const page = renderColorMatchPage();
  assert.match(page, /data-testid="color-match-page"/);
  assert.match(page, /data-testid="color-match-options"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission/);
});

test('Kids Zone landing and Color Match route serve browser-visible HTML', async (t) => {
  const started = await startKidsZoneStoryServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const landing = await getText(`${started.baseUrl}/kids-zone`);
  assert.equal(landing.statusCode, 200);
  assert.match(landing.body, /href="\/kids-zone\/game\/story"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/color-match"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/shape-match"/);

  const colorMatch = await getText(`${started.baseUrl}/kids-zone/game/color-match`);
  assert.equal(colorMatch.statusCode, 200);
  assert.match(colorMatch.body, /data-testid="color-match-page"/);
  assert.match(colorMatch.body, /顏色配對/);
});
