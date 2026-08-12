import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createInitialSudokuState,
  enterSudokuNumber,
  getSudokuStars,
  isValidSudokuPlacement,
  restartSudoku,
  selectSudokuCell,
  useSudokuHint,
} from '../src/kids-zone/sudoku.js';
import { renderSudokuPage } from '../src/kids-zone/sudoku-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/;

test('Sudoku starts with the legacy 4x4 grid, 2x2 regions, and 8-10 removed cells', () => {
  const state = createInitialSudokuState(() => 0);
  const emptyCount = state.grid.flat().filter((cell) => cell.value === 0).length;
  assert.equal(state.grid.length, 4);
  assert.equal(state.grid.every((row) => row.length === 4), true);
  assert.ok(emptyCount >= 8 && emptyCount <= 10);
  assert.equal(state.hints, 3);
  assert.equal(state.moves, 0);
  assert.equal(state.score, 0);
  assert.equal(state.completed, false);
  assert.equal(state.solution.flat().every((value) => value >= 1 && value <= 4), true);

  const solvedGrid = state.solution.map((row) => row.map((value) => ({
    value,
    isFixed: true,
    isError: false,
    notes: [],
  })));
  assert.equal(isValidSudokuPlacement(solvedGrid, 0, 0, state.solution[0]![0]!), true);
  assert.equal(isValidSudokuPlacement(solvedGrid, 0, 0, state.solution[0]![1]!), false);
  assert.equal(isValidSudokuPlacement(solvedGrid, 0, 0, state.solution[2]![0]!), false);
  assert.equal(isValidSudokuPlacement(solvedGrid, 0, 0, state.solution[1]![1]!), false);
});

test('Sudoku preserves valid scoring, invalid feedback, clear, and hint rules', () => {
  let state = createInitialSudokuState(() => 0);
  const firstBlank = state.grid.flatMap((row, rowIndex) => row.map((cell, colIndex) => ({ cell, rowIndex, colIndex })))
    .find(({ cell }) => !cell.isFixed);
  assert.notEqual(firstBlank, undefined);
  state = selectSudokuCell(state, firstBlank!.rowIndex, firstBlank!.colIndex);
  state = enterSudokuNumber(state, state.solution[firstBlank!.rowIndex]![firstBlank!.colIndex]!);
  assert.equal(state.grid[firstBlank!.rowIndex]![firstBlank!.colIndex]!.isError, false);
  assert.equal(state.score, 110);
  assert.equal(state.combo, 1);
  assert.equal(state.moves, 1);

  const secondBlank = state.grid[firstBlank!.rowIndex]!.map((cell, colIndex) => ({ cell, colIndex }))
    .find(({ cell, colIndex }) => !cell.isFixed && colIndex !== firstBlank!.colIndex);
  assert.notEqual(secondBlank, undefined);
  const conflictingNumber = state.grid[firstBlank!.rowIndex]!.find((cell) => cell.value !== 0)?.value;
  assert.notEqual(conflictingNumber, undefined);
  state = selectSudokuCell(state, firstBlank!.rowIndex, secondBlank!.colIndex);
  state = enterSudokuNumber(state, conflictingNumber!);
  assert.equal(state.grid[firstBlank!.rowIndex]![secondBlank!.colIndex]!.isError, true);
  assert.equal(state.combo, 0);
  assert.equal(state.score, 110);
  assert.equal(state.moves, 2);

  state = enterSudokuNumber(state, state.grid[firstBlank!.rowIndex]![secondBlank!.colIndex]!.value);
  assert.equal(state.grid[firstBlank!.rowIndex]![secondBlank!.colIndex]!.value, 0);
  assert.equal(state.grid[firstBlank!.rowIndex]![secondBlank!.colIndex]!.isError, false);

  const hinted = useSudokuHint(state);
  assert.equal(hinted.hints, 2);
  assert.equal(hinted.grid.flat().filter((cell) => cell.isFixed).length, state.grid.flat().filter((cell) => cell.isFixed).length + 1);
  assert.equal(hinted.lastResult, 'hint');
});

test('Sudoku completes from the real solution and restart returns a clean session', () => {
  let state = createInitialSudokuState(() => 0.5);
  for (let row = 0; row < 4; row += 1) {
    for (let col = 0; col < 4; col += 1) {
      if (state.grid[row]![col]!.isFixed) continue;
      state = selectSudokuCell(state, row, col);
      state = enterSudokuNumber(state, state.solution[row]![col]!);
    }
  }
  assert.equal(state.completed, true);
  assert.equal(state.stars, getSudokuStars(state.hints, state.moves));
  assert.equal(state.grid.flat().every((cell) => cell.value !== 0 && !cell.isError), true);

  const restarted = restartSudoku(() => 0);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.moves, 0);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.hints, 3);
});

test('Sudoku page exposes browser controls and remains session-only', () => {
  const page = renderSudokuPage();
  assert.match(page, /data-testid="sudoku-page"/);
  assert.match(page, /data-testid="sudoku-grid"/);
  assert.match(page, /data-testid="sudoku-hint"/);
  assert.match(page, /data-testid="sudoku-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
