import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceTrafficSafety,
  answerTrafficSafety,
  createInitialTrafficSafetyState,
  getTrafficSafetyStars,
  restartTrafficSafety,
  TRAFFIC_SAFETY_QUESTIONS,
  TRAFFIC_SAFETY_TOTAL_QUESTIONS,
} from '../src/kids-zone/traffic-safety.js';
import { renderTrafficSafetyPage } from '../src/kids-zone/traffic-safety-page.js';
import {
  advanceSpellWizard,
  createInitialSpellWizardState,
  getSpellWizardStars,
  restartSpellWizard,
  showSpellWizardHint,
  SPELL_WIZARD_TOTAL_WORDS,
  submitSpellWizardAnswer,
} from '../src/kids-zone/spell-wizard.js';
import { renderSpellWizardPage } from '../src/kids-zone/spell-wizard-page.js';
import {
  advanceZooExplorer,
  answerZooExplorer,
  createInitialZooExplorerState,
  getZooExplorerStars,
  restartZooExplorer,
  ZOO_EXPLORER_ANIMALS,
  ZOO_EXPLORER_HABITATS,
  ZOO_EXPLORER_TOTAL_ROUNDS,
} from '../src/kids-zone/zoo-explorer.js';
import { renderZooExplorerPage } from '../src/kids-zone/zoo-explorer-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission/;

const correctTrafficOption = (state: ReturnType<typeof createInitialTrafficSafetyState>): number =>
  state.questions[state.questionIndex]!.options.findIndex((option) => option.isCorrect);

const correctZooHabitat = (state: ReturnType<typeof createInitialZooExplorerState>): string => {
  const animal = ZOO_EXPLORER_ANIMALS.find((candidate) => candidate.id === state.currentAnimalId);
  if (animal === undefined) throw new Error(`Missing animal ${state.currentAnimalId}.`);
  return animal.habitat;
};

test('Traffic Safety recovers the authoritative question pool and fixed 8-round path', () => {
  const state = createInitialTrafficSafetyState(() => 0.25);
  assert.equal(TRAFFIC_SAFETY_QUESTIONS.length, 15);
  assert.equal(state.questions.length, TRAFFIC_SAFETY_TOTAL_QUESTIONS);
  assert.equal(state.totalQuestions, TRAFFIC_SAFETY_TOTAL_QUESTIONS);
  assert.equal(state.score, 0);
  assert.equal(state.correctCount, 0);
  assert.equal(state.completed, false);
});

test('Traffic Safety keeps an incorrect explanation, scores correct answers, and advances', () => {
  let state = createInitialTrafficSafetyState(() => 0.1);
  const wrongOption = state.questions[state.questionIndex]!.options.findIndex((option) => !option.isCorrect);
  state = answerTrafficSafety(state, wrongOption);
  assert.equal(state.score, 0);
  assert.equal(state.lastResult, 'incorrect');
  assert.equal(state.pendingAdvance, true);
  assert.match(state.feedback ?? '', /不對|危險|錯/);

  state = advanceTrafficSafety(state);
  assert.equal(state.questionIndex, 1);
  assert.equal(state.pendingAdvance, false);

  state = answerTrafficSafety(state, correctTrafficOption(state));
  assert.equal(state.score, 100);
  assert.equal(state.correctCount, 1);
  assert.equal(state.lastResult, 'correct');
  assert.equal(state.carPosition, 12.5);
});

test('Traffic Safety completes eight correct rounds and resets on restart', () => {
  let state = createInitialTrafficSafetyState(() => 0.3);
  for (let question = 0; question < TRAFFIC_SAFETY_TOTAL_QUESTIONS; question += 1) {
    state = answerTrafficSafety(state, correctTrafficOption(state));
    state = advanceTrafficSafety(state);
  }
  assert.equal(state.completed, true);
  assert.equal(state.correctCount, TRAFFIC_SAFETY_TOTAL_QUESTIONS);
  assert.equal(state.score, 800);
  assert.equal(state.stars, 3);
  assert.equal(getTrafficSafetyStars(7), 2);
  assert.equal(getTrafficSafetyStars(8), 3);

  const restarted = restartTrafficSafety(() => 0.4);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.questionIndex, 0);
});

