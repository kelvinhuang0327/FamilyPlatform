import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { startAccountingOutcomeLabDemoLauncher } from '../src/accounting-outcome-lab/demo-launcher.js';
import type { UnifiedControlCenterResult } from '../src/unified-control-center/aggregate-result.js';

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
      const expectedIds = [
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
      ];
      assert.deepEqual(ids, expectedIds);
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
      assert.ok(impl.completedChecks > 0);
      assert.ok(impl.totalChecks >= impl.completedChecks);
      assert.ok(impl.percentage > 90 && impl.percentage <= 100);
    } finally {
      await launcher.stop();
    }
  });

  it('9. Not-started capabilities remain zero/not-started', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const notStarted = statusData.capabilities.filter(c => c.status === 'not_started');
      assert.equal(notStarted.length, 4);
      for (const cap of notStarted) {
        assert.equal(cap.completedChecks, 0);
        assert.equal(cap.derivedPercentage, 0);
        assert.ok(cap.reason.length > 0);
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
      const implPct = statusData.completion.implementedScopeCompletion.percentage;
      const roadmapPct = statusData.completion.declaredRoadmapCompletion.percentage;

      assert.notEqual(implPct, roadmapPct);
      assert.ok(implPct > 90);
      assert.ok(roadmapPct < 80 && roadmapPct > 50);
    } finally {
      await launcher.stop();
    }
  });

  it('11. Unified HTML/JSON substantive parity', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await statusRes.json()) as UnifiedControlCenterResult;

      const htmlRes = await fetch(`${launcher.baseUrl}/demo`);
      const htmlText = await htmlRes.text();

      assert.ok(htmlText.includes(statusData.project.projectName));
      assert.ok(htmlText.includes(statusData.accounting.acceptedCount.toString()));
      assert.ok(htmlText.includes(statusData.accounting.datasetHashPrefix));
      assert.ok(htmlText.includes(statusData.galleryPreview.backupVersion));
    } finally {
      await launcher.stop();
    }
  });

  it('12. No raw paths in HTML', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const htmlRes = await fetch(`${launcher.baseUrl}/demo`);
      const htmlText = await htmlRes.text();
      assert.equal(htmlText.includes('/Users/kelvin'), false);
      assert.equal(htmlText.includes('/private/tmp'), false);
    } finally {
      await launcher.stop();
    }
  });

  it('13. No raw paths in aggregate JSON', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const jsonText = await statusRes.text();
      assert.equal(jsonText.includes('/Users/kelvin'), false);
      assert.equal(jsonText.includes('/private/tmp'), false);
    } finally {
      await launcher.stop();
    }
  });

  it('14. No biometric/GPS/secret leakage', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const statusRes = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const jsonText = await statusRes.text();
      assert.equal(jsonText.includes('faceEncoding'), false);
      assert.equal(jsonText.includes('latitude'), false);
      assert.equal(jsonText.includes('longitude'), false);
      assert.equal(jsonText.includes('secretKey'), false);
    } finally {
      await launcher.stop();
    }
  });

  it('15. Honest partial/failure rendering', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      const statusData = (await res.json()) as UnifiedControlCenterResult;
      const notStarted = statusData.capabilities.find(c => c.id === 'housekeeping_migration');
      assert.equal(notStarted?.status, 'not_started');
      assert.equal(notStarted?.derivedPercentage, 0);
    } finally {
      await launcher.stop();
    }
  });

  it('16. All eight demo routes remain compatible and adhere to media-type contracts', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const routes = [
        { path: '/demo', type: 'text/html' },
        { path: '/demo/status.json', type: 'application/json' },
        { path: '/demo/accounting-outcomes', type: 'text/html' },
        { path: '/demo/accounting-outcomes.json', type: 'application/json' },
        { path: '/demo/gallery-migration', type: 'text/html' },
        { path: '/demo/gallery-migration.json', type: 'application/json' },
        { path: '/demo/gallery-import', type: 'text/html' },
        { path: '/demo/gallery-import.json', type: 'application/json' },
      ];
      for (const route of routes) {
        const res = await fetch(`${launcher.baseUrl}${route.path}`);
        assert.equal(res.status, 200);
        const contentType = res.headers.get('content-type') ?? '';
        assert.ok(
          contentType.includes(route.type),
          `Route ${route.path} Content-Type '${contentType}' expected to include '${route.type}'`,
        );
        const text = await res.text();
        if (route.type === 'application/json') {
          assert.doesNotThrow(() => JSON.parse(text));
        } else {
          assert.ok(text.includes('<!DOCTYPE html>') || text.includes('<html'));
        }
      }
    } finally {
      await launcher.stop();
    }
  });

  it('17. Unified /demo route is loopback-only', async () => {
    await assert.rejects(
      async () => {
        await startAccountingOutcomeLabDemoLauncher({ host: '0.0.0.0', silent: true });
      },
      /loopback-only/,
    );
  });

  it('18. Unified /demo/status.json returns JSON', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo/status.json`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('content-type')?.includes('application/json'), true);
    } finally {
      await launcher.stop();
    }
  });

  it('19. CLI prints unified URLs', async () => {
    let output = '';
    const originalLog = console.log;
    console.log = (...args: any[]) => {
      output += args.join(' ') + '\n';
    };
    try {
      const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: false });
      await launcher.stop();
      assert.ok(output.includes('HTML Unified Control Center URL:'));
      assert.ok(output.includes('JSON Unified Status URL:'));
    } finally {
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
  });

  it('22. Responsive/semantic markup contains required sections and heading order', async () => {
    const launcher = await startAccountingOutcomeLabDemoLauncher({ silent: true });
    try {
      const res = await fetch(`${launcher.baseUrl}/demo`);
      const htmlText = await res.text();
      assert.ok(htmlText.includes('<header>'));
      assert.ok(htmlText.includes('<main>'));
      assert.ok(htmlText.includes('<h1>'));
      assert.ok(htmlText.includes('1. Executive Summary'));
      assert.ok(htmlText.includes('2. Accounting Migration Results'));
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
