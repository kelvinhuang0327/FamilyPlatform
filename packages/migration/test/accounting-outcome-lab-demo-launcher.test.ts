import { equal, ok, rejects } from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { startAccountingOutcomeLabDemoLauncher as startOutcomeLabDemoLauncher } from '../src/index.js';
import {
  createSyntheticHousekeepingOcrPng,
  SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
} from './fixtures/synthetic-housekeeping-ocr.js';

type DemoLauncherOptions = NonNullable<Parameters<typeof startOutcomeLabDemoLauncher>[0]>;

function assertInventoryDatabaseReadable(databaseFilePath: string): void {
  const database = new DatabaseSync(databaseFilePath, { readOnly: true });
  try {
    const result = database.prepare('PRAGMA quick_check').get();
    if (!result || Object.values(result)[0] !== 'ok') {
      throw new Error('The isolated Inventory & Shopping database failed its read-only integrity check.');
    }
  } finally {
    database.close();
  }
}

async function startAccountingOutcomeLabDemoLauncher(options: DemoLauncherOptions = {}) {
  const testRoot = mkdtempSync(join(tmpdir(), 'fp2p23-accounting-launcher-'));
  const inventoryShoppingDatabaseFilePath = join(testRoot, 'inventory-shopping.sqlite');
  const launcherOptions: DemoLauncherOptions = {
    ...options,
    housekeepingDatabaseFilePath: options.housekeepingDatabaseFilePath ?? join(testRoot, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: options.householdInventoryDatabaseFilePath ?? join(testRoot, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: options.householdShoppingListDatabaseFilePath ?? join(testRoot, 'household-shopping-list.sqlite'),
    galleryDatabaseFilePath: options.galleryDatabaseFilePath ?? join(testRoot, 'gallery.sqlite'),
    galleryObjectRootPath: options.galleryObjectRootPath ?? join(testRoot, 'gallery-objects'),
    inventoryShoppingDatabaseFilePath,
  };

  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write('FP2_TEST_LAUNCHER_DB_PATHS=' + JSON.stringify({
      testRoot,
      housekeepingDatabaseFilePath: launcherOptions.housekeepingDatabaseFilePath,
      householdInventoryDatabaseFilePath: launcherOptions.householdInventoryDatabaseFilePath,
      householdShoppingListDatabaseFilePath: launcherOptions.householdShoppingListDatabaseFilePath,
      galleryDatabaseFilePath: launcherOptions.galleryDatabaseFilePath,
      galleryObjectRootPath: launcherOptions.galleryObjectRootPath,
      inventoryShoppingDatabaseFilePath,
    }) + '\n');
  }

  try {
    const launcher = await startOutcomeLabDemoLauncher(launcherOptions);
    return {
      ...launcher,
      stop: async () => {
        await launcher.stop();
        try {
          assertInventoryDatabaseReadable(inventoryShoppingDatabaseFilePath);
        } finally {
          rmSync(testRoot, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    rmSync(testRoot, { recursive: true, force: true });
    throw error;
  }
}

function makeRequest(
  url: string,
): Promise<{ statusCode: number; contentType: string; bodyText: string; json?: any }> {
  return new Promise((resolve, reject) => {
    http
      .get(url, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => {
          const bodyText = Buffer.concat(chunks).toString('utf8');
          let json: any = undefined;
          try {
            json = JSON.parse(bodyText);
          } catch {}
          resolve({
            statusCode: res.statusCode ?? 0,
            contentType: (res.headers['content-type'] as string) ?? '',
            bodyText,
            json,
          });
        });
      })
      .on('error', reject);
  });
}

describe('Accounting Outcome Lab Demo Launcher', () => {
  test('loopback binding, printed URLs, and endpoint smoke verification', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({
      host: '127.0.0.1',
      port: 0,
      silent: true,
    });

    try {
      equal(launcher.host, '127.0.0.1');
      ok(launcher.port > 0);
      equal(launcher.baseUrl, `http://127.0.0.1:${launcher.port}`);
      equal(launcher.htmlUrl, `${launcher.baseUrl}/demo/accounting-outcomes`);
      equal(launcher.jsonUrl, `${launcher.baseUrl}/demo/accounting-outcomes.json`);

      // 1. HTML Endpoint smoke test
      const htmlRes = await makeRequest(launcher.htmlUrl);
      equal(htmlRes.statusCode, 200);
      ok(htmlRes.contentType.includes('text/html'));
      ok(htmlRes.bodyText.includes('Synthetic Evaluation'));
      ok(htmlRes.bodyText.includes('FP2-B017 Accounting Outcome Lab'));
      ok(htmlRes.bodyText.includes('100.0%'));

      // 2. JSON Endpoint smoke test
      const jsonRes = await makeRequest(launcher.jsonUrl);
      equal(jsonRes.statusCode, 200);
      ok(jsonRes.contentType.includes('application/json'));
      equal(jsonRes.json?.status, 'success');
      equal(jsonRes.json?.isSyntheticEvaluation, true);
      equal(jsonRes.json?.completion?.percentage, 100);
      equal(jsonRes.json?.isReproducible, true);
      ok(typeof jsonRes.json?.actualResult?.migrationRunId === 'string');
    } finally {
      await launcher.stop();
    }
  });

  test('startup failure on non-loopback host or port collision', async () => {
    // 1. Non-loopback host rejection
    await rejects(
      async () => {
        await startAccountingOutcomeLabDemoLauncher({ host: '0.0.0.0', silent: true });
      },
      {
        name: 'Error',
        message: 'Accounting Outcome Lab server is loopback-only (127.0.0.1).',
      },
    );

    // 2. Port collision failure
    const launcher1 = await startAccountingOutcomeLabDemoLauncher({
      host: '127.0.0.1',
      port: 0,
      silent: true,
    });

    try {
      await rejects(
        async () => {
          await startAccountingOutcomeLabDemoLauncher({
            host: '127.0.0.1',
            port: launcher1.port,
            silent: true,
          });
        },
        (err: any) => err?.code === 'EADDRINUSE' || err instanceof Error,
      );
    } finally {
      await launcher1.stop();
    }
  });

  test('graceful shutdown closes server listener', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({
      host: '127.0.0.1',
      port: 0,
      silent: true,
    });

    const targetUrl = launcher.htmlUrl;
    const initialRes = await makeRequest(targetUrl);
    equal(initialRes.statusCode, 200);

    await launcher.stop();

    await rejects(async () => {
      await makeRequest(targetUrl);
    });
  });

  test('threads missing-key Gemini configuration to the bounded Housekeeping OCR boundary', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({
      host: '127.0.0.1',
      port: 0,
      silent: true,
      housekeepingOcrServerConfig: { providerSelection: 'gemini' },
    });
    const originalFetch = globalThis.fetch;
    let externalFetchCalls = 0;
    globalThis.fetch = (async (...args: Parameters<typeof fetch>) => {
      const target = String(args[0]);
      if (target.startsWith(launcher.baseUrl)) return originalFetch(...args);
      externalFetchCalls += 1;
      throw new Error('No provider network request is allowed in B074.');
    }) as typeof fetch;
    try {
      const response = await fetch(`${launcher.baseUrl}/housekeeping/api/ocr`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          contentType: SYNTHETIC_HOUSEKEEPING_OCR_FIXTURE_MIME,
          data: createSyntheticHousekeepingOcrPng().toString('base64'),
        }),
      });
      equal(response.status, 503);
      equal((await response.json() as any).error?.code, 'service_unavailable');
      equal(externalFetchCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await launcher.stop();
    }
  });

  test('no substantive HTML/JSON regression against baseline contract', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({
      host: '127.0.0.1',
      port: 0,
      silent: true,
    });

    try {
      const htmlRes = await makeRequest(launcher.htmlUrl);
      const jsonRes = await makeRequest(launcher.jsonUrl);

      // Section check in HTML
      ok(htmlRes.bodyText.includes('Section 1: Actual Migration Result'));
      ok(htmlRes.bodyText.includes('Section 2: Forecast Result'));
      ok(htmlRes.bodyText.includes('Section 3: Retraining Comparison'));
      ok(htmlRes.bodyText.includes('Section 4: Completion Checks'));

      // Property check in JSON
      equal(jsonRes.json?.status, 'success');
      equal(jsonRes.json?.isSyntheticEvaluation, true);
      equal(jsonRes.json?.actualResult?.acceptedCount, 3);
      equal(jsonRes.json?.actualResult?.committedLedgerRowCount, 3);
      equal(jsonRes.json?.actualResult?.restartPersistenceObserved, true);
      equal(jsonRes.json?.actualResult?.committedReplayObserved, true);
      equal(jsonRes.json?.actualResult?.rollbackAuditVisible, true);
      equal(jsonRes.json?.forecastModel?.modelId, 'accounting-exp-smoothing-grid-v1');
      ok(typeof jsonRes.json?.forecastEvaluation?.mae === 'number');
      ok(jsonRes.json?.forecastEvaluation?.mae > 0);
    } finally {
      await launcher.stop();
    }
  });
});
