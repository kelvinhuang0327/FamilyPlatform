import assert from 'node:assert/strict';
import * as http from 'node:http';
import test from 'node:test';
import { startKidsZoneStoryServer } from '../src/kids-zone/story-server.js';

const getText = async (url: string): Promise<{ statusCode: number; body: string }> =>
  new Promise((resolve, reject) => {
    const request = http.get(url, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      response.on('end', () => resolve({
        statusCode: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.on('error', reject);
  });

test('Kids Zone landing exposes all migrated games', async (t) => {
  const started = await startKidsZoneStoryServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const landing = await getText(`${started.baseUrl}/kids-zone`);
  assert.equal(landing.statusCode, 200);
  for (const route of [
    '/kids-zone/game/story',
    '/kids-zone/game/color-match',
    '/kids-zone/game/shape-match',
    '/kids-zone/game/memory',
    '/kids-zone/game/math-challenge',
    '/kids-zone/game/maze',
    '/kids-zone/game/traffic-safety',
    '/kids-zone/game/zoo-explorer',
    '/kids-zone/game/spell-wizard',
    '/kids-zone/game/sudoku',
    '/kids-zone/game/fruit-slice',
    '/kids-zone/game/weather-dress-up',
    '/kids-zone/game/magic-bubble',
    '/kids-zone/game/strategy-maze',
    '/kids-zone/game/time-management',
  ]) {
    assert.match(landing.body, new RegExp(`href="${route}"`));
  }
});

test('New Kids game routes render session pages with Back navigation', async (t) => {
  const started = await startKidsZoneStoryServer({ port: 0 });
  t.after(() => new Promise<void>((resolve, reject) => {
    started.server.close((error) => error === undefined ? resolve() : reject(error));
  }));

  const routes = [
    ['/kids-zone/game/memory', 'memory-card-page'],
    ['/kids-zone/game/math-challenge', 'math-challenge-page'],
    ['/kids-zone/game/maze', 'maze-page'],
    ['/kids-zone/game/traffic-safety', 'traffic-safety-page'],
    ['/kids-zone/game/zoo-explorer', 'zoo-explorer-page'],
    ['/kids-zone/game/spell-wizard', 'spell-wizard-page'],
    ['/kids-zone/game/sudoku', 'sudoku-page'],
    ['/kids-zone/game/fruit-slice', 'fruit-slice-page'],
    ['/kids-zone/game/weather-dress-up', 'weather-dress-up-page'],
    ['/kids-zone/game/magic-bubble', 'magic-bubble-page'],
    ['/kids-zone/game/strategy-maze', 'strategy-maze-page'],
    ['/kids-zone/game/time-management', 'time-management-page'],
  ] as const;
  for (const [route, marker] of routes) {
    const page = await getText(`${started.baseUrl}${route}`);
    assert.equal(page.statusCode, 200);
    assert.match(page.body, new RegExp(`data-testid="${marker}"`));
    assert.match(page.body, /href="\/kids-zone"/);
    assert.doesNotMatch(page.body, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId/);
  }

  const invalid = await getText(`${started.baseUrl}/kids-zone/game/unknown`);
  assert.equal(invalid.statusCode, 404);
});
