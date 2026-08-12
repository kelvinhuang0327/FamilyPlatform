export interface SudokuCell {
  readonly value: number;
  readonly isFixed: boolean;
  readonly isError: boolean;
  readonly notes: readonly number[];
}

export interface SudokuPosition {
  readonly row: number;
  readonly col: number;
}

export type SudokuGrid = readonly (readonly SudokuCell[])[];
export type SudokuResult = 'correct' | 'incorrect' | 'hint' | null;

export interface SudokuState {
  readonly grid: SudokuGrid;
  readonly solution: readonly (readonly number[])[];
  readonly selectedCell: SudokuPosition | null;
  readonly moves: number;
  readonly hints: number;
  readonly combo: number;
  readonly score: number;
  readonly completed: boolean;
  readonly stars: number;
  readonly lastResult: SudokuResult;
}

export const SUDOKU_GRID_SIZE = 4;
export const SUDOKU_REGION_SIZE = 2;
export const SUDOKU_DEFAULT_HINTS = 3;
export const SUDOKU_MIN_REMOVED_CELLS = 8;
export const SUDOKU_MAX_REMOVED_CELLS = 10;

type RandomSource = () => number;

const randomIndex = (length: number, random: RandomSource): number => {
  if (length <= 0) throw new RangeError('Cannot choose from an empty Sudoku list.');
  return Math.min(length - 1, Math.max(0, Math.floor(random() * length)));
};

const shuffled = <T>(items: readonly T[], random: RandomSource): T[] => {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swapIndex = randomIndex(index + 1, random);
    [result[index], result[swapIndex]] = [result[swapIndex]!, result[index]!];
  }
  return result;
};

export const generateSudokuSolution = (
  random: RandomSource = Math.random,
): readonly (readonly number[])[] => {
  const firstRow = shuffled([1, 2, 3, 4], random);
  return [
    firstRow,
    [firstRow[2]!, firstRow[3]!, firstRow[0]!, firstRow[1]!],
    [firstRow[1]!, firstRow[0]!, firstRow[3]!, firstRow[2]!],
    [firstRow[3]!, firstRow[2]!, firstRow[1]!, firstRow[0]!],
  ];
};

interface MutableSudokuCell {
  value: number;
  isFixed: boolean;
  isError: boolean;
  notes: number[];
}

type MutableSudokuGrid = MutableSudokuCell[][];

const cloneGrid = (grid: SudokuGrid): MutableSudokuGrid =>
  grid.map((row) => row.map((cell) => ({ ...cell, notes: [...cell.notes] })));

const assertPosition = (row: number, col: number): void => {
  if (
    !Number.isInteger(row)
    || !Number.isInteger(col)
    || row < 0
    || row >= SUDOKU_GRID_SIZE
    || col < 0
    || col >= SUDOKU_GRID_SIZE
  ) {
    throw new RangeError(`Sudoku cell ${row},${col} is outside the 4x4 grid.`);
  }
};

const getCellValue = (grid: SudokuGrid, row: number, col: number): number =>
  grid[row]?.[col]?.value ?? 0;

export const isValidSudokuPlacement = (
  grid: SudokuGrid,
  row: number,
  col: number,
  number: number,
): boolean => {
  assertPosition(row, col);
  if (!Number.isInteger(number) || number < 1 || number > SUDOKU_GRID_SIZE) return false;

  for (let candidate = 0; candidate < SUDOKU_GRID_SIZE; candidate += 1) {
    if (candidate !== col && getCellValue(grid, row, candidate) === number) return false;
    if (candidate !== row && getCellValue(grid, candidate, col) === number) return false;
  }

  const blockRow = Math.floor(row / SUDOKU_REGION_SIZE) * SUDOKU_REGION_SIZE;
  const blockCol = Math.floor(col / SUDOKU_REGION_SIZE) * SUDOKU_REGION_SIZE;
  for (let candidateRow = blockRow; candidateRow < blockRow + SUDOKU_REGION_SIZE; candidateRow += 1) {
    for (let candidateCol = blockCol; candidateCol < blockCol + SUDOKU_REGION_SIZE; candidateCol += 1) {
      if ((candidateRow !== row || candidateCol !== col)
        && getCellValue(grid, candidateRow, candidateCol) === number) {
        return false;
      }
    }
  }
  return true;
};

const isGridComplete = (grid: SudokuGrid): boolean =>
  grid.length === SUDOKU_GRID_SIZE
  && grid.every((row) => row.length === SUDOKU_GRID_SIZE)
  && grid.every((row) => row.every((cell) => cell.value !== 0 && !cell.isError));

