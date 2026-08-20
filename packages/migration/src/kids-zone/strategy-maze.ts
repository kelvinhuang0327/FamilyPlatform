export interface StrategyMazePosition {
  readonly x: number;
  readonly y: number;
}

export type StrategyMazeDirection = 'up' | 'down' | 'left' | 'right';
export type StrategyMazeEnemyType = 'ghost' | 'dragon';
export type StrategyMazeStatus = 'active' | 'complete' | 'game-over';
export type StrategyMazeEvent =
  | 'ready'
  | 'moved'
  | 'blocked'
  | 'key'
  | 'shield'
  | 'trap'
  | 'shielded-trap'
  | 'enemy'
  | 'shielded-enemy'
  | 'goal-locked'
  | 'complete'
  | 'game-over';

export interface StrategyMazeEnemy {
  readonly id: number;
  readonly position: StrategyMazePosition;
  readonly direction: StrategyMazeDirection;
  readonly type: StrategyMazeEnemyType;
}

export interface StrategyMazeState {
  readonly size: number;
  readonly player: StrategyMazePosition;
  readonly goal: StrategyMazePosition;
  readonly walls: ReadonlySet<string>;
  readonly traps: ReadonlySet<string>;
  readonly keys: ReadonlySet<string>;
  readonly shields: ReadonlySet<string>;
  readonly enemies: readonly StrategyMazeEnemy[];
  readonly collectedKeys: number;
  readonly health: number;
  readonly shieldActive: number;
  readonly moves: number;
  readonly status: StrategyMazeStatus;
  readonly score: number;
  readonly lastEvent: StrategyMazeEvent;
}

export type StrategyMazeRandomSource = () => number;

export const STRATEGY_MAZE_SIZE = 12;
export const STRATEGY_MAZE_REQUIRED_KEYS = 3;
export const STRATEGY_MAZE_TRAP_COUNT = 10;
export const STRATEGY_MAZE_SHIELD_COUNT = 2;
export const STRATEGY_MAZE_ENEMY_COUNT = 5;
export const STRATEGY_MAZE_WALL_PROBABILITY = 0.25;
export const STRATEGY_MAZE_SHIELD_STEPS = 10;
export const STRATEGY_MAZE_ENEMY_TICK_MS = 800;

type StrategyMazeKernel = {
  createSession: (random?: StrategyMazeRandomSource) => StrategyMazeState;
  movePlayer: (
    state: StrategyMazeState,
    directionOrDx: StrategyMazeDirection | number,
    dy?: number,
  ) => StrategyMazeState;
  tickEnemies: (state: StrategyMazeState, random?: StrategyMazeRandomSource) => StrategyMazeState;
  restart: (random?: StrategyMazeRandomSource) => StrategyMazeState;
};

/*
 * Keep the gameplay kernel self-contained so the server-rendered page can use
 * the exact same transition implementation as the typed state module.
 */