test('Traffic Safety page is session-only and exposes progress, feedback, restart, and Back navigation', () => {
  const page = renderTrafficSafetyPage();
  assert.match(page, /data-testid="traffic-safety-page"/);
  assert.match(page, /data-testid="traffic-safety-options"/);
  assert.match(page, /data-testid="traffic-safety-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});

test('Spell Wizard recovers hints, spelling feedback, combo scoring, and monster damage', () => {
  let state = createInitialSpellWizardState(() => 0.2);
  assert.equal(state.words.length, SPELL_WIZARD_TOTAL_WORDS);
  assert.equal(state.monsterHealth, 100);
  assert.equal(state.score, 0);

  state = showSpellWizardHint(state);
  assert.equal(state.showHint, true);
  state = submitSpellWizardAnswer(state, 'WRONG');
  assert.equal(state.lastResult, 'incorrect');
  assert.equal(state.pendingAdvance, true);
  assert.match(state.feedback ?? '', /答案是/);
  state = advanceSpellWizard(state);
  assert.equal(state.currentIndex, 1);
  assert.equal(state.showHint, false);

  state = submitSpellWizardAnswer(state, state.words[state.currentIndex]!.word.toLowerCase());
  assert.equal(state.lastResult, 'correct');
  assert.equal(state.score, 20);
  assert.equal(state.monsterHealth, 75);
  assert.equal(state.combo, 1);
  assert.equal(state.pendingAdvance, true);
});

test('Spell Wizard completes when the monster is defeated and exposes the legacy star thresholds', () => {
  let state = createInitialSpellWizardState(() => 0.4);
  for (let attack = 0; attack < 4; attack += 1) {
    state = submitSpellWizardAnswer(state, state.words[state.currentIndex]!.word);
    if (!state.completed) state = advanceSpellWizard(state);
  }
  assert.equal(state.completed, true);
  assert.equal(state.monsterHealth, 0);
  assert.equal(state.correctCount, 4);
  assert.equal(state.maxCombo, 4);
  assert.equal(state.score, 110);
  assert.equal(state.stars, 1);
  assert.equal(getSpellWizardStars(149), 1);
  assert.equal(getSpellWizardStars(150), 2);
  assert.equal(getSpellWizardStars(250), 3);

  const restarted = restartSpellWizard(() => 0.5);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.monsterHealth, 100);
  assert.equal(restarted.score, 0);
});

test('Spell Wizard page is session-only and exposes input, hint, completion, restart, and Back navigation', () => {
  const page = renderSpellWizardPage();
  assert.match(page, /data-testid="spell-wizard-page"/);
  assert.match(page, /data-testid="spell-wizard-input"/);
  assert.match(page, /data-testid="spell-wizard-hint"/);
  assert.match(page, /data-testid="spell-wizard-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});

test('Zoo Explorer recovers habitat choices, incorrect feedback, facts, and collection scoring', () => {
  let state = createInitialZooExplorerState(() => 0.2);
  assert.equal(ZOO_EXPLORER_HABITATS.length, 6);
  assert.equal(state.optionIds.length, 4);
  assert.equal(state.round, 1);
  assert.equal(state.score, 0);

  const wrongHabitat = state.optionIds.find((id) => id !== correctZooHabitat(state));
  assert.notEqual(wrongHabitat, undefined);
  state = answerZooExplorer(state, wrongHabitat!);
  assert.equal(state.lastResult, 'incorrect');
  assert.equal(state.pendingAdvance, false);
  assert.equal(state.score, 0);
  assert.match(state.feedback ?? '', /不是牠的家/);

  state = answerZooExplorer(state, correctZooHabitat(state));
  assert.equal(state.lastResult, 'correct');
  assert.equal(state.pendingAdvance, true);
  assert.equal(state.score, 100);
  assert.equal(state.collectedAnimalIds.length, 1);
  assert.notEqual(state.fact, null);
  state = advanceZooExplorer(state, () => 0.3);
  assert.equal(state.round, 2);
  assert.equal(state.pendingAdvance, false);
});

test('Zoo Explorer completes twelve rounds and restarts with session-only state', () => {
  let state = createInitialZooExplorerState(() => 0.35);
  for (let round = 0; round < ZOO_EXPLORER_TOTAL_ROUNDS; round += 1) {
    state = answerZooExplorer(state, correctZooHabitat(state));
    state = advanceZooExplorer(state, () => 0.45);
  }
  assert.equal(state.completed, true);
  assert.equal(state.round, ZOO_EXPLORER_TOTAL_ROUNDS);
  assert.equal(state.correctCount, ZOO_EXPLORER_TOTAL_ROUNDS);
  assert.equal(state.collectedAnimalIds.length, ZOO_EXPLORER_TOTAL_ROUNDS);
  assert.equal(state.score, 1200);
  assert.equal(state.stars, 3);
  assert.equal(getZooExplorerStars(7), 1);
  assert.equal(getZooExplorerStars(8), 2);
  assert.equal(getZooExplorerStars(11), 3);

  const restarted = restartZooExplorer(() => 0.5);
  assert.equal(restarted.completed, false);
  assert.equal(restarted.round, 1);
  assert.equal(restarted.collectedAnimalIds.length, 0);
});

test('Zoo Explorer page is session-only and exposes facts, restart, completion, and Back navigation', () => {
  const page = renderZooExplorerPage();
  assert.match(page, /data-testid="zoo-explorer-page"/);
  assert.match(page, /data-testid="zoo-explorer-options"/);
  assert.match(page, /data-testid="zoo-explorer-restart"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
