import { COLOR_MATCH_COLORS, COLOR_MATCH_TOTAL_ROUNDS } from './color-match.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Color Match palette could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderColorMatchPage = (): string => {
  const palette = serializeForScript(COLOR_MATCH_COLORS);
  const content = `<main class="page" data-testid="color-match-page">
    <header class="topbar">
      <div>
        <h1>🎨 顏色配對</h1>
        <p class="subtitle">找到和目標顏色相同的圖案，完成十回合挑戰！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="color-match-card" aria-live="polite">
      <div class="match-target">
        <p class="match-label">請找到這個顏色</p>
        <div class="target-swatch" id="target-swatch" aria-label="目標顏色"></div>
        <p class="target-name" id="target-name"></p>
      </div>
      <div class="round-status"><span>回合</span> <strong id="round">1</strong> / ${COLOR_MATCH_TOTAL_ROUNDS}<span>・連擊 </span><strong id="combo">0</strong></div>
      <p class="feedback" id="feedback" role="status"></p>
      <div class="color-options" id="color-options" data-testid="color-match-options"></div>
      <div class="match-ending" id="ending" hidden>
        <div class="ending-emoji" aria-hidden="true">🎉</div>
        <h2 class="ending-title">顏色配對完成！</h2>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .match-target { display: grid; justify-items: center; gap: .45rem; padding: 1rem; border-radius: 1rem; background: #faf7ff; }
      .match-label, .target-name, .feedback { margin-bottom: 0; text-align: center; }
      .match-label { color: #766b8b; font-weight: 700; }
      .target-swatch { width: clamp(5rem, 22vw, 8rem); aspect-ratio: 1; border: .5rem solid #fff; border-radius: 50%; box-shadow: 0 .4rem 1rem rgba(81, 53, 143, .18); }
      .target-name { font-size: 1.2rem; font-weight: 800; }
      .round-status { margin: 1rem 0; color: #675d78; text-align: center; }
      .feedback { min-height: 1.6rem; color: #6045a5; font-weight: 700; }
      .color-options { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .75rem; margin-top: 1rem; }
      .color-option { display: grid; min-height: 7rem; place-items: center; gap: .3rem; padding: .7rem; border: .2rem solid transparent; border-radius: 1rem; cursor: pointer; background: #fff; box-shadow: 0 .3rem .8rem rgba(81, 53, 143, .12); }
      .color-option:hover, .color-option:focus-visible { border-color: #a36be2; transform: translateY(-1px); }
      .option-swatch { width: 3.5rem; aspect-ratio: 1; border-radius: 50%; }
      .option-emoji { font-size: 2rem; }
      .option-name { color: #675d78; font-size: .85rem; font-weight: 700; }
      .match-ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      @media (max-width: 480px) { .color-options { gap: .5rem; } .color-option { min-height: 6rem; padding: .4rem; } .option-swatch { width: 2.8rem; } }
    </style>
  </main>
  <script>
    const COLORS = ${palette};
    const TOTAL_ROUNDS = ${COLOR_MATCH_TOTAL_ROUNDS};
    const elements = {
      score: document.querySelector('#score'),
      round: document.querySelector('#round'),
      combo: document.querySelector('#combo'),
      targetSwatch: document.querySelector('#target-swatch'),
      targetName: document.querySelector('#target-name'),
      feedback: document.querySelector('#feedback'),
      options: document.querySelector('#color-options'),
      ending: document.querySelector('#ending'),
      endingScore: document.querySelector('#ending-score'),
      stars: document.querySelector('#stars'),
      endingActions: document.querySelector('#ending-actions'),
    };
    let state = { round: 1, score: 0, combo: 0, correctCount: 0, completed: false };
    let target = COLORS[Math.floor(Math.random() * COLORS.length)];
    let options = shuffle(COLORS.slice());

    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }

    function starsFor(score) {
      const maxScore = TOTAL_ROUNDS * 100 + ((TOTAL_ROUNDS * (TOTAL_ROUNDS - 1)) / 2) * 50;
      const percentage = maxScore === 0 ? 0 : score / maxScore;
      return percentage > 0.8 ? 3 : percentage > 0.5 ? 2 : 1;
    }

    function render() {
      elements.score.textContent = String(state.score);
      elements.round.textContent = String(state.round);
      elements.combo.textContent = String(state.combo);
      elements.targetSwatch.style.backgroundColor = target.hex;
      elements.targetName.textContent = target.name;
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      elements.options.replaceChildren();
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(starsFor(state.score)) + '☆'.repeat(3 - starsFor(state.score));
        elements.endingScore.textContent = String(state.score);
        return;
      }
      options.forEach((color) => {
        const button = document.createElement('button');
        button.className = 'color-option';
        button.type = 'button';
        button.dataset.colorId = String(color.id);
        button.innerHTML = '<span class="option-swatch" aria-hidden="true"></span><span class="option-emoji" aria-hidden="true"></span><span class="option-name"></span>';
        button.querySelector('.option-swatch').style.backgroundColor = color.hex;
        button.querySelector('.option-emoji').textContent = color.emoji;
        button.querySelector('.option-name').textContent = color.name;
        button.addEventListener('click', () => choose(color.id));
        elements.options.append(button);
      });
    }

    function choose(colorId) {
      if (state.completed) return;
      const selected = COLORS.find((color) => color.id === colorId);
      if (!selected) return;
      if (selected.id !== target.id) {
        state = { ...state, combo: 0 };
        elements.feedback.textContent = '再試一次，找找相同的顏色！';
        render();
        return;
      }
      const points = 100 + state.combo * 50;
      const nextCombo = state.combo + 1;
      const nextRound = state.round + 1;
      state = { ...state, score: state.score + points, combo: nextCombo, correctCount: state.correctCount + 1, round: nextRound };
      elements.feedback.textContent = '答對了！';
      if (state.correctCount >= TOTAL_ROUNDS) {
        state = { ...state, completed: true, round: TOTAL_ROUNDS };
        render();
        return;
      }
      target = COLORS[Math.floor(Math.random() * COLORS.length)];
      options = shuffle(COLORS.slice());
      render();
    }

    function restart() {
      state = { round: 1, score: 0, combo: 0, correctCount: 0, completed: false };
      target = COLORS[Math.floor(Math.random() * COLORS.length)];
      options = shuffle(COLORS.slice());
      elements.feedback.textContent = '';
      render();
    }

    document.querySelector('#restart-button').addEventListener('click', restart);
    render();
  </script>`;
  return pageShell('顏色配對', content);
};
