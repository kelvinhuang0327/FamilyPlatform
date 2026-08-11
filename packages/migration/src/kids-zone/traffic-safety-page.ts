import { TRAFFIC_SAFETY_QUESTIONS, TRAFFIC_SAFETY_TOTAL_QUESTIONS } from './traffic-safety.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Traffic Safety questions could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderTrafficSafetyPage = (): string => {
  const questions = serializeForScript(TRAFFIC_SAFETY_QUESTIONS);
  const content = `<main class="page" data-testid="traffic-safety-page">
    <header class="topbar">
      <div>
        <h1>🚦 交通安全公路旅行</h1>
        <p class="subtitle">回答問題，讓車子安全抵達終點！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <div class="road" aria-label="安全抵達進度">
      <span class="road-mark" aria-hidden="true">🛣️</span>
      <div class="road-track"><div class="car" id="car" aria-hidden="true">🚗</div><span class="finish" aria-hidden="true">🏁</span></div>
    </div>
    <section class="card story-card" id="traffic-safety-card" aria-live="polite">
      <div id="question-view">
        <div class="round-status"><span>關卡</span> <strong id="question-number">1</strong> / ${TRAFFIC_SAFETY_TOTAL_QUESTIONS}<span>・正確 </span><strong id="correct-count">0</strong></div>
        <div class="situation" id="situation"></div>
        <div class="question-emoji" id="question-emoji" aria-hidden="true"></div>
        <h2 class="question" id="question"></h2>
        <div class="traffic-options" id="traffic-options" data-testid="traffic-safety-options"></div>
        <p class="feedback" id="feedback" role="status"></p>
        <div class="actions">
          <button class="choice" id="next-button" data-testid="traffic-safety-next" type="button" hidden>繼續前進 🚗</button>
          <button class="secondary" id="restart-button" data-testid="traffic-safety-restart" type="button">🔄 重新開始</button>
        </div>
      </div>
      <div id="ending" class="ending" data-testid="traffic-safety-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🏆</div>
        <h2 class="ending-title">抵達終點！</h2>
        <p>你完成了交通安全公路旅行！</p>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p>總分：<strong id="ending-score">0</strong> ・ 正確率：<strong id="ending-accuracy">0%</strong></p>
        <div class="actions">
          <button class="choice" id="ending-restart" type="button">🚗 再玩一次</button>
          <a class="secondary" href="/kids-zone">返回遊戲入口</a>
        </div>
      </div>
    </section>
    <style>
      .road { display: flex; align-items: center; gap: .6rem; margin-bottom: 1rem; padding: .7rem; border-radius: 1rem; color: #fff; background: #2d3748; box-shadow: 0 .5rem 1rem rgba(45, 55, 72, .18); }
      .road-mark { font-size: 2rem; }
      .road-track { position: relative; display: flex; align-items: center; width: 100%; min-height: 3.5rem; border-top: .2rem dashed #fff; border-bottom: .2rem dashed #fff; }
      .car { position: absolute; left: 0; z-index: 1; font-size: 2.5rem; transform: translateX(-.1rem); transition: left .35s ease; }
      .finish { margin-left: auto; font-size: 2rem; }
      .round-status, .question, .feedback { text-align: center; }
      .round-status { color: #675d78; }
      .situation { width: fit-content; margin: 1rem auto .5rem; padding: .45rem .8rem; border-radius: 999px; color: #975a16; background: #fef3c7; font-weight: 800; }
      .question-emoji { min-height: 5rem; text-align: center; font-size: clamp(4rem, 18vw, 7rem); }
      .question { min-height: 3.5rem; margin: .5rem auto 1rem; max-width: 42rem; line-height: 1.5; }
      .traffic-options { display: grid; gap: .75rem; }
      .traffic-option { display: flex; align-items: center; gap: .75rem; width: 100%; padding: 1rem; border: .15rem solid #e2e8f0; border-radius: 1rem; cursor: pointer; color: #2d3748; background: #fff; text-align: left; font-weight: 700; box-shadow: 0 .25rem .7rem rgba(81, 53, 143, .08); }
      .traffic-option:hover, .traffic-option:focus-visible { border-color: #f59e0b; transform: translateY(-1px); }
      .traffic-option[disabled] { cursor: default; }
      .traffic-option.is-correct { border-color: #38a169; background: #f0fff4; }
      .traffic-option.is-wrong { border-color: #e53e3e; background: #fff5f5; }
      .option-emoji { font-size: 2rem; }
      .feedback { min-height: 3rem; margin: 1rem 0 0; color: #6045a5; font-weight: 800; line-height: 1.5; }
      .ending { margin-top: 1rem; text-align: center; }
      .ending-emoji { font-size: 5rem; }
      .ending-title { margin-bottom: .5rem; }
      @media (max-width: 480px) { .page { width: min(100% - 1rem, 58rem); } .traffic-option { align-items: flex-start; } .road { padding: .5rem; } }
    </style>
  </main>
  <script>
    const QUESTIONS = ${questions};
    const TOTAL_QUESTIONS = ${TRAFFIC_SAFETY_TOTAL_QUESTIONS};
    const elements = {
      score: document.querySelector('#score'),
      questionNumber: document.querySelector('#question-number'),
      correctCount: document.querySelector('#correct-count'),
      situation: document.querySelector('#situation'),
      questionEmoji: document.querySelector('#question-emoji'),
      question: document.querySelector('#question'),
      options: document.querySelector('#traffic-options'),
      feedback: document.querySelector('#feedback'),
      next: document.querySelector('#next-button'),
      questionView: document.querySelector('#question-view'),
      ending: document.querySelector('#ending'),
      endingScore: document.querySelector('#ending-score'),
      endingAccuracy: document.querySelector('#ending-accuracy'),
      stars: document.querySelector('#stars'),
      car: document.querySelector('#car'),
    };
    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }
    function starsFor(correctCount) {
      const accuracy = correctCount / TOTAL_QUESTIONS;
      return accuracy >= .9 ? 3 : accuracy >= .6 ? 2 : 1;
    }
    function initialState() {
      return { questions: shuffle(QUESTIONS.slice()).slice(0, TOTAL_QUESTIONS), questionIndex: 0, score: 0, correctCount: 0, carPosition: 0, pendingAdvance: false, selectedOptionIndex: null, feedback: '', completed: false, stars: 0 };
    }
    let state = initialState();
    function currentQuestion() { return state.questions[state.questionIndex]; }
    function render() {
      const question = currentQuestion();
      elements.score.textContent = String(state.score);
      elements.correctCount.textContent = String(state.correctCount);
      elements.car.style.left = String(state.carPosition) + '%';
      elements.questionView.hidden = state.completed;
      elements.ending.hidden = !state.completed;
      if (state.completed) {
        elements.endingScore.textContent = String(state.score);
        elements.endingAccuracy.textContent = String(Math.round((state.correctCount / TOTAL_QUESTIONS) * 100)) + '%';
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        return;
      }
      elements.questionNumber.textContent = String(state.questionIndex + 1);
      elements.situation.textContent = question.situation;
      elements.questionEmoji.textContent = question.emoji;
      elements.question.textContent = question.question;
      elements.feedback.textContent = state.feedback;
      elements.next.hidden = !state.pendingAdvance;
      elements.options.replaceChildren();
      question.options.forEach((option, index) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'traffic-option';
        button.dataset.correct = String(option.isCorrect);
        button.disabled = state.pendingAdvance;
        if (state.selectedOptionIndex === index) button.classList.add(option.isCorrect ? 'is-correct' : 'is-wrong');
        const emoji = document.createElement('span');
        emoji.className = 'option-emoji';
        emoji.textContent = option.emoji;
        const text = document.createElement('span');
        text.textContent = option.text;
        button.append(emoji, text);
        button.addEventListener('click', () => answer(index));
        elements.options.append(button);
      });
    }
    function answer(optionIndex) {
      if (state.pendingAdvance || state.completed) return;
      const question = currentQuestion();
      const option = question.options[optionIndex];
      if (!option) return;
      const correct = option.isCorrect;
      state = { ...state, score: correct ? state.score + 100 : state.score, correctCount: correct ? state.correctCount + 1 : state.correctCount, carPosition: correct ? Math.min(100, state.carPosition + (100 / TOTAL_QUESTIONS)) : state.carPosition, pendingAdvance: true, selectedOptionIndex: optionIndex, feedback: option.explanation };
      render();
    }
    function advance() {
      if (!state.pendingAdvance) return;
      if (state.questionIndex + 1 >= TOTAL_QUESTIONS) {
        state = { ...state, pendingAdvance: false, completed: true, stars: starsFor(state.correctCount) };
      } else {
        state = { ...state, questionIndex: state.questionIndex + 1, pendingAdvance: false, selectedOptionIndex: null, feedback: '' };
      }
      render();
    }
    function restart() { state = initialState(); render(); }
    elements.next.addEventListener('click', advance);
    document.querySelector('#restart-button').addEventListener('click', restart);
    document.querySelector('#ending-restart').addEventListener('click', restart);
    render();
  </script>`;
  return pageShell('交通安全公路旅行', content);
};
