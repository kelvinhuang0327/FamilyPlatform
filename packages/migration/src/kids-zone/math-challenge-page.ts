import {
  MATH_CHALLENGE_OPERATORS,
  MATH_CHALLENGE_TOTAL_QUESTIONS,
} from './math-challenge.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Math Challenge operators could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderMathChallengePage = (): string => {
  const operators = serializeForScript(MATH_CHALLENGE_OPERATORS);
  const content = `<main class="page" data-testid="math-challenge-page">
    <header class="topbar">
      <div>
        <h1>🧮 數學挑戰</h1>
        <p class="subtitle">回答數學問題，挑戰你的計算能力！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="math-challenge" aria-live="polite">
      <div class="stats">
        <div><span>題目</span><strong><span id="question-number">1</span> / ${MATH_CHALLENGE_TOTAL_QUESTIONS}</strong></div>
        <div><span>時間</span><strong id="time">0:00</strong></div>
        <div><span>正確</span><strong id="correct-count">0</strong></div>
      </div>
      <div class="question-card" data-testid="math-challenge-question">
        <span id="num1">?</span><span id="operator"></span><span id="num2">?</span><span>=</span><strong id="answer-display">?</strong>
      </div>
      <p class="feedback" id="feedback" role="status"></p>
      <label class="answer-label" for="answer-input">輸入答案</label>
      <input id="answer-input" data-testid="math-challenge-input" inputmode="numeric" autocomplete="off" type="text" aria-label="答案">
      <div class="keypad" data-testid="math-challenge-keypad">
        <button type="button" data-key="1">1</button><button type="button" data-key="2">2</button><button type="button" data-key="3">3</button>
        <button type="button" data-key="4">4</button><button type="button" data-key="5">5</button><button type="button" data-key="6">6</button>
        <button type="button" data-key="7">7</button><button type="button" data-key="8">8</button><button type="button" data-key="9">9</button>
        <button class="delete" type="button" data-key="DEL">DEL</button><button type="button" data-key="0">0</button><button class="submit" type="button" data-key="OK">OK</button>
      </div>
      <div class="match-ending" id="ending" data-testid="math-challenge-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🎉</div>
        <h2 class="ending-title">數學大師！</h2>
        <p>你完成了所有挑戰</p>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <div class="result-grid"><div><span>正確率</span><strong id="accuracy">0%</strong></div><div><span>總分</span><strong id="ending-score">0</strong></div></div>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" data-testid="math-challenge-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: 1.25rem; }
      .stats > div, .result-grid > div { display: grid; gap: .2rem; padding: .7rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span, .result-grid span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong, .result-grid strong { color: #6045a5; font-size: 1.25rem; }
      .question-card { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: clamp(.45rem, 2vw, 1rem); min-height: 8rem; padding: 1rem; border-radius: 1.25rem; color: #6045a5; background: linear-gradient(135deg, #f1edff, #eef5ff); font-size: clamp(2rem, 10vw, 4rem); font-weight: 800; }
      .question-card > span, .question-card > strong { min-width: 2.7rem; padding: .3rem .55rem; border-radius: .7rem; background: #fff; box-shadow: 0 .25rem .7rem rgba(81, 53, 143, .1); text-align: center; }
      .question-card > strong { border: .18rem solid #cbb9ee; }
      .feedback { min-height: 1.6rem; margin: 1rem 0 .6rem; color: #6045a5; font-weight: 700; text-align: center; }
      .answer-label { display: block; margin-bottom: .35rem; color: #675d78; font-weight: 700; text-align: center; }
      #answer-input { display: block; width: min(100%, 14rem); margin: 0 auto 1rem; padding: .7rem 1rem; border: .15rem solid #cbb9ee; border-radius: .75rem; font: inherit; font-size: 1.5rem; text-align: center; }
      #answer-input:focus { outline: .2rem solid #a36be2; outline-offset: .1rem; }
      .keypad { display: grid; grid-template-columns: repeat(3, minmax(0, 5rem)); justify-content: center; gap: .55rem; }
      .keypad button { min-height: 3.2rem; border: 1px solid #e3d8fa; border-radius: .7rem; color: #3f3158; background: #fff; box-shadow: 0 .25rem .6rem rgba(81, 53, 143, .1); cursor: pointer; font-weight: 800; }
      .keypad button:hover, .keypad button:focus-visible { border-color: #a36be2; background: #f7f2ff; }
      .keypad button[disabled] { cursor: default; opacity: .55; }
      .keypad .delete { color: #b84757; background: #fff5f6; }
      .keypad .submit { color: #fff; background: #6045a5; }
      .match-ending { margin-top: 1.25rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-emoji { font-size: 3rem; }
      .stars { margin: .5rem 0; letter-spacing: .15rem; font-size: 2rem; }
      .result-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: .6rem; margin-top: .8rem; color: #2e2344; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .75rem; margin-top: 1rem; }
      @media (max-width: 480px) { .stats { gap: .4rem; } .stats > div { padding: .55rem .25rem; } .question-card { min-height: 7rem; } }
    </style>
  </main>
  <script>
    const OPERATORS = ${operators};
    const TOTAL_QUESTIONS = ${MATH_CHALLENGE_TOTAL_QUESTIONS};
    const elements = {
      score: document.querySelector('#score'),
      questionNumber: document.querySelector('#question-number'),
      time: document.querySelector('#time'),
      correctCount: document.querySelector('#correct-count'),
      num1: document.querySelector('#num1'),
      operator: document.querySelector('#operator'),
      num2: document.querySelector('#num2'),
      answerDisplay: document.querySelector('#answer-display'),
      input: document.querySelector('#answer-input'),
      feedback: document.querySelector('#feedback'),
      keypad: document.querySelector('.keypad'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      accuracy: document.querySelector('#accuracy'),
      endingScore: document.querySelector('#ending-score'),
      endingActions: document.querySelector('#ending-actions'),
    };
    let state;
    let startedAt;
    let timer;
    let advanceTimer;

    function randomIndex(length) { return Math.min(length - 1, Math.floor(Math.random() * length)); }

    function createQuestion() {
      const operator = OPERATORS[randomIndex(OPERATORS.length)];
      let num1;
      let num2;
      let answer;
      if (operator === '+') { num1 = Math.floor(Math.random() * 50) + 1; num2 = Math.floor(Math.random() * 50) + 1; answer = num1 + num2; }
      if (operator === '-') { num1 = Math.floor(Math.random() * 50) + 20; num2 = Math.floor(Math.random() * num1); answer = num1 - num2; }
      if (operator === '×') { num1 = Math.floor(Math.random() * 12) + 1; num2 = Math.floor(Math.random() * 12) + 1; answer = num1 * num2; }
      if (operator === '÷') { num2 = Math.floor(Math.random() * 10) + 2; answer = Math.floor(Math.random() * 10) + 1; num1 = num2 * answer; }
      return { num1, num2, operator, answer };
    }

    function starsFor(correctCount) {
      const accuracy = correctCount / TOTAL_QUESTIONS;
      return accuracy >= 0.9 ? 3 : accuracy >= 0.7 ? 2 : 1;
    }

    function render() {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      elements.score.textContent = String(state.score);
      elements.questionNumber.textContent = String(state.questionNumber);
      elements.time.textContent = Math.floor(elapsed / 60) + ':' + String(elapsed % 60).padStart(2, '0');
      elements.correctCount.textContent = String(state.correctCount);
      elements.num1.textContent = String(state.question.num1);
      elements.operator.textContent = state.question.operator;
      elements.num2.textContent = String(state.question.num2);
      elements.answerDisplay.textContent = elements.input.value || '?';
      elements.feedback.textContent = state.feedback || '';
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      elements.input.disabled = state.completed || state.pending;
      elements.keypad.querySelectorAll('button').forEach((button) => { button.disabled = state.completed || state.pending; });
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.accuracy.textContent = Math.round((state.correctCount / TOTAL_QUESTIONS) * 100) + '%';
        elements.endingScore.textContent = String(state.score);
      }
    }

    function submit() {
      if (state.completed || state.pending || elements.input.value === '') return;
      const answer = Number.parseInt(elements.input.value, 10);
      if (Number.isNaN(answer)) return;
      const correct = answer === state.question.answer;
      if (correct) {
        const points = 100 + state.combo * 20;
        state.score += points;
        state.correctCount += 1;
        state.combo += 1;
        state.feedback = '✅ 正確！ +' + points;
      } else {
        state.combo = 0;
        state.feedback = '❌ 答案是 ' + state.question.answer;
      }
      state.pending = true;
      render();
      advanceTimer = window.setTimeout(() => {
        if (state.questionNumber >= TOTAL_QUESTIONS) {
          state.completed = true;
          state.pending = false;
          state.stars = starsFor(state.correctCount);
        } else {
          state.questionNumber += 1;
          state.question = createQuestion();
          state.feedback = '';
          state.pending = false;
        }
        elements.input.value = '';
        render();
      }, correct ? 1000 : 1500);
    }

    function addKey(key) {
      if (state.completed || state.pending) return;
      if (key === 'DEL') elements.input.value = elements.input.value.slice(0, -1);
      else if (key === 'OK') { submit(); return; }
      else elements.input.value += key;
      render();
    }

    function restart() {
      if (advanceTimer) window.clearTimeout(advanceTimer);
      state = { questionNumber: 1, question: createQuestion(), score: 0, correctCount: 0, combo: 0, completed: false, pending: false, feedback: '', stars: 0 };
      startedAt = Date.now();
      elements.input.value = '';
      render();
    }

    elements.keypad.addEventListener('click', (event) => {
      const key = event.target.closest('button')?.dataset.key;
      if (key) addKey(key);
    });
    elements.input.addEventListener('keydown', (event) => { if (event.key === 'Enter') submit(); });
    document.querySelector('#restart-button').addEventListener('click', restart);
    timer = window.setInterval(render, 1000);
    restart();
  </script>`;
  return pageShell('數學挑戰', content);
};
