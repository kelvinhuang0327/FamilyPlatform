import assert from 'node:assert/strict';
import test from 'node:test';
import {
  advanceWeatherDressUp,
  checkWeatherDressUpAnswer,
  createInitialWeatherDressUpState,
  getWeatherDressUpItem,
  getWeatherDressUpStars,
  getWeatherDressUpWeather,
  restartWeatherDressUp,
  toggleWeatherDressUpItem,
  WEATHER_DRESS_UP_ITEMS,
  WEATHER_DRESS_UP_TOTAL_ROUNDS,
  WEATHER_DRESS_UP_WEATHERS,
} from '../src/kids-zone/weather-dress-up.js';
import { renderWeatherDressUpPage } from '../src/kids-zone/weather-dress-up-page.js';

const forbiddenPersistence = /localStorage|sessionStorage|indexedDB|saveResult|childId|childName|householdId|parental|mission/;

test('Weather Dress Up exports authoritative weathers, wardrobe items, and initial state', () => {
  assert.equal(WEATHER_DRESS_UP_WEATHERS.length, 4);
  assert.equal(WEATHER_DRESS_UP_ITEMS.length, 12);
  assert.equal(WEATHER_DRESS_UP_TOTAL_ROUNDS, 5);

  const sunny = getWeatherDressUpWeather('sunny');
  assert.equal(sunny.name, '晴天');
  assert.equal(sunny.emoji, '☀️');
  assert.equal(sunny.temperature, '28°C');

  const raincoat = getWeatherDressUpItem('raincoat');
  assert.equal(raincoat.name, '雨衣');
  assert.deepEqual(raincoat.suitableWeather, ['rainy']);
  assert.equal(raincoat.type, 'top');

  assert.throws(() => getWeatherDressUpWeather('stormy'), /Unknown weather/);
  assert.throws(() => getWeatherDressUpItem('spacesuit'), /Unknown weather dress-up item/);

  const state = createInitialWeatherDressUpState(() => 0);
  assert.equal(state.round, 1);
  assert.equal(state.totalRounds, 5);
  assert.equal(state.score, 0);
  assert.equal(state.correctCount, 0);
  assert.equal(state.completed, false);
  assert.equal(state.pendingAdvance, false);
  assert.deepEqual(state.selectedItemIds, []);
  assert.equal(state.feedback, null);
  assert.equal(state.lastResult, null);
  assert.equal(state.stars, 0);
});

test('Weather Dress Up item toggling works and validates items', () => {
  let state = createInitialWeatherDressUpState(() => 0);
  state = toggleWeatherDressUpItem(state, 'tshirt');
  assert.deepEqual(state.selectedItemIds, ['tshirt']);

  state = toggleWeatherDressUpItem(state, 'shorts');
  assert.deepEqual(state.selectedItemIds, ['tshirt', 'shorts']);

  state = toggleWeatherDressUpItem(state, 'tshirt');
  assert.deepEqual(state.selectedItemIds, ['shorts']);

  assert.throws(() => toggleWeatherDressUpItem(state, 'invalid-id'), /Unknown weather dress-up item/);
});

test('Empty or incomplete selection cannot receive credit or advance', () => {
  const state = createInitialWeatherDressUpState(() => 0);
  const checked = checkWeatherDressUpAnswer(state);
  assert.equal(checked.score, 0);
  assert.equal(checked.correctCount, 0);
  assert.equal(checked.pendingAdvance, false);
  assert.equal(checked.lastResult, null);
  assert.match(checked.feedback ?? '', /請至少選擇一件衣物/);
});

test('Perfect evaluation awards 100 points, increments correct count, and gives positive feedback', () => {
  // Mock sunny weather (index 0)
  let state = createInitialWeatherDressUpState(() => 0);
  assert.equal(state.currentWeatherId, 'sunny');

  state = toggleWeatherDressUpItem(state, 'tshirt');
  state = toggleWeatherDressUpItem(state, 'shorts');
  state = toggleWeatherDressUpItem(state, 'hat');
  state = checkWeatherDressUpAnswer(state);

  assert.equal(state.score, 100);
  assert.equal(state.correctCount, 1);
  assert.equal(state.pendingAdvance, true);
  assert.equal(state.lastResult, 'perfect');
  assert.match(state.feedback ?? '', /太棒了！時尚達人/);
});

