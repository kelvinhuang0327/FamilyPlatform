import { deepStrictEqual, equal, match, ok } from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import * as http from 'node:http';
import { after, describe, test } from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createOutcomeLabServer,
  runAccountingOutcomeLab,
} from '../src/index.js';

const runtimeDirectory = mkdtempSync(join(tmpdir(), 'fp2-pet22-outcome-showcase-'));
after(() => rmSync(runtimeDirectory, { recursive: true, force: true }));

function makeLoopbackRequest(
  url: string,
): Promise<{ statusCode: number; contentType: string; bodyText: string; json?: any }> {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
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
    }).on('error', reject);
  });
}

describe('Accounting Outcome Lab — Showcase, Endpoints & Reproducibility', () => {
  test('runAccountingOutcomeLab produces derived 100% completion score and valid HTML/JSON', async () => {
    const labResult = await runAccountingOutcomeLab();

    equal(labResult.status, 'success');
    equal(labResult.isSyntheticEvaluation, true);
    equal(labResult.isReproducible, true);

    // Derived completion check
    equal(labResult.completion.percentage, 100);
    equal(labResult.completion.totalCompleted, labResult.completion.totalChecks);
    equal(labResult.completion.sections.migrationResult.percentage, 100);
    equal(labResult.completion.sections.forecastResult.percentage, 100);
    equal(labResult.completion.sections.retrainingResult.percentage, 100);
    equal(labResult.completion.sections.reproducibility.percentage, 100);

    // HTML / JSON Substantive Parity
    const { htmlText, actualResult, datasetHash, forecastModel, forecastEvaluation } = labResult;

    ok(htmlText.includes('Synthetic Evaluation'));
    ok(htmlText.includes(actualResult.migrationRunId));
    ok(htmlText.includes(forecastModel.modelId));
    ok(htmlText.includes(datasetHash.substring(0, 8)));
    ok(htmlText.includes('Section 1: Actual Migration Result'));
    ok(htmlText.includes('Section 2: Forecast Result'));
    ok(htmlText.includes('Section 3: Retraining Comparison'));
    ok(htmlText.includes('Section 4: Completion Checks'));
    ok(htmlText.includes('100.0%'));
  });

  test('two-run reproducibility produces identical output dataset hash, forecast alpha, and metrics', async () => {
    const run1 = await runAccountingOutcomeLab();
    const run2 = await runAccountingOutcomeLab();

    equal(run1.datasetHash, run2.datasetHash);
    equal(run1.forecastModel.selectedAlpha, run2.forecastModel.selectedAlpha);
    equal(run1.forecastEvaluation.mae, run2.forecastEvaluation.mae);
    equal(
      run1.retrainingComparison.mae.absoluteDelta,
      run2.retrainingComparison.mae.absoluteDelta,
    );
    equal(run1.completion.percentage, run2.completion.percentage);
  });

  test('createOutcomeLabServer binds strictly to 127.0.0.1 and serves /demo/accounting-outcomes and /demo/accounting-outcomes.json', async () => {
    const server = createOutcomeLabServer({
      housekeepingDatabaseFilePath: join(runtimeDirectory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: join(runtimeDirectory, 'household-inventory.sqlite'),
      householdShoppingListDatabaseFilePath: join(runtimeDirectory, 'household-shopping-list.sqlite'),
      inventoryShoppingDatabaseFilePath: join(runtimeDirectory, 'inventory-shopping.sqlite'),
      galleryDatabaseFilePath: join(runtimeDirectory, 'gallery.sqlite'),
      galleryObjectRootPath: join(runtimeDirectory, 'gallery-objects'),
    });
    const { host, port } = await server.start();

    equal(host, '127.0.0.1');
    ok(port > 0);
    ok(server.baseUrl?.startsWith('http://127.0.0.1:'));

    try {
      // 1. /demo/accounting-outcomes (HTML)
      const htmlRes = await makeLoopbackRequest(`${server.baseUrl}/demo/accounting-outcomes`);
      equal(htmlRes.statusCode, 200);
      ok(htmlRes.contentType.includes('text/html'));
      ok(htmlRes.bodyText.includes('Synthetic Evaluation'));
      ok(htmlRes.bodyText.includes('FP2-B017 Accounting Outcome Lab'));
      ok(htmlRes.bodyText.includes('100.0%'));

      // 2. /demo/accounting-outcomes.json (JSON)
      const jsonRes = await makeLoopbackRequest(`${server.baseUrl}/demo/accounting-outcomes.json`);
      equal(jsonRes.statusCode, 200);
      ok(jsonRes.contentType.includes('application/json'));
      equal(jsonRes.json?.status, 'success');
      equal(jsonRes.json?.isSyntheticEvaluation, true);
      equal(jsonRes.json?.completion?.percentage, 100);
      ok(typeof jsonRes.json?.actualResult?.migrationRunId === 'string');
      equal(jsonRes.json?.forecastModel?.modelId, 'accounting-exp-smoothing-grid-v1');

      // 3. 404 for unknown route
      const notFoundRes = await makeLoopbackRequest(`${server.baseUrl}/unknown-path`);
      equal(notFoundRes.statusCode, 404);
    } finally {
      await server.stop();
    }
  });
});
