import {
  MAZE_DEFAULT_SIZE,
  MAZE_ITEM_COUNT,
} from './maze.js';
import { pageShell } from './story-page.js';

export const renderMazePage = (): string => {
  const content = `<main class="page" data-testid="maze-page">
    <header class="topbar">
      <div>
        <h1>🐰 迷宮大冒險</h1>
        <p class="subtitle">幫助小兔子收集星星 ⭐ 並找到胡蘿蔔 🥕！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="maze" aria-live="polite">
      <div class="stats">
        <div><span>步數</span><strong id="moves">0</strong></div>
        <div><span>星星</span><strong><span id="collected">0</span> / ${MAZE_ITEM_COUNT}</strong></div>
        <div><span>目標</span><strong>🥕</strong></div>
      </div>
      <p class="feedback" id="feedback" role="status">用方向鍵或按鈕移動小兔子。</p>
      <div class="maze-grid" id="maze-grid" data-testid="maze-grid" aria-label="迷宮遊戲區"></div>
      <div class="controls" aria-label="迷宮方向控制">
        <span></span><button type="button" data-direction="up" aria-label="向上">⬆️</button><span></span>
        <button type="button" data-direction="left" aria-label="向左">⬅️</button><button type="button" data-direction="down" aria-label="向下">⬇️</button><button type="button" data-direction="right" aria-label="向右">➡️</button>
      </div>
      <div class="actions">
        <button class="secondary" id="restart-button" data-testid="maze-restart" type="button">🔄 重新開始</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
      <div class="match-ending" id="ending" data-testid="maze-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🎉</div>
        <h2 class="ending-title">吃到胡蘿蔔了！</h2>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <div class="result-grid"><div><span>收集星星</span><strong id="ending-collected">0</strong></div><div><span>步數</span><strong id="ending-moves">0</strong></div></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong></p>
      </div>
    </section>
    <style>
      .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: 1rem; }
      .stats > div, .result-grid > div { display: grid; gap: .2rem; padding: .7rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span, .result-grid span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong, .result-grid strong { color: #6045a5; font-size: 1.25rem; }
      .feedback { min-height: 1.6rem; margin-bottom: .8rem; color: #6045a5; font-weight: 700; text-align: center; }
      .maze-grid { display: grid; grid-template-columns: repeat(${MAZE_DEFAULT_SIZE}, minmax(0, 1fr)); width: min(100%, 34rem); aspect-ratio: 1; margin: 0 auto; overflow: hidden; border: .25rem solid #31825d; border-radius: 1rem; background: #effcf4; box-shadow: inset 0 0 .8rem rgba(48, 121, 83, .18); }
      .maze-cell { display: grid; min-width: 0; min-height: 0; place-items: center; padding: 0; border: 1px solid rgba(48, 121, 83, .18); color: #2e2344; background: #f7fff9; cursor: pointer; font-size: clamp(.8rem, 4vw, 1.7rem); }
      .maze-cell:hover, .maze-cell:focus-visible { outline: .15rem solid #f59e0b; outline-offset: -.15rem; z-index: 1; }
      .maze-cell.wall { color: transparent; background: #5c626b; cursor: default; }
      .maze-cell.player { background: #d9f8e5; }
      .maze-cell.goal { background: #fff5ce; }
      .maze-cell.item { background: #fffaf0; }
      .maze-cell[disabled] { opacity: 1; }
      .controls { display: grid; grid-template-columns: repeat(3, 3.4rem); justify-content: center; gap: .45rem; margin: 1rem auto 0; }
      .controls button { min-height: 3.2rem; border: 1px solid #cbb9ee; border-radius: .7rem; background: #fff; cursor: pointer; font-size: 1.25rem; }
      .controls button:hover, .controls button:focus-visible { border-color: #a36be2; background: #f7f2ff; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .75rem; margin-top: 1rem; }
      .match-ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-emoji { font-size: 3rem; }
      .stars { letter-spacing: .15rem; font-size: 2rem; }
      .result-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: .6rem; margin-top: .8rem; color: #2e2344; }
      .ending-score { margin-bottom: 0; font-size: 1.25rem; }
      [hidden] { display: none !important; }
      @media (max-width: 480px) { .stats { gap: .4rem; } .stats > div { padding: .55rem .25rem; } .maze-grid { border-width: .15rem; } .controls { grid-template-columns: repeat(3, 3rem); } }
    </style>
  </main>
  <script>
    const SIZE = ${MAZE_DEFAULT_SIZE};
    const ITEM_COUNT = ${MAZE_ITEM_COUNT};
    const elements = {
      score: document.querySelector('#score'),
      moves: document.querySelector('#moves'),
      collected: document.querySelector('#collected'),
      feedback: document.querySelector('#feedback'),
      grid: document.querySelector('#maze-grid'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      endingCollected: document.querySelector('#ending-collected'),
      endingMoves: document.querySelector('#ending-moves'),
      endingScore: document.querySelector('#ending-score'),
    };
    let state;

    function key(x, y) { return x + ',' + y; }

    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }

    function createState() {
      const walls = new Set();
      const wallCount = Math.floor(SIZE * SIZE * 0.2);
      for (let index = 0; index < wallCount; index += 1) {
        const x = Math.floor(Math.random() * SIZE);
        const y = Math.floor(Math.random() * SIZE);
        if ((x < 2 && y < 2) || (x > SIZE - 3 && y > SIZE - 3)) continue;
        walls.add(key(x, y));
      }
      // Keep the legacy random obstacles but leave a dependable route for a complete session.
      for (let x = 0; x < SIZE; x += 1) walls.delete(key(x, 0));
      for (let y = 0; y < SIZE; y += 1) walls.delete(key(SIZE - 1, y));
      const available = [];
      for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
        if (key(x, y) === '0,0' || key(x, y) === key(SIZE - 1, SIZE - 1) || walls.has(key(x, y))) continue;
        available.push({ x, y });
      }
      const items = shuffle(available).slice(0, ITEM_COUNT).map((position, index) => ({ ...position, id: 'star-' + index }));
      return { player: { x: 0, y: 0 }, goal: { x: SIZE - 1, y: SIZE - 1 }, walls, items, collected: 0, moves: 0, completed: false, score: 0, stars: 0 };
    }

    function starsFor(score) { return score >= 1200 ? 3 : score >= 800 ? 2 : 1; }

    function render() {
      elements.score.textContent = String(state.score);
      elements.moves.textContent = String(state.moves);
      elements.collected.textContent = String(state.collected);
      elements.ending.hidden = !state.completed;
      elements.grid.replaceChildren();
      for (let y = 0; y < SIZE; y += 1) for (let x = 0; x < SIZE; x += 1) {
        const button = document.createElement('button');
        const cellKey = key(x, y);
        const wall = state.walls.has(cellKey);
        const player = state.player.x === x && state.player.y === y;
        const goal = state.goal.x === x && state.goal.y === y;
        const item = state.items.find((candidate) => candidate.x === x && candidate.y === y);
        button.className = 'maze-cell' + (wall ? ' wall' : '') + (player ? ' player' : '') + (goal ? ' goal' : '') + (item ? ' item' : '');
        button.type = 'button';
        button.dataset.position = cellKey;
        button.setAttribute('aria-label', wall ? '迷宮牆壁' : player ? '小兔子目前位置' : goal ? '胡蘿蔔終點' : item ? '星星' : '可通行格');
        button.textContent = wall ? '' : player ? '🐰' : goal ? '🥕' : item ? '⭐' : '';
        button.disabled = wall || state.completed;
        if (!wall && !state.completed) button.addEventListener('click', () => moveTo(x, y));
        elements.grid.append(button);
      }
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.endingCollected.textContent = String(state.collected);
        elements.endingMoves.textContent = String(state.moves);
        elements.endingScore.textContent = String(state.score);
      }
    }

    function move(dx, dy) {
      if (state.completed) return;
      const nextX = state.player.x + dx;
      const nextY = state.player.y + dy;
      if (nextX < 0 || nextX >= SIZE || nextY < 0 || nextY >= SIZE || state.walls.has(key(nextX, nextY))) {
        elements.feedback.textContent = '這裡不能走，再試試別的方向！';
        return;
      }
      const itemIndex = state.items.findIndex((item) => item.x === nextX && item.y === nextY);
      if (itemIndex >= 0) { state.items.splice(itemIndex, 1); state.collected += 1; elements.feedback.textContent = '⭐ 收集到星星了！'; }
      state.player = { x: nextX, y: nextY };
      state.moves += 1;
      if (nextX === SIZE - 1 && nextY === SIZE - 1) {
        state.completed = true;
        state.score = Math.max(0, 1000 + state.collected * 100 - state.moves * 5);
        state.stars = starsFor(state.score);
        elements.feedback.textContent = '🎉 抵達終點！';
      }
      render();
    }

    function moveTo(x, y) {
      const dx = x - state.player.x;
      const dy = y - state.player.y;
      if (Math.abs(dx) + Math.abs(dy) === 1) move(dx, dy);
    }

    function restart() { state = createState(); elements.feedback.textContent = '用方向鍵或按鈕移動小兔子。'; render(); }

    const directions = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
    document.querySelectorAll('[data-direction]').forEach((button) => button.addEventListener('click', () => { const [dx, dy] = directions[button.dataset.direction]; move(dx, dy); }));
    window.addEventListener('keydown', (event) => { const moves = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }; const action = moves[event.key]; if (action) { event.preventDefault(); move(action[0], action[1]); } });
    document.querySelector('#restart-button').addEventListener('click', restart);
    restart();
  </script>`;
  return pageShell('迷宮大冒險', content);
};
