import { SPELL_WIZARD_MONSTERS, SPELL_WIZARD_TOTAL_WORDS, SPELL_WIZARD_WORDS } from './spell-wizard.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Spell Wizard words could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderSpellWizardPage = (): string => {
  const words = serializeForScript(SPELL_WIZARD_WORDS);
  const monsters = serializeForScript(SPELL_WIZARD_MONSTERS);
  const content = `<main class="page" data-testid="spell-wizard-page">
    <header class="topbar">
      <div>
        <h1>🧙‍♂️ 拼字魔法師</h1>
        <p class="subtitle">拼出單字，施展魔法擊敗怪獸！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="spell-grid" id="spell-game" aria-live="polite">
      <div class="card monster-card">
        <div class="monster" id="monster" aria-label="目前怪獸"></div>
        <div class="health-track" aria-label="怪獸生命值"><div class="health" id="health"></div></div>
        <p class="health-label">怪獸 HP: <strong id="health-value">100</strong></p>
      </div>
      <div class="card story-card">
        <div class="round-status"><span>單字</span> <strong id="word-number">1</strong> / ${SPELL_WIZARD_TOTAL_WORDS}<span>・連擊 </span><strong id="combo">0</strong></div>
        <div class="category" id="category"></div>
        <h2 class="hint-text" id="word-hint"></h2>
        <div class="spell-hint" id="spell-hint" hidden></div>
        <input id="answer-input" data-testid="spell-wizard-input" type="text" autocomplete="off" placeholder="輸入咒語..." aria-label="輸入英文單字">
        <div class="actions">
          <button class="secondary" id="hint-button" data-testid="spell-wizard-hint" type="button">💡 提示 (-5分)</button>
          <button class="choice" id="submit-button" data-testid="spell-wizard-submit" type="button">✨ 施法！</button>
          <button class="choice" id="next-button" data-testid="spell-wizard-next" type="button" hidden>繼續施法</button>
        </div>
        <p class="feedback" id="feedback" role="status"></p>
      </div>
    </section>
    <section class="card story-card ending" id="ending" data-testid="spell-wizard-completion" hidden>
      <div class="ending-emoji" aria-hidden="true">🏆</div>
      <h2 id="ending-title">戰鬥結束！</h2>
      <p id="ending-copy"></p>
      <div class="stars" id="stars" aria-label="星星評等"></div>
      <p>總分：<strong id="ending-score">0</strong> ・ 最大連擊：<strong id="ending-combo">0</strong></p>
      <div class="actions">
        <button class="choice" id="restart-button" data-testid="spell-wizard-restart" type="button">⚔️ 再戰一場</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .spell-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; }
      .monster-card { display: grid; align-content: center; justify-items: center; min-height: 22rem; padding: 2rem; color: #fff; background: linear-gradient(145deg, #312e81, #581c87); }
      .monster { min-height: 8rem; font-size: clamp(6rem, 20vw, 9rem); }
      .health-track { width: min(100%, 18rem); height: 1.1rem; overflow: hidden; border: .15rem solid #cbd5e1; border-radius: 999px; background: #334155; }
      .health { width: 100%; height: 100%; background: #ef4444; transition: width .3s ease; }
      .health-label { margin: .6rem 0 0; color: #fecaca; font-weight: 800; }
      .round-status, .hint-text, .feedback { text-align: center; }
      .round-status { color: #675d78; }
      .category { width: fit-content; margin: 1rem auto; padding: .45rem .8rem; border-radius: 999px; color: #6b21a8; background: #f3e8ff; font-weight: 800; }
      .hint-text { min-height: 4rem; line-height: 1.5; }
      .spell-hint { margin: 1rem 0; padding: .8rem; border: 1px solid #fbbf24; border-radius: .8rem; color: #92400e; background: #fef3c7; text-align: center; font-size: 1.4rem; letter-spacing: .2rem; }
      #answer-input { width: 100%; padding: .9rem 1rem; border: .2rem solid #a78bfa; border-radius: .8rem; color: #312e81; background: #fff; text-align: center; font-size: 1.35rem; font-weight: 800; letter-spacing: .15rem; }
      #answer-input:focus { outline: .2rem solid #facc15; outline-offset: .1rem; }
      .feedback { min-height: 3rem; margin: 1rem 0 0; color: #6045a5; font-weight: 800; line-height: 1.5; }
      .ending { margin-top: 1rem; text-align: center; color: #fff; background: linear-gradient(135deg, #7e22ce, #db2777); }
      .ending-emoji { font-size: 5rem; }
      @media (max-width: 680px) { .spell-grid { grid-template-columns: 1fr; } .monster-card { min-height: 13rem; padding: 1rem; } .monster { min-height: 5rem; font-size: 5rem; } }
    </style>
  </main>
  <script>
    const WORDS = ${words};
    const MONSTERS = ${monsters};
    const TOTAL_WORDS = ${SPELL_WIZARD_TOTAL_WORDS};
    const elements = {
      game: document.querySelector('#spell-game'),
      score: document.querySelector('#score'),
      monster: document.querySelector('#monster'),
      health: document.querySelector('#health'),
      healthValue: document.querySelector('#health-value'),
      wordNumber: document.querySelector('#word-number'),
      combo: document.querySelector('#combo'),
      category: document.querySelector('#category'),
      wordHint: document.querySelector('#word-hint'),
      spellHint: document.querySelector('#spell-hint'),
      input: document.querySelector('#answer-input'),
      hintButton: document.querySelector('#hint-button'),
      submit: document.querySelector('#submit-button'),
      next: document.querySelector('#next-button'),
      feedback: document.querySelector('#feedback'),
      ending: document.querySelector('#ending'),
      endingTitle: document.querySelector('#ending-title'),
      endingCopy: document.querySelector('#ending-copy'),
      endingScore: document.querySelector('#ending-score'),
      endingCombo: document.querySelector('#ending-combo'),
      stars: document.querySelector('#stars'),
    };
    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }
    function starsFor(score) { return score >= 250 ? 3 : score >= 150 ? 2 : 1; }
    function initialState() {
      return { words: shuffle(WORDS.slice()).slice(0, TOTAL_WORDS), currentIndex: 0, monster: MONSTERS[Math.floor(Math.random() * MONSTERS.length)], health: 100, score: 0, combo: 0, maxCombo: 0, correctCount: 0, showHint: false, pendingAdvance: false, completed: false, feedback: '', stars: 0 };
    }
    let state = initialState();
    let advanceTimer;
    function currentWord() { return state.words[state.currentIndex]; }
    function scheduleAdvance() { clearTimeout(advanceTimer); advanceTimer = setTimeout(advance, 2000); }
    function render() {
      const word = currentWord();
      elements.game.hidden = state.completed;
      elements.ending.hidden = !state.completed;
      elements.score.textContent = String(state.score);
      if (state.completed) {
        elements.endingTitle.textContent = state.health === 0 ? '怪獸被擊敗了！' : '戰鬥結束！';
        elements.endingCopy.textContent = state.health === 0 ? '你成功擊敗了怪獸！' : '怪獸逃跑了...';
        elements.endingScore.textContent = String(state.score);
        elements.endingCombo.textContent = String(state.maxCombo);
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        return;
      }
      elements.monster.textContent = state.monster;
      elements.health.style.width = String(state.health) + '%';
      elements.healthValue.textContent = String(state.health);
      elements.wordNumber.textContent = String(state.currentIndex + 1);
      elements.combo.textContent = String(state.combo);
      elements.category.textContent = word.category;
      elements.wordHint.textContent = word.hint;
      elements.spellHint.hidden = !state.showHint;
      elements.spellHint.textContent = word.word.split('').map((character, index) => index === 0 || index === word.word.length - 1 ? character : '_').join(' ');
      elements.input.disabled = state.pendingAdvance;
      elements.submit.disabled = state.pendingAdvance;
      elements.hintButton.hidden = state.showHint || state.pendingAdvance;
      elements.next.hidden = !state.pendingAdvance;
      elements.feedback.textContent = state.feedback;
      elements.game.dataset.answer = word.word;
    }
    function answer() {
      if (state.pendingAdvance || state.completed) return;
      const word = currentWord();
      const input = elements.input.value.trim().toUpperCase();
      if (!input) return;
      if (input !== word.word) {
        state = { ...state, combo: 0, pendingAdvance: true, feedback: '❌ 沒打中... 答案是: ' + word.word };
        render();
        scheduleAdvance();
        return;
      }
      const damage = state.showHint ? 15 : 25;
      const points = (state.showHint ? 10 : 20) + state.combo * 5;
      const combo = state.combo + 1;
      const health = Math.max(0, state.health - damage);
      const completed = state.currentIndex + 1 >= TOTAL_WORDS || health === 0;
      state = { ...state, health, score: state.score + points, combo, maxCombo: Math.max(state.maxCombo, combo), correctCount: state.correctCount + 1, pendingAdvance: !completed, completed, feedback: '✅ 攻擊成功！', stars: completed ? starsFor(state.score + points) : 0 };
      elements.input.value = '';
      render();
      if (!completed) scheduleAdvance();
    }
    function advance() {
      clearTimeout(advanceTimer);
      if (!state.pendingAdvance) return;
      if (state.currentIndex + 1 >= TOTAL_WORDS || state.health === 0) {
        state = { ...state, pendingAdvance: false, completed: true, stars: starsFor(state.score) };
      } else {
        state = { ...state, currentIndex: state.currentIndex + 1, pendingAdvance: false, showHint: false, feedback: '' };
      }
      elements.input.value = '';
      render();
    }
    function restart() { clearTimeout(advanceTimer); state = initialState(); elements.input.value = ''; render(); }
    elements.input.addEventListener('input', () => { elements.input.value = elements.input.value.toUpperCase(); });
    elements.input.addEventListener('keydown', (event) => { if (event.key === 'Enter') answer(); });
    elements.submit.addEventListener('click', answer);
    elements.hintButton.addEventListener('click', () => { state = { ...state, showHint: true }; render(); });
    elements.next.addEventListener('click', advance);
    document.querySelector('#restart-button').addEventListener('click', restart);
    render();
  </script>`;
  return pageShell('拼字魔法師', content);
};
