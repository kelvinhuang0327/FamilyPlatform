import { STORY_NODES } from './story.js';

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Story graph could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const pageShell = (title: string, content: string): string => `<!doctype html>
<html lang="zh-Hant">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    <style>
      :root {
        color-scheme: light;
        font-family: ui-rounded, "Avenir Next", system-ui, -apple-system, sans-serif;
        background: #f7f3ff;
        color: #2e2344;
      }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: #f7f3ff; }
      a { color: inherit; }
      button { font: inherit; }
      .page { width: min(100% - 2rem, 58rem); margin: 0 auto; padding: 1.25rem 0 3rem; }
      .topbar { display: flex; align-items: center; justify-content: space-between; gap: 1rem; margin-bottom: 1rem; }
      .back-link { color: #6045a5; font-weight: 700; text-decoration: none; }
      .back-link:hover, .back-link:focus-visible { text-decoration: underline; }
      h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: .35rem; font-size: clamp(1.7rem, 5vw, 2.6rem); }
      h2 { font-size: clamp(1.25rem, 3vw, 1.65rem); }
      .subtitle { color: #675d78; margin-bottom: 0; }
      .card { border: 1px solid #e3d8fa; border-radius: 1.25rem; background: rgba(255,255,255,.88); box-shadow: 0 1rem 2.2rem rgba(81, 53, 143, .12); }
      .story-card { padding: clamp(1rem, 4vw, 2rem); }
      .score-row { display: flex; align-items: center; justify-content: space-between; gap: .75rem; margin-bottom: 1rem; }
      .score { display: inline-flex; align-items: baseline; gap: .5rem; padding: .6rem 1rem; border-radius: 999px; background: #fff; box-shadow: 0 .35rem 1rem rgba(81, 53, 143, .12); font-weight: 700; }
      .score strong { color: #7049c6; font-size: 1.5rem; }
      .session-note { color: #766b8b; font-size: .85rem; }
      .story-emoji { min-height: 5.5rem; display: grid; place-items: center; font-size: clamp(4rem, 16vw, 7rem); }
      .story-text { min-height: 4.5rem; margin: 1rem auto 1.5rem; max-width: 44rem; text-align: center; font-weight: 700; line-height: 1.75; }
      .typing { min-height: 1.25rem; color: #8067bd; text-align: center; font-size: .9rem; }
      .choices { display: grid; gap: .75rem; }
      .choice, .secondary { border: 0; border-radius: .9rem; cursor: pointer; }
      .choice { display: flex; align-items: center; gap: .75rem; width: 100%; padding: .9rem 1rem; color: #fff; background: linear-gradient(135deg, #7653cf, #a36be2); text-align: left; box-shadow: 0 .35rem .8rem rgba(91, 54, 163, .2); }
      .choice:hover, .choice:focus-visible { filter: brightness(1.05); transform: translateY(-1px); }
      .choice-index { display: grid; flex: 0 0 1.8rem; place-items: center; width: 1.8rem; height: 1.8rem; border-radius: 50%; background: rgba(255,255,255,.25); }
      .choice-points { margin-left: auto; white-space: nowrap; color: #f7f0ff; font-size: .85rem; }
      .ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending[data-ending="bad"] { background: linear-gradient(135deg, #e58a46, #d95d63); }
      .ending[data-ending="neutral"] { background: linear-gradient(135deg, #5189d5, #8666cf); }
      .ending-emoji { font-size: 3rem; }
      .ending-title { margin-bottom: .5rem; font-size: 1.7rem; }
      .achievement { margin: .9rem auto; padding: .65rem; border-radius: .75rem; background: rgba(255,255,255,.2); }
      .stars { letter-spacing: .15rem; font-size: 2rem; }
      .ending-score { margin-bottom: 0; font-size: 1.25rem; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .75rem; margin-top: 1rem; }
      .secondary { padding: .7rem 1rem; color: #6045a5; background: #fff; border: 1px solid #cbb9ee; font-weight: 700; }
      .secondary:hover, .secondary:focus-visible { background: #f2ebff; }
      .hint { margin: 1rem 0 0; color: #766b8b; text-align: center; font-size: .9rem; }
      [hidden] { display: none !important; }
      @media (max-width: 480px) {
        .page { width: min(100% - 1rem, 58rem); padding-top: .75rem; }
        .topbar { align-items: flex-start; }
        .score-row { align-items: flex-start; flex-direction: column; }
        .session-note { align-self: flex-end; }
        .choice { align-items: flex-start; }
        .choice-points { margin-top: .15rem; }
      }
    </style>
  </head>
  <body>
    ${content}
  </body>
</html>`;