test('Partial evaluation awards 50 points and does not increment correct count', () => {
  // Mock sunny weather (index 0)
  let state = createInitialWeatherDressUpState(() => 0);
  assert.equal(state.currentWeatherId, 'sunny');

  state = toggleWeatherDressUpItem(state, 'tshirt'); // suitable for sunny
  state = toggleWeatherDressUpItem(state, 'jacket'); // suitable only for winter
  state = checkWeatherDressUpAnswer(state);

  assert.equal(state.score, 50);
  assert.equal(state.correctCount, 0);
  assert.equal(state.pendingAdvance, true);
  assert.equal(state.lastResult, 'partial');
  assert.match(state.feedback ?? '', /還不錯！但有些衣服不太適合/);
});

test('Incorrect evaluation awards 0 points and does not increment correct count', () => {
  // Mock sunny weather (index 0)
  let state = createInitialWeatherDressUpState(() => 0);
  assert.equal(state.currentWeatherId, 'sunny');

  state = toggleWeatherDressUpItem(state, 'jacket'); // winter only
  state = toggleWeatherDressUpItem(state, 'scarf');  // winter only
  state = checkWeatherDressUpAnswer(state);

  assert.equal(state.score, 0);
  assert.equal(state.correctCount, 0);
  assert.equal(state.pendingAdvance, true);
  assert.equal(state.lastResult, 'incorrect');
  assert.match(state.feedback ?? '', /這樣會感冒或中暑/);
});

test('Weather Dress Up advances through five rounds to completion with score accumulation', () => {
  let state = createInitialWeatherDressUpState(() => 0); // sunny

  for (let round = 1; round <= WEATHER_DRESS_UP_TOTAL_ROUNDS; round += 1) {
    assert.equal(state.round, round);
    // select appropriate item for current weather
    const weather = getWeatherDressUpWeather(state.currentWeatherId);
    const suitableItem = WEATHER_DRESS_UP_ITEMS.find((item) => item.suitableWeather.includes(weather.id))!;
    state = toggleWeatherDressUpItem(state, suitableItem.id);
    state = checkWeatherDressUpAnswer(state);
    assert.equal(state.pendingAdvance, true);
    state = advanceWeatherDressUp(state, () => 0.25); // rainy next
  }

  assert.equal(state.completed, true);
  assert.equal(state.pendingAdvance, false);
  assert.equal(state.correctCount, 5);
  assert.equal(state.score, 500);
  assert.equal(state.stars, 3);
});

test('Weather Dress Up star thresholds map accurately to 1, 2, and 3 stars', () => {
  assert.equal(getWeatherDressUpStars(5, 5), 3); // 100% -> 3
  assert.equal(getWeatherDressUpStars(4, 5), 3); // 80% -> 3
  assert.equal(getWeatherDressUpStars(3, 5), 2); // 60% -> 2
  assert.equal(getWeatherDressUpStars(2, 5), 1); // 40% -> 1
  assert.equal(getWeatherDressUpStars(1, 5), 1); // 20% -> 1
  assert.equal(getWeatherDressUpStars(0, 5), 1); // 0% -> 1
});

test('Weather Dress Up restart returns to clean initial session', () => {
  let state = createInitialWeatherDressUpState(() => 0);
  state = toggleWeatherDressUpItem(state, 'tshirt');
  state = checkWeatherDressUpAnswer(state);
  state = advanceWeatherDressUp(state);

  const restarted = restartWeatherDressUp(() => 0.5);
  assert.equal(restarted.round, 1);
  assert.equal(restarted.score, 0);
  assert.equal(restarted.correctCount, 0);
  assert.equal(restarted.completed, false);
  assert.deepEqual(restarted.selectedItemIds, []);
  assert.equal(restarted.feedback, null);
});

test('Weather Dress Up page renders session-only UI with Back navigation and no forbidden persistence', () => {
  const page = renderWeatherDressUpPage();
  assert.match(page, /data-testid="weather-dress-up-page"/);
  assert.match(page, /data-testid="weather-dress-up-items"/);
  assert.match(page, /data-testid="weather-dress-up-submit"/);
  assert.match(page, /data-testid="weather-dress-up-restart"/);
  assert.match(page, /data-testid="weather-dress-up-completion"/);
  assert.match(page, /href="\/kids-zone"/);
  assert.doesNotMatch(page, forbiddenPersistence);
});
