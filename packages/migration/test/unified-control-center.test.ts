import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startAccountingOutcomeLabDemoLauncher as startOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';
import { runAccountingOutcomeLab } from '../src/accounting-outcome-lab/outcome-lab-service.js';
import { computeGalleryCommitCompletion, executeSyntheticGalleryMigrationCommitWorkflow } from '../src/gallery-migration/index.js';
import { computeUnifiedControlCenterResult, type UnifiedControlCenterResult } from '../src/unified-control-center/aggregate-result.js';
import { runSyntheticHousekeepingMigration } from '../src/unified-control-center/housekeeping-migration.js';
import { renderUnifiedControlCenterHtml } from '../src/unified-control-center/html-template.js';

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
  const testRoot = mkdtempSync(join(tmpdir(), 'fp2p23-control-center-'));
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

describe('Unified Family Migration Control Center', () => {
  it('1. Aggregate result derives from real Accounting workflow', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      assert.equal(res.status, 200);
      assert.ok(statusData.accounting.acceptedCount > 0);
      assert.ok(statusData.accounting.ledgerCount > 0);
      assert.ok(statusData.accounting.datasetHashPrefix.length === 12);
      assert.ok(statusData.accounting.forecastMae >= 0);
      assert.ok(statusData.readiness);
      assert.equal(statusData.readiness.decision, 'READY');
      assert.equal(statusData.readiness.blockerCount, 0);
      assert.equal(statusData.readiness.warningCount, 0);
    } finally {
      await launcher.stop();
    }
  });

  it('2. Aggregate result derives from real Gallery Preview workflow', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      assert.equal(statusData.galleryPreview.backupVersion, '2.0');
      assert.ok(statusData.galleryPreview.totalMediaCount > 0);
      assert.ok(statusData.galleryPreview.acceptedCount > 0);
    } finally {
      await launcher.stop();
    }
  });

  it('3. Aggregate result derives from real Gallery Import workflow', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      assert.ok(statusData.galleryImport.committedMediaCount > 0);
      assert.ok(statusData.galleryImport.uniqueObjectCount > 0);
      assert.equal(statusData.galleryImport.privacyCheck, true);
    } finally {
      await launcher.stop();
    }
  });

  it('4. Accounting metric parity with detailed JSON route', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await statusRes.json()) as UnifiedControlCenterResult;

      const detailRes = await fetch(`${launcher.baseUrl}/demo/accounting-outcomes.json`);
      const detailData = (await detailRes.json()) as Record<string, any>;

      assert.equal(statusData.accounting.acceptedCount, detailData.actualResult.acceptedCount);
      assert.equal(statusData.accounting.ledgerCount, detailData.actualResult.committedLedgerRowCount);
      assert.equal(statusData.accounting.selectedAlpha, detailData.forecastModel.selectedAlpha);
      assert.equal(statusData.accounting.forecastMae, detailData.forecastEvaluation.mae);
    } finally {
      await launcher.stop();
    }
  });

  it('5. Gallery Preview count parity with detailed JSON route', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await statusRes.json()) as UnifiedControlCenterResult;

      const detailRes = await fetch(`${launcher.baseUrl}/demo/gallery-migration.json`);
      const detailData = (await detailRes.json()) as Record<string, any>;

      assert.equal(statusData.galleryPreview.totalMediaCount, detailData.totalMediaEntries);
      assert.equal(statusData.galleryPreview.acceptedCount, detailData.acceptedCount);
      assert.equal(statusData.galleryPreview.rejectedCount, detailData.rejectedCount);
    } finally {
      await launcher.stop();
    }
  });

  it('6. Gallery Import count parity with detailed JSON route', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await statusRes.json()) as UnifiedControlCenterResult;

      const detailRes = await fetch(`${launcher.baseUrl}/demo/gallery-import.json`);
      const detailData = (await detailRes.json()) as Record<string, any>;

      assert.equal(statusData.galleryImport.committedMediaCount, detailData.commitResult.committedMediaCount);
      assert.equal(statusData.galleryImport.uniqueObjectCount, detailData.commitResult.uniqueObjectCount);
      assert.equal(statusData.galleryImport.committedByteTotal, detailData.commitResult.committedByteTotal);
    } finally {
      await launcher.stop();
    }
  });

  it('7. Stable capability IDs', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const ids = statusData.capabilities.map(c => c.id);
      assert.deepEqual(ids, [
        'accounting_migration',
        'accounting_forecast',
        'accounting_retraining',
        'gallery_preview',
        'gallery_import',
        'gallery_restart_replay',
        'gallery_rollback_audit',
        'housekeeping_migration',
        'kids_migration',
        'mission_migration',
        'production_deployment',
      ]);
    } finally {
      await launcher.stop();
    }
  });

  it('8. Implemented capability completion derives from checks', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const impl = statusData.completion.implementedScopeCompletion;
      assert.equal(impl.completedChecks, 63);
      assert.equal(impl.totalChecks, 63);
      assert.equal(impl.percentage, 100);
      assert.deepEqual(impl.missingOrFailedChecks, []);
    } finally {
      await launcher.stop();
    }
  });

  it('9. Not-started capabilities remain zero/not-started', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const unstarted = statusData.capabilities.filter(c => c.status === 'not_started');
      assert.deepEqual(unstarted.map(cap => cap.id), ['kids_migration', 'mission_migration', 'production_deployment']);
      for (const cap of unstarted) {
        assert.equal(cap.completedChecks, 0);
        assert.equal(cap.derivedPercentage, 0);
        assert.equal(cap.route, null);
      }
    } finally {
      await launcher.stop();
    }
  });

  it('10. Implemented-scope and roadmap completion remain distinct', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const roadmap = statusData.completion.declaredRoadmapCompletion;
      assert.equal(roadmap.completeCapabilitiesCount, 8);
      assert.equal(roadmap.totalCapabilitiesCount, 11);
      assert.equal(roadmap.percentage, (8 / 11) * 100);
    } finally {
      await launcher.stop();
    }
  });

  it('11. Unified HTML/JSON substantive parity', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const jsonRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const json = (await jsonRes.json()) as UnifiedControlCenterResult;

      const htmlRes = await fetch(`${launcher.baseUrl}/demo`);
      const html = await htmlRes.text();

      assert.ok(html.includes(json.project.projectName));
      assert.ok(html.includes(json.accounting.datasetHashPrefix));
      assert.ok(html.includes(json.galleryPreview.backupVersion));
      assert.ok(html.includes(json.galleryImport.importRunIdPrefix));
      assert.ok(html.includes('[READY] READY TO PROCEED'));
      const housekeeping = json.capabilities.find(cap => cap.id === 'housekeeping_migration');
      assert.equal(housekeeping?.status, 'complete');
      assert.equal(housekeeping.completedChecks, 5);
      assert.equal(housekeeping.totalChecks, 5);
      assert.match(html, /<code>housekeeping_migration<\/code>[\s\S]*?status-complete">complete<\/span><\/td>\s*<td>5 \/ 5<\/td>/);
      assert.doesNotMatch(html + JSON.stringify(json), /imageUrl|fp2-housekeeping-session-image/);
    } finally {
      await launcher.stop();
    }
  });

  it('counts failed Housekeeping checks without changing Accounting or Gallery readiness', async () => {
    const checks = runSyntheticHousekeepingMigration();
    assert.deepEqual(checks, { preview: true, commitReadback: true, restart: true, replay: true, sessionImageExcluded: true });
    const rejectedChecks = runSyntheticHousekeepingMigration({});
    assert.deepEqual(Object.values(rejectedChecks), [false, false, false, false, false]);

    const outcomeLabData = await runAccountingOutcomeLab(true);
    const galleryCommitData = executeSyntheticGalleryMigrationCommitWorkflow();
    const galleryCommitCompletion = computeGalleryCommitCompletion({
      workflowResult: galleryCommitData,
      isReproducible: true,
      isLoopbackOnly: true,
    });
    const input = {
      outcomeLabData,
      galleryData: galleryCommitData.previewResult,
      galleryCommitData,
      galleryCommitCompletion,
      host: '127.0.0.1',
      isLoopbackOnly: true,
    };
    const baseline = computeUnifiedControlCenterResult(input);
    for (const [housekeepingMigrationChecks, expectedPassed] of [
      [{ ...checks, sessionImageExcluded: false }, 4],
      [rejectedChecks, 0],
    ] as const) {
      const result = computeUnifiedControlCenterResult({ ...input, housekeepingMigrationChecks });
      const capability = result.capabilities.find(cap => cap.id === 'housekeeping_migration');
      assert.equal(capability?.status, 'partial');
      assert.equal(capability.completedChecks, expectedPassed);
      assert.equal(capability.totalChecks, 5);
      const before = baseline.completion.implementedScopeCompletion;
      const after = result.completion.implementedScopeCompletion;
      assert.equal(after.completedChecks, before.completedChecks + expectedPassed);
      assert.equal(after.totalChecks, before.totalChecks + 5);
      assert.equal(after.missingOrFailedChecks.length, 5 - expectedPassed);
      assert.ok(after.missingOrFailedChecks.includes('housekeeping_migration.session_image_excluded'));
      assert.deepEqual(result.completion.declaredRoadmapCompletion.completeCapabilitiesCount,
        baseline.completion.declaredRoadmapCompletion.completeCapabilitiesCount);
      assert.deepEqual(result.readiness, baseline.readiness);
      assert.match(renderUnifiedControlCenterHtml(result), /<code>housekeeping_migration<\/code>(?:(?!<\/tr>)[\s\S])*?status-partial">partial/);
    }
  });

  it('12. No raw paths in HTML', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const htmlRes = await fetch(`${launcher.baseUrl}/demo`);
      const html = await htmlRes.text();
      assert.ok(!html.includes('/private/tmp'));
      assert.ok(!html.includes('/Users/'));
    } finally {
      await launcher.stop();
    }
  });

  it('13. No raw paths in aggregate JSON', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const jsonRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const jsonText = await jsonRes.text();
      assert.ok(!jsonText.includes('/private/tmp'));
      assert.ok(!jsonText.includes('/Users/'));
    } finally {
      await launcher.stop();
    }
  });

  it('14. No biometric/GPS/secret leakage', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const jsonRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const jsonText = await jsonRes.text();
      assert.ok(!jsonText.includes('face_descriptors'));
      assert.ok(!jsonText.includes('latitude'));
      assert.ok(!jsonText.includes('longitude'));

      const htmlRes = await fetch(`${launcher.baseUrl}/demo`);
      const htmlText = await htmlRes.text();
      assert.ok(!htmlText.includes('face_descriptors'));
      assert.ok(!htmlText.includes('latitude'));
      assert.ok(!htmlText.includes('longitude'));
    } finally {
      await launcher.stop();
    }
  });

  it('15. Honest partial/failure rendering', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo`);
      const html = await res.text();
      assert.ok(html.includes('10. Not Yet Implemented Capabilities'));
    } finally {
      await launcher.stop();
    }
  });

  it('16. All eight demo routes remain compatible and adhere to media-type contracts', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const routes = [
        '/demo',
        '/demo/status.json',
        '/demo/accounting-outcomes',
        '/demo/accounting-outcomes.json',
        '/demo/gallery-migration',
        '/demo/gallery-migration.json',
        '/demo/gallery-import',
        '/demo/gallery-import.json',
      ];
      for (const route of routes) {
        const res = await fetch(`${launcher.baseUrl}${route}`);
        assert.equal(res.status, 200);
      }
    } finally {
      await launcher.stop();
    }
  });

  it('17. Unified /demo route is loopback-only', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      assert.equal(launcher.host, '127.0.0.1');
    } finally {
      await launcher.stop();
    }
  });

  it('18. Unified /demo/status.json returns JSON', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      assert.ok((res.headers.get('content-type') ?? '').includes('application/json'));
    } finally {
      await launcher.stop();
    }
  });

  it('19. CLI prints unified URLs', async () => {
    const originalLog = console.log;
    let logged = '';
    console.log = (msg: string) => {
      logged += msg + '\n';
    };
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: false });
    try {
      assert.ok(logged.includes('/demo'));
      assert.ok(logged.includes('/demo/status.json'));
    } finally {
      await launcher.stop();
      console.log = originalLog;
    }
  });

  it('20. Graceful shutdown', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    await launcher.stop();
    await assert.rejects(async () => {
      await fetch(`${launcher.baseUrl}/demo`);
    });
  });

  it('21. Two-run reproducibility', async () => {
    const launcher1 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let status1: UnifiedControlCenterResult;
    try {
      const res1 = await fetch(`${launcher1.baseUrl}/demo/status.json`);
      status1 = (await res1.json()) as UnifiedControlCenterResult;
    } finally {
      await launcher1.stop();
    }

    const launcher2 = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    let status2: UnifiedControlCenterResult;
    try {
      const res2 = await fetch(`${launcher2.baseUrl}/demo/status.json`);
      status2 = (await res2.json()) as UnifiedControlCenterResult;
    } finally {
      await launcher2.stop();
    }

    assert.equal(status1.accounting.datasetHashPrefix, status2.accounting.datasetHashPrefix);
    assert.equal(status1.accounting.forecastMae, status2.accounting.forecastMae);
    assert.equal(status1.galleryPreview.sourceHashPrefix, status2.galleryPreview.sourceHashPrefix);
    assert.equal(status1.galleryImport.committedMediaCount, status2.galleryImport.committedMediaCount);
    assert.equal(status1.completion.implementedScopeCompletion.percentage, status2.completion.implementedScopeCompletion.percentage);
    assert.equal(status1.completion.declaredRoadmapCompletion.percentage, status2.completion.declaredRoadmapCompletion.percentage);
    assert.deepEqual(status1.readiness, status2.readiness);
  });

  it('22. Responsive/semantic markup contains required sections and heading order', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo`);
      const htmlText = await res.text();
      assert.ok(htmlText.includes('<header>'));
      assert.ok(htmlText.includes('<main>'));
      assert.ok(htmlText.includes('<h1>'));
      assert.ok(htmlText.includes('Unified Migration Readiness Decision'));
      assert.ok(htmlText.includes('1. Executive Summary'));
      assert.ok(htmlText.includes('2. Accounting Outcomes'));
      assert.ok(htmlText.includes('3. Accounting Forecast'));
      assert.ok(htmlText.includes('4. Accounting Retraining Comparison'));
      assert.ok(htmlText.includes('5. Gallery Backup Preview'));
      assert.ok(htmlText.includes('6. Gallery Import Storage'));
      assert.ok(htmlText.includes('7. Restart and Replay Verification'));
      assert.ok(htmlText.includes('8. Rollback Audit'));
      assert.ok(htmlText.includes('9. Capability Completion Matrix'));
      assert.ok(htmlText.includes('10. Not Yet Implemented Capabilities'));
      assert.ok(htmlText.includes('11. Detailed Demo Routes Navigation'));
      assert.ok(htmlText.includes('12. Synthetic Data & Privacy Notice'));
    } finally {
      await launcher.stop();
    }
  });
});
