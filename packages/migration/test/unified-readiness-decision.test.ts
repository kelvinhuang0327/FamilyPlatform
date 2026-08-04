import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMigrationReadiness } from '../src/unified-control-center/readiness-decision.js';
import type { OutcomeLabResult } from '../src/accounting-outcome-lab/outcome-lab-service.js';
import type { GalleryMigrationPreviewResult } from '../src/gallery-migration/preview.js';
import type { SyntheticGalleryCommitWorkflowResult } from '../src/gallery-migration/actual-result.js';
import type { GalleryCommitOverallCompletion } from '../src/gallery-migration/completion.js';
import type { GalleryImportCommitResult } from '../src/gallery-migration/commit.js';

function createMockOutcomeLabData(overrides: Partial<OutcomeLabResult> = {}): OutcomeLabResult {
  return {
    status: 'success',
    isSyntheticEvaluation: true,
    dataset: { observations: [] } as any,
    datasetHash: 'abc123def456',
    actualResult: {
      migrationRunId: 'run-1',
      acceptedCount: 100,
      rejectedCount: 0,
      duplicateCount: 0,
      committedLedgerRowCount: 100,
      restartPersistenceObserved: true,
      committedReplayObserved: true,
      rollbackAuditVisible: true,
      removedTransactionCount: 0,
      removedBalanceCount: 0,
      householdBoundary: 'household-1',
      authorizationBoundary: 'auth-1',
    },
    forecastModel: { modelId: 'exp-smooth', selectedAlpha: 0.2 } as any,
    forecastEvaluation: { mae: 5.0, smape: 0.05 } as any,
    retrainingComparison: {
      originalModel: { sampleCount: 12 },
      retrainedModel: { sampleCount: 18 },
      finalHoldoutRange: { startMonth: 19, endMonth: 24 },
      originalEvaluation: { mae: 6.0, smape: 0.06 },
      retrainedEvaluation: { mae: 5.0, smape: 0.05 },
      mae: { absoluteDelta: -1.0, classification: 'improved' },
      smape: { absoluteDelta: -0.01, classification: 'improved' },
    } as any,
    completion: {
      totalCompleted: 10,
      totalChecks: 10,
      percentage: 100,
      sections: {
        migrationResult: { completedChecks: 4, totalChecks: 4, percentage: 100, checks: [], missingOrFailedChecks: [] },
        forecastResult: { completedChecks: 3, totalChecks: 3, percentage: 100, checks: [], missingOrFailedChecks: [] },
        retrainingResult: { completedChecks: 2, totalChecks: 2, percentage: 100, checks: [], missingOrFailedChecks: [] },
        reproducibility: { completedChecks: 1, totalChecks: 1, percentage: 100, checks: [], missingOrFailedChecks: [] },
      },
    },
    isReproducible: true,
    htmlText: '<html></html>',
    ...overrides,
  };
}

function createMockGalleryData(overrides: Partial<GalleryMigrationPreviewResult> = {}): GalleryMigrationPreviewResult {
  return {
    status: 'success',
    backupVersion: 2,
    sourceHash: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    totalMediaEntries: 50,
    acceptedCount: 50,
    rejectedCount: 0,
    duplicateCount: 0,
    privacyExcludedCount: 0,
    unresolvedAlbumRefCount: 0,
    unresolvedTagRefCount: 0,
    acceptedByteTotal: 1024000,
    mimeDistribution: { 'image/jpeg': 50 },
    rejectionReasons: {},
    albumCount: 2,
    tagCount: 5,
    completion: {
      completedChecks: 10,
      totalChecks: 10,
      percentage: 100,
      sections: {
        sourceContract: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        binaryIntegrity: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        referenceIntegrity: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        privacyBoundary: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        reproducibility: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      },
    },
    isReproducible: true,
    ...overrides,
  };
}

function createMockCommitResult(overrides: Partial<GalleryImportCommitResult> = {}): GalleryImportCommitResult {
  return {
    status: 'success',
    importRunId: 'import-run-1',
    sourceBackupHash: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    scopeId: 'default-scope',
    totalPreviewCount: 50,
    acceptedMediaCount: 50,
    rejectedMediaCount: 0,
    duplicateMediaCount: 0,
    privacyExcludedCount: 0,
    committedMediaCount: 50,
    uniqueObjectCount: 50,
    deduplicatedRefCount: 0,
    committedByteTotal: 1024000,
    isIdempotentReplay: false,
    committedMedia: [],
    committedAt: Date.now(),
    ...overrides,
  };
}

