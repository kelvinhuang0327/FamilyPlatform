import { getStrategyMazeBrowserKernelSource } from './strategy-maze.js';
import { pageShell } from './story-page.js';

export const renderStrategyMazePage = (): string => {
  const kernelSource = getStrategyMazeBrowserKernelSource();
  const content = `<main class="page strategy-maze-page" data-testid="strategy-maze-page">
    <header class="topbar">
      <div>
        <h1>🏰 地下城策略迷宮</h1>
        <p class="subtitle">避開陷阱與敵人，收集 3 把鑰匙，打開最後的寶箱！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>

    <section class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </section>

    <section class="card story-card" id="strategy-maze" aria-live="polite">
      <div class="stats" aria-label="地下城狀態">
        <div><span>移動</span><strong id="moves">0</strong></div>
        <div><span>鑰匙</span><strong><span id="collected-keys">0</span> / 3 🗝️</strong></div>
        <div><span>生命</span><strong id="health">❤️❤️❤️</strong></div>
        <div><span>護盾</span><strong id="shield">0 🛡️</strong></div>
      </div>
      <p class="feedback" id="feedback" role="status" aria-live="polite" data-testid="strategy-maze-feedback">用方向鍵或按鈕開始移動。</p>
      <div class="legend" aria-label="迷宮圖例"><span>🧝 玩家</span><span>🔒 寶箱</span><span>🗝️ 鑰匙</span><span>🛡️ 護盾</span><span>🔥 陷阱</span><span>👻/🐉 敵人</span></div>
      <div class="strategy-maze-board" id="board" data-testid="strategy-maze-board" role="grid" aria-label="12乘12策略迷宮"></div>
      <div class="controls" aria-label="迷宮方向控制">
        <span></span><button type="button" data-direction="up" aria-label="向上">⬆️</button><span></span>
        <button type="button" data-direction="left" aria-label="向左">⬅️</button><button type="button" data-direction="down" aria-label="向下">⬇️</button><button type="button" data-direction="right" aria-label="向右">➡️</button>
      </div>
      <div class="actions">
        <button class="secondary" id="restart-button" data-testid="strategy-maze-restart" type="button">🔄 重置地圖</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
      <section class="ending" id="complete-panel" data-testid="strategy-maze-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">💎</div>
        <h2>地下城通關！</h2>
        <p>你收集了所有鑰匙，成功奪回寶藏。</p>
        <p class="ending-score">總分：<strong id="complete-score">0</strong></p>
        <div class="actions"><button class="secondary" id="complete-restart" type="button">再次探險</button><a class="secondary" href="/kids-zone">返回大廳</a></div>
      </section>
      <section class="ending ending-danger" id="game-over-panel" data-testid="strategy-maze-game-over" hidden>
        <div class="ending-emoji" aria-hidden="true">☠️</div>
        <h2>GAME OVER</h2>
        <p>冒險者倒下了，下一次小心陷阱與敵人！</p>
        <p class="ending-score">本回合分數：<strong id="game-over-score">0</strong></p>
        <div class="actions"><button class="secondary" id="game-over-restart" type="button">重新挑戰</button><a class="secondary" href="/kids-zone">放棄探險</a></div>
      </section>
    </section>

    <style>
      .strategy-maze-page { padding-bottom: 2rem; }
      .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .6rem; margin-bottom: 1rem; }
      .stats > div { display: grid; gap: .2rem; padding: .7rem .45rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong { color: #6045a5; font-size: clamp(.95rem, 3.5vw, 1.25rem); }
      .feedback { min-height: 1.6rem; margin-bottom: .75rem; color: #6045a5; font-weight: 700; text-align: center; }
      .legend { display: flex; flex-wrap: wrap; justify-content: center; gap: .35rem .7rem; margin-bottom: .75rem; color: #766b8b; font-size: .8rem; }
      .strategy-maze-board { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); width: min(100%, 38rem); aspect-ratio: 1; margin: 0 auto; overflow: hidden; border: .25rem solid #392568; border-radius: 1rem; background: #eee8ff; box-shadow: inset 0 0 .8rem rgba(57, 37, 104, .2); }
      .maze-cell { display: grid; min-width: 0; min-height: 0; place-items: center; padding: 0; border: 1px solid rgba(57, 37, 104, .13); color: #2e2344; background: #fbfaff; font-size: clamp(.55rem, 3.6vw, 1.45rem); line-height: 1; text-align: center; }
      .maze-cell.wall { background: #393640; color: #d6d0e8; }
      .maze-cell.player { background: #d9f8e5; }
      .maze-cell.goal { background: #fff5ce; }
      .maze-cell.item { background: #fffaf0; }
      .maze-cell.enemy { background: #ffe3e3; }
      .controls { display: grid; grid-template-columns: repeat(3, 3.4rem); justify-content: center; gap: .45rem; margin: 1rem auto 0; }
      .controls button { min-height: 3.2rem; border: 1px solid #cbb9ee; border-radius: .7rem; background: #fff; cursor: pointer; font-size: 1.25rem; }
      .controls button:hover, .controls button:focus-visible { border-color: #a36be2; background: #f7f2ff; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .75rem; margin-top: 1rem; }
      .ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-danger { background: linear-gradient(135deg, #d95d63, #9e354e); }
      .ending-emoji { font-size: 3rem; }
      .ending h2 { margin-bottom: .5rem; }
      .ending-score { margin-bottom: 0; font-size: 1.25rem; }
      .ending-score strong { font-size: 1.5rem; }
      [hidden] { display: none !important; }
      @media (max-width: 480px) {
        .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .4rem; }
        .stats > div { padding: .55rem .25rem; }
        .strategy-maze-board { border-width: .15rem; border-radius: .6rem; }
        .controls { grid-template-columns: repeat(3, 3rem); }
      }
    </style>
    <script>
      const __name = (value) => value;
      const strategyMazeGame = (${kernelSource})();
      const elements = {
        board: document.querySelector('#board'),
        feedback: document.querySelector('#feedback'),
        moves: document.querySelector('#moves'),
        collectedKeys: document.querySelector('#collected-keys'),
        health: document.querySelector('#health'),
        shield: document.querySelector('#shield'),
        score: document.querySelector('#score'),
        completePanel: document.querySelector('#complete-panel'),
        completeScore: document.querySelector('#complete-score'),
        gameOverPanel: document.querySelector('#game-over-panel'),
        gameOverScore: document.querySelector('#game-over-score'),
      };
      const feedbackCopy = {
        ready: '用方向鍵或按鈕開始移動。',
        moved: '移動成功，繼續探索！',
        blocked: '這裡不能走，再試試別的方向！',
        key: '🗝️ 收集到鑰匙了！',
        shield: '🛡️ 收集到護盾，接下來 10 步受到保護！',
        trap: '🔥 踩到陷阱，生命 -1！',
        'shielded-trap': '🛡️ 護盾擋住了陷阱！',
        enemy: '👻 遇到敵人，生命 -1！',
        'shielded-enemy': '🛡️ 護盾擋住了敵人！',
        'goal-locked': '🔒 還需要收集全部 3 把鑰匙。',
        complete: '🎉 地下城通關！',
        'game-over': '☠️ GAME OVER！',
      };
      let state = strategyMazeGame.createSession(Math.random);

      function cellKey(x, y) { return x + ',' + y; }
      function healthText(health) { return '❤️'.repeat(health) + '🖤'.repeat(3 - health); }
      function render() {
        elements.moves.textContent = String(state.moves);
        elements.collectedKeys.textContent = String(state.collectedKeys);
        elements.health.textContent = healthText(state.health);
        elements.shield.textContent = String(state.shieldActive) + ' 🛡️';
        elements.score.textContent = String(state.score);
        elements.feedback.textContent = feedbackCopy[state.lastEvent] || feedbackCopy.moved;
        elements.completePanel.hidden = state.status !== 'complete';
        elements.gameOverPanel.hidden = state.status !== 'game-over';
        elements.completeScore.textContent = String(state.score);
        elements.gameOverScore.textContent = String(state.score);
        elements.board.replaceChildren();
        for (let y = 0; y < state.size; y += 1) {
          for (let x = 0; x < state.size; x += 1) {
            const position = cellKey(x, y);
            const cell = document.createElement('div');
            const wall = state.walls.has(position);
            const player = state.player.x === x && state.player.y === y;
            const goal = state.goal.x === x && state.goal.y === y;
            const key = state.keys.has(position);
            const shield = state.shields.has(position);
            const trap = state.traps.has(position);
            const enemies = state.enemies.filter((enemy) => enemy.position.x === x && enemy.position.y === y);
            const icons = wall ? ['🧱'] : [];
            if (!wall && goal) icons.push(state.collectedKeys >= 3 ? '💎' : '🔒');
            if (!wall && trap) icons.push('🔥');
            if (!wall && key) icons.push('🗝️');
            if (!wall && shield) icons.push('🛡️');
            if (!wall) enemies.forEach((enemy) => icons.push(enemy.type === 'ghost' ? '👻' : '🐉'));
            if (!wall && player) icons.push('🧝');
            cell.className = 'maze-cell' + (wall ? ' wall' : '') + (player ? ' player' : '') + (goal ? ' goal' : '') + (key || shield || trap ? ' item' : '') + (enemies.length > 0 ? ' enemy' : '');
            cell.dataset.position = position;
            cell.setAttribute('role', 'gridcell');
            cell.setAttribute('aria-label', wall ? '迷宮牆壁' : player ? '玩家目前位置' : goal ? '寶箱終點' : key ? '鑰匙' : shield ? '護盾' : trap ? '陷阱' : enemies.length > 0 ? '敵人' : '可通行格');
            cell.textContent = icons.join(' ');
            elements.board.append(cell);
          }
        }
      }
      function move(direction) {
        state = strategyMazeGame.movePlayer(state, direction);
        render();
      }
      function restart() {
        state = strategyMazeGame.restart(Math.random);
        render();
      }
      const directions = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] };
      document.querySelectorAll('[data-direction]').forEach((button) => button.addEventListener('click', () => move(button.dataset.direction)));
      window.addEventListener('keydown', (event) => {
        const action = directions[{ ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }[event.key]];
        if (action) { event.preventDefault(); move(Object.keys(directions).find((name) => directions[name] === action)); }
      });
      document.querySelector('#restart-button').addEventListener('click', restart);
      document.querySelector('#complete-restart').addEventListener('click', restart);
      document.querySelector('#game-over-restart').addEventListener('click', restart);
      window.setInterval(() => { state = strategyMazeGame.tickEnemies(state, Math.random); render(); }, 800);
      render();
    </script>
  </main>`;
  return pageShell('地下城策略迷宮', content);
};
