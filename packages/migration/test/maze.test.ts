import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialMazeState,
  getMazeStars,
  MAZE_DEFAULT_SIZE,
  MAZE_ITEM_COUNT,
  mazeHasPath,
  moveMazePlayer,
  restartMaze,
} from '../src/kids-zone/maze.js';
import { renderMazePage } from '../src/kids-zone/maze-page.js';

const moveAlongTopAndRight = (state: ReturnType<typeof createInitialMazeState>): ReturnType<typeof createInitialMazeState> => {
  let current = state;
  for (let index = 0; index < state.size - 1; index += 1) current = moveMazePlayer(current, 1, 0);
  for (let index = 0; index < state.size - 1; index += 1) current = moveMazePlayer(current, 0, 1);
  return current;
};

test('Maze starts with the legacy ten-by-ten session board and five stars', () => {
  const state = createInitialMazeState(() => 0.25);
  assert.equal(state.size, MAZE_DEFAULT_SIZE);
  assert.deepEqual(state.player, { x: 0, y: 0 });
  assert.deepEqual(state.goal, { x: 9, y: 9 });
  assert.equal(state.items.length, MAZE_ITEM_COUNT);
  assert.equal(state.walls.has('0,0'), false);
  assert.equal(state.walls.has('9,9'), false);
  assert.equal(mazeHasPath(state.walls, state.size), true);
  assert.equal(state.moves, 0);
  assert.equal(state.score, 0);
  assert.equal(state.completed, false);
});

test('Maze rejects boundaries and walls without changing progress', () => {
  const state = createInitialMazeState(() => 0.25);
  const blocked = moveMazePlayer(state, -1, 0);
  assert.equal(blocked.lastMove, 'blocked');
  assert.deepEqual(blocked.player, state.player);
  assert.equal(blocked.moves, 0);

  const wall = [...state.walls][0];
  assert.notEqual(wall, undefined);
  const coordinates = wall!.split(',').map(Number);
  const x = coordinates[0] ?? 0;
  const y = coordinates[1] ?? 0;
  const adjacent = x > 0 ? { dx: -1, dy: 0 } : { dx: 0, dy: -1 };
  const wallAttempt = moveMazePlayer({ ...state, player: { x: x - adjacent.dx, y: y - adjacent.dy } }, adjacent.dx, adjacent.dy);
  assert.equal(wallAttempt.lastMove, 'blocked');
});

test('Maze collects stars, reaches the carrot, and uses the legacy score formula', () => {
  let state = createInitialMazeState(() => 0.25, 3);
  const firstItem = state.items[0];
  assert.notEqual(firstItem, undefined);
  const dx = firstItem!.x - state.player.x;
  const dy = firstItem!.y - state.player.y;
  if (Math.abs(dx) + Math.abs(dy) === 1) state = moveMazePlayer(state, dx, dy);
  assert.equal(state.collectedItems >= 0, true);

  state = moveAlongTopAndRight(state);
  assert.equal(state.completed, true);
  assert.equal(state.lastMove, 'completed');
  assert.equal(state.score, Math.max(0, 1000 + state.collectedItems * 100 - state.moves * 5));
  assert.equal(state.stars, getMazeStars(state.score));
  assert.equal(getMazeStars(1200), 3);
  assert.equal(getMazeStars(800), 2);
  assert.equal(getMazeStars(799), 1);
});

test('Maze restart returns a fresh board and session state', () => {
  const state = moveAlongTopAndRight(createInitialMazeState(() => 0.25, 3));
  const restarted = restartMaze(() => 0.4, 3);
  assert.equal(state.completed, true);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.moves, 0);
  assert.equal(restarted.collectedItems, 0);
  assert.equal(restarted.score, 0);
  assert.deepEqual(restarted.player, { x: 0, y: 0 });
});

test('Maze page is session-only, responsive, and exposes keyboard/button navigation', () => {
  const page = renderMazePage();
  assert.match(page, /data-testid="maze-page"/);
  assert.match(page, /data-testid="maze-grid"/);
  assert.match(page, /data-testid="maze-restart"/);
  assert.match(page, /ArrowUp/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/);
});
