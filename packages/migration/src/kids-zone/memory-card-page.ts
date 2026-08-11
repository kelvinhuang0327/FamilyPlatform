import {
  MEMORY_CARD_DEFAULT_PAIR_COUNT,
  MEMORY_CARD_EMOJIS,
} from './memory-card.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Memory Card palette could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderMemoryCardPage = (): string => {
  const emojis = serializeForScript(MEMORY_CARD_EMOJIS);
  const content = `<main class="page" data-testid="memory-card-page">
    <header class="topbar">
      <div>
        <h1>🎴 記憶翻牌</h1>
        <p class="subtitle">翻開卡片，找出相同的一對！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="memory-card" aria-live="polite">
      <div class="stats">
        <div><span>時間</span><strong id="time">0:00</strong></div>
        <div><span>移動</span><strong id="moves">0</strong></div>
        <div><span>配對</span><strong><span id="matches">0</span> / ${MEMORY_CARD_DEFAULT_PAIR_COUNT}</strong></div>
      </div>
      <p class="feedback" id="feedback" role="status"></p>
      <div class="card-grid" id="card-grid" data-testid="memory-card-options"></div>
      <div class="match-ending" id="ending" data-testid="memory-card-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🎉</div>
        <h2 class="ending-title">恭喜過關！</h2>
        <p>你的記憶力真棒！</p>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" data-testid="memory-card-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: 1rem; }
      .stats > div { display: grid; gap: .2rem; padding: .7rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong { color: #6045a5; font-size: 1.25rem; }
      .feedback { min-height: 1.6rem; margin-bottom: .5rem; color: #6045a5; font-weight: 700; text-align: center; }
      .card-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .65rem; max-width: 38rem; margin: 0 auto; }
      .memory-card { display: grid; aspect-ratio: 1; min-width: 0; place-items: center; border: .2rem solid #fff; border-radius: .85rem; color: #fff; background: linear-gradient(135deg, #6366d9, #8b5edb); box-shadow: 0 .3rem .8rem rgba(81, 53, 143, .16); cursor: pointer; font-size: clamp(1.5rem, 6vw, 2.8rem); transition: transform .15s ease, border-color .15s ease; }
      .memory-card:hover, .memory-card:focus-visible { border-color: #f59e0b; transform: translateY(-1px); }
      .memory-card[disabled] { cursor: default; }
      .memory-card.is-open { color: #2e2344; border-color: #cbb9ee; background: #fff; }
      .memory-card.is-matched { border-color: #4dba83; background: #effcf4; }
      .match-ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-emoji { font-size: 3rem; }
      .stars { letter-spacing: .15rem; font-size: 2rem; }
      .ending-score { margin-bottom: 0; font-size: 1.25rem; }
      @media (max-width: 480px) { .card-grid { gap: .4rem; } .memory-card { border-width: .12rem; } .stats { gap: .4rem; } .stats > div { padding: .55rem .25rem; } }
    </style>
  </main>
  <script>
    const EMOJIS = ${emojis};
    const PAIR_COUNT = ${MEMORY_CARD_DEFAULT_PAIR_COUNT};
    const elements = {
      score: document.querySelector('#score'),
      time: document.querySelector('#time'),
      moves: document.querySelector('#moves'),
      matches: document.querySelector('#matches'),
      feedback: document.querySelector('#feedback'),
      grid: document.querySelector('#card-grid'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      endingScore: document.querySelector('#ending-score'),
      endingActions: document.querySelector('#ending-actions'),
    };
    let state;
    let startedAt;
    let timer;
    let resolutionTimer;

    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }

    function createState() {
      const cards = shuffle([...EMOJIS.slice(0, PAIR_COUNT), ...EMOJIS.slice(0, PAIR_COUNT)]).map((emoji, id) => ({
        id, emoji, isFlipped: false, isMatched: false,
      }));
      return { cards, flipped: [], moves: 0, matches: 0, score: 0, combo: 0, completed: false, pending: false, stars: 0 };
    }

    function starsFor(moves) {
      if (moves <= PAIR_COUNT * 1.5) return 3;
      if (moves <= PAIR_COUNT * 2.5) return 2;
      return 1;
    }

    function render() {
      elements.score.textContent = String(state.score);
      elements.time.textContent = Math.floor((Date.now() - startedAt) / 60000) + ':' + String(Math.floor((Date.now() - startedAt) / 1000) % 60).padStart(2, '0');
      elements.moves.textContent = String(state.moves);
      elements.matches.textContent = String(state.matches);
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      elements.grid.replaceChildren();
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.endingScore.textContent = String(state.score);
        return;
      }
      state.cards.forEach((card) => {
        const button = document.createElement('button');
        button.className = 'memory-card' + (card.isFlipped || card.isMatched ? ' is-open' : '') + (card.isMatched ? ' is-matched' : '');
        button.type = 'button';
        button.dataset.cardId = String(card.id);
        button.disabled = state.pending || card.isFlipped || card.isMatched;
        button.setAttribute('aria-label', card.isFlipped || card.isMatched ? '卡片 ' + card.emoji : '翻開記憶卡片');
        button.textContent = card.isFlipped || card.isMatched ? card.emoji : '?';
        button.addEventListener('click', () => flip(card.id));
        elements.grid.append(button);
      });
    }

    function flip(cardId) {
      if (state.completed || state.pending) return;
      const card = state.cards.find((candidate) => candidate.id === cardId);
      if (!card || card.isFlipped || card.isMatched) return;
      card.isFlipped = true;
      state.flipped.push(cardId);
      if (state.flipped.length !== 2) {
        render();
        return;
      }
      state.moves += 1;
      state.pending = true;
      render();
      const [firstId, secondId] = state.flipped;
      const first = state.cards.find((candidate) => candidate.id === firstId);
      const second = state.cards.find((candidate) => candidate.id === secondId);
      resolutionTimer = window.setTimeout(resolveTurn, first && second && first.emoji === second.emoji ? 500 : 1000);
    }

    function resolveTurn() {
      const [firstId, secondId] = state.flipped;
      const first = state.cards.find((candidate) => candidate.id === firstId);
      const second = state.cards.find((candidate) => candidate.id === secondId);
      if (!first || !second) return;
      if (first.emoji === second.emoji) {
        first.isMatched = true;
        second.isMatched = true;
        state.matches += 1;
        state.score += 100 + state.combo * 50;
        state.combo += 1;
        elements.feedback.textContent = '配對成功！';
        if (state.matches >= PAIR_COUNT) {
          state.completed = true;
          state.stars = starsFor(state.moves);
        }
      } else {
        first.isFlipped = false;
        second.isFlipped = false;
        state.combo = 0;
        elements.feedback.textContent = '再試一次，找找相同的一對！';
      }
      state.flipped = [];
      state.pending = false;
      render();
    }

    function restart() {
      if (resolutionTimer) window.clearTimeout(resolutionTimer);
      state = createState();
      startedAt = Date.now();
      elements.feedback.textContent = '';
      render();
    }

    window.clearInterval(timer);
    timer = window.setInterval(render, 1000);
    document.querySelector('#restart-button').addEventListener('click', restart);
    restart();
  </script>`;
  return pageShell('記憶翻牌', content);
};
