import {
  FRUIT_SLICE_AREA_HEIGHT,
  FRUIT_SLICE_COLLISION_RADIUS,
  FRUIT_SLICE_DEFAULT_DURATION,
  FRUIT_SLICE_EMOJIS,
  FRUIT_SLICE_FREEZE_DURATION_MS,
  FRUIT_SLICE_FROZEN_SPAWN_INTERVAL_MS,
  FRUIT_SLICE_NORMAL_SPAWN_INTERVAL_MS,
  FRUIT_SLICE_TODDLER_DURATION,
  FRUIT_SLICE_TODDLER_SPAWN_INTERVAL_MS,
} from './fruit-slice.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Fruit Slice palette could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderFruitSlicePage = (): string => {
  const fruitEmojis = serializeForScript(FRUIT_SLICE_EMOJIS);
  const content = `<main class="page" data-testid="fruit-slice-page">
    <header class="topbar">
      <div>
        <h1>🍎 水果切切樂</h1>
        <p class="subtitle">滑動手指或鼠標來切水果，千萬不要切到炸彈！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="fruit-slice-game" aria-live="polite">
      <div class="stats">
        <div><span>時間</span><strong id="time">${FRUIT_SLICE_DEFAULT_DURATION}s</strong></div>
        <div><span>分數</span><strong id="game-score">0</strong></div>
        <div><span>最高連擊</span><strong id="max-combo">0</strong></div>
      </div>
      <div class="fruit-actions">
        <button class="primary" id="start-button" data-testid="fruit-slice-start" type="button">🎮 開始遊戲</button>
        <a class="secondary" href="/kids-zone">離開</a>
      </div>
      <div class="fruit-arena" id="fruit-arena" data-testid="fruit-slice-arena">
        <div class="fruit-intro" id="intro" aria-hidden="true">
          <div class="intro-emoji">🍎</div>
          <h2>水果切切樂</h2>
          <p>滑動手指或鼠標來切水果！</p>
          <strong>千萬不要切到炸彈 💣</strong>
        </div>
        <div class="fruit-layer" id="fruit-layer"></div>
        <svg class="blade-trail" id="blade-trail" aria-hidden="true"><polyline id="trail-line" points=""></polyline></svg>
      </div>
      <p class="feedback" id="feedback" role="status"></p>
      <div class="match-ending" id="ending" data-testid="fruit-slice-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🏆</div>
        <h2 class="ending-title">切水果大師！</h2>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong> ・最高連擊：<strong id="ending-combo">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" data-testid="fruit-slice-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: .7rem; }
      .stats > div { display: grid; gap: .2rem; padding: .7rem; border-radius: .8rem; background: #fff7ed; text-align: center; }
      .stats span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong { color: #d45d25; font-size: 1.25rem; }
      .fruit-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .7rem; margin-bottom: .8rem; }
      .primary, .secondary { border-radius: .75rem; cursor: pointer; font-weight: 800; text-decoration: none; }
      .primary { padding: .7rem 1rem; border: 1px solid #d45d25; color: #fff; background: #d45d25; }
      .primary:hover, .primary:focus-visible { background: #b8471c; }
      .fruit-arena { position: relative; width: 100%; height: min(600px, 70vh); min-height: 26rem; overflow: hidden; border: .25rem solid #fff; border-radius: 1.25rem; background: linear-gradient(180deg, #bae6fd, #bbf7d0); box-shadow: inset 0 .2rem 1rem rgba(48, 108, 120, .16); cursor: crosshair; touch-action: none; user-select: none; }
      .fruit-intro { position: absolute; inset: 0; z-index: 2; display: grid; align-content: center; justify-items: center; gap: .35rem; padding: 1rem; text-align: center; pointer-events: none; }
      .fruit-intro[hidden] { display: none; }
      .fruit-intro h2, .fruit-intro p, .fruit-intro strong { margin: 0; }
      .fruit-intro h2 { color: #3f3158; font-size: clamp(1.8rem, 8vw, 2.6rem); }
      .fruit-intro p { color: #675d78; font-size: clamp(1rem, 4vw, 1.25rem); }
      .fruit-intro strong { color: #b84757; }
      .intro-emoji { margin-bottom: .5rem; font-size: clamp(4rem, 20vw, 8rem); animation: fruit-bounce 1.2s ease-in-out infinite alternate; }
      .fruit-layer, .blade-trail { position: absolute; inset: 0; width: 100%; height: 100%; }
      .fruit-layer { z-index: 1; }
      .fruit { position: absolute; width: 4.5rem; height: 4.5rem; display: grid; place-items: center; transform: translate(-50%, -50%); font-size: 3.7rem; line-height: 1; pointer-events: none; will-change: transform, left, top; }
      .fruit.sliced { opacity: .42; }
      .blade-trail { z-index: 3; pointer-events: none; }
      .blade-trail polyline { fill: none; stroke: rgba(255,255,255,.9); stroke-linecap: round; stroke-linejoin: round; stroke-width: 8; }
      .blade-trail polyline + polyline { stroke: #22d3ee; stroke-width: 4; }
      .feedback { min-height: 1.6rem; margin: .7rem 0 0; color: #6045a5; font-weight: 800; text-align: center; }
      .match-ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #f97316, #d946ef); }
      .ending-emoji { font-size: 3rem; }
      .stars { margin: .5rem 0; letter-spacing: .15rem; font-size: 2rem; }
      @keyframes fruit-bounce { to { transform: translateY(-.7rem); } }
      @media (max-width: 480px) {
        .stats { gap: .4rem; }
        .stats > div { padding: .55rem .25rem; }
        .fruit-arena { min-height: 24rem; height: min(600px, 68vh); }
        .fruit { width: 3.7rem; height: 3.7rem; font-size: 3rem; }
      }
    </style>
  </main>
  <script>
    const FRUIT_EMOJIS = ${fruitEmojis};
    const AREA_HEIGHT = ${FRUIT_SLICE_AREA_HEIGHT};
    const COLLISION_RADIUS = ${FRUIT_SLICE_COLLISION_RADIUS};
    const FREEZE_DURATION = ${FRUIT_SLICE_FREEZE_DURATION_MS};
    const NORMAL_SPAWN = ${FRUIT_SLICE_NORMAL_SPAWN_INTERVAL_MS};
    const TODDLER_SPAWN = ${FRUIT_SLICE_TODDLER_SPAWN_INTERVAL_MS};
    const FROZEN_SPAWN = ${FRUIT_SLICE_FROZEN_SPAWN_INTERVAL_MS};
    const GAME_DURATION = ${FRUIT_SLICE_DEFAULT_DURATION};
    const elements = {
      score: document.querySelector('#score'),
      gameScore: document.querySelector('#game-score'),
      time: document.querySelector('#time'),
      maxCombo: document.querySelector('#max-combo'),
      start: document.querySelector('#start-button'),
      restart: document.querySelector('#restart-button'),
      arena: document.querySelector('#fruit-arena'),
      intro: document.querySelector('#intro'),
      fruits: document.querySelector('#fruit-layer'),
      trail: document.querySelector('#trail-line'),
      feedback: document.querySelector('#feedback'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      endingScore: document.querySelector('#ending-score'),
      endingCombo: document.querySelector('#ending-combo'),
      endingActions: document.querySelector('#ending-actions'),
    };
    let state = createState();
    let frameId = 0;
    let lastFrame = 0;
    let pointerDown = false;
    let lastPoint = null;
    let trailPoints = [];

    function createState() {
      return { score: 0, timeLeft: GAME_DURATION, isPlaying: false, completed: false, fruits: [], combo: 0, maxCombo: 0, freezeUntil: 0, spawnElapsed: 0, nextId: 1, stars: 0, feedback: '' };
    }

    function randomIndex(length) { return Math.min(length - 1, Math.floor(Math.random() * length)); }

    function createFruit() {
      const width = elements.arena.clientWidth;
      const typeRoll = Math.random();
      let type = 'normal';
      let emoji = FRUIT_EMOJIS[randomIndex(FRUIT_EMOJIS.length)];
      if (typeRoll > .9) type = 'bomb';
      else if (typeRoll > .85) type = 'freeze';
      else if (typeRoll > .8) type = 'frenzy';
      if (type === 'bomb') emoji = '💣';
      if (type === 'freeze') emoji = '❄️';
      if (type === 'frenzy') emoji = '🌟';
      const x = Math.random() * (width - 100) + 50;
      return { id: state.nextId++, emoji, x, y: AREA_HEIGHT, vx: (width / 2 - x) * .01 + (Math.random() - .5) * 2, vy: -(Math.random() * 5 + 10), rotation: 0, rotationSpeed: (Math.random() - .5) * 10, sliced: false, type: type, scale: 1 };
    }

    function pointLineDistance(point, start, end) {
      const A = point.x - start.x;
      const B = point.y - start.y;
      const C = end.x - start.x;
      const D = end.y - start.y;
      const dot = A * C + B * D;
      const lengthSquared = C * C + D * D;
      const parameter = lengthSquared === 0 ? -1 : dot / lengthSquared;
      let x;
      let y;
      if (parameter < 0) { x = start.x; y = start.y; }
      else if (parameter > 1) { x = end.x; y = end.y; }
      else { x = start.x + parameter * C; y = start.y + parameter * D; }
      return Math.hypot(point.x - x, point.y - y);
    }

    function starsFor(score) {
      const target = GAME_DURATION * 10;
      return score >= target * 2 ? 3 : score >= target ? 2 : 1;
    }

    function render() {
      const seconds = Math.max(0, Math.ceil(state.timeLeft));
      elements.score.textContent = String(state.score);
      elements.gameScore.textContent = String(state.score);
      elements.time.textContent = String(seconds) + 's' + (state.freezeUntil > performance.now() ? ' ❄️' : '');
      elements.maxCombo.textContent = String(state.maxCombo);
      elements.feedback.textContent = state.feedback;
      elements.start.hidden = state.isPlaying || state.completed;
      elements.intro.hidden = state.isPlaying || state.completed;
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      elements.fruits.replaceChildren();
      state.fruits.forEach((fruit) => {
        const node = document.createElement('div');
        node.className = 'fruit' + (fruit.sliced ? ' sliced' : '');
        node.textContent = fruit.emoji;
        node.style.left = fruit.x + 'px';
        node.style.top = fruit.y + 'px';
        node.style.transform = 'translate(-50%, -50%) rotate(' + fruit.rotation + 'deg) scale(' + fruit.scale + ')';
        elements.fruits.append(node);
      });
      elements.trail.setAttribute('points', trailPoints.map((point) => point.x + ',' + point.y).join(' '));
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.endingScore.textContent = String(state.score);
        elements.endingCombo.textContent = String(state.maxCombo);
      }
    }

    function startGame() {
      state = createState();
      state.isPlaying = true;
      trailPoints = [];
      lastFrame = performance.now();
      render();
      frameId = window.requestAnimationFrame(frame);
    }

    function endGame() {
      state.isPlaying = false;
      state.completed = true;
      state.timeLeft = 0;
      state.freezeUntil = 0;
      state.stars = starsFor(state.score);
      state.feedback = '時間到！看看你的成果。';
      if (frameId) window.cancelAnimationFrame(frameId);
      render();
    }

    function handleSlice(fruit) {
      fruit.sliced = true;
      if (fruit.type === 'bomb') {
        state.score = Math.max(0, state.score - 50);
        state.combo = 0;
        state.feedback = '💥 炸彈！分數減少 50 分。';
        return;
      }
      state.combo += 1;
      state.maxCombo = Math.max(state.maxCombo, state.combo);
      state.score += 10 + state.combo * 5;
      if (fruit.type === 'freeze') {
        state.freezeUntil = performance.now() + FREEZE_DURATION;
        state.feedback = '❄️ 冰凍時間！';
      } else if (fruit.type === 'frenzy') {
        state.score += 50;
        state.feedback = '🌟 狂熱模式！';
      } else {
        state.feedback = state.combo > 1 ? state.combo + ' 連擊！' : '切得漂亮！';
      }
    }

    function checkCollisions(start, end) {
      state.fruits.forEach((fruit) => {
        if (!fruit.sliced && pointLineDistance(fruit, start, end) < COLLISION_RADIUS) handleSlice(fruit);
      });
    }

    function frame(now) {
      if (!state.isPlaying) return;
      const delta = Math.min(.05, Math.max(0, (now - lastFrame) / 1000));
      lastFrame = now;
      const frozen = state.freezeUntil > now;
      const frames = delta * 60;
      state.spawnElapsed += delta * 1000;
      const spawnInterval = frozen ? FROZEN_SPAWN : NORMAL_SPAWN;
      if (state.spawnElapsed >= spawnInterval) {
        state.fruits.push(createFruit());
        state.spawnElapsed = 0;
      }
      state.fruits = state.fruits.map((fruit) => ({
        ...fruit,
        x: fruit.x + fruit.vx * frames,
        y: fruit.y + fruit.vy * frames,
        vy: fruit.vy + (frozen ? .1 : .2) * frames,
        rotation: fruit.rotation + fruit.rotationSpeed * (frozen ? .2 : 1) * frames,
      })).filter((fruit) => fruit.y < 800);
      if (!frozen) state.timeLeft = Math.max(0, state.timeLeft - delta);
      trailPoints = trailPoints.filter((point) => now - point.time < 200);
      if (state.timeLeft <= 0) { endGame(); return; }
      render();
      frameId = window.requestAnimationFrame(frame);
    }

    function pointFromEvent(event) {
      const rect = elements.arena.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top, time: performance.now() };
    }

    elements.arena.addEventListener('pointerdown', (event) => {
      if (!state.isPlaying) return;
      pointerDown = true;
      elements.arena.setPointerCapture(event.pointerId);
      lastPoint = pointFromEvent(event);
      trailPoints = [lastPoint];
      render();
    });
    elements.arena.addEventListener('pointermove', (event) => {
      if (!pointerDown || !state.isPlaying || !lastPoint) return;
      const point = pointFromEvent(event);
      trailPoints.push(point);
      checkCollisions(lastPoint, point);
      lastPoint = point;
      render();
    });
    const endPointer = () => { pointerDown = false; lastPoint = null; state.combo = 0; };
    elements.arena.addEventListener('pointerup', endPointer);
    elements.arena.addEventListener('pointercancel', endPointer);
    elements.arena.addEventListener('pointerleave', endPointer);
    elements.start.addEventListener('click', startGame);
    elements.restart.addEventListener('click', startGame);
    render();
  </script>`;
  return pageShell('水果切切樂', content);
};