export const renderKidsZoneLandingPage = (): string => pageShell(
  'Kids Zone',
  `<main class="page" data-testid="kids-zone-landing">
    <header class="topbar">
      <div>
        <h1>🎮 Kids Zone</h1>
        <p class="subtitle">選一個遊戲，開始一段只屬於這一回合的冒險。</p>
      </div>
      <a class="back-link" href="/">← Family Platform Home</a>
    </header>
    <div class="choices">
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">📖</div>
        <h2>森林冒險故事</h2>
        <p class="subtitle">用你的選擇探索森林，看看會遇見哪一個結局。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/story" data-testid="story-entry">
            <span class="choice-index">▶</span>
            <span>開始森林冒險</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🎨</div>
        <h2>顏色配對</h2>
        <p class="subtitle">找到和目標顏色相同的圖案，完成十回合挑戰。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/color-match" data-testid="color-match-entry">
            <span class="choice-index">▶</span>
            <span>開始顏色配對</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🔷</div>
        <h2>形狀配對</h2>
        <p class="subtitle">找到和目標相同的形狀，完成十回合挑戰。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/shape-match" data-testid="shape-match-entry">
            <span class="choice-index">▶</span>
            <span>開始形狀配對</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🎴</div>
        <h2>記憶翻牌</h2>
        <p class="subtitle">翻開卡片，找出相同的一對，鍛鍊記憶力。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/memory" data-testid="memory-card-entry">
            <span class="choice-index">▶</span>
            <span>開始記憶翻牌</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🧮</div>
        <h2>數學挑戰</h2>
        <p class="subtitle">回答十五道數學題，挑戰你的計算能力。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/math-challenge" data-testid="math-challenge-entry">
            <span class="choice-index">▶</span>
            <span>開始數學挑戰</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🌀</div>
        <h2>迷宮大冒險</h2>
        <p class="subtitle">收集星星，幫助小兔子找到胡蘿蔔。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/maze" data-testid="maze-entry">
            <span class="choice-index">▶</span>
            <span>開始迷宮冒險</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🚦</div>
        <h2>交通安全公路旅行</h2>
        <p class="subtitle">回答生活中的交通安全問題，讓車子安全抵達終點。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/traffic-safety" data-testid="traffic-safety-entry">
            <span class="choice-index">▶</span>
            <span>開始交通安全挑戰</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🦁</div>
        <h2>動物園探險家</h2>
        <p class="subtitle">幫動物找到牠們的家，收集一整套動物照片。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/zoo-explorer" data-testid="zoo-explorer-entry">
            <span class="choice-index">▶</span>
            <span>開始動物園探險</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🧙‍♂️</div>
        <h2>拼字魔法師</h2>
        <p class="subtitle">拼出英文單字，施展魔法擊敗怪獸。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/spell-wizard" data-testid="spell-wizard-entry">
            <span class="choice-index">▶</span>
            <span>開始拼字冒險</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🧮</div>
        <h2>太空數獨</h2>
        <p class="subtitle">填入 1 到 4，修復四乘四的能量矩陣。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/sudoku" data-testid="sudoku-entry">
            <span class="choice-index">▶</span>
            <span>開始太空數獨</span>
          </a>
        </div>
      </section>
      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🍎</div>
        <h2>水果切切樂</h2>
        <p class="subtitle">滑動切水果，避開炸彈，挑戰你的最高分。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/fruit-slice" data-testid="fruit-slice-entry">
            <span class="choice-index">▶</span>
            <span>開始水果切切樂</span>
          </a>
        </div>
      </section>
    </div>
  </main>`,
);

