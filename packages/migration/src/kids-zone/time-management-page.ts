import { getTimeManagementBrowserKernelSource } from './time-management.js';
import { pageShell } from './story-page.js';

export const renderTimeManagementPage = (): string => {
  const kernelSource = getTimeManagementBrowserKernelSource();
  const content = `<main class="page time-management-page" data-testid="time-management-page">
    <header class="topbar">
      <div>
        <h1>🦸 超級英雄任務表</h1>
        <p class="subtitle">在 60 分鐘內安排任務，完成三回合英雄挑戰！</p>
      </div>
      <a class="back-link" href="/kids-zone">← 返回 Kids Zone</a>
    </header>

    <section class="score-row">
      <div class="score" aria-label="目前分數"><span>分數</span><strong id="score">0</strong></div>
      <span class="session-note">本回合狀態只保留在目前頁面</span>
    </section>

    <section class="card story-card" id="time-management-card" aria-live="polite">
      <div class="stats" aria-label="時間管理狀態">
        <div><span>回合</span><strong id="round" data-testid="time-management-round">1 / 3</strong></div>
        <div><span>剩餘時間</span><strong id="remaining-time" data-testid="time-management-remaining-time">60 分</strong></div>
        <div><span>分數</span><strong id="game-score" data-testid="time-management-score">0</strong></div>
        <div><span>COMBO</span><strong id="combo">0</strong></div>
      </div>
      <div class="time-bar" aria-label="已使用的時間"><span id="time-bar-fill"></span></div>
      <p class="feedback" id="feedback" role="status" aria-live="polite" data-testid="time-management-feedback">請選擇一個任務開始行動！</p>

      <section aria-labelledby="tasks-title">
        <div class="section-heading"><div><h2 id="tasks-title">待執行任務</h2><p class="subtitle">優先處理緊急任務，留意每個截止時間。</p></div></div>
        <div class="task-list" id="tasks" data-testid="time-management-tasks"></div>
      </section>

      <section class="detail-panel" id="detail-panel" data-testid="time-management-selected-task" aria-live="polite">
        <h2>任務詳情</h2>
        <div id="task-detail">請選擇一個任務開始行動！</div>
        <div class="actions" id="task-actions" hidden>
          <button class="choice action-button" id="execute-button" data-testid="time-management-execute" type="button">🚀 執行任務</button>
          <button class="secondary action-button" id="skip-button" data-testid="time-management-skip" type="button">⏭️ 跳過（-5 分鐘）</button>
        </div>
      </section>

      <section class="completed-panel" aria-labelledby="completed-title">
        <h2 id="completed-title">已完成任務</h2>
        <div id="completed-tasks" data-testid="time-management-completed"><span class="empty-copy">本回合還沒有完成任務。</span></div>
      </section>

      <div class="actions">
        <button class="secondary" id="restart-button" data-testid="time-management-restart" type="button">🔄 再次挑戰</button>
        <a class="secondary" href="/kids-zone">返回遊戲入口</a>
      </div>

      <section class="ending" id="success-panel" data-testid="time-management-success" hidden>
        <div class="ending-emoji" aria-hidden="true">🏆</div>
        <h2>MISSION COMPLETE</h2>
        <p id="success-message">恭喜！你完成了三回合任務。</p>
        <p class="ending-score">總分：<strong id="success-score">0</strong></p>
        <div class="actions"><button class="secondary" id="success-restart" type="button">再次挑戰</button><a class="secondary" href="/kids-zone">返回基地</a></div>
      </section>

      <section class="ending ending-danger" id="failure-panel" data-testid="time-management-failure" hidden>
        <div class="ending-emoji" aria-hidden="true">⚠️</div>
        <h2>MISSION FAILED</h2>
        <p id="failure-message">任務失敗。</p>
        <p class="ending-score">目前分數：<strong id="failure-score">0</strong></p>
        <div class="actions"><button class="secondary" id="failure-restart" type="button">重新挑戰</button><a class="secondary" href="/kids-zone">返回基地</a></div>
      </section>
    </section>

    <style>
      .time-management-page { padding-bottom: 2rem; }
      .stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: .6rem; margin-bottom: 1rem; }
      .stats > div { display: grid; gap: .2rem; min-width: 0; padding: .7rem .45rem; border-radius: .8rem; background: #f7f3ff; text-align: center; }
      .stats span { color: #766b8b; font-size: .78rem; font-weight: 700; }
      .stats strong { color: #6045a5; font-size: clamp(.9rem, 3.5vw, 1.25rem); }
      .time-bar { height: .8rem; overflow: hidden; margin-bottom: 1rem; border-radius: 999px; background: #eee8ff; }
      .time-bar span { display: block; width: 0%; height: 100%; border-radius: inherit; background: linear-gradient(90deg, #4dba83, #f2b84b, #d95d63); transition: width .2s ease; }
      .feedback { min-height: 1.6rem; margin-bottom: 1rem; color: #6045a5; font-weight: 700; text-align: center; }
      .section-heading { margin-bottom: .7rem; }
      .section-heading h2, .detail-panel h2, .completed-panel h2 { margin-bottom: .25rem; }
      .task-list { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .7rem; }
      .task-card { display: grid; gap: .55rem; min-width: 0; padding: .85rem; border: 2px solid #dfd3f4; border-radius: .9rem; background: #fff; color: #2e2344; cursor: pointer; text-align: left; }
      .task-card:hover, .task-card:focus-visible, .task-card.selected { border-color: #a36be2; background: #f5efff; outline: none; }
      .task-card.overdue { border-color: #d95d63; background: #fff0f0; }
      .task-card:disabled { cursor: default; opacity: .72; }
      .task-title { display: flex; align-items: flex-start; gap: .5rem; min-width: 0; }
      .task-emoji { flex: 0 0 auto; font-size: 1.7rem; }
      .task-name { min-width: 0; font-weight: 800; overflow-wrap: anywhere; }
      .priority { justify-self: start; padding: .2rem .45rem; border-radius: 999px; font-size: .72rem; font-weight: 800; }
      .priority-high { background: #ffe0e0; color: #a22d3b; }
      .priority-medium { background: #fff2c7; color: #8a6300; }
      .priority-low { background: #dcf7e8; color: #26764d; }
      .task-meta { display: grid; gap: .2rem; color: #766b8b; font-size: .85rem; font-weight: 700; }
      .task-card.overdue .deadline { color: #b52f45; }
      .detail-panel, .completed-panel { margin-top: 1rem; padding: 1rem; border-radius: 1rem; background: #f7f3ff; }
      .detail-panel { text-align: center; }
      .detail-copy { display: grid; gap: .25rem; color: #675d78; font-weight: 700; }
      .action-button { min-width: min(100%, 14rem); }
      .completed-list { display: flex; flex-wrap: wrap; gap: .45rem; }
      .completed-task { padding: .35rem .55rem; border-radius: .6rem; background: #dcf7e8; color: #26764d; font-size: .8rem; font-weight: 800; }
      .empty-copy { color: #766b8b; font-size: .9rem; }
      .ending { margin-top: 1rem; padding: 1rem; border-radius: 1rem; color: #fff; text-align: center; background: linear-gradient(135deg, #4dba83, #6c73d9); }
      .ending-danger { background: linear-gradient(135deg, #d95d63, #9e354e); }
      .ending-emoji { font-size: 3rem; }
      .ending h2 { margin-bottom: .5rem; }
      .ending-score { margin-bottom: 0; font-size: 1.25rem; }
      .ending-score strong { font-size: 1.5rem; }
      [hidden] { display: none !important; }
      @media (max-width: 560px) {
        .stats { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .4rem; }
        .stats > div { padding: .55rem .25rem; }
        .task-list { grid-template-columns: minmax(0, 1fr); }
      }
    </style>
    <script>
      const __name = (value) => value;
      const timeManagementGame = (${kernelSource})();
      const elements = {
        score: document.querySelector('#score'),
        gameScore: document.querySelector('#game-score'),
        round: document.querySelector('#round'),
        remainingTime: document.querySelector('#remaining-time'),
        combo: document.querySelector('#combo'),
        timeBarFill: document.querySelector('#time-bar-fill'),
        feedback: document.querySelector('#feedback'),
        tasks: document.querySelector('#tasks'),
        detail: document.querySelector('#task-detail'),
        taskActions: document.querySelector('#task-actions'),
        execute: document.querySelector('#execute-button'),
        skip: document.querySelector('#skip-button'),
        completed: document.querySelector('#completed-tasks'),
        success: document.querySelector('#success-panel'),
        successMessage: document.querySelector('#success-message'),
        successScore: document.querySelector('#success-score'),
        failure: document.querySelector('#failure-panel'),
        failureMessage: document.querySelector('#failure-message'),
        failureScore: document.querySelector('#failure-score'),
      };
      function createRandomSource() {
        const seedValue = Number(new URLSearchParams(window.location.search).get('seed'));
        if (!Number.isFinite(seedValue)) return Math.random;
        let value = Math.abs(Math.trunc(seedValue)) % 2147483647;
        if (value === 0) value = 1;
        return function () {
          value = value * 16807 % 2147483647;
          return (value - 1) / 2147483646;
        };
      }
      let randomSource = createRandomSource();
      let state = timeManagementGame.createSession(randomSource);
      const priorityCopy = { high: '緊急', medium: '一般', low: '日常' };
      function selectedTask() {
        return state.tasks.find(function (task) { return task.id === state.selectedTaskId; }) || null;
      }
      function render() {
        const selected = selectedTask();
        elements.score.textContent = String(state.score);
        elements.gameScore.textContent = String(state.score);
        elements.round.textContent = String(state.round) + ' / ' + String(state.maxRounds);
        elements.remainingTime.textContent = String(state.totalTime - state.currentTime) + ' 分';
        elements.combo.textContent = String(state.combo);
        elements.timeBarFill.style.width = String((state.currentTime / state.totalTime) * 100) + '%';
        elements.feedback.textContent = state.feedback.text;
        elements.tasks.replaceChildren();
        state.tasks.forEach(function (task) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'task-card' + (task.id === state.selectedTaskId ? ' selected' : '') + (state.overdueTaskIds.includes(task.id) ? ' overdue' : '');
          button.dataset.testid = 'time-management-task';
          button.dataset.taskId = String(task.id);
          button.setAttribute('aria-pressed', task.id === state.selectedTaskId ? 'true' : 'false');
          button.innerHTML = '<span class="task-title"><span class="task-emoji" aria-hidden="true">' + task.emoji + '</span><span class="task-name">' + task.name + '</span></span>'
            + '<span class="priority priority-' + task.priority + '">' + priorityCopy[task.priority] + '</span>'
            + '<span class="task-meta"><span>⏱️ 耗時：' + task.duration + ' 分</span><span class="deadline">⏰ 截止：第 ' + task.deadline + ' 分</span></span>';
          button.addEventListener('click', function () {
            state = timeManagementGame.selectTask(state, task.id);
            render();
          });
          elements.tasks.append(button);
        });
        if (selected) {
          elements.detail.innerHTML = '<div class="detail-copy"><strong>' + selected.emoji + ' ' + selected.name + '</strong><span>優先級：' + priorityCopy[selected.priority] + '</span><span>預計耗時：' + selected.duration + ' 分鐘 · 截止：第 ' + selected.deadline + ' 分</span><span>完成獎勵：' + selected.points + ' 分</span></div>';
        } else {
          elements.detail.textContent = state.status === 'active' ? '請選擇一個任務開始行動！' : '本次任務已結束。';
        }
        elements.taskActions.hidden = state.status !== 'active' || selected === null;
        elements.success.hidden = state.status !== 'success';
        elements.failure.hidden = state.status !== 'game-over';
        elements.successMessage.textContent = state.feedback.text;
        elements.successScore.textContent = String(state.score);
        elements.failureMessage.textContent = state.gameOverReason;
        elements.failureScore.textContent = String(state.score);
        elements.completed.replaceChildren();
        if (state.completedTasks.length === 0) {
          const empty = document.createElement('span');
          empty.className = 'empty-copy';
          empty.textContent = '本回合還沒有完成任務。';
          elements.completed.append(empty);
        } else {
          const list = document.createElement('div');
          list.className = 'completed-list';
          state.completedTasks.forEach(function (task) {
            const item = document.createElement('span');
            item.className = 'completed-task';
            item.textContent = task.emoji + ' ' + task.name;
            list.append(item);
          });
          elements.completed.append(list);
        }
      }
      function execute() {
        state = timeManagementGame.executeTask(state, randomSource);
        render();
      }
      function skip() {
        state = timeManagementGame.skipTask(state);
        render();
      }
      function restart() {
        randomSource = createRandomSource();
        state = timeManagementGame.restart(randomSource);
        render();
      }
      elements.execute.addEventListener('click', execute);
      elements.skip.addEventListener('click', skip);
      document.querySelector('#restart-button').addEventListener('click', restart);
      document.querySelector('#success-restart').addEventListener('click', restart);
      document.querySelector('#failure-restart').addEventListener('click', restart);
      render();
    </script>
  </main>`;
  return pageShell('超級英雄任務表', content);
};
