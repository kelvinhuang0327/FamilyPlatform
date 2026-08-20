import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateStrategyMazeFailureScore,
  calculateStrategyMazeSuccessScore,
  createInitialStrategyMazeState,
  restartStrategyMaze,
  moveStrategyMazePlayer,
  type StrategyMazeState,
  STRATEGY_MAZE_ENEMY_COUNT,
  STRATEGY_MAZE_REQUIRED_KEYS,
  STRATEGY_MAZE_SHIELD_COUNT,
  STRATEGY_MAZE_SIZE,
  STRATEGY_MAZE_TRAP_COUNT,
  tickStrategyMazeEnemies,
} from '../src/kids-zone/strategy-maze.js';
import { renderStrategyMazePage } from '../src/kids-zone/strategy-maze-page.js';

const openSession = () => {
  const state = createInitialStrategyMazeState(() => 0.25);
  return {
    ...state,
    walls: new Set<string>(),
    traps: new Set<string>(),
    keys: new Set<string>(),
    shields: new Set<string>(),
    enemies: [],
  };
};

test('Strategy Maze initializes a valid 12 by 12 session with legacy counts', () => {
  const state = createInitialStrategyMazeState(() => 0.25);
  assert.equal(state.size, STRATEGY_MAZE_SIZE);
  assert.deepEqual(state.player, { x: 0, y: 0 });
  assert.deepEqual(state.goal, { x: 11, y: 11 });
  assert.equal(state.keys.size, STRATEGY_MAZE_REQUIRED_KEYS);
  assert.equal(state.shields.size, STRATEGY_MAZE_SHIELD_COUNT);
  assert.equal(state.traps.size, STRATEGY_MAZE_TRAP_COUNT);
  assert.equal(state.enemies.length, STRATEGY_MAZE_ENEMY_COUNT);
  assert.equal(state.walls.has('0,0'), false);
  assert.equal(state.walls.has('11,11'), false);
  assert.equal(state.health, 3);
  assert.equal(state.moves, 0);
  assert.equal(state.status, 'active');
});

test('Strategy Maze rejects out-of-bounds and wall movement but accepts valid movement', () => {
  const state = openSession();
  const outOfBounds = moveStrategyMazePlayer(state, 'left');
  assert.deepEqual(outOfBounds.player, state.player);
  assert.equal(outOfBounds.moves, 0);
  assert.equal(outOfBounds.lastEvent, 'blocked');

  const wallAttempt = moveStrategyMazePlayer({ ...state, walls: new Set(['1,0']) }, 'right');
  assert.deepEqual(wallAttempt.player, state.player);
  assert.equal(wallAttempt.moves, 0);
  assert.equal(wallAttempt.lastEvent, 'blocked');

  const moved = moveStrategyMazePlayer(state, 1, 0);
  assert.deepEqual(moved.player, { x: 1, y: 0 });
  assert.equal(moved.moves, 1);
  assert.equal(moved.lastEvent, 'moved');
});

test('Strategy Maze collects keys and removes them from the board', () => {
  const state = { ...openSession(), keys: new Set(['1,0']) };
  const next = moveStrategyMazePlayer(state, 'right');
  assert.equal(next.collectedKeys, 1);
  assert.equal(next.keys.has('1,0'), false);
  assert.equal(next.lastEvent, 'key');
});

test('Strategy Maze shield grants exactly ten protected movement steps', () => {
  let state: StrategyMazeState = { ...openSession(), shields: new Set(['1,0']) };
  state = moveStrategyMazePlayer(state, 'right');
  assert.equal(state.shieldActive, 10);

  for (let index = 0; index < 10; index += 1) {
    state = moveStrategyMazePlayer(state, index % 2 === 0 ? 'down' : 'up');
  }
  assert.equal(state.shieldActive, 0);
  assert.equal(state.health, 3);
});

test('Strategy Maze applies trap damage and shield protection', () => {
  const trap = { ...openSession(), traps: new Set(['1,0']) };
  const damaged = moveStrategyMazePlayer(trap, 'right');
  assert.equal(damaged.health, 2);
  assert.equal(damaged.lastEvent, 'trap');

  const protectedState = moveStrategyMazePlayer({ ...trap, shieldActive: 1 }, 'right');
  assert.equal(protectedState.health, 3);
  assert.equal(protectedState.shieldActive, 0);
  assert.equal(protectedState.lastEvent, 'shielded-trap');
});

test('Strategy Maze enemy ticks are deterministic and preserve enemy movement rules', () => {
  const state = {
    ...openSession(),
    enemies: [{ id: 0, position: { x: 1, y: 0 }, direction: 'right' as const, type: 'ghost' as const }],
  };
  const next = tickStrategyMazeEnemies(state, () => 0.5);
  assert.deepEqual(next.enemies[0]?.position, { x: 2, y: 0 });
  assert.equal(next.enemies[0]?.direction, 'right');
  assert.equal(next.health, 3);
});

