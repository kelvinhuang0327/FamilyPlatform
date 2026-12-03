import assert from 'node:assert/strict';
import test from 'node:test';
import { previewKidsGameProgress } from '../src/kids-migration/progress-preview.js';

test('preview classifies donor records, preserves null time, and hides unknown data', () => {
  const input = {
    'strategy-maze': {
      completed: true,
      bestScore: 88,
      bestTime: 17.25,
      attempts: 2,
      lastPlayed: '2026-12-01T09:00:00.000Z',
    },
    sudoku: {
      completed: false,
      bestScore: 0,
      bestTime: null,
      attempts: 0,
      lastPlayed: '2026-12-01T17:00:00+08:00',
      childName: 'child-sentinel-42',
      profile: { householdId: 'household-sentinel-42' },
    },
    'time-management': {
      completed: true,
      bestScore: 30,
      bestTime: 0,
      attempts: 1,
      lastPlayed: '2026-12-01T09:00:00Z',
    },
    'shape-match': {
      completed: true,
      bestScore: 'twelve',
      bestTime: 4,
      attempts: 1,
      lastPlayed: '2026-12-01T09:00:00Z',
      rawPayload: 'raw-progress-sentinel-42',
    },
    'unsupported-game-sentinel-42': {
      completed: true,
      bestScore: 500,
      bestTime: 3,
      attempts: 4,
      lastPlayed: '2026-12-01T09:00:00Z',
      childId: 'child-id-sentinel-42',
    },
  };
  const before = structuredClone(input);

  const expected = {
    sourceStatus: 'valid',
    sourceReasonCode: 'valid_progress_map',
    counts: {
      total: 5,
      previewCandidates: 2,
      review: 1,
      rejected: 1,
      unsupported: 1,
      unattributed: 5,
    },
    entries: [
      {
        gameId: 'shape-match',
        classification: 'rejected',
        attribution: 'unmapped',
        reasonCode: 'invalid_best_score',
        progress: null,
      },
      {
        gameId: 'strategy-maze',
        classification: 'preview_candidate',
        attribution: 'unmapped',
        reasonCode: 'preview_candidate_unmapped',
        progress: {
          completed: true,
          bestScore: 88,
          bestTime: 17.25,
          attempts: 2,
          lastPlayed: '2026-12-01T09:00:00.000Z',
        },
      },
      {
        gameId: 'sudoku',
        classification: 'preview_candidate',
        attribution: 'unmapped',
        reasonCode: 'preview_candidate_unmapped',
        progress: {
          completed: false,
          bestScore: 0,
          bestTime: null,
          attempts: 0,
          lastPlayed: '2026-12-01T17:00:00+08:00',
        },
      },
      {
        gameId: 'time-management',
        classification: 'review',
        attribution: 'unmapped',
        reasonCode: 'invalid_best_time',
        progress: null,
      },
      {
        gameId: null,
        classification: 'unsupported',
        attribution: 'unmapped',
        reasonCode: 'unsupported_game',
        progress: null,
      },
    ],
  } as const;

  const actual = previewKidsGameProgress(input);
  assert.deepEqual(actual, expected);
  assert.deepEqual(input, before);
  assert.deepEqual(
    previewKidsGameProgress(Object.fromEntries(Object.entries(input).reverse())),
    actual,
  );

  const serialized = JSON.stringify(actual);
  for (const sentinel of [
    'child-sentinel-42',
    'household-sentinel-42',
    'raw-progress-sentinel-42',
    'child-id-sentinel-42',
    'unsupported-game-sentinel-42',
    'childName',
    'householdId',
    'profile',
  ]) {
    assert.equal(serialized.includes(sentinel), false, `output must not expose ${sentinel}`);
  }

  const classifiedTotal = actual.counts.previewCandidates
    + actual.counts.review
    + actual.counts.rejected
    + actual.counts.unsupported;
  assert.equal(classifiedTotal, actual.counts.total);
});

test('preview rejects malformed maps and classifies malformed supported records', () => {
  assert.deepEqual(previewKidsGameProgress(null), {
    sourceStatus: 'rejected',
    sourceReasonCode: 'invalid_progress_map',
    counts: {
      total: 0,
      previewCandidates: 0,
      review: 0,
      rejected: 0,
      unsupported: 0,
      unattributed: 0,
    },
    entries: [],
  });

  const invalidRecords = [
    [{ 'strategy-maze': { completed: 'yes', bestScore: 1, bestTime: null, attempts: 1, lastPlayed: '2026-12-01T09:00:00Z' } }, 'rejected', 'invalid_completed'],
    [{ sudoku: { completed: true, bestScore: 'one', bestTime: null, attempts: 1, lastPlayed: '2026-12-01T09:00:00Z' } }, 'rejected', 'invalid_best_score'],
    [{ 'time-management': { completed: true, bestScore: 1, bestTime: null, attempts: 1.5, lastPlayed: '2026-12-01T09:00:00Z' } }, 'rejected', 'invalid_attempts'],
    [{ 'shape-match': { completed: true, bestScore: 1, bestTime: -2, attempts: 1, lastPlayed: '2026-12-01T09:00:00Z' } }, 'review', 'invalid_best_time'],
    [{ 'shape-match': { completed: true, bestScore: 1, bestTime: null, attempts: 1, lastPlayed: 'yesterday' } }, 'review', 'invalid_last_played'],
    [{ 'shape-match': { completed: true, bestScore: 1, bestTime: null, attempts: 1, lastPlayed: '2026-02-31T09:00:00Z' } }, 'review', 'invalid_last_played'],
    [{ sudoku: null }, 'rejected', 'invalid_progress_record'],
  ] as const;

  for (const [input, classification, reasonCode] of invalidRecords) {
    const actual = previewKidsGameProgress(input);
    assert.equal(actual.counts.total, 1);
    assert.equal(actual.entries[0]?.classification, classification);
    assert.equal(actual.entries[0]?.reasonCode, reasonCode);
    assert.equal(actual.entries[0]?.progress, null);
  }
});