function createMockGalleryCommitData(overrides: Partial<SyntheticGalleryCommitWorkflowResult> = {}): SyntheticGalleryCommitWorkflowResult {
  const commitResult = createMockCommitResult();
  const replayResult = createMockCommitResult({ isIdempotentReplay: true });
  return {
    status: 'success',
    sourceHash: '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef',
    previewResult: createMockGalleryData(),
    commitResult,
    restartPersistenceResult: {
      runExistsAfterReopen: true,
      mediaCountAfterReopen: 50,
      objectRefCountAfterReopen: 50,
      objectFilesExistAfterReopen: true,
    },
    replayResult,
    rollbackResult: {
      retainedSharedObjectCount: 0,
    } as any,
    rollbackAuditResult: {
      auditExistsAfterReopen: true,
      runStatusAfterReopen: 'rolled_back',
      mediaCountAfterRollbackReopen: 0,
    },
    privacyBoundaryPassed: true,
    temporaryDbPath: '/tmp/db.sqlite',
    temporaryObjectRootPath: '/tmp/objects',
    ...overrides,
  };
}

function createMockGalleryCommitCompletion(overrides: Partial<GalleryCommitOverallCompletion> = {}): GalleryCommitOverallCompletion {
  return {
    completedChecks: 16,
    totalChecks: 16,
    percentage: 100,
    sections: {
      previewLineage: { completedChecks: 3, totalChecks: 3, percentage: 100, failedCheckNames: [] },
      objectIntegrity: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      sqliteLedger: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      restartPersistence: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      idempotentReplay: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      rollbackAudit: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      privacyBoundary: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      reproducibility: { completedChecks: 1, totalChecks: 1, percentage: 100, failedCheckNames: [] },
    },
    ...overrides,
  };
}