test('Strategy Maze enemy collision damages once per enemy tick and respects shields', () => {
  const enemy = { id: 0, position: { x: 0, y: 1 }, direction: 'up' as const, type: 'dragon' as const };
  const collision = tickStrategyMazeEnemies({ ...openSession(), enemies: [enemy] }, () => 0.5);
  assert.equal(collision.health, 2);
  assert.equal(collision.lastEvent, 'enemy');
  assert.deepEqual(collision.enemies[0]?.position, { x: 0, y: 0 });

  const shielded = tickStrategyMazeEnemies({ ...openSession(), enemies: [enemy], shieldActive: 2 }, () => 0.5);
  assert.equal(shielded.health, 3);
  assert.equal(shielded.lastEvent, 'shielded-enemy');
});

test('Strategy Maze health reaching zero enters GAME OVER with the failure score', () => {
  const enemy = { id: 0, position: { x: 0, y: 1 }, direction: 'up' as const, type: 'ghost' as const };
  const state = { ...openSession(), enemies: [enemy], health: 1, collectedKeys: 1, moves: 2 };
  const gameOver = tickStrategyMazeEnemies(state, () => 0.5);
  assert.equal(gameOver.status, 'game-over');
  assert.equal(gameOver.lastEvent, 'game-over');
  assert.equal(gameOver.score, calculateStrategyMazeFailureScore({ moves: 2, collectedKeys: 1 }));
});

test('Strategy Maze reaching the goal without all keys stays active', () => {
  const state = { ...openSession(), player: { x: 10, y: 11 } };
  const next = moveStrategyMazePlayer(state, 'right');
  assert.deepEqual(next.player, { x: 11, y: 11 });
  assert.equal(next.status, 'active');
  assert.equal(next.lastEvent, 'goal-locked');
});

test('Strategy Maze reaching the goal with all keys completes and uses the success score formula', () => {
  const state = { ...openSession(), player: { x: 10, y: 11 }, collectedKeys: 3, moves: 4, health: 2 };
  const complete = moveStrategyMazePlayer(state, 'right');
  assert.equal(complete.status, 'complete');
  assert.equal(complete.lastEvent, 'complete');
  assert.equal(complete.score, calculateStrategyMazeSuccessScore(complete));
  assert.equal(complete.score, Math.max(2000 - complete.moves * 5 + complete.collectedKeys * 100 + complete.health * 200, 0));
});

test('Strategy Maze score helpers clamp success and failure scores at zero', () => {
  assert.equal(calculateStrategyMazeSuccessScore({ moves: 1000, collectedKeys: 0, health: 0 }), 0);
  assert.equal(calculateStrategyMazeFailureScore({ moves: 20, collectedKeys: 1 }), 80);
  assert.equal(calculateStrategyMazeFailureScore({ moves: 20, collectedKeys: 0 }), 0);
});

test('Strategy Maze restart clears the session and regenerates from the provided RNG', () => {
  const first = createInitialStrategyMazeState(() => 0.25);
  const restarted = restartStrategyMaze(() => 0.5);
  assert.deepEqual(restarted.player, { x: 0, y: 0 });
  assert.equal(restarted.moves, 0);
  assert.equal(restarted.collectedKeys, 0);
  assert.equal(restarted.health, 3);
  assert.equal(restarted.shieldActive, 0);
  assert.equal(restarted.status, 'active');
  assert.equal(restarted.keys.size, STRATEGY_MAZE_REQUIRED_KEYS);
  assert.notDeepEqual([...first.traps], [...restarted.traps]);
});

test('Strategy Maze injected RNG produces a stable session', () => {
  const first = createInitialStrategyMazeState(() => 0.37);
  const second = createInitialStrategyMazeState(() => 0.37);
  assert.deepEqual(second, first);
});

test('Strategy Maze page exposes the board, HUD, controls, outcome states, and session-only boundary', () => {
  const page = renderStrategyMazePage();
  assert.match(page, /data-testid="strategy-maze-page"/);
  assert.match(page, /data-testid="strategy-maze-board"/);
  assert.match(page, /data-testid="strategy-maze-feedback"/);
  assert.match(page, /data-testid="strategy-maze-restart"/);
  assert.match(page, /data-testid="strategy-maze-completion"/);
  assert.match(page, /data-testid="strategy-maze-game-over"/);
  assert.match(page, /data-direction="up"/);
  assert.match(page, /ArrowUp/);
  assert.match(page, /800/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward|transparenttextures/);
});
