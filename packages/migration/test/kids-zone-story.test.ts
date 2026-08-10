import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import {
  chooseStory,
  createInitialStoryState,
  getStoryStars,
  goBackStory,
  resetStory,
  STORY_NODES,
} from '../src/kids-zone/story.js';
import { renderStoryPage } from '../src/kids-zone/story-page.js';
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

test('Story starts with the authoritative 25-node session graph', () => {
  assert.equal(Object.keys(STORY_NODES).length, 25);
  assert.deepEqual(createInitialStoryState(), {
    currentNodeId: 1,
    totalPoints: 0,
    history: [1],
    completed: false,
    stars: 0,
  });
  assert.equal(STORY_NODES[1]?.choices?.[0]?.nextId, 2);
});

test('Story choices preserve points, ending types, achievements, and stars', () => {
  let state = createInitialStoryState();
  state = chooseStory(state, 2);
  state = chooseStory(state, 4);
  state = chooseStory(state, 8);

  assert.equal(state.currentNodeId, 8);
  assert.equal(state.totalPoints, 60);
  assert.equal(state.completed, true);
  assert.equal(state.stars, 2);
  assert.equal(STORY_NODES[state.currentNodeId]?.endingType, 'good');
  assert.equal(STORY_NODES[state.currentNodeId]?.achievement, '森林守護者');

  assert.equal(getStoryStars(0), 1);
  assert.equal(getStoryStars(50), 2);
  assert.equal(getStoryStars(80), 3);
});

test('Story supports good, neutral, and bad completion outcomes', () => {
  let neutral = createInitialStoryState();
  neutral = chooseStory(neutral, 3);
  neutral = chooseStory(neutral, 7);
  assert.equal(STORY_NODES[neutral.currentNodeId]?.endingType, 'neutral');
  assert.equal(neutral.completed, true);

  let bad = createInitialStoryState();
  bad = chooseStory(bad, 3);
  bad = chooseStory(bad, 12);
  bad = chooseStory(bad, 13);
  bad = chooseStory(bad, 16);
  assert.equal(STORY_NODES[bad.currentNodeId]?.endingType, 'bad');
  assert.equal(bad.totalPoints, 20);
  assert.equal(bad.completed, true);
});

test('Back navigation returns to the prior node without subtracting points', () => {
  let state = chooseStory(createInitialStoryState(), 2);
  state = goBackStory(state);
  assert.equal(state.currentNodeId, 1);
  assert.equal(state.totalPoints, 10);
  assert.deepEqual(state.history, [1]);

  const reset = resetStory();
  assert.deepEqual(reset, createInitialStoryState());
});

test('Story page has no persistence or child-data dependency', () => {
  const page = renderStoryPage();
  assert.match(page, /森林冒險故事/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId/);
});

test('Kids Zone landing and Story routes serve browser-visible HTML', async (t) => {
  const started = await startKidsZoneStoryServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const landing = await getText(`${started.baseUrl}/kids-zone`);
  assert.equal(landing.statusCode, 200);
  assert.match(landing.body, /href="\/kids-zone\/game\/story"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/color-match"/);
  assert.match(landing.body, /href="\/kids-zone\/game\/shape-match"/);

  const story = await getText(`${started.baseUrl}/kids-zone/game/story`);
  assert.equal(story.statusCode, 200);
  assert.match(story.body, /data-testid="story-page"/);
  assert.match(story.body, /你在森林裡散步/);
});
