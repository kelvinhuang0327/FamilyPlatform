import { ZOO_EXPLORER_ANIMALS, ZOO_EXPLORER_HABITATS, ZOO_EXPLORER_TOTAL_ROUNDS } from './zoo-explorer.js';
import { pageShell } from './story-page.js';

const serializeForScript = (value: unknown): string => {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('Zoo Explorer data could not be serialized.');
  return serialized.replaceAll('<', '\\u003c');
};

export const renderZooExplorerPage = (): string => {
  const animals = serializeForScript(ZOO_EXPLORER_ANIMALS);
  const habitats = serializeForScript(ZOO_EXPLORER_HABITATS);
  const content = `<main class="page" data-testid="zoo-explorer-page">
    <header class="topbar">
      <div>
        <h1>🦁 動物園探險家</h1>
        <p class="subtitle">拿起相機，幫動物找到牠們的家並拍照！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="zoo-card" aria-live="polite">
      <div class="round-status"><span>底片</span> <strong id="round">1</strong> / ${ZOO_EXPLORER_TOTAL_ROUNDS}<span>・正確 </span><strong id="correct-count">0</strong></div>
      <div class="zoo-layout">
        <div class="viewfinder">
          <div class="viewfinder-frame"><div class="animal" id="animal" aria-label="目前動物"></div><span class="rec">● REC</span></div>
          <p class="who">這是誰？</p><p class="animal-name" id="animal-name"></p>
        </div>
        <div>
          <p class="choose-copy">選擇正確的棲息地拍照！</p>
          <div class="habitat-options" id="habitat-options" data-testid="zoo-explorer-options"></div>
          <p class="feedback" id="feedback" role="status"></p>
          <div class="fact" id="fact" hidden></div>
          <div class="actions">
            <button class="choice" id="next-button" data-testid="zoo-explorer-next" type="button" hidden>繼續探險 📸</button>
            <button class="secondary" id="restart-button" data-testid="zoo-explorer-restart" type="button">🔄 重新開始</button>
          </div>
        </div>
      </div>
    </section>
    <section class="card story-card ending" id="ending" data-testid="zoo-explorer-completion" hidden>
      <div class="ending-emoji" aria-hidden="true">🎉</div>
      <h2>探險完成！</h2>
      <p>你收集了好多動物照片！</p>
      <div class="stars" id="stars" aria-label="星星評等"></div>
      <p>總分：<strong id="ending-score">0</strong> ・ 正確：<strong id="ending-correct">0</strong></p>
      <div class="collection" id="collection"></div>
      <div class="actions">
        <button class="choice" id="ending-restart" type="button">📸 再拍一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .round-status, .choose-copy, .feedback, .who, .animal-name { text-align: center; }
      .round-status { color: #675d78; }
      .zoo-layout { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1rem; margin-top: 1rem; }
      .viewfinder-frame { position: relative; display: grid; min-height: 20rem; place-items: center; overflow: hidden; border: .6rem solid #292524; border-radius: 1rem; background: linear-gradient(#bae6fd, #86efac); }
      .viewfinder-frame::after { position: absolute; inset: 2rem; border: .15rem solid rgba(255,255,255,.7); border-radius: .4rem; content: ''; pointer-events: none; }
      .animal { position: relative; z-index: 1; font-size: clamp(6rem, 18vw, 9rem); }
      .rec { position: absolute; top: .7rem; right: .7rem; z-index: 2; padding: .3rem .5rem; border-radius: 999px; color: #fff; background: rgba(0,0,0,.55); font-size: .75rem; font-weight: 800; }
      .rec:first-letter { color: #ef4444; }
      .who { margin: .75rem 0 .2rem; color: #78716c; font-weight: 700; }
      .animal-name { margin: 0; font-size: 2rem; font-weight: 900; }
      .choose-copy { color: #57534e; font-weight: 800; }
      .habitat-options { display: grid; gap: .65rem; }
      .habitat-option { display: flex; align-items: center; gap: .7rem; width: 100%; padding: .7rem; border: 0; border-radius: .8rem; cursor: pointer; color: #fff; text-align: left; box-shadow: 0 .25rem .7rem rgba(81, 53, 143, .14); }
      .habitat-option:hover, .habitat-option:focus-visible { filter: brightness(1.08); transform: translateY(-1px); }
      .habitat-option[disabled] { cursor: default; filter: saturate(.7); }
      .habitat-option.is-correct { outline: .25rem solid #22c55e; }
      .habitat-option.is-wrong { outline: .25rem solid #ef4444; }
      .habitat-emoji { font-size: 2rem; }
      .habitat-name { font-size: 1.1rem; font-weight: 900; }
      .habitat-description { opacity: .9; font-size: .8rem; }
      .feedback { min-height: 2rem; margin: 1rem 0 .2rem; color: #6045a5; font-weight: 800; }
      .fact { min-height: 2.5rem; padding: .7rem; border: .12rem solid #fbbf24; border-radius: .8rem; color: #78350f; background: #fef3c7; font-weight: 700; }
      .ending { margin-top: 1rem; text-align: center; }
      .ending-emoji { font-size: 5rem; }
      .collection { display: grid; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: .4rem; max-height: 8rem; overflow-y: auto; margin: 1rem auto; padding: .6rem; border-radius: .8rem; background: #f5f5f4; }
      .collection-item { display: grid; aspect-ratio: 1; place-items: center; border-radius: .5rem; background: #fff; font-size: 2rem; }
      @media (max-width: 680px) { .zoo-layout { grid-template-columns: 1fr; } .viewfinder-frame { min-height: 14rem; } .collection { grid-template-columns: repeat(6, minmax(0, 1fr)); } }
    </style>
  </main>
  <script>
    const ANIMALS = ${animals};
    const HABITATS = ${habitats};
    const TOTAL_ROUNDS = ${ZOO_EXPLORER_TOTAL_ROUNDS};
    const elements = {
      card: document.querySelector('#zoo-card'),
      score: document.querySelector('#score'),
      round: document.querySelector('#round'),
      correctCount: document.querySelector('#correct-count'),
      animal: document.querySelector('#animal'),
      animalName: document.querySelector('#animal-name'),
      options: document.querySelector('#habitat-options'),
      feedback: document.querySelector('#feedback'),
      fact: document.querySelector('#fact'),
      next: document.querySelector('#next-button'),
      ending: document.querySelector('#ending'),
      endingScore: document.querySelector('#ending-score'),
      endingCorrect: document.querySelector('#ending-correct'),
      stars: document.querySelector('#stars'),
      collection: document.querySelector('#collection'),
    };
    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = Math.floor(Math.random() * (index + 1));
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }
    function starsFor(correctCount) {
      const accuracy = correctCount / TOTAL_ROUNDS;
      return accuracy >= .9 ? 3 : accuracy >= .6 ? 2 : 1;
    }
    function chooseRound(collected) {
      const uncollected = ANIMALS.filter((animal) => !collected.includes(animal.id));
      const pool = uncollected.length ? uncollected : ANIMALS;
      const animal = pool[Math.floor(Math.random() * pool.length)];
      const correct = animal.habitat;
      const wrong = shuffle(HABITATS.filter((habitat) => habitat.id !== correct)).slice(0, 3).map((habitat) => habitat.id);
      return { animalId: animal.id, optionIds: shuffle([correct, ...wrong]) };
    }
    function initialState() {
      const round = chooseRound([]);
      return { round: 1, animalId: round.animalId, optionIds: round.optionIds, collected: [], score: 0, correctCount: 0, pendingAdvance: false, selectedHabitat: null, feedback: '', fact: '', completed: false, stars: 0 };
    }
    let state = initialState();
    let advanceTimer;
    function animal() { return ANIMALS.find((candidate) => candidate.id === state.animalId); }
    function scheduleAdvance() { clearTimeout(advanceTimer); advanceTimer = setTimeout(advance, 3000); }
    function render() {
      const current = animal();
      elements.card.hidden = state.completed;
      elements.ending.hidden = !state.completed;
      elements.score.textContent = String(state.score);
      if (state.completed) {
        elements.endingScore.textContent = String(state.score);
        elements.endingCorrect.textContent = String(state.correctCount);
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.collection.replaceChildren();
        state.collected.forEach((id) => {
          const item = document.createElement('span');
          item.className = 'collection-item';
          item.textContent = ANIMALS.find((candidate) => candidate.id === id).emoji;
          elements.collection.append(item);
        });
        return;
      }
      elements.round.textContent = String(state.round);
      elements.correctCount.textContent = String(state.correctCount);
      elements.animal.textContent = current.emoji;
      elements.animalName.textContent = current.name;
      elements.feedback.textContent = state.feedback;
      elements.fact.hidden = !state.fact;
      elements.fact.textContent = '💡 ' + state.fact;
      elements.next.hidden = !state.pendingAdvance;
      elements.options.replaceChildren();
      state.optionIds.forEach((id) => {
        const habitat = HABITATS.find((candidate) => candidate.id === id);
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'habitat-option';
        button.style.backgroundColor = habitat.color;
        button.dataset.correct = String(id === current.habitat);
        button.disabled = state.pendingAdvance;
        if (state.selectedHabitat === id) button.classList.add(id === current.habitat ? 'is-correct' : 'is-wrong');
        const emoji = document.createElement('span');
        emoji.className = 'habitat-emoji';
        emoji.textContent = habitat.emoji;
        const copy = document.createElement('span');
        const name = document.createElement('strong');
        name.className = 'habitat-name';
        name.textContent = habitat.name;
        const description = document.createElement('small');
        description.className = 'habitat-description';
        description.textContent = habitat.description;
        copy.append(name, document.createElement('br'), description);
        button.append(emoji, copy);
        button.addEventListener('click', () => answer(id));
        elements.options.append(button);
      });
    }
    function answer(habitatId) {
      if (state.pendingAdvance || state.completed) return;
      const current = animal();
      if (habitatId !== current.habitat) {
        state = { ...state, selectedHabitat: habitatId, feedback: '❌ 這裡不是牠的家哦！', fact: '' };
        render();
        return;
      }
      state = { ...state, selectedHabitat: habitatId, score: state.score + 100, correctCount: state.correctCount + 1, collected: [...state.collected, current.id], pendingAdvance: true, feedback: '📸 捕捉成功！', fact: current.fact };
      render();
      scheduleAdvance();
    }
    function advance() {
      clearTimeout(advanceTimer);
      if (!state.pendingAdvance) return;
      if (state.round >= TOTAL_ROUNDS) {
        state = { ...state, pendingAdvance: false, completed: true, stars: starsFor(state.correctCount) };
        render();
        return;
      }
      const round = chooseRound(state.collected);
      state = { ...state, round: state.round + 1, animalId: round.animalId, optionIds: round.optionIds, pendingAdvance: false, selectedHabitat: null, feedback: '', fact: '' };
      render();
    }
    function restart() { clearTimeout(advanceTimer); state = initialState(); render(); }
    elements.next.addEventListener('click', advance);
    document.querySelector('#restart-button').addEventListener('click', restart);
    document.querySelector('#ending-restart').addEventListener('click', restart);
    render();
  </script>`;
  return pageShell('動物園探險家', content);
};
