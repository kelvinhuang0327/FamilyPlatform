import {
  MAGIC_BUBBLE_COLORS,
  MAGIC_BUBBLE_GAME_DURATIONS,
  MAGIC_BUBBLE_SPAWN_INTERVALS,
} from './magic-bubble.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Magic Bubble data could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderMagicBubblePage = (): string => {
  const colors = serializeForScript(MAGIC_BUBBLE_COLORS);
  const durations = serializeForScript(MAGIC_BUBBLE_GAME_DURATIONS);
  const spawnIntervals = serializeForScript(MAGIC_BUBBLE_SPAWN_INTERVALS);
  const content = `<main class="page magic-bubble-page" data-testid="magic-bubble-page">
    <header class="topbar">
      <div>
        <h1>🫧 魔法泡泡樂園</h1>
        <p class="subtitle">戳破指定顏色的泡泡，訓練反應力和色彩辨識能力！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>

    <section class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </section>

    <section class="card story-card" id="ready-view" data-testid="magic-bubble-ready">
      <div class="bubble-hero" aria-hidden="true">🫧</div>
      <h2>準備好開始泡泡挑戰了嗎？</h2>
      <p class="subtitle">選擇年齡組，看看你能在時間內戳破多少正確泡泡。</p>
      <label class="age-picker" for="age-group">挑戰速度</label>
      <select id="age-group" data-testid="magic-bubble-age-group">
        <option value="4-6">4–6 歲：30 秒</option>
        <option value="7-13" selected>7–13 歲：60 秒</option>
      </select>
      <div class="rules-card">
        <h3>遊戲規則</h3>
        <ul>
          <li>🎯 只戳破指定顏色的泡泡。</li>
          <li>🌈 彩虹泡泡可以當作任何顏色。</li>
          <li>⏰ 時鐘泡泡增加 5 秒並獲得 5 分。</li>
          <li>💣 炸彈泡泡會扣 20 分。</li>
          <li>🔥 連續戳對會獲得連擊加分。</li>
        </ul>
      </div>
      <div class="actions">
        <button class="choice" id="start-button" data-testid="magic-bubble-start" type="button">開始遊戲</button>
        <a class="secondary" href="/kids-zone">返回</a>
      </div>
    </section>

    <section id="game-view" data-testid="magic-bubble-game" hidden>
      <div class="bubble-toolbar card">
        <div class="bubble-stats">
          <div><span>時間</span><strong id="time-left">60s</strong></div>
          <div><span>分數</span><strong id="playing-score">0</strong></div>
          <div><span>正確</span><strong id="correct-pops">0</strong></div>
        </div>
        <div class="combo-badge" id="combo-badge" hidden>🔥 <strong id="combo">0</strong> 連擊!</div>
        <a class="secondary" href="/kids-zone">← 離開</a>
      </div>

      <div class="target-card card">
        <span>目標：</span>
        <div class="target-color" id="target-color" aria-hidden="true"></div>
        <strong id="target-name"></strong>
      </div>
      <div class="feedback" id="feedback" role="status" aria-live="polite" data-testid="magic-bubble-feedback" hidden></div>
      <div class="bubble-field" id="bubble-field" data-testid="magic-bubble-field" aria-label="泡泡遊戲區"></div>
      <div class="bubble-reward" id="reward" data-testid="magic-bubble-reward" role="status" aria-live="polite" hidden></div>
    </section>

    <section class="card story-card completion-card" id="completion-view" data-testid="magic-bubble-completion" hidden>
      <div class="bubble-hero" aria-hidden="true">🎉</div>
      <h2>泡泡大師！</h2>
      <p class="subtitle">你完成了泡泡挑戰！</p>
      <div class="stars" id="stars" aria-label="星星評等">⭐</div>
      <div class="completion-stats">
        <div><span>正確戳破</span><strong id="ending-correct">0</strong></div>
        <div><span>總分</span><strong id="ending-score">0</strong></div>
      </div>
      <div class="actions">
        <button class="choice" id="restart-button" data-testid="magic-bubble-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">🏠 返回大廳</a>
      </div>
    </section>

    <style>
      .magic-bubble-page { padding-bottom: 2rem; }
      .bubble-hero { min-height: 5.5rem; display: grid; place-items: center; font-size: clamp(4rem, 16vw, 7rem); }
      .age-picker { display: block; margin-top: 1.25rem; color: #6045a5; font-weight: 700; }
      #age-group { display: block; width: min(100%, 20rem); margin: .5rem auto 1.25rem; padding: .75rem 1rem; border: 1px solid #cbb9ee; border-radius: .9rem; background: #fff; color: #2e2344; font: inherit; }
      .rules-card { margin: 1.25rem auto; padding: 1rem 1.25rem; max-width: 34rem; border-radius: 1rem; background: #f3edff; text-align: left; }
      .rules-card h3 { margin: 0 0 .6rem; color: #6045a5; }
      .rules-card ul { display: grid; gap: .5rem; margin: 0; padding-left: 1.25rem; }
      .bubble-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; padding: .85rem 1rem; }
      .bubble-stats { display: flex; align-items: center; gap: clamp(.75rem, 4vw, 2rem); }
      .bubble-stats div { display: grid; gap: .2rem; text-align: center; }
      .bubble-stats span { color: #766b8b; font-size: .75rem; font-weight: 700; text-transform: uppercase; }
      .bubble-stats strong { color: #7049c6; font-size: 1.35rem; }
      .combo-badge { padding: .55rem .8rem; border: 2px solid #facc15; border-radius: .8rem; background: #fef9c3; color: #a16207; white-space: nowrap; font-weight: 700; }
      .target-card { display: flex; align-items: center; justify-content: center; gap: .75rem; margin-bottom: .75rem; padding: .75rem 1rem; text-align: center; }
      .target-card > span { color: #766b8b; font-weight: 700; }
      .target-color { width: 2.5rem; height: 2.5rem; border: 2px solid #fff; border-radius: 50%; box-shadow: 0 0 0 2px rgba(96, 69, 165, .15), 0 .25rem .75rem rgba(81, 53, 143, .18); }
      .target-card strong { font-size: 1.3rem; }
      .feedback { margin: 0 auto .75rem; padding: .65rem 1rem; border-radius: .8rem; background: #fff; color: #6045a5; text-align: center; font-weight: 700; }
      .bubble-field { position: relative; height: min(38rem, 70vh); min-height: 24rem; overflow: hidden; border: 4px solid rgba(255,255,255,.7); border-radius: 1.5rem; background: linear-gradient(to bottom, rgba(186,230,253,.65), rgba(221,214,254,.78)); box-shadow: inset 0 .5rem 1.5rem rgba(81, 53, 143, .1); }
      .bubble { position: absolute; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; cursor: pointer; transform: translate(-50%, -50%); transition: transform .15s ease, opacity .1s ease; box-shadow: 0 .35rem .75rem rgba(41, 34, 74, .2); }
      .bubble:hover, .bubble:focus-visible { transform: translate(-50%, -50%) scale(1.1); outline: 3px solid rgba(255,255,255,.9); outline-offset: 2px; }
      .bubble.normal { background: var(--bubble-color); box-shadow: 0 0 .7rem color-mix(in srgb, var(--bubble-color) 35%, transparent); }
      .bubble.normal::before { content: ''; position: absolute; top: 20%; left: 20%; width: 20%; height: 20%; border-radius: 50%; background: rgba(255,255,255,.7); }
      .bubble.bomb { background: #333; }
      .bubble.clock { background: #3b82f6; }
      .bubble.rainbow { background: linear-gradient(45deg, #f00, #ff0, #0f0, #0ff, #00f, #f0f); }
      .bubble-icon { position: relative; z-index: 1; font-size: clamp(1.4rem, 5vw, 2rem); }
      .bubble.is-popped { opacity: 0; transform: translate(-50%, -50%) scale(1.5); pointer-events: none; }
      .bubble-reward { position: fixed; inset: 0; z-index: 5; display: grid; place-items: center; padding: 1rem; color: #f59e0b; font-size: clamp(3.5rem, 14vw, 7rem); font-weight: 900; pointer-events: none; text-align: center; text-shadow: 0 4px 4px rgba(0,0,0,.3), 0 0 0 #fff; -webkit-text-stroke: 2px #fff; }
      .bubble-reward.reward-blue { color: #3b82f6; }
      .bubble-reward.reward-purple { color: #9333ea; }
      .completion-card { text-align: center; }
      .stars { margin: 1rem 0; color: #f59e0b; font-size: 3rem; letter-spacing: .2rem; }
      .completion-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; max-width: 20rem; margin: 1rem auto 1.5rem; }
      .completion-stats div { display: grid; gap: .25rem; padding: .75rem; border: 1px solid #e3d8fa; border-radius: 1rem; background: #f7f3ff; }
      .completion-stats span { color: #766b8b; font-size: .85rem; }
      .completion-stats strong { color: #7049c6; font-size: 1.5rem; }
      @media (max-width: 560px) {
        .bubble-toolbar { align-items: stretch; flex-direction: column; }
        .bubble-stats { justify-content: space-between; }
        .bubble-toolbar .secondary { align-self: center; }
        .combo-badge { align-self: center; }
        .bubble-field { height: 32rem; min-height: 22rem; }
      }
    </style>

    <script>
      const COLORS = ${colors};
      const DURATIONS = ${durations};
      const SPAWN_INTERVALS = ${spawnIntervals};
      const elements = {
        ageGroup: document.querySelector('#age-group'),
        ready: document.querySelector('#ready-view'),
        game: document.querySelector('#game-view'),
        completion: document.querySelector('#completion-view'),
        score: document.querySelector('#score'),
        playingScore: document.querySelector('#playing-score'),
        timeLeft: document.querySelector('#time-left'),
        correctPops: document.querySelector('#correct-pops'),
        comboBadge: document.querySelector('#combo-badge'),
        combo: document.querySelector('#combo'),
        targetColor: document.querySelector('#target-color'),
        targetName: document.querySelector('#target-name'),
        feedback: document.querySelector('#feedback'),
        field: document.querySelector('#bubble-field'),
        reward: document.querySelector('#reward'),
        stars: document.querySelector('#stars'),
        endingCorrect: document.querySelector('#ending-correct'),
        endingScore: document.querySelector('#ending-score'),
        start: document.querySelector('#start-button'),
        restart: document.querySelector('#restart-button'),
      };
      let state = createInitialState('7-13');
      let timerId = 0;
      let spawnId = 0;
      let moveId = 0;
      let rewardId = 0;

      function randomIndex(length) {
        return Math.max(0, Math.min(length - 1, Math.floor(Math.random() * length)));
      }

      function createInitialState(ageGroup) {
        return {
          ageGroup: ageGroup,
          gameDuration: DURATIONS[ageGroup],
          spawnIntervalMs: SPAWN_INTERVALS[ageGroup],
          bubbles: [],
          targetColor: null,
          score: 0,
          timeLeft: DURATIONS[ageGroup],
          isPlaying: false,
          isComplete: false,
          correctPops: 0,
          wrongPops: 0,
          combo: 0,
          stars: 0,
          nextBubbleId: 0,
          reward: null,
          feedback: null,
        };
      }

      function chooseTarget() {
        return COLORS[randomIndex(COLORS.length)];
      }

      function chooseReward(type, value) {
        if (type === 'combo') {
          const praises = ['連擊！', '太強了！', '停不下來！', '神手速！'];
          return { text: value + ' ' + praises[randomIndex(praises.length)], color: 'reward-yellow' };
        }
        const rewards = [
          { text: '時間增加！', color: 'reward-blue' },
          { text: '彩虹爆發！', color: 'reward-purple' },
        ];
        return rewards[randomIndex(rewards.length)];
      }

      function clearTimers() {
        window.clearInterval(timerId);
        window.clearInterval(spawnId);
        window.clearInterval(moveId);
        window.clearTimeout(rewardId);
        timerId = 0;
        spawnId = 0;
        moveId = 0;
        rewardId = 0;
      }

      function starsFor(score, duration) {
        const minimumScore = duration * 5;
        if (score >= minimumScore * 3) return 3;
        if (score >= minimumScore * 1.5) return 2;
        return 1;
      }

      function finishGame() {
        state = Object.assign({}, state, {
          timeLeft: 0,
          isPlaying: false,
          isComplete: true,
          stars: starsFor(state.score, state.gameDuration),
          reward: null,
        });
        clearTimers();
        render();
      }

      function startGame() {
        clearTimers();
        const ageGroup = elements.ageGroup.value;
        state = createInitialState(ageGroup);
        state.targetColor = chooseTarget();
        state.isPlaying = true;
        render();
        timerId = window.setInterval(function () {
          if (state.timeLeft <= 1) finishGame();
          else {
            state = Object.assign({}, state, { timeLeft: state.timeLeft - 1 });
            render();
          }
        }, 1000);
        spawnId = window.setInterval(spawnBubble, state.spawnIntervalMs);
        moveId = window.setInterval(moveBubbles, 50);
      }

      function restartGame() {
        clearTimers();
        state = createInitialState(elements.ageGroup.value);
        render();
      }

      function spawnBubble() {
        if (!state.isPlaying || state.isComplete) return;
        const specialRoll = Math.random();
        const colorData = COLORS[randomIndex(COLORS.length)];
        let type = 'normal';
        let color = colorData.color;
        let colorName = colorData.name;
        if (specialRoll > 0.9) {
          const specialType = Math.random();
          if (specialType < 0.4) {
            type = 'bomb';
            color = '#333333';
            colorName = '炸彈';
          } else if (specialType < 0.7) {
            type = 'clock';
            color = '#3B82F6';
            colorName = '時間';
          } else {
            type = 'rainbow';
            color = 'rainbow';
            colorName = '彩虹';
          }
        }
        state = Object.assign({}, state, {
          bubbles: state.bubbles.concat({
            id: state.nextBubbleId,
            color: color,
            colorName: colorName,
            x: Math.random() * 80 + 5,
            y: 110,
            size: Math.random() * 30 + 50,
            speed: Math.random() * 0.5 + 1,
            isPopped: false,
            type: type,
          }),
          nextBubbleId: state.nextBubbleId + 1,
        });
        renderBubbles();
      }

      function moveBubbles() {
        if (!state.isPlaying || state.isComplete) return;
        state = Object.assign({}, state, {
          bubbles: state.bubbles
            .map(function (bubble) { return Object.assign({}, bubble, { y: bubble.y - bubble.speed }); })
            .filter(function (bubble) { return bubble.y > -20 && !bubble.isPopped; }),
        });
        renderBubbles();
      }

      function popBubble(bubbleId) {
        if (!state.isPlaying || state.isComplete || state.targetColor === null) return;
        const bubble = state.bubbles.find(function (candidate) { return candidate.id === bubbleId; });
        if (!bubble || bubble.isPopped) return;
        const bubbles = state.bubbles.map(function (candidate) {
          return candidate.id === bubbleId ? Object.assign({}, candidate, { isPopped: true }) : candidate;
        });
        if (bubble.type === 'bomb') {
          state = Object.assign({}, state, { bubbles: bubbles, score: Math.max(0, state.score - 20), combo: 0, wrongPops: state.wrongPops + 1, reward: null, feedback: '💣 小心炸彈！分數 -20' });
        } else if (bubble.type === 'clock') {
          state = Object.assign({}, state, { bubbles: bubbles, score: state.score + 5, timeLeft: state.timeLeft + 5, reward: chooseReward('special'), feedback: '⏰ 時間增加！分數 +5' });
        } else if (bubble.type === 'rainbow' || bubble.color === state.targetColor.color) {
          const correctPops = state.correctPops + 1;
          const combo = state.combo + 1;
          const points = 10 + state.combo * 5;
          let reward = null;
          if (bubble.type === 'rainbow') reward = chooseReward('special');
          else if (combo % 5 === 0) reward = chooseReward('combo', combo);
          state = Object.assign({}, state, {
            bubbles: bubbles,
            targetColor: correctPops % 5 === 0 ? chooseTarget() : state.targetColor,
            score: state.score + points,
            correctPops: correctPops,
            combo: combo,
            reward: reward,
            feedback: '✅ ' + (bubble.type === 'rainbow' ? '彩虹泡泡' : bubble.colorName) + '！分數 +' + points,
          });
        } else {
          state = Object.assign({}, state, { bubbles: bubbles, score: Math.max(0, state.score - 5), combo: 0, wrongPops: state.wrongPops + 1, reward: null, feedback: '❌ 顏色不對！分數 -5' });
        }
        render();
        window.clearTimeout(rewardId);
        if (state.reward) {
          rewardId = window.setTimeout(function () {
            state = Object.assign({}, state, { reward: null });
            render();
          }, 1000);
        }
      }

      function renderBubbles() {
        elements.field.replaceChildren();
        state.bubbles.forEach(function (bubble) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'bubble ' + bubble.type + (bubble.isPopped ? ' is-popped' : '');
          button.style.left = bubble.x + '%';
          button.style.top = bubble.y + '%';
          button.style.width = bubble.size + 'px';
          button.style.height = bubble.size + 'px';
          if (bubble.type === 'normal') button.style.setProperty('--bubble-color', bubble.color);
          button.setAttribute('aria-label', bubble.colorName + '泡泡');
          if (bubble.type !== 'normal') {
            const icon = document.createElement('span');
            icon.className = 'bubble-icon';
            icon.textContent = bubble.type === 'bomb' ? '💣' : bubble.type === 'clock' ? '⏰' : '🌈';
            button.appendChild(icon);
          }
          button.addEventListener('click', function () { popBubble(bubble.id); });
          elements.field.appendChild(button);
        });
      }

      function render() {
        elements.ready.hidden = state.isPlaying || state.isComplete;
        elements.game.hidden = !state.isPlaying;
        elements.completion.hidden = !state.isComplete;
        elements.ageGroup.disabled = state.isPlaying || state.isComplete;
        elements.score.textContent = String(state.score);
        elements.playingScore.textContent = String(state.score);
        elements.timeLeft.textContent = state.timeLeft + 's';
        elements.timeLeft.classList.toggle('urgent', state.timeLeft <= 10);
        elements.correctPops.textContent = String(state.correctPops);
        elements.combo.textContent = String(state.combo);
        elements.comboBadge.hidden = state.combo <= 1;
        elements.feedback.hidden = state.feedback === null;
        elements.feedback.textContent = state.feedback || '';
        elements.reward.hidden = state.reward === null;
        elements.reward.textContent = state.reward ? state.reward.text : '';
        elements.reward.className = 'bubble-reward ' + (state.reward ? state.reward.color : '');
        if (state.targetColor) {
          elements.targetColor.style.backgroundColor = state.targetColor.color;
          elements.targetName.textContent = state.targetColor.name;
          elements.targetName.style.color = state.targetColor.color;
        }
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.endingCorrect.textContent = String(state.correctPops);
        elements.endingScore.textContent = String(state.score);
        renderBubbles();
      }

      elements.ageGroup.addEventListener('change', function () {
        if (!state.isPlaying && !state.isComplete) {
          state = createInitialState(elements.ageGroup.value);
          render();
        }
      });
      elements.start.addEventListener('click', startGame);
      elements.restart.addEventListener('click', restartGame);
      render();
    </script>
  </main>`;
  return pageShell('魔法泡泡樂園', content);
};