export const getSudokuStars = (hints: number, moves: number): number => {
  if (hints >= 2 && moves <= 20) return 3;
  if (hints >= 1) return 2;
  return 1;
};

const withCompletion = (
  state: SudokuState,
  grid: SudokuGrid,
  hints = state.hints,
  moves = state.moves,
): SudokuState => {
  const completed = isGridComplete(grid);
  return {
    ...state,
    grid,
    hints,
    moves,
    completed,
    stars: completed ? getSudokuStars(hints, moves) : 0,
  };
};

export const createInitialSudokuState = (
  random: RandomSource = Math.random,
): SudokuState => {
  const solution = generateSudokuSolution(random);
  const removedCount = SUDOKU_MIN_REMOVED_CELLS + randomIndex(3, random);
  const positions = shuffled(
    Array.from({ length: SUDOKU_GRID_SIZE * SUDOKU_GRID_SIZE }, (_, index) => index),
    random,
  );
  const removed = new Set(positions.slice(0, removedCount));
  const grid = solution.map((row, rowIndex) => row.map((value, colIndex) => {
    const isRemoved = removed.has(rowIndex * SUDOKU_GRID_SIZE + colIndex);
    return {
      value: isRemoved ? 0 : value,
      isFixed: !isRemoved,
      isError: false,
      notes: [],
    };
  }));

  return {
    grid,
    solution,
    selectedCell: null,
    moves: 0,
    hints: SUDOKU_DEFAULT_HINTS,
    combo: 0,
    score: 0,
    completed: false,
    stars: 0,
    lastResult: null,
  };
};

export const selectSudokuCell = (
  state: SudokuState,
  row: number,
  col: number,
): SudokuState => {
  assertPosition(row, col);
  if (state.completed || state.grid[row]?.[col]?.isFixed) return state;
  return { ...state, selectedCell: { row, col }, lastResult: null };
};

export const enterSudokuNumber = (
  state: SudokuState,
  number: number,
): SudokuState => {
  if (state.completed || state.selectedCell === null) return state;
  if (!Number.isInteger(number) || number < 1 || number > SUDOKU_GRID_SIZE) {
    throw new RangeError(`Sudoku number ${number} is outside 1-4.`);
  }

  const { row, col } = state.selectedCell;
  const cell = state.grid[row]?.[col];
  if (cell === undefined || cell.isFixed) return state;

  const grid = cloneGrid(state.grid);
  const target = grid[row]![col]!;
  if (target.value === number) {
    target.value = 0;
    target.isError = false;
    return { ...state, grid, lastResult: null };
  }

  target.value = number;
  const valid = isValidSudokuPlacement(grid, row, col, number);
  target.isError = !valid;
  const moves = state.moves + 1;
  if (!valid) {
    return withCompletion({ ...state, combo: 0, lastResult: 'incorrect' }, grid, state.hints, moves);
  }

  const combo = state.combo + 1;
  const score = state.score + 100 + combo * 10;
  return withCompletion(
    { ...state, combo, score, lastResult: 'correct' },
    grid,
    state.hints,
    moves,
  );
};

export const clearSudokuCell = (state: SudokuState): SudokuState => {
  if (state.completed || state.selectedCell === null) return state;
  const { row, col } = state.selectedCell;
  const cell = state.grid[row]?.[col];
  if (cell === undefined || cell.isFixed) return state;

  const grid = cloneGrid(state.grid);
  grid[row]![col]!.value = 0;
  grid[row]![col]!.isError = false;
  return { ...state, grid, lastResult: null };
};

export const useSudokuHint = (state: SudokuState): SudokuState => {
  if (state.completed || state.hints <= 0) return state;

  const grid = cloneGrid(state.grid);
  for (let row = 0; row < SUDOKU_GRID_SIZE; row += 1) {
    for (let col = 0; col < SUDOKU_GRID_SIZE; col += 1) {
      const cell = grid[row]![col]!;
      if (cell.isFixed || (cell.value !== 0 && !cell.isError)) continue;
      for (let number = 1; number <= SUDOKU_GRID_SIZE; number += 1) {
        cell.value = number;
        if (!isValidSudokuPlacement(grid, row, col, number)) continue;
        cell.isFixed = true;
        cell.isError = false;
        const hints = state.hints - 1;
        return withCompletion(
          { ...state, selectedCell: { row, col }, lastResult: 'hint' },
          grid,
          hints,
          state.moves,
        );
      }
      cell.value = 0;
      cell.isError = false;
    }
  }
  return state;
};

export const restartSudoku = (
  random: RandomSource = Math.random,
): SudokuState => createInitialSudokuState(random);

export const chooseSudokuCell = selectSudokuCell;
export const fillSudokuNumber = enterSudokuNumber;