const createStrategyMazeKernel = (): StrategyMazeKernel => {
  const size = 12;
  const requiredKeys = 3;
  const trapCount = 10;
  const shieldCount = 2;
  const enemyCount = 5;
  const wallProbability = 0.25;
  const shieldSteps = 10;
  const directions = {
    up: { dx: 0, dy: -1 },
    down: { dx: 0, dy: 1 },
    left: { dx: -1, dy: 0 },
    right: { dx: 1, dy: 0 },
  };
  const directionNames = ['up', 'down', 'left', 'right'];
  const start = { x: 0, y: 0 };
  const goal = { x: size - 1, y: size - 1 };
  const positionKey = (x: number, y: number): string => `${x},${y}`;
  const isProtectedCorner = (x: number, y: number): boolean =>
    (x < 2 && y < 2) || (x > size - 3 && y > size - 3);
  const randomIndex = (length: number, random: StrategyMazeRandomSource): number => {
    if (length <= 0) throw new RangeError('Cannot choose from an empty Strategy Maze list.');
    const value = random();
    if (!Number.isFinite(value)) throw new RangeError('Strategy Maze random source must return a finite number.');
    return Math.max(0, Math.min(length - 1, Math.floor(value * length)));
  };
  const boardPositions = (): StrategyMazePosition[] => {
    const positions: StrategyMazePosition[] = [];
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) positions.push({ x, y });
    }
    return positions;
  };
  const isStartOrGoal = (x: number, y: number): boolean =>
    (x === start.x && y === start.y) || (x === goal.x && y === goal.y);
  const availablePositions = (
    walls: ReadonlySet<string>,
    excluded: ReadonlySet<string>,
  ): StrategyMazePosition[] => boardPositions().filter((position) => {
    const key = positionKey(position.x, position.y);
    return !isStartOrGoal(position.x, position.y) && !walls.has(key) && !excluded.has(key);
  });
  const pickPositions = (
    count: number,
    candidates: StrategyMazePosition[],
    random: StrategyMazeRandomSource,
  ): Set<string> => {
    if (candidates.length < count) throw new RangeError('Strategy Maze could not place all session items.');
    const remaining = [...candidates];
    const picked = new Set<string>();
    for (let index = 0; index < count; index += 1) {
      const position = remaining.splice(randomIndex(remaining.length, random), 1)[0]!;
      picked.add(positionKey(position.x, position.y));
    }
    return picked;
  };
  const scoreForSuccess = (state: Pick<StrategyMazeState, 'moves' | 'collectedKeys' | 'health'>): number =>
    Math.max(2000 - state.moves * 5 + state.collectedKeys * 100 + state.health * 200, 0);
  const scoreForFailure = (state: Pick<StrategyMazeState, 'moves' | 'collectedKeys'>): number =>
    Math.max(state.collectedKeys * 100 - state.moves, 0);
  const hasEnemyAt = (enemies: readonly StrategyMazeEnemy[], position: StrategyMazePosition): boolean =>
    enemies.some((enemy) => enemy.position.x === position.x && enemy.position.y === position.y);

  const createSession = (random: StrategyMazeRandomSource = Math.random): StrategyMazeState => {
    const walls = new Set<string>();
    for (const position of boardPositions()) {
      if (isProtectedCorner(position.x, position.y)) continue;
      if (random() < wallProbability) walls.add(positionKey(position.x, position.y));
    }

    // The legacy generator protects both corners but can otherwise overfill the
    // board with a pathological injected RNG. Keep all item counts valid.
    const placementCapacity = trapCount + requiredKeys + shieldCount;
    while (availablePositions(walls, new Set()).length < placementCapacity) {
      const wallToRemove = [...walls].find((key) => {
        const coordinates = key.split(',').map(Number);
        const x = coordinates[0] ?? 0;
        const y = coordinates[1] ?? 0;
        return !isProtectedCorner(x, y);
      });
      if (wallToRemove === undefined) break;
      walls.delete(wallToRemove);
    }

    const traps = pickPositions(trapCount, availablePositions(walls, new Set()), random);
    const keys = pickPositions(requiredKeys, availablePositions(walls, traps), random);
    const shields = pickPositions(shieldCount, availablePositions(walls, new Set([...traps, ...keys])), random);
    const enemyCandidates = availablePositions(walls, traps);
    const enemies: StrategyMazeEnemy[] = [];
    for (let id = 0; id < enemyCount; id += 1) {
      const position = enemyCandidates[randomIndex(enemyCandidates.length, random)]!;
      const direction = directionNames[randomIndex(directionNames.length, random)] as StrategyMazeDirection;
      const type = (random() > 0.5 ? 'ghost' : 'dragon') as StrategyMazeEnemyType;
      enemies.push({ id, position, direction, type });
    }

    return {
      size,
      player: start,
      goal,
      walls,
      traps,
      keys,
      shields,
      enemies,
      collectedKeys: 0,
      health: 3,
      shieldActive: 0,
      moves: 0,
      status: 'active',
      score: 0,
      lastEvent: 'ready',
    };
  };

  const movePlayer = (
    state: StrategyMazeState,
    directionOrDx: StrategyMazeDirection | number,
    dy?: number,
  ): StrategyMazeState => {
    if (state.status !== 'active') return state;
    const dx = typeof directionOrDx === 'number' ? directionOrDx : directions[directionOrDx].dx;
    const nextDy = typeof directionOrDx === 'number' ? (dy ?? 0) : directions[directionOrDx].dy;
    const next = { x: state.player.x + dx, y: state.player.y + nextDy };
    const nextKey = positionKey(next.x, next.y);
    if (
      next.x < 0 || next.x >= size ||
      next.y < 0 || next.y >= size ||
      state.walls.has(nextKey)
    ) return { ...state, lastEvent: 'blocked' };

    const wasShielded = state.shieldActive > 0;
    let shieldActive = wasShielded ? state.shieldActive - 1 : 0;
    const keys = new Set(state.keys);
    const shields = new Set(state.shields);
    const collectedKey = keys.delete(nextKey);
    const collectedKeys = state.collectedKeys + (collectedKey ? 1 : 0);
    const collectedShield = shields.delete(nextKey);
    if (collectedShield) shieldActive = shieldSteps;

    let health = state.health;
    let lastEvent: StrategyMazeEvent = collectedShield
      ? 'shield'
      : collectedKey
        ? 'key'
        : 'moved';
    let status: StrategyMazeStatus = 'active';
    const moves = state.moves + 1;

    if (state.traps.has(nextKey)) {
      if (wasShielded) {
        lastEvent = 'shielded-trap';
      } else {
        health -= 1;
        lastEvent = 'trap';
      }
    }

    if (health > 0 && hasEnemyAt(state.enemies, next)) {
      if (shieldActive > 0 || wasShielded) {
        lastEvent = 'shielded-enemy';
      } else {
        health -= 1;
        lastEvent = 'enemy';
      }
    }

    if (health <= 0) {
      status = 'game-over';
      lastEvent = 'game-over';
    } else if (next.x === goal.x && next.y === goal.y) {
      if (collectedKeys >= requiredKeys) {
        status = 'complete';
        lastEvent = 'complete';
      } else {
        lastEvent = 'goal-locked';
      }
    }

    const nextState: StrategyMazeState = {
      ...state,
      player: next,
      keys,
      shields,
      collectedKeys,
      health,
      shieldActive,
      moves,
      status,
      score: status === 'complete'
        ? scoreForSuccess({ moves, collectedKeys, health })
        : status === 'game-over'
          ? scoreForFailure({ moves, collectedKeys })
          : state.score,
      lastEvent,
    };
    return nextState;
  };

  const tickEnemies = (
    state: StrategyMazeState,
    random: StrategyMazeRandomSource = Math.random,
  ): StrategyMazeState => {
    if (state.status !== 'active') return state;
    const enemies = state.enemies.map((enemy) => {
      let direction = enemy.direction;
      if (random() < 0.3) {
        direction = directionNames[randomIndex(directionNames.length, random)] as StrategyMazeDirection;
      }
      const delta = directions[direction];
      const next = { x: enemy.position.x + delta.dx, y: enemy.position.y + delta.dy };
      if (
        next.x >= 0 && next.x < size &&
        next.y >= 0 && next.y < size &&
        !state.walls.has(positionKey(next.x, next.y))
      ) return { ...enemy, position: next, direction };

      const newDirection = directionNames[randomIndex(directionNames.length, random)] as StrategyMazeDirection;
      return { ...enemy, direction: newDirection };
    });

    if (!hasEnemyAt(enemies, state.player)) return { ...state, enemies };
    if (state.shieldActive > 0) return { ...state, enemies, lastEvent: 'shielded-enemy' };

    const health = state.health - 1;
    const status: StrategyMazeStatus = health <= 0 ? 'game-over' : 'active';
    return {
      ...state,
      enemies,
      health,
      status,
      score: status === 'game-over' ? scoreForFailure(state) : state.score,
      lastEvent: status === 'game-over' ? 'game-over' : 'enemy',
    };
  };

  const restart = (random: StrategyMazeRandomSource = Math.random): StrategyMazeState => createSession(random);

  return { createSession, movePlayer, tickEnemies, restart };
};

