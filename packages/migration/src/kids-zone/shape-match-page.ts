import {
  SHAPE_MATCH_DEFAULT_SHAPE_COUNT,
  SHAPE_MATCH_SHAPES,
  SHAPE_MATCH_TOTAL_ROUNDS,
} from './shape-match.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Shape Match palette could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderShapeMatchPage = (): string => {
  const shapes = serializeForScript(SHAPE_MATCH_SHAPES);
  const content = `<main class="page" data-testid="shape-match-page">
    <header class="topbar">
      <div>
        <h1>🔷 形狀配對</h1>
        <p class="subtitle">找到和目標相同的形狀，完成十回合挑戰！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="shape-match-card" aria-live="polite">
      <div class="match-target">
        <p class="match-label">請找出這個形狀</p>
        <div class="target-shape" id="target-shape" aria-label="目標形狀"></div>
        <p class="target-name" id="target-name"></p>
      </div>
      <div class="round-status"><span>回合</span> <strong id="round">1</strong> / ${SHAPE_MATCH_TOTAL_ROUNDS}<span>・正確 </span><strong id="correct-count">0</strong></div>
      <p class="feedback" id="feedback" role="status"></p>
      <div class="shape-options" id="shape-options" data-testid="shape-match-options"></div>
      <div class="match-ending" id="ending" data-testid="shape-match-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🎉</div>
        <h2 class="ending-title">形狀大師！</h2>
        <p>你成功完成了所有回合！</p>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" data-testid="shape-match-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .match-target { display: grid; justify-items: center; gap: .45rem; padding: 1rem; border-radius: 1rem; background: #fff9ed; }
      .match-label, .target-name, .feedback { margin-bottom: 0; text-align: center; }
      .match-label { color: #766b8b; font-weight: 700; }
      .target-shape { display: grid; min-height: 7rem; place-items: center; font-size: clamp(5rem, 22vw, 8rem); filter: drop-shadow(0 .4rem .5rem rgba(81, 53, 143, .18)); }
      .target-name { font-size: 1.2rem; font-weight: 800; }
      .round-status { margin: 1rem 0; color: #675d78; text-align: center; }
      .feedback { min-height: 1.6rem; color: #6045a5; font-weight: 700; }
      .shape-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .75rem; margin-top: 1rem; }
      .shape-option { display: grid; min-height: 7rem; place-items: center; gap: .3rem; padding: .7rem; border: .2rem solid transparent; border-radius: 1rem; cursor: pointer; background: #fff; box-shadow: 0 .3rem .8rem rgba(81, 53, 143, .12); }
      .shape-option:hover, .shape-option:focus-visible { border-color: #f59e0b; transform: translateY(-1px); }
      .option-shape { font-size: 3rem; }
      .option-name { color: #675d78; font-size: .85rem; font-weight: 700; }
      .match-ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      @media (max-width: 480px) { .shape-options { gap: .5rem; } .shape-option { min-height: 6rem; padding: .4rem; } .option-shape { font-size: 2.5rem; } }
    </style>
  </main>
  <script>
    const SHAPES = ${shapes};
    const TOTAL_ROUNDS = ${SHAPE_MATCH_TOTAL_ROUNDS};
    const SHAPE_COUNT = ${SHAPE_MATCH_DEFAULT_SHAPE_COUNT};
    const elements = {
      score: document.querySelector('#score'),
      round: document.querySelector('#round'),
      correctCount: document.querySelector('#correct-count'),
      targetShape: document.querySelector('#target-shape'),
      targetName: document.querySelector('#target-name'),
      feedback: document.querySelector('#feedback'),
      options: document.querySelector('#shape-options'),
      ending: document.querySelector('#ending'),
      endingScore: document.querySelector('#ending-score'),
      stars: document.querySelector('#stars'),
      endingActions: document.querySelector('#ending-actions'),
    };
    let state;

    function shuffle(items) {
      return items.sort(() => Math.random() - 0.5);
    }

    function starsFor(score) {
      const maxScore = TOTAL_ROUNDS * 100 + ((TOTAL_ROUNDS * (TOTAL_ROUNDS - 1)) / 2) * 20;
      const percentage = maxScore === 0 ? 0 : score / maxScore;
      return percentage >= 0.8 ? 3 : percentage >= 0.5 ? 2 : 1;
    }

    function nextRound() {
      const options = shuffle(SHAPES.slice()).slice(0, SHAPE_COUNT);
      state.options = options;
      state.target = options[Math.floor(Math.random() * options.length)];
      state.feedback = '';
      render();
    }

    function start() {
      state = { round: 1, score: 0, combo: 0, correctCount: 0, completed: false, options: [], target: null, feedback: '' };
      nextRound();
    }

    function render() {
      elements.score.textContent = String(state.score);
      elements.round.textContent = String(Math.min(state.round, TOTAL_ROUNDS));
      elements.correctCount.textContent = String(state.correctCount);
      elements.feedback.textContent = state.feedback;
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      elements.options.replaceChildren();
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(starsFor(state.score)) + '☆'.repeat(3 - starsFor(state.score));
        elements.endingScore.textContent = String(state.score);
        return;
      }
      elements.targetShape.textContent = state.target.emoji;
      elements.targetName.textContent = state.target.name;
      state.options.forEach((shape) => {
        const button = document.createElement('button');
        button.className = 'shape-option';
        button.type = 'button';
        button.dataset.shapeId = shape.id;
        button.innerHTML = '<span class="option-shape" aria-hidden="true"></span><span class="option-name"></span>';
        button.querySelector('.option-shape').textContent = shape.emoji;
        button.querySelector('.option-name').textContent = shape.name;
        button.addEventListener('click', () => choose(shape.id));
        elements.options.append(button);
      });
    }

    function choose(shapeId) {
      if (state.completed) return;
      if (shapeId !== state.target.id) {
        state = { ...state, combo: 0, feedback: '❌ 再試試看！要找的是' + state.target.name };
        render();
        return;
      }
      const points = 100 + state.combo * 20;
      const nextCombo = state.combo + 1;
      state = { ...state, score: state.score + points, combo: nextCombo, correctCount: state.correctCount + 1, feedback: '✅ 正確！ +' + points };
      if (state.correctCount >= TOTAL_ROUNDS) {
        state = { ...state, completed: true };
        render();
        return;
      }
      render();
      window.setTimeout(() => {
        state = { ...state, round: state.round + 1 };
        nextRound();
      }, 650);
    }

    document.querySelector('#restart-button').addEventListener('click', start);
    start();
  </script>`;
  return pageShell('形狀配對', content);
};
