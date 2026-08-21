import * as http from 'node:http';
import { renderColorMatchPage } from './color-match-page.js';
import { renderFruitSlicePage } from './fruit-slice-page.js';
import { renderMathChallengePage } from './math-challenge-page.js';
import { renderMazePage } from './maze-page.js';
import { renderMagicBubblePage } from './magic-bubble-page.js';
import { renderMemoryCardPage } from './memory-card-page.js';
import { renderShapeMatchPage } from './shape-match-page.js';
import { renderSpellWizardPage } from './spell-wizard-page.js';
import { renderStrategyMazePage } from './strategy-maze-page.js';
import { renderKidsZoneLandingPage, renderStoryPage } from './story-page.js';
import { renderSudokuPage } from './sudoku-page.js';
import { renderTimeManagementPage } from './time-management-page.js';
import { renderTrafficSafetyPage } from './traffic-safety-page.js';
import { renderWeatherDressUpPage } from './weather-dress-up-page.js';
import { renderZooExplorerPage } from './zoo-explorer-page.js';

export interface StoryServerOptions {
  readonly host?: string;
  readonly port?: number;
}

export interface StartedStoryServer {
  readonly server: http.Server;
  readonly baseUrl: string;
}

const writeHtml = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/html; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const writeText = (response: http.ServerResponse, statusCode: number, body: string): void => {
  response.statusCode = statusCode;
  response.setHeader('content-type', 'text/plain; charset=utf-8');
  response.setHeader('cache-control', 'no-store');
  response.setHeader('content-length', String(Buffer.byteLength(body, 'utf8')));
  response.end(body);
};

const renderLandingPage = (): string => {
  const baseHtml = renderKidsZoneLandingPage();
  const weatherCard = `      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🌤️</div>
        <h2>天氣換裝趣</h2>
        <p class="subtitle">根據天氣，打造最合適的穿搭，完成五回合挑戰。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/weather-dress-up" data-testid="weather-dress-up-entry">
            <span class="choice-index">▶</span>
            <span>開始天氣換裝</span>
          </a>
        </div>
      </section>`;
  const magicBubbleCard = `      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🫧</div>
        <h2>魔法泡泡樂園</h2>
        <p class="subtitle">戳破指定顏色的泡泡，完成限時反應挑戰。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/magic-bubble" data-testid="magic-bubble-entry">
            <span class="choice-index">▶</span>
            <span>開始魔法泡泡</span>
          </a>
        </div>
      </section>`;
  const strategyMazeCard = `      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🏰</div>
        <h2>地下城策略迷宮</h2>
        <p class="subtitle">避開陷阱與敵人，收集鑰匙，打開最後的寶箱。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/strategy-maze" data-testid="strategy-maze-entry">
            <span class="choice-index">▶</span>
            <span>開始策略迷宮</span>
          </a>
        </div>
      </section>`;
  const timeManagementCard = `      <section class="card story-card">
        <div class="story-emoji" aria-hidden="true">🦸</div>
        <h2>超級英雄任務表</h2>
        <p class="subtitle">安排任務、掌握截止時間，完成三回合時間管理挑戰。</p>
        <div class="actions">
          <a class="choice" href="/kids-zone/game/time-management" data-testid="time-management-entry">
            <span class="choice-index">▶</span>
            <span>開始時間管理挑戰</span>
          </a>
        </div>
      </section>`;
  return baseHtml.replace(
    '    </div>\n  </main>',
    `${weatherCard}\n${magicBubbleCard}\n${strategyMazeCard}\n${timeManagementCard}\n    </div>\n  </main>`,
  );
};

export const createKidsZoneStoryServer = (): http.Server => http.createServer((request, response) => {
  if (request.method !== 'GET') {
    writeText(response, 405, 'Method Not Allowed');
    return;
  }

  const requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1');
  switch (requestUrl.pathname) {
    case '/kids-zone':
      writeHtml(response, 200, renderLandingPage());
      return;
    case '/kids-zone/game/story':
      writeHtml(response, 200, renderStoryPage());
      return;
    case '/kids-zone/game/color-match':
      writeHtml(response, 200, renderColorMatchPage());
      return;
    case '/kids-zone/game/sudoku':
      writeHtml(response, 200, renderSudokuPage());
      return;
    case '/kids-zone/game/fruit-slice':
      writeHtml(response, 200, renderFruitSlicePage());
      return;
    case '/kids-zone/game/shape-match':
      writeHtml(response, 200, renderShapeMatchPage());
      return;
    case '/kids-zone/game/memory':
      writeHtml(response, 200, renderMemoryCardPage());
      return;
    case '/kids-zone/game/math-challenge':
      writeHtml(response, 200, renderMathChallengePage());
      return;
    case '/kids-zone/game/maze':
      writeHtml(response, 200, renderMazePage());
      return;
    case '/kids-zone/game/traffic-safety':
      writeHtml(response, 200, renderTrafficSafetyPage());
      return;
    case '/kids-zone/game/zoo-explorer':
      writeHtml(response, 200, renderZooExplorerPage());
      return;
    case '/kids-zone/game/spell-wizard':
      writeHtml(response, 200, renderSpellWizardPage());
      return;
    case '/kids-zone/game/weather-dress-up':
      writeHtml(response, 200, renderWeatherDressUpPage());
      return;
    case '/kids-zone/game/magic-bubble':
      writeHtml(response, 200, renderMagicBubblePage());
      return;
    case '/kids-zone/game/strategy-maze':
      writeHtml(response, 200, renderStrategyMazePage());
      return;
    case '/kids-zone/game/time-management':
      writeHtml(response, 200, renderTimeManagementPage());
      return;
    default:
      writeText(response, 404, 'Not Found');
  }
});

export const startKidsZoneStoryServer = async (
  options: StoryServerOptions = {},
): Promise<StartedStoryServer> => {
  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;
  const server = createKidsZoneStoryServer();

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('Kids Zone Story server did not expose a TCP address.');
  }

  return { server, baseUrl: `http://${host}:${address.port}` };
};

const parsePort = (args: readonly string[]): number => {
  const portIndex = args.indexOf('--port');
  const value = portIndex >= 0 ? args[portIndex + 1] : undefined;
  const port = value === undefined ? 4173 : Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('Expected --port to be an integer from 0 to 65535.');
  }
  return port;
};

const main = async (): Promise<void> => {
  const port = parsePort(process.argv.slice(2));
  const started = await startKidsZoneStoryServer({ port });
  console.log(`Kids Zone Story server listening at ${started.baseUrl}/kids-zone`);
  const shutdown = (): void => {
    started.server.close(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);
};

if (process.argv[1] !== undefined && import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