export const renderStoryPage = (): string => {
  const storyGraph = serializeForScript(STORY_NODES);
  const content = `<main class="page" data-testid="story-page">
    <header class="topbar">
      <div>
        <h1>📖 森林冒險故事</h1>
        <p class="subtitle">選擇你的決定，展開冒險！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="story-card" aria-live="polite">
      <div class="story-emoji" id="story-emoji" aria-hidden="true"></div>
      <p class="story-text" id="story-text"></p>
      <div class="typing" id="typing" data-testid="typing-indicator">故事文字播放中…</div>
      <div class="choices" id="choices" data-testid="story-choices"></div>
      <div class="ending" id="ending" data-testid="story-ending" hidden>
        <div class="ending-emoji" id="ending-emoji" aria-hidden="true"></div>
        <h2 class="ending-title" id="ending-title"></h2>
        <div class="achievement" id="achievement" hidden></div>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">最終分數：<strong id="ending-score">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="restart-button" type="button">🔄 重新開始</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
      <div class="actions" id="navigation-actions" hidden>
        <button class="secondary" id="back-button" type="button">⬅️ 返回上一步</button>
      </div>
      <p class="hint">每個選擇都會帶你走向不同的故事結局。</p>
    </section>
  </main>
  <script>
    const STORY_NODES = ${storyGraph};
    const endingCopy = {
      good: { title: '完美結局！', emoji: '🎉' },
      bad: { title: '結局', emoji: '😔' },
      neutral: { title: '故事結束', emoji: '✨' },
    };
    const elements = {
      score: document.querySelector('#score'),
      emoji: document.querySelector('#story-emoji'),
      text: document.querySelector('#story-text'),
      typing: document.querySelector('#typing'),
      choices: document.querySelector('#choices'),
      ending: document.querySelector('#ending'),
      endingEmoji: document.querySelector('#ending-emoji'),
      endingTitle: document.querySelector('#ending-title'),
      achievement: document.querySelector('#achievement'),
      stars: document.querySelector('#stars'),
      endingScore: document.querySelector('#ending-score'),
      endingActions: document.querySelector('#ending-actions'),
      navigationActions: document.querySelector('#navigation-actions'),
    };
    let state = { currentNodeId: 1, totalPoints: 0, history: [1], completed: false, stars: 0 };
    let displayedText = '';
    let isTyping = false;
    let typingTimer;

    function starsFor(score) {
      if (score >= 80) return 3;
      if (score >= 50) return 2;
      return 1;
    }

    function render() {
      const node = STORY_NODES[state.currentNodeId];
      document.body.dataset.mood = node.mood;
      elements.score.textContent = String(state.totalPoints);
      elements.emoji.textContent = node.emoji;
      elements.text.textContent = displayedText;
      elements.typing.hidden = !isTyping;
      elements.choices.replaceChildren();
      elements.navigationActions.hidden = state.completed || isTyping || state.history.length <= 1;
      elements.ending.hidden = !node.isEnding;
      elements.endingActions.hidden = !state.completed;

      if (node.isEnding) {
        const copy = endingCopy[node.endingType];
        elements.ending.dataset.ending = node.endingType;
        elements.endingEmoji.textContent = copy.emoji;
        elements.endingTitle.textContent = copy.title;
        elements.endingScore.textContent = String(state.totalPoints);
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.achievement.hidden = node.achievement === undefined;
        elements.achievement.textContent = node.achievement === undefined ? '' : '🏆 獲得成就：' + node.achievement;
      }

      if (!node.isEnding && !isTyping) {
        node.choices.forEach((choice, index) => {
          const button = document.createElement('button');
          button.className = 'choice';
          button.type = 'button';
          button.dataset.nextId = String(choice.nextId);
          button.innerHTML = '<span class="choice-index">' + (index + 1) + '</span><span>' + choice.text + '</span>' +
            (choice.points > 0 ? '<span class="choice-points">+' + choice.points + ' 分</span>' : '');
          button.addEventListener('click', () => choose(choice.nextId));
          elements.choices.append(button);
        });
      }
    }

    function typeCurrentNode() {
      clearInterval(typingTimer);
      const node = STORY_NODES[state.currentNodeId];
      displayedText = '';
      isTyping = true;
      render();
      let index = 0;
      typingTimer = setInterval(() => {
        displayedText += node.text.charAt(index);
        index += 1;
        if (index >= node.text.length) {
          clearInterval(typingTimer);
          isTyping = false;
        }
        render();
      }, 50);
    }

    function choose(nextId) {
      if (state.completed || isTyping) return;
      const node = STORY_NODES[state.currentNodeId];
      const choice = node.choices.find((candidate) => candidate.nextId === nextId);
      if (choice === undefined) return;
      const nextNode = STORY_NODES[nextId];
      const totalPoints = state.totalPoints + choice.points;
      const completed = nextNode.isEnding === true;
      state = {
        currentNodeId: nextId,
        totalPoints,
        history: state.history.concat(nextId),
        completed,
        stars: completed ? starsFor(totalPoints) : 0,
      };
      typeCurrentNode();
    }

    function goBack() {
      if (state.completed || isTyping || state.history.length <= 1) return;
      const history = state.history.slice(0, -1);
      state = { ...state, currentNodeId: history[history.length - 1], history };
      typeCurrentNode();
    }

    function restart() {
      state = { currentNodeId: 1, totalPoints: 0, history: [1], completed: false, stars: 0 };
      typeCurrentNode();
    }

    document.querySelector('#back-button').addEventListener('click', goBack);
    document.querySelector('#restart-button').addEventListener('click', restart);
    typeCurrentNode();
  </script>`;
  return pageShell('森林冒險故事', content);
};
