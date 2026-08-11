import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceMathChallenge,
  createInitialMathChallengeState,
  createMathChallengeQuestion,
  getMathChallengeStars,
  MATH_CHALLENGE_TOTAL_QUESTIONS,
  restartMathChallenge,
  submitMathAnswer,
} from '../src/kids-zone/math-challenge.js';
import { renderMathChallengePage } from '../src/kids-zone/math-challenge-page.js';

test('Math Challenge recovers the four legacy question generators', () => {
  const addition = createMathChallengeQuestion(() => 0);
  assert.deepEqual(addition, { num1: 1, num2: 1, operator: '+', answer: 2 });

  const subtractionValues = [0.25, 0, 0];
  const subtraction = createMathChallengeQuestion(() => subtractionValues.shift() ?? 0);
  assert.equal(subtraction.operator, '-');
  assert.equal(subtraction.num1, 20);
  assert.equal(subtraction.num2, 0);
  assert.equal(subtraction.answer, 20);

  const multiplicationValues = [0.5, 0, 0];
  const multiplication = createMathChallengeQuestion(() => multiplicationValues.shift() ?? 0);
  assert.deepEqual(multiplication, { num1: 1, num2: 1, operator: '×', answer: 1 });

  const divisionValues = [0.75, 0, 0];
  const division = createMathChallengeQuestion(() => divisionValues.shift() ?? 0);
  assert.deepEqual(division, { num1: 2, num2: 2, operator: '÷', answer: 1 });
});

test('Math Challenge starts clean and scores combo-correct answers', () => {
  const state = createInitialMathChallengeState(() => 0);
  assert.equal(state.totalQuestions, MATH_CHALLENGE_TOTAL_QUESTIONS);
  assert.equal(state.questionNumber, 1);
  assert.equal(state.score, 0);
  assert.equal(state.correctCount, 0);
  assert.equal(state.combo, 0);
  assert.equal(state.completed, false);

  const answered = submitMathAnswer(state, state.currentQuestion.answer);
  assert.equal(answered.score, 100);
  assert.equal(answered.correctCount, 1);
  assert.equal(answered.combo, 1);
  assert.equal(answered.lastResult, 'correct');
  assert.equal(answered.pendingAdvance, true);

  const next = advanceMathChallenge(answered, () => 0);
  assert.equal(next.questionNumber, 2);
  assert.equal(next.pendingAdvance, false);
  assert.equal(next.feedback, null);
});

test('Math Challenge advances after an incorrect answer and resets combo', () => {
  const state = createInitialMathChallengeState(() => 0);
  const answered = submitMathAnswer(state, state.currentQuestion.answer + 1);
  assert.equal(answered.score, 0);
  assert.equal(answered.correctCount, 0);
  assert.equal(answered.combo, 0);
  assert.equal(answered.lastResult, 'incorrect');
  assert.match(answered.feedback ?? '', /答案是 2/);
  assert.equal(advanceMathChallenge(answered, () => 0).questionNumber, 2);
});

test('Math Challenge completes fifteen correct questions with legacy score and stars', () => {
  let state = createInitialMathChallengeState(() => 0);
  for (let question = 0; question < MATH_CHALLENGE_TOTAL_QUESTIONS; question += 1) {
    state = submitMathAnswer(state, state.currentQuestion.answer);
    state = advanceMathChallenge(state, () => 0);
  }

  assert.equal(state.completed, true);
  assert.equal(state.correctCount, MATH_CHALLENGE_TOTAL_QUESTIONS);
  assert.equal(state.score, 3600);
  assert.equal(state.stars, 3);
  assert.equal(getMathChallengeStars(14), 3);
  assert.equal(getMathChallengeStars(11), 2);
  assert.equal(getMathChallengeStars(10), 1);
});

test('Math Challenge restart resets all session state', () => {
  const state = createInitialMathChallengeState(() => 0);
  const answered = submitMathAnswer(state, state.currentQuestion.answer);
  const restarted = restartMathChallenge(() => 0.5);
  assert.equal(answered.score, 100);
  assert.equal(restarted.questionNumber, 1);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.correctCount, 0);
  assert.equal(restarted.combo, 0);
  assert.equal(restarted.completed, false);
});

test('Math Challenge page is session-only and exposes keyboard and keypad input', () => {
  const page = renderMathChallengePage();
  assert.match(page, /data-testid="math-challenge-page"/);
  assert.match(page, /data-testid="math-challenge-question"/);
  assert.match(page, /data-testid="math-challenge-keypad"/);
  assert.match(page, /data-testid="math-challenge-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission|reward/);
});
