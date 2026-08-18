import {
  WEATHER_DRESS_UP_ITEMS,
  WEATHER_DRESS_UP_TOTAL_ROUNDS,
  WEATHER_DRESS_UP_WEATHERS,
} from './weather-dress-up.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Weather Dress Up data could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderWeatherDressUpPage = (): string => {
  const weathers = serializeForScript(WEATHER_DRESS_UP_WEATHERS);
  const items = serializeForScript(WEATHER_DRESS_UP_ITEMS);
  const content = `<main class="page" data-testid="weather-dress-up-page">
    <header class="topbar">
      <div>
        <h1>🌤️ 天氣換裝趣</h1>
        <p class="subtitle">根據天氣，打造最時尚合適的穿搭！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <div class="game-container" id="game-view">
      <div class="weather-panel">
        <section class="card weather-card" id="weather-card">
          <div class="round-badge">Round <strong id="round-number">1</strong> / ${WEATHER_DRESS_UP_TOTAL_ROUNDS}</div>
          <div class="weather-emoji" id="weather-emoji" aria-hidden="true">☀️</div>
          <h2 class="weather-name" id="weather-name">晴天</h2>
          <p class="weather-temp" id="weather-temp">28°C</p>
          <p class="weather-desc" id="weather-desc">陽光普照，天氣很熱</p>
        </section>
        <div class="mannequin-box" aria-label="模特兒試衣展示">
          <div class="mannequin-base" aria-hidden="true">👤</div>
          <div class="selected-items-display" id="selected-items-display" aria-live="polite"></div>
        </div>
      </div>
      <div class="wardrobe-panel">
        <section class="card wardrobe-card">
          <div class="wardrobe-header">
            <h3>👗 魔法衣櫃</h3>
            <span class="selection-count">已選擇 <strong id="selected-count">0</strong> 件</span>
          </div>
          <div class="wardrobe-grid" id="wardrobe-grid" data-testid="weather-dress-up-items"></div>
          <div class="feedback" id="feedback" role="status" data-testid="weather-dress-up-feedback" hidden></div>
          <div class="actions">
            <button class="choice submit-btn" id="submit-button" data-testid="weather-dress-up-submit" type="button">✨ 完成搭配</button>
            <button class="choice next-btn" id="next-button" data-testid="weather-dress-up-next" type="button" hidden>下一關 ➡️</button>
            <button class="secondary" id="restart-button" data-testid="weather-dress-up-restart" type="button">🔄 重新開始</button>
          </div>
        </section>
      </div>
    </div>
    <div class="ending card" id="ending" data-testid="weather-dress-up-completion" hidden>
      <div class="ending-emoji" aria-hidden="true">💃</div>
      <h2 class="ending-title">時尚秀結束！</h2>
      <p class="ending-subtitle">你是最棒的小小造型師！</p>
      <div class="stars" id="stars" aria-label="星星評等"></div>
      <div class="ending-stats">
        <div class="stat-box">
          <span class="stat-label">總分</span>
          <strong class="stat-value" id="ending-score">0</strong>
        </div>
        <div class="stat-box">
          <span class="stat-label">正確率</span>
          <strong class="stat-value" id="ending-accuracy">0%</strong>
        </div>
      </div>
      <div class="actions">
        <button class="choice" id="ending-restart" type="button">👗 再玩一次</button>
        <a class="secondary" href="/kids-zone">🏠 返回大廳</a>
      </div>
    </div>
    <style>
      .game-container { display: grid; grid-template-columns: 280px 1fr; gap: 1.25rem; align-items: start; }
      .weather-panel { display: flex; flex-direction: column; gap: 1rem; }
      .weather-card { padding: 1.25rem; text-align: center; border: 2px solid #e3d8fa; }
      .round-badge { display: inline-block; padding: .3rem .75rem; border-radius: 999px; background: #e0e7ff; color: #3730a3; font-weight: 700; font-size: .9rem; margin-bottom: .5rem; }
      .weather-emoji { font-size: clamp(3.5rem, 10vw, 5rem); line-height: 1.1; margin-bottom: .25rem; filter: drop-shadow(0 4px 8px rgba(0,0,0,.1)); }
      .weather-name { font-size: 1.5rem; font-weight: 800; margin-bottom: .25rem; }
      .weather-temp { font-size: 1.2rem; font-weight: 700; color: #4b5563; margin-bottom: .25rem; }
      .weather-desc { font-size: .85rem; color: #6b7280; margin-bottom: 0; }
      .mannequin-box { position: relative; min-height: 180px; padding: 1rem; border-radius: 1.25rem; background: rgba(255,255,255,.7); border: 2px dashed #c4b5fd; display: flex; align-items: center; justify-content: center; overflow: hidden; }
      .mannequin-base { position: absolute; font-size: 6rem; opacity: .2; pointer-events: none; }
      .selected-items-display { position: relative; z-index: 1; display: flex; flex-wrap: wrap; justify-content: center; gap: .5rem; min-height: 3rem; align-items: center; }
      .selected-emoji-pill { display: inline-flex; align-items: center; gap: .3rem; padding: .35rem .6rem; border-radius: 999px; background: #fff; box-shadow: 0 2px 6px rgba(109, 40, 217, .15); font-size: 1.1rem; }
      .wardrobe-card { padding: 1.25rem; border: 2px solid #e3d8fa; }
      .wardrobe-header { display: flex; justify-content: space-between; align-items: baseline; margin-bottom: 1rem; }
      .wardrobe-header h3 { margin: 0; font-size: 1.3rem; color: #374151; }
      .selection-count { font-size: .9rem; color: #6b7280; }
      .selection-count strong { color: #7c3aed; }
      .wardrobe-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .75rem; margin-bottom: 1rem; }
      .wardrobe-item { display: flex; flex-direction: column; align-items: center; justify-content: center; padding: .75rem .4rem; border: 2px solid #e5e7eb; border-radius: 1rem; background: #fff; cursor: pointer; transition: all .2s ease; box-shadow: 0 2px 4px rgba(0,0,0,.04); }
      .wardrobe-item:hover, .wardrobe-item:focus-visible { border-color: #c084fc; transform: translateY(-2px); box-shadow: 0 4px 10px rgba(192, 132, 252, .25); }
      .wardrobe-item.is-selected { border-color: #ec4899; background: #fdf2f8; box-shadow: inset 0 2px 4px rgba(236, 72, 153, .15), 0 2px 8px rgba(236, 72, 153, .2); transform: scale(.97); }
      .item-emoji { font-size: 2.2rem; margin-bottom: .25rem; }
      .item-name { font-size: .8rem; font-weight: 700; color: #4b5563; text-align: center; }
      .feedback { padding: .85rem 1rem; border-radius: 1rem; text-align: center; font-size: 1.1rem; font-weight: 700; margin-bottom: 1rem; animation: fadeIn .3s ease; }
      .feedback.perfect { background: #dcfce7; color: #15803d; border: 1px solid #86efac; }
      .feedback.partial { background: #fef9c3; color: #a16207; border: 1px solid #fde047; }
      .feedback.incorrect { background: #fee2e2; color: #b91c1c; border: 1px solid #fca5a5; }
      .actions { display: flex; flex-wrap: wrap; justify-content: center; gap: .75rem; }
      .submit-btn { background: linear-gradient(135deg, #ec4899, #a855f7); color: #fff; font-size: 1.1rem; font-weight: 700; padding: .85rem 2rem; border-radius: .9rem; border: none; cursor: pointer; box-shadow: 0 4px 12px rgba(236, 72, 153, .3); }
      .submit-btn:hover, .submit-btn:focus-visible { filter: brightness(1.08); transform: translateY(-1px); }
      .submit-btn:disabled { opacity: .5; cursor: not-allowed; transform: none; box-shadow: none; }
      .next-btn { background: linear-gradient(135deg, #3b82f6, #6366f1); color: #fff; font-size: 1.1rem; font-weight: 700; padding: .85rem 2rem; border-radius: .9rem; border: none; cursor: pointer; box-shadow: 0 4px 12px rgba(59, 130, 246, .3); }
      .next-btn:hover, .next-btn:focus-visible { filter: brightness(1.08); transform: translateY(-1px); }
      .ending { margin-top: 1.5rem; padding: 2rem; text-align: center; border: 4px solid #fbcfe8; background: linear-gradient(135deg, #fff, #fdf2f8); box-shadow: 0 1rem 2.5rem rgba(236, 72, 153, .15); }
      .ending-emoji { font-size: 5rem; margin-bottom: .5rem; }
      .ending-title { font-size: 2rem; color: #1f2937; margin-bottom: .25rem; }
      .ending-subtitle { font-size: 1.2rem; color: #6b7280; margin-bottom: 1rem; }
      .stars { font-size: 2.5rem; letter-spacing: .25rem; margin-bottom: 1.25rem; color: #f59e0b; }
      .ending-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; max-width: 320px; margin: 0 auto 1.5rem; }
      .stat-box { padding: .75rem; border-radius: 1rem; background: #fff; border: 1px solid #f3e8ff; box-shadow: 0 2px 6px rgba(0,0,0,.04); }
      .stat-label { display: block; font-size: .85rem; color: #6b7280; margin-bottom: .25rem; }
      .stat-value { font-size: 1.5rem; color: #7c3aed; }
      @keyframes fadeIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: translateY(0); } }
      @media (max-width: 768px) {
        .game-container { grid-template-columns: 1fr; }
        .wardrobe-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
      }
      @media (max-width: 480px) {
        .wardrobe-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: .5rem; }
        .wardrobe-item { padding: .5rem .2rem; }
        .item-emoji { font-size: 1.8rem; }
        .item-name { font-size: .75rem; }
      }
    </style>
  </main>
  <script>
    const WEATHERS = ${weathers};
    const ITEMS = ${items};
    const TOTAL_ROUNDS = ${WEATHER_DRESS_UP_TOTAL_ROUNDS};

    const elements = {
      score: document.querySelector('#score'),
      roundNumber: document.querySelector('#round-number'),
      weatherEmoji: document.querySelector('#weather-emoji'),
      weatherName: document.querySelector('#weather-name'),
      weatherTemp: document.querySelector('#weather-temp'),
      weatherDesc: document.querySelector('#weather-desc'),
      selectedDisplay: document.querySelector('#selected-items-display'),
      selectedCount: document.querySelector('#selected-count'),
      wardrobeGrid: document.querySelector('#wardrobe-grid'),
      feedback: document.querySelector('#feedback'),
      submitButton: document.querySelector('#submit-button'),
      nextButton: document.querySelector('#next-button'),
      restartButton: document.querySelector('#restart-button'),
      gameView: document.querySelector('#game-view'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      endingScore: document.querySelector('#ending-score'),
      endingAccuracy: document.querySelector('#ending-accuracy'),
      endingRestart: document.querySelector('#ending-restart'),
    };

    function randomWeather() {
      return WEATHERS[Math.floor(Math.random() * WEATHERS.length)];
    }

    function starsFor(correctCount) {
      const accuracy = correctCount / TOTAL_ROUNDS;
      if (accuracy >= 0.8) return 3;
      if (accuracy >= 0.5) return 2;
      return 1;
    }

    function initialState() {
      return {
        round: 1,
        score: 0,
        correctCount: 0,
        currentWeather: randomWeather(),
        selectedItemIds: [],
        pendingAdvance: false,
        completed: false,
        feedback: null,
        feedbackClass: '',
        stars: 0,
      };
    }

    let state = initialState();

    function render() {
      elements.score.textContent = String(state.score);
      elements.roundNumber.textContent = String(Math.min(state.round, TOTAL_ROUNDS));

      if (state.currentWeather) {
        elements.weatherEmoji.textContent = state.currentWeather.emoji;
        elements.weatherName.textContent = state.currentWeather.name;
        elements.weatherTemp.textContent = state.currentWeather.temperature;
        elements.weatherDesc.textContent = state.currentWeather.description;
      }

      elements.selectedCount.textContent = String(state.selectedItemIds.length);
      elements.selectedDisplay.replaceChildren();
      state.selectedItemIds.forEach((itemId) => {
        const item = ITEMS.find((i) => i.id === itemId);
        if (item) {
          const pill = document.createElement('span');
          pill.className = 'selected-emoji-pill';
          pill.textContent = item.emoji + ' ' + item.name;
          elements.selectedDisplay.append(pill);
        }
      });

      elements.wardrobeGrid.replaceChildren();
      ITEMS.forEach((item) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'wardrobe-item' + (state.selectedItemIds.includes(item.id) ? ' is-selected' : '');
        button.dataset.itemId = item.id;
        button.disabled = state.pendingAdvance || state.completed;

        const emojiSpan = document.createElement('span');
        emojiSpan.className = 'item-emoji';
        emojiSpan.textContent = item.emoji;

        const nameSpan = document.createElement('span');
        nameSpan.className = 'item-name';
        nameSpan.textContent = item.name;

        button.append(emojiSpan, nameSpan);
        button.addEventListener('click', () => toggleItem(item.id));
        elements.wardrobeGrid.append(button);
      });

      if (state.feedback) {
        elements.feedback.hidden = false;
        elements.feedback.textContent = state.feedback;
        elements.feedback.className = 'feedback ' + state.feedbackClass;
      } else {
        elements.feedback.hidden = true;
      }

      elements.submitButton.hidden = state.pendingAdvance;
      elements.submitButton.disabled = state.selectedItemIds.length === 0;
      elements.nextButton.hidden = !state.pendingAdvance;

      elements.gameView.hidden = state.completed;
      elements.ending.hidden = !state.completed;

      if (state.completed) {
        elements.endingScore.textContent = String(state.score);
        const accuracyPct = Math.round((state.correctCount / TOTAL_ROUNDS) * 100);
        elements.endingAccuracy.textContent = accuracyPct + '%';
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
      }
    }

    function toggleItem(itemId) {
      if (state.pendingAdvance || state.completed) return;
      const exists = state.selectedItemIds.includes(itemId);
      const selectedItemIds = exists
        ? state.selectedItemIds.filter((id) => id !== itemId)
        : [...state.selectedItemIds, itemId];
      state = { ...state, selectedItemIds, feedback: null };
      render();
    }

    function submitSelection() {
      if (state.pendingAdvance || state.completed) return;
      if (state.selectedItemIds.length === 0) {
        state = { ...state, feedback: '❌ 請至少選擇一件衣物！', feedbackClass: 'incorrect' };
        render();
        return;
      }

      const weatherId = state.currentWeather.id;
      const allCorrect = state.selectedItemIds.every((id) => {
        const item = ITEMS.find((i) => i.id === id);
        return item && item.suitableWeather.includes(weatherId);
      });
      const hasCorrectItem = state.selectedItemIds.some((id) => {
        const item = ITEMS.find((i) => i.id === id);
        return item && item.suitableWeather.includes(weatherId);
      });

      if (allCorrect && hasCorrectItem) {
        state = {
          ...state,
          score: state.score + 100,
          correctCount: state.correctCount + 1,
          feedback: '✅ 太棒了！時尚達人！',
          feedbackClass: 'perfect',
          pendingAdvance: true,
        };
      } else if (hasCorrectItem) {
        state = {
          ...state,
          score: state.score + 50,
          feedback: '⚠️ 還不錯！但有些衣服不太適合哦！',
          feedbackClass: 'partial',
          pendingAdvance: true,
        };
      } else {
        state = {
          ...state,
          feedback: '❌ 這樣會感冒或中暑的！',
          feedbackClass: 'incorrect',
          pendingAdvance: true,
        };
      }

      render();
    }

    function advance() {
      if (!state.pendingAdvance) return;
      if (state.round >= TOTAL_ROUNDS) {
        state = {
          ...state,
          completed: true,
          pendingAdvance: false,
          stars: starsFor(state.correctCount),
        };
      } else {
        state = {
          ...state,
          round: state.round + 1,
          currentWeather: randomWeather(),
          selectedItemIds: [],
          pendingAdvance: false,
          feedback: null,
        };
      }
      render();
    }

    function restart() {
      state = initialState();
      render();
    }

    elements.submitButton.addEventListener('click', submitSelection);
    elements.nextButton.addEventListener('click', advance);
    elements.restartButton.addEventListener('click', restart);
    elements.endingRestart.addEventListener('click', restart);

    render();
  </script>`;
  return pageShell('天氣換裝趣', content);
};