test('1. All required checks pass -> decision READY, blockerCount 0, warningCount 0', () => {
  const result = evaluateMigrationReadiness({
    outcomeLabData: createMockOutcomeLabData(),
    galleryData: createMockGalleryData(),
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  assert.equal(result.decision, 'READY');
  assert.equal(result.blockerCount, 0);
  assert.equal(result.warningCount, 0);
  assert.equal(result.findings.length, 0);
});

test('2. One required accounting check fails -> decision BLOCKED, accounting BLOCKER finding', () => {
  const outcomeLabData = createMockOutcomeLabData({
    completion: {
      totalCompleted: 9,
      totalChecks: 10,
      percentage: 90,
      sections: {
        migrationResult: {
          completedChecks: 3,
          totalChecks: 4,
          percentage: 75,
          checks: [],
          missingOrFailedChecks: ['restart_persistence_observed'],
        },
        forecastResult: { completedChecks: 3, totalChecks: 3, percentage: 100, checks: [], missingOrFailedChecks: [] },
        retrainingResult: { completedChecks: 2, totalChecks: 2, percentage: 100, checks: [], missingOrFailedChecks: [] },
        reproducibility: { completedChecks: 1, totalChecks: 1, percentage: 100, checks: [], missingOrFailedChecks: [] },
      },
    },
  });

  const result = evaluateMigrationReadiness({
    outcomeLabData,
    galleryData: createMockGalleryData(),
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  assert.equal(result.decision, 'BLOCKED');
  assert.equal(result.blockerCount, 1);
  assert.equal(result.warningCount, 0);
  const finding = result.findings[0]!;
  assert.equal(finding.source, 'accounting');
  assert.equal(finding.severity, 'BLOCKER');
  assert.equal(finding.relatedCheck, 'restart_persistence_observed');
  assert.equal(finding.detailHtmlPath, '/demo/accounting-outcomes');
  assert.equal(finding.detailJsonPath, '/demo/accounting-outcomes.json');
  assert.ok(finding.nextAction.length > 10);
  assert.ok(!finding.nextAction.toLowerCase().includes('just fix it'));
});

test('3. One gallery migration safety/rollback check fails -> decision BLOCKED, gallery-migration source', () => {
  const galleryData = createMockGalleryData({
    completion: {
      completedChecks: 9,
      totalChecks: 10,
      percentage: 90,
      sections: {
        sourceContract: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        binaryIntegrity: { completedChecks: 1, totalChecks: 2, percentage: 50, failedCheckNames: ['sha256_checksum_match'] },
        referenceIntegrity: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        privacyBoundary: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
        reproducibility: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      },
    },
  });

  const result = evaluateMigrationReadiness({
    outcomeLabData: createMockOutcomeLabData(),
    galleryData,
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  assert.equal(result.decision, 'BLOCKED');
  assert.equal(result.blockerCount, 1);
  const finding = result.findings[0]!;
  assert.equal(finding.source, 'gallery-migration');
  assert.equal(finding.severity, 'BLOCKER');
  assert.equal(finding.detailHtmlPath, '/demo/gallery-migration');
  assert.equal(finding.detailJsonPath, '/demo/gallery-migration.json');
});

test('4. One gallery import privacy boundary fails -> decision BLOCKED, privacy reason clear without secrets', () => {
  const galleryCommitCompletion = createMockGalleryCommitCompletion({
    sections: {
      previewLineage: { completedChecks: 3, totalChecks: 3, percentage: 100, failedCheckNames: [] },
      objectIntegrity: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      sqliteLedger: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      restartPersistence: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      idempotentReplay: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      rollbackAudit: { completedChecks: 2, totalChecks: 2, percentage: 100, failedCheckNames: [] },
      privacyBoundary: { completedChecks: 0, totalChecks: 2, percentage: 0, failedCheckNames: ['gps_exif_redacted'] },
      reproducibility: { completedChecks: 1, totalChecks: 1, percentage: 100, failedCheckNames: [] },
    },
  });

  const result = evaluateMigrationReadiness({
    outcomeLabData: createMockOutcomeLabData(),
    galleryData: createMockGalleryData(),
    galleryCommitData: createMockGalleryCommitData({ privacyBoundaryPassed: false }),
    galleryCommitCompletion,
  });

  assert.equal(result.decision, 'BLOCKED');
  const finding = result.findings[0]!;
  assert.equal(finding.source, 'gallery-import');
  assert.equal(finding.severity, 'BLOCKER');
  assert.ok(finding.reason.toLowerCase().includes('privacy'));
  assert.equal(finding.detailHtmlPath, '/demo/gallery-import');
  assert.equal(finding.detailJsonPath, '/demo/gallery-import.json');
});

test('5. No blockers but one review-only warning -> decision REVIEW_REQUIRED', () => {
  const outcomeLabData = createMockOutcomeLabData({
    retrainingComparison: {
      originalModel: { sampleCount: 12 },
      retrainedModel: { sampleCount: 18 },
      finalHoldoutRange: { startMonth: 19, endMonth: 24 },
      originalEvaluation: { mae: 5.0, smape: 0.05 },
      retrainedEvaluation: { mae: 7.0, smape: 0.07 },
      mae: { absoluteDelta: 2.0, classification: 'regressed' },
      smape: { absoluteDelta: 0.02, classification: 'regressed' },
    } as any,
  });

  const result = evaluateMigrationReadiness({
    outcomeLabData,
    galleryData: createMockGalleryData(),
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  assert.equal(result.decision, 'REVIEW_REQUIRED');
  assert.equal(result.blockerCount, 0);
  assert.equal(result.warningCount, 1);
  const finding = result.findings[0]!;
  assert.equal(finding.severity, 'WARNING');
  assert.equal(finding.source, 'accounting');
});

test('6. Required source result missing -> decision BLOCKED, stable missing-result finding ID', () => {
  const result = evaluateMigrationReadiness({
    outcomeLabData: null,
    galleryData: createMockGalleryData(),
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  assert.equal(result.decision, 'BLOCKED');
  assert.equal(result.blockerCount, 1);
  const finding = result.findings[0]!;
  assert.equal(finding.id, 'unified_accounting_data_missing');
  assert.equal(finding.source, 'unified');
  assert.equal(finding.severity, 'BLOCKER');
});

test('7. Findings order is deterministic across different object construction orders', () => {
  const outcomeLabData = createMockOutcomeLabData({
    retrainingComparison: {
      originalModel: { sampleCount: 12 },
      retrainedModel: { sampleCount: 18 },
      finalHoldoutRange: { startMonth: 19, endMonth: 24 },
      originalEvaluation: { mae: 5.0, smape: 0.05 },
      retrainedEvaluation: { mae: 7.0, smape: 0.07 },
      mae: { absoluteDelta: 2.0, classification: 'regressed' },
      smape: { absoluteDelta: 0.02, classification: 'regressed' },
    } as any,
  });
  const galleryData = createMockGalleryData({
    backupVersion: 1, // blocker
  });

  const res1 = evaluateMigrationReadiness({
    outcomeLabData,
    galleryData,
    galleryCommitData: createMockGalleryCommitData(),
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
  });

  const res2 = evaluateMigrationReadiness({
    galleryData,
    outcomeLabData,
    galleryCommitCompletion: createMockGalleryCommitCompletion(),
    galleryCommitData: createMockGalleryCommitData(),
  });

  assert.deepEqual(res1, res2);
  assert.equal(res1.findings[0]!.severity, 'BLOCKER');
  assert.equal(res1.findings[1]!.severity, 'WARNING');
});

test('8. Counts equal actual findings by severity', () => {
  const result = evaluateMigrationReadiness({
    outcomeLabData: null, // 1 Blocker
    galleryData: createMockGalleryData({ backupVersion: 1 }), // 1 Blocker
    galleryCommitData: null, // 1 Blocker
    galleryCommitCompletion: null,
  });

  const blockers = result.findings.filter(f => f.severity === 'BLOCKER').length;
  const warnings = result.findings.filter(f => f.severity === 'WARNING').length;
  const infos = result.findings.filter(f => f.severity === 'INFO').length;

  assert.equal(result.blockerCount, blockers);
  assert.equal(result.warningCount, warnings);
  assert.equal(result.infoCount, infos);
  assert.equal(result.findings.length, blockers + warnings + infos);
});
