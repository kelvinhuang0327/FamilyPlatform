export interface MazePosition {
  readonly x: number;
  readonly y: number;
}

export interface MazeItem extends MazePosition {
  readonly id: string;
  readonly type: 'star';
}

export type MazeMoveResult = 'moved' | 'blocked' | 'completed';

export interface MazeState {
  readonly size: number;
  readonly player: MazePosition;
  readonly goal: MazePosition;
  readonly walls: ReadonlySet<string>;
  readonly items: readonly MazeItem[];
  readonly collectedItems: number;
  readonly moves: number;
  readonly completed: boolean;
  readonly score: number;
  readonly stars: number;
  readonly lastMove: MazeMoveResult | null;
}

export const MAZE_DEFAULT_SIZE = 10;
export const MAZE_EASY_SIZE = 6;
export const MAZE_ITEM_COUNT = 5;

type RandomSource = () => number;

const positionKey = (position: MazePosition): string => `${position.x},${position.y}`;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty maze list.');
  return Math.min(length - 1, Math.floor(random() * length));
};

const shuffled = <T>(items: readonly T[], random: RandomSource): T[] => {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1, random);
    [result[index], result[swapIndex]] = [result[swapIndex]!, result[index]!];
  }
  return result;
};

const validateSize = (size: number): void => {
  if (!Number.isInteger(size) || size < 3) throw new RangeError('Maze size must be an integer of at least 3.');
};

export const mazeHasPath = (walls: ReadonlySet<string>, size: number): boolean => {
  validateSize(size);
  const goal = `${size - 1},${size - 1}`;
  const queue: string[] = ['0,0'];
  const visited = new Set(queue);
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === goal) return true;
    const coordinates = current.split(',').map(Number);
    const x = coordinates[0] ?? 0;
    const y = coordinates[1] ?? 0;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const next = `${x + dx},${y + dy}`;
      const nextX = x + dx;
      const nextY = y + dy;
      if (nextX < 0 || nextX >= size || nextY < 0 || nextY >= size) continue;
      if (walls.has(next) || visited.has(next)) continue;
      visited.add(next);
      queue.push(next);
    }
  }
  return false;
};

const ensurePlayablePath = (walls: Set<string>, size: number): void => {
  if (mazeHasPath(walls, size)) return;
  for (let x = 0; x < size; x += 1) walls.delete(`${x},0`);
  for (let y = 0; y < size; y += 1) walls.delete(`${size - 1},${y}`);
};

export const getMazeStars = (score: number): number => {
  if (score >= 1200) return 3;
  if (score >= 800) return 2;
  return 1;
};

export const createInitialMazeState = (
  random: RandomSource = Math.random,
  size: number = MAZE_DEFAULT_SIZE,
): MazeState => {
  validateSize(size);
  const goal = { x: size - 1, y: size - 1 } as const;
  const wallCount = Math.floor(size * size * 0.2);
  const walls = new Set<string>();
  for (let index = 0; index < wallCount; index += 1) {
    const x = Math.floor(random() * size);
    const y = Math.floor(random() * size);
    if ((x < 2 && y < 2) || (x > size - 3 && y > size - 3)) continue;
    walls.add(`${x},${y}`);
  }
  walls.delete('0,0');
  walls.delete(positionKey(goal));
  ensurePlayablePath(walls, size);

  const available: MazePosition[] = [];
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const position = { x, y };
      if (positionKey(position) === '0,0' || positionKey(position) === positionKey(goal)) continue;
      if (walls.has(positionKey(position))) continue;
      available.push(position);
    }
  }
  const items = shuffled(available, random).slice(0, Math.min(MAZE_ITEM_COUNT, available.length)).map((position, index) => ({
    ...position,
    id: `star-${index}`,
    type: 'star' as const,
  }));

  return {
    size,
    player: { x: 0, y: 0 },
    goal,
    walls,
    items,
    collectedItems: 0,
    moves: 0,
    completed: false,
    score: 0,
    stars: 0,
    lastMove: null,
  };
};

export const moveMazePlayer = (
  state: MazeState,
  dx: number,
  dy: number,
): MazeState => {
  if (state.completed) return state;
  const next = { x: state.player.x + dx, y: state.player.y + dy };
  if (
    next.x < 0 || next.x >= state.size ||
    next.y < 0 || next.y >= state.size ||
    state.walls.has(positionKey(next))
  ) {
    return { ...state, lastMove: 'blocked' };
  }

  const collected = state.items.find((item) => item.x === next.x && item.y === next.y);
  const items = collected === undefined
    ? state.items
    : state.items.filter((item) => item.id !== collected.id);
  const collectedItems = state.collectedItems + (collected === undefined ? 0 : 1);
  const moves = state.moves + 1;
  const completed = next.x === state.goal.x && next.y === state.goal.y;
  const score = completed
    ? Math.max(0, 1000 + collectedItems * 100 - moves * 5)
    : state.score;
  return {
    ...state,
    player: next,
    items,
    collectedItems,
    moves,
    completed,
    score,
    stars: completed ? getMazeStars(score) : 0,
    lastMove: completed ? 'completed' : 'moved',
  };
};

export const restartMaze = (
  random: RandomSource = Math.random,
  size: number = MAZE_DEFAULT_SIZE,
): MazeState => createInitialMazeState(random, size);
