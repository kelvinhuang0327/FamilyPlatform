import {
  SUDOKU_DEFAULT_HINTS,
  SUDOKU_GRID_SIZE,
  SUDOKU_MAX_REMOVED_CELLS,
  SUDOKU_MIN_REMOVED_CELLS,
} from './sudoku.js';
import { pageShell } from './story-page.js';

export const renderSudokuPage = (): string => {
  const content = `<main class="page" data-testid="sudoku-page">
    <header class="topbar">
      <div>
        <h1>🌌 太空數獨</h1>
        <p class="subtitle">填入數字，修復太空站的能量矩陣！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>
    <div class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </div>
    <section class="card story-card" id="sudoku-game" aria-live="polite">
      <div class="stats">
        <div><span>移動</span><strong id="moves">0</strong></div>
        <div><span>連擊</span><strong id="combo">0</strong></div>
        <div><span>提示</span><strong id="hints">${SUDOKU_DEFAULT_HINTS}</strong></div>
      </div>
      <p class="feedback" id="feedback" role="status">選一個空格，再填入 1 到 4。</p>
      <div class="sudoku-grid" id="sudoku-grid" data-testid="sudoku-grid" role="grid" aria-label="四乘四數獨"></div>
      <div class="number-pad" id="number-pad" data-testid="sudoku-number-pad" aria-label="數字按鈕">
        <button type="button" data-number="1">1</button>
        <button type="button" data-number="2">2</button>
        <button type="button" data-number="3">3</button>
        <button type="button" data-number="4">4</button>
      </div>
      <div class="actions sudoku-actions">
        <button class="secondary" id="hint-button" data-testid="sudoku-hint" type="button">💡 使用提示</button>
        <button class="secondary" id="clear-button" data-testid="sudoku-clear" type="button">❌ 清除格子</button>
        <button class="secondary" id="reset-button" data-testid="sudoku-restart" type="button">🔄 重置矩陣</button>
      </div>
      <div class="match-ending" id="ending" data-testid="sudoku-completion" hidden>
        <div class="ending-emoji" aria-hidden="true">🚀</div>
        <h2 class="ending-title">太空站修復完成！</h2>
        <p>能量矩陣運作正常！</p>
        <div class="stars" id="stars" aria-label="星星評等"></div>
        <p class="ending-score">總分：<strong id="ending-score">0</strong> ・移動：<strong id="ending-moves">0</strong></p>
      </div>
      <div class="actions" id="ending-actions" hidden>
        <button class="secondary" id="ending-restart" type="button">🔄 再玩一次</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>
    </section>
    <style>
      .stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: .6rem; margin-bottom: 1rem; }
      .stats > div { display: grid; gap: .2rem; padding: .7rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong { color: #6045a5; font-size: 1.25rem; }
      .feedback { min-height: 1.6rem; margin: 0 0 1rem; color: #6045a5; font-weight: 700; text-align: center; }
      .sudoku-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); width: min(100%, 24rem); margin: 0 auto 1rem; border: .25rem solid #6045a5; border-radius: .7rem; overflow: hidden; background: #fff; }
      .sudoku-cell { display: grid; aspect-ratio: 1; place-items: center; min-width: 0; border: 0; border-right: 1px solid #d9cef0; border-bottom: 1px solid #d9cef0; color: #3f3158; background: #fff; cursor: pointer; font-size: clamp(1.5rem, 9vw, 2.5rem); font-weight: 800; }
      .sudoku-cell:nth-child(4n) { border-right: 0; }
      .sudoku-cell:nth-last-child(-n + 4) { border-bottom: 0; }
      .sudoku-cell.region-right { border-right: .25rem solid #6045a5; }
      .sudoku-cell.region-bottom { border-bottom: .25rem solid #6045a5; }
      .sudoku-cell.fixed { color: #766b8b; background: #f3effc; cursor: default; }
      .sudoku-cell.error { color: #b84757; background: #fff0f2; }
      .sudoku-cell.selected { outline: .22rem solid #e0a82e; outline-offset: -.35rem; background: #fff8df; }
      .sudoku-cell:hover:not(.fixed), .sudoku-cell:focus-visible { background: #f1edff; }
      .number-pad { display: grid; grid-template-columns: repeat(4, minmax(0, 4.5rem)); justify-content: center; gap: .55rem; }
      .number-pad button { min-height: 3.2rem; border: 1px solid #e3d8fa; border-radius: .7rem; color: #fff; background: #6045a5; box-shadow: 0 .25rem .6rem rgba(81, 53, 143, .14); cursor: pointer; font-size: 1.35rem; font-weight: 800; }
      .number-pad button:hover, .number-pad button:focus-visible { background: #7653cf; }
      .number-pad button:disabled, .secondary:disabled { cursor: default; opacity: .5; }
      .sudoku-actions { margin-top: .8rem; }
      .match-ending { margin-top: 1.25rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-emoji { font-size: 3rem; }
      .stars { margin: .5rem 0; letter-spacing: .15rem; font-size: 2rem; }
      @media (max-width: 480px) { .stats { gap: .4rem; } .stats > div { padding: .55rem .25rem; } .number-pad { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
    </style>
  </main>
  <script>
    const SIZE = ${SUDOKU_GRID_SIZE};
    const DEFAULT_HINTS = ${SUDOKU_DEFAULT_HINTS};
    const MIN_REMOVED = ${SUDOKU_MIN_REMOVED_CELLS};
    const MAX_REMOVED = ${SUDOKU_MAX_REMOVED_CELLS};
    const elements = {
      score: document.querySelector('#score'),
      moves: document.querySelector('#moves'),
      combo: document.querySelector('#combo'),
      hints: document.querySelector('#hints'),
      feedback: document.querySelector('#feedback'),
      grid: document.querySelector('#sudoku-grid'),
      numberPad: document.querySelector('#number-pad'),
      hintButton: document.querySelector('#hint-button'),
      clearButton: document.querySelector('#clear-button'),
      ending: document.querySelector('#ending'),
      stars: document.querySelector('#stars'),
      endingScore: document.querySelector('#ending-score'),
      endingMoves: document.querySelector('#ending-moves'),
      endingActions: document.querySelector('#ending-actions'),
    };

    function randomIndex(length) { return Math.min(length - 1, Math.floor(Math.random() * length)); }

    function shuffle(items) {
      for (let index = items.length - 1; index > 0; index -= 1) {
        const swapIndex = randomIndex(index + 1);
        [items[index], items[swapIndex]] = [items[swapIndex], items[index]];
      }
      return items;
    }

    function createSolution() {
      const first = shuffle([1, 2, 3, 4]);
      return [first, [first[2], first[3], first[0], first[1]], [first[1], first[0], first[3], first[2]], [first[3], first[2], first[1], first[0]]];
    }

    function createState() {
      const solution = createSolution();
      const positions = shuffle(Array.from({ length: SIZE * SIZE }, (_, index) => index));
      const removedCount = MIN_REMOVED + randomIndex(MAX_REMOVED - MIN_REMOVED + 1);
      const removed = new Set(positions.slice(0, removedCount));
      const grid = solution.map((row, rowIndex) => row.map((value, colIndex) => ({
        value: removed.has(rowIndex * SIZE + colIndex) ? 0 : value,
        fixed: !removed.has(rowIndex * SIZE + colIndex),
        error: false,
      })));
      return { solution, grid, selected: null, moves: 0, hints: DEFAULT_HINTS, combo: 0, score: 0, completed: false, stars: 0, result: null };
    }

    let state = createState();

    function valid(row, col, number) {
      for (let index = 0; index < SIZE; index += 1) {
        if (index !== col && state.grid[row][index].value === number) return false;
        if (index !== row && state.grid[index][col].value === number) return false;
      }
      const blockRow = Math.floor(row / 2) * 2;
      const blockCol = Math.floor(col / 2) * 2;
      for (let candidateRow = blockRow; candidateRow < blockRow + 2; candidateRow += 1) {
        for (let candidateCol = blockCol; candidateCol < blockCol + 2; candidateCol += 1) {
          if ((candidateRow !== row || candidateCol !== col) && state.grid[candidateRow][candidateCol].value === number) return false;
        }
      }
      return true;
    }

    function starsFor(hints, moves) {
      if (hints >= 2 && moves <= 20) return 3;
      if (hints >= 1) return 2;
      return 1;
    }

    function checkComplete() {
      state.completed = state.grid.every((row) => row.every((cell) => cell.value !== 0 && !cell.error));
      state.stars = state.completed ? starsFor(state.hints, state.moves) : 0;
    }

    function feedbackText() {
      if (state.result === 'incorrect') return '這個數字會和同一行、同一列或同一區塊重複，再試一次！';
      if (state.result === 'correct') return '答對了！繼續修復能量矩陣。';
      if (state.result === 'hint') return '系統已填入一格提示。';
      return state.completed ? '太空站已修復！' : '選一個空格，再填入 1 到 4。';
    }

    function render() {
      elements.score.textContent = String(state.score);
      elements.moves.textContent = String(state.moves);
      elements.combo.textContent = String(state.combo);
      elements.hints.textContent = String(state.hints);
      elements.feedback.textContent = feedbackText();
      elements.grid.replaceChildren();
      state.grid.forEach((row, rowIndex) => row.forEach((cell, colIndex) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'sudoku-cell';
        button.dataset.row = String(rowIndex);
        button.dataset.col = String(colIndex);
        button.setAttribute('role', 'gridcell');
        button.setAttribute('aria-label', '第 ' + (rowIndex + 1) + ' 列第 ' + (colIndex + 1) + ' 欄');
        button.textContent = cell.value === 0 ? '' : String(cell.value);
        if (cell.fixed) button.classList.add('fixed');
        if (cell.error) button.classList.add('error');
        if (state.selected && state.selected.row === rowIndex && state.selected.col === colIndex) button.classList.add('selected');
        if (colIndex === 1) button.classList.add('region-right');
        if (rowIndex === 1) button.classList.add('region-bottom');
        button.disabled = cell.fixed || state.completed;
        elements.grid.append(button);
      }));
      const hasSelection = state.selected !== null && !state.completed && !state.grid[state.selected.row][state.selected.col].fixed;
      elements.numberPad.querySelectorAll('button').forEach((button) => { button.disabled = !hasSelection; });
      elements.hintButton.disabled = state.hints <= 0 || state.completed;
      elements.clearButton.disabled = !hasSelection;
      elements.ending.hidden = !state.completed;
      elements.endingActions.hidden = !state.completed;
      if (state.completed) {
        elements.stars.textContent = '⭐'.repeat(state.stars) + '☆'.repeat(3 - state.stars);
        elements.endingScore.textContent = String(state.score);
        elements.endingMoves.textContent = String(state.moves);
      }
    }

    function selectCell(row, col) {
      if (state.completed || state.grid[row][col].fixed) return;
      state.selected = { row, col };
      state.result = null;
      render();
    }

    function enterNumber(number) {
      if (state.completed || !state.selected) return;
      const cell = state.grid[state.selected.row][state.selected.col];
      if (cell.fixed) return;
      if (cell.value === number) {
        cell.value = 0;
        cell.error = false;
        state.result = null;
        render();
        return;
      }
      cell.value = number;
      cell.error = !valid(state.selected.row, state.selected.col, number);
      state.moves += 1;
      if (cell.error) {
        state.combo = 0;
        state.result = 'incorrect';
      } else {
        state.combo += 1;
        state.score += 100 + state.combo * 10;
        state.result = 'correct';
      }
      checkComplete();
      render();
    }

    function useHint() {
      if (state.completed || state.hints <= 0) return;
      for (let row = 0; row < SIZE; row += 1) {
        for (let col = 0; col < SIZE; col += 1) {
          const cell = state.grid[row][col];
          if (cell.fixed || (cell.value !== 0 && !cell.error)) continue;
          for (let number = 1; number <= SIZE; number += 1) {
            cell.value = number;
            if (!valid(row, col, number)) continue;
            cell.error = false;
            cell.fixed = true;
            state.selected = { row, col };
            state.hints -= 1;
            state.result = 'hint';
            checkComplete();
            render();
            return;
          }
          cell.value = 0;
          cell.error = false;
        }
      }
    }

    function restart() { state = createState(); render(); }

    elements.grid.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-row]');
      if (button) selectCell(Number(button.dataset.row), Number(button.dataset.col));
    });
    elements.numberPad.addEventListener('click', (event) => {
      const button = event.target.closest('button[data-number]');
      if (button) enterNumber(Number(button.dataset.number));
    });
    elements.hintButton.addEventListener('click', useHint);
    elements.clearButton.addEventListener('click', () => {
      if (!state.selected || state.completed) return;
      const cell = state.grid[state.selected.row][state.selected.col];
      if (cell.fixed) return;
      cell.value = 0;
      cell.error = false;
      state.result = null;
      render();
    });
    document.querySelector('#reset-button').addEventListener('click', restart);
    document.querySelector('#ending-restart').addEventListener('click', restart);
    render();
  </script>`;
  return pageShell('太空數獨', content);
};
