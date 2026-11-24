import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startAccountingOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';
import type { UnifiedControlCenterResult } from '../src/unified-control-center/aggregate-result.js';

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

async function startIsolatedDemoLauncher(): Promise<{
  readonly launcher: Awaited<ReturnType<typeof startAccountingOutcomeLabDemoLauncher>>;
  readonly tempDir: string;
}> {
  const tempDir = await mkdtemp(join(tmpdir(), 'fp2-b064-demo-test-'));
  const inventoryShoppingDatabaseFilePath = join(tempDir, 'inventory-shopping.sqlite');
  const launcherOptions = {
    silent: true,
    housekeepingDatabaseFilePath: join(tempDir, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: join(tempDir, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: join(tempDir, 'household-shopping-list.sqlite'),
    galleryDatabaseFilePath: join(tempDir, 'gallery.sqlite'),
    galleryObjectRootPath: join(tempDir, 'gallery-objects'),
    inventoryShoppingDatabaseFilePath,
  };

  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write('FP2_TEST_LAUNCHER_DB_PATHS=' + JSON.stringify({ tempDir, ...launcherOptions }) + '\n');
  }

  try {
    const startedLauncher = await startAccountingOutcomeLabDemoLauncher(launcherOptions);
    const launcher = {
      ...startedLauncher,
      stop: async () => {
        await startedLauncher.stop();
        assertInventoryDatabaseReadable(inventoryShoppingDatabaseFilePath);
      },
    };
    return { launcher, tempDir };
  } catch (error) {
    await rm(tempDir, { recursive: true, force: true });
    throw error;
  }
}

describe('FP2-B064 current results demo surface', () => {
  it('renders approved product scope and a synthetic data boundary', async () => {
    const { launcher, tempDir } = await startIsolatedDemoLauncher();
    try {
      const statusResponse = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const status = (await statusResponse.json()) as UnifiedControlCenterResult;
      const html = await (await fetch(`${launcher.baseUrl}/demo`)).text();

      assert.equal(status.showcase.title, 'FAMILY-PLATFORM2 MIGRATION SHOWCASE');
      assert.equal(status.showcase.scopeLabel, 'APPROVED / SAFE SHOWCASE SCOPE');
      assert.deepEqual(
        status.showcase.productAreas.map(area => [area.name, area.completedCount, area.approvedCount, area.percentage]),
        [
          ['Accounting', 8, 8, 100],
          ['Gallery', 6, 6, 100],
          ['Housekeeping', 6, 6, 100],
          ['Mission', 3, 3, 100],
          ['Kids', 11, 11, 100],
        ],
      );
      assert.deepEqual(status.showcase.productAreas[0]?.approvedItems, [
        'Transaction CRUD',
        'Backup v2 import',
        'CSV/XLSX statement import',
        'PDF statement import',
        'Account balance snapshot preview/commit',
        'Password-protected PDF statement import',
        'XLSX export',
        'Monthly dashboard',
      ]);
      assert.match(status.showcase.productAreas[0]?.highlight ?? '', /PDF.*balance|balance.*PDF/i);
      assert.equal(status.showcase.housekeepingOcrStatus.architecture, 'READY');
      assert.equal(status.showcase.housekeepingOcrStatus.secureArchitecture, 'READY');
      assert.equal(status.showcase.housekeepingOcrStatus.geminiAdapter, 'IMPLEMENTED');
      assert.equal(status.showcase.housekeepingOcrStatus.availabilityPreflight, 'READY');
      assert.equal(status.showcase.housekeepingOcrStatus.providerUnavailableFallback, 'READY');
      assert.equal(status.showcase.housekeepingOcrStatus.providerFailureRecovery, 'READY');
      assert.equal(status.showcase.housekeepingOcrStatus.liveVerification, 'DEFERRED');
      assert.equal(
        status.showcase.housekeepingOcrStatus.deferredReason,
        'runtime credential provisioning unavailable',
      );
      assert.equal(status.showcase.housekeepingOcrStatus.productionAccuracy, 'NOT_ESTABLISHED');
      assert.equal(status.showcase.housekeepingOcrStatus.approvedShowcaseItem, false);
      assert.match(status.showcase.deferredScopeNote, /secure server OCR architecture READY/);
      assert.match(status.showcase.deferredScopeNote, /Gemini server adapter IMPLEMENTED/);
      assert.match(status.showcase.deferredScopeNote, /live Gemini verification DEFERRED/);
      assert.match(status.showcase.deferredScopeNote, /availability preflight READY/i);
      assert.match(status.showcase.deferredScopeNote, /provider[- ]?unavailable fallback READY/i);
      assert.match(status.showcase.deferredScopeNote, /provider-failure recovery READY/i);
      assert.match(status.showcase.deferredScopeNote, /runtime credential provisioning unavailable/);
      assert.match(status.showcase.deferredScopeNote, /production OCR accuracy NOT ESTABLISHED/);
      assert.match(status.showcase.deferredScopeNote, /not an approved showcase item/i);
      assert.doesNotMatch(status.showcase.deferredScopeNote, /SERVER_SIDE_AI_REDESIGN_REQUIRED/);
      assert.doesNotMatch(status.showcase.deferredScopeNote, /live Gemini (has )?succeeded|production-ready|credential currently exists/i);
      assert.equal(status.showcase.dataBoundary.label, 'Synthetic Evaluation');
      assert.equal(status.showcase.dataBoundary.accuracyNote, 'Not Production Accuracy');
      assert.equal(status.showcase.dataBoundary.householdPerformanceNote, 'Not Real Household Performance');

      for (const marker of [
        'FAMILY-PLATFORM2 MIGRATION SHOWCASE',
        'APPROVED / SAFE SHOWCASE SCOPE',
        '100% OF CURRENT APPROVED / SAFE SHOWCASE SCOPE',
        'Transaction CRUD',
        'Backup v2 import',
        'CSV/XLSX statement import',
        'PDF statement import',
        'Account balance snapshot preview/commit',
        'Password-protected PDF statement import',
        'XLSX export',
        'Monthly dashboard',
        'PDF statements + balance snapshots',
        'Photo organization + memory rediscovery',
        'Records + statistics + reports + XLSX',
        'Checklist/config + printable output',
        '11 safe session-only migrated games',
        'secure server OCR architecture READY',
        'OCR availability preflight READY',
        'Gemini server adapter IMPLEMENTED',
        'live Gemini verification DEFERRED',
        'manual entry remains usable',
        'no writes or retries',
        'runtime credential provisioning unavailable',
        'production OCR accuracy NOT ESTABLISHED',
        'Housekeeping OCR',
        status.showcase.housekeepingOcrStatus.architecture,
        status.showcase.housekeepingOcrStatus.secureArchitecture,
        status.showcase.housekeepingOcrStatus.availabilityPreflight,
        status.showcase.housekeepingOcrStatus.providerUnavailableFallback,
        status.showcase.housekeepingOcrStatus.providerFailureRecovery,
        status.showcase.housekeepingOcrStatus.geminiAdapter,
        status.showcase.housekeepingOcrStatus.liveVerification,
        status.showcase.housekeepingOcrStatus.deferredReason,
        status.showcase.housekeepingOcrStatus.productionAccuracy,
        'Synthetic Evaluation',
        'Not Production Accuracy',
        'Not Real Household Performance',
      ]) {
        assert.ok(html.includes(marker), `Missing /demo marker: ${marker}`);
      }
      assert.match(html, /Accounting[\s\S]{0,400}8 \/ 8/);
      assert.doesNotMatch(html, /SERVER_SIDE_AI_REDESIGN_REQUIRED/);
      assert.doesNotMatch(html, /100%[^<\n]{0,80}legacy[^<\n]{0,80}migrat/i);
      assert.match(html, /Housekeeping[\s\S]{0,400}6 \/ 6/);
      assert.doesNotMatch(html, /live Gemini (has )?succeeded|production-ready OCR|Gemini credential currently exists/i);

      // Security boundary assertions
      const statusJsonText = JSON.stringify(status);
      assert.doesNotMatch(html, /password\s*[:=]\s*["'][^"']+["']/i);
      assert.doesNotMatch(statusJsonText, /password\s*[:=]\s*["'][^"']+["']/i);
      assert.doesNotMatch(html, /persist(ed|ing)?\s+password/i);
      assert.doesNotMatch(statusJsonText, /persist(ed|ing)?\s+password/i);
    } finally {
      await launcher.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it('renders fresh migration, prediction, and retraining values from the aggregate', async () => {
    const { launcher, tempDir } = await startIsolatedDemoLauncher();
    try {
      const status = (await (await fetch(`${launcher.baseUrl}/demo/status.json`)).json()) as UnifiedControlCenterResult;
      const html = await (await fetch(`${launcher.baseUrl}/demo`)).text();
      const { accounting } = status;

      assert.equal(accounting.acceptedCount, 3);
      assert.equal(accounting.rejectedCount, 0);
      assert.equal(accounting.duplicateCount, 0);
      assert.equal(accounting.ledgerCount, 3);
      assert.deepEqual(accounting.forecastTrainingWindow, { startMonth: 1, endMonth: 18 });
      assert.deepEqual(accounting.forecastHoldoutWindow, { startMonth: 19, endMonth: 24 });
      assert.equal(accounting.selectedAlpha, 0.7);
      assert.equal(accounting.retrainingHoldoutWindow.startMonth, 19);
      assert.equal(accounting.retrainingHoldoutWindow.endMonth, 24);
      assert.equal(accounting.retrainingClassifications.mae, 'equal');
      assert.equal(accounting.retrainingClassifications.smape, 'improved');

      for (const displayedValue of [
        String(accounting.acceptedCount),
        String(accounting.rejectedCount),
        String(accounting.duplicateCount),
        String(accounting.ledgerCount),
        accounting.trainingRollingMae.toFixed(4),
        accounting.forecastMae.toFixed(4),
        accounting.forecastSmape.toFixed(4),
        accounting.originalModelMetrics.mae.toFixed(4),
        accounting.retrainedModelMetrics.mae.toFixed(4),
        accounting.originalModelMetrics.smape.toFixed(4),
        accounting.retrainedModelMetrics.smape.toFixed(4),
      ]) {
        assert.ok(html.includes(displayedValue), `Missing displayed result value: ${displayedValue}`);
      }
      assert.ok(html.includes('M01–M18'));
      assert.ok(html.includes('M19–M24'));
      assert.ok(html.includes('MAE EQUAL'));
      assert.ok(html.includes('sMAPE IMPROVED'));
    } finally {
      await launcher.stop();
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