const typedKernel = createStrategyMazeKernel();

export const createInitialStrategyMazeState = (
  random: StrategyMazeRandomSource = Math.random,
): StrategyMazeState => typedKernel.createSession(random);

export function moveStrategyMazePlayer(
  state: StrategyMazeState,
  direction: StrategyMazeDirection,
): StrategyMazeState;
export function moveStrategyMazePlayer(
  state: StrategyMazeState,
  dx: number,
  dy: number,
): StrategyMazeState;
export function moveStrategyMazePlayer(
  state: StrategyMazeState,
  directionOrDx: StrategyMazeDirection | number,
  dy?: number,
): StrategyMazeState {
  return typedKernel.movePlayer(state, directionOrDx, dy);
}

export const tickStrategyMazeEnemies = (
  state: StrategyMazeState,
  random: StrategyMazeRandomSource = Math.random,
): StrategyMazeState => typedKernel.tickEnemies(state, random);

export const restartStrategyMaze = (
  random: StrategyMazeRandomSource = Math.random,
): StrategyMazeState => typedKernel.restart(random);

export const calculateStrategyMazeSuccessScore = (state: Pick<StrategyMazeState, 'moves' | 'collectedKeys' | 'health'>): number =>
  Math.max(2000 - state.moves * 5 + state.collectedKeys * 100 + state.health * 200, 0);

export const calculateStrategyMazeFailureScore = (state: Pick<StrategyMazeState, 'moves' | 'collectedKeys'>): number =>
  Math.max(state.collectedKeys * 100 - state.moves, 0);

export const getStrategyMazeBrowserKernelSource = (): string => createStrategyMazeKernel.toString();
