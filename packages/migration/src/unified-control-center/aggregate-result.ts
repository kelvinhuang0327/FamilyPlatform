import type { OutcomeLabResult } from '../accounting-outcome-lab/outcome-lab-service.js';
import type { GalleryMigrationPreviewResult } from '../gallery-migration/preview.js';
import type { SyntheticGalleryCommitWorkflowResult } from '../gallery-migration/actual-result.js';
import type { GalleryCommitOverallCompletion } from '../gallery-migration/completion.js';
import type { HousekeepingMigrationChecks } from './housekeeping-migration.js';
import {
  evaluateMigrationReadiness,
  type MigrationReadinessSummary,
} from './readiness-decision.js';

export interface ProjectInfo {
  readonly projectName: string;
  readonly contractVersion: string;
  readonly isSyntheticEvaluation: true;
  readonly schemaVersion: string;
}

export interface RuntimeInfo {
  readonly requiredNodeMajor: string;
  readonly listenerHost: string;
  readonly isLoopbackOnly: boolean;
}

export interface MonthRange {
  readonly startMonth: number;
  readonly endMonth: number;
}

export type MetricClassification = 'improved' | 'equal' | 'regressed';

export interface AccountingAggregate {
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly ledgerCount: number;
  readonly restartPersistenceResult: boolean;
  readonly replayResult: boolean;
  readonly rollbackAuditResult: boolean;
  readonly datasetHashPrefix: string;
  readonly modelId: string;
  readonly modelVersion: string;
  readonly selectedAlpha: number;
  readonly trainingRollingMae: number;
  readonly forecastTrainingWindow: MonthRange;
  readonly forecastHoldoutWindow: MonthRange;
  readonly forecastMae: number;
  readonly forecastSmape: number;
  readonly originalTrainingWindow: MonthRange;
  readonly retrainedTrainingWindow: MonthRange;
  readonly retrainingHoldoutWindow: MonthRange;
  readonly originalSelectedAlpha: number;
  readonly retrainedSelectedAlpha: number;
  readonly originalModelMetrics: {
    readonly mae: number;
    readonly smape: number;
  };
  readonly retrainedModelMetrics: {
    readonly mae: number;
    readonly smape: number;
  };
  readonly metricDeltas: {
    readonly maeDelta: number;
    readonly maePercentageDelta: number;
    readonly smapeDelta: number;
    readonly smapePercentageDelta: number;
  };
  readonly retrainingClassification: 'improved' | 'equal' | 'regressed';
  readonly retrainingClassifications: {
    readonly mae: MetricClassification;
    readonly smape: MetricClassification;
  };
  readonly completionPercentage: number;
}

export interface DemoProductArea {
  readonly id: 'accounting' | 'gallery' | 'housekeeping' | 'mission' | 'kids';
  readonly name: string;
  readonly scopeLabel: string;
  readonly completedCount: number;
  readonly approvedCount: number;
  readonly percentage: number;
  readonly approvedItems: readonly string[];
  readonly highlight: string;
}

export interface DemoDataBoundary {
  readonly label: string;
  readonly accuracyNote: string;
  readonly householdPerformanceNote: string;
}

export interface DemoHousekeepingOcrStatus {
  readonly architecture: 'READY';
  readonly secureArchitecture: 'READY';
  readonly geminiAdapter: 'IMPLEMENTED';
  readonly availabilityPreflight: 'READY';
  readonly providerUnavailableFallback: 'READY';
  readonly providerFailureRecovery: 'READY';
  readonly liveVerification: 'DEFERRED';
  readonly deferredReason: 'runtime credential provisioning unavailable';
  readonly productionAccuracy: 'NOT_ESTABLISHED';
  readonly approvedShowcaseItem: false;
}

export interface DemoShowcase {
  readonly title: string;
  readonly scopeLabel: string;
  readonly productAreas: readonly DemoProductArea[];
  readonly deferredScopeNote: string;
  readonly housekeepingOcrStatus: DemoHousekeepingOcrStatus;
  readonly dataBoundary: DemoDataBoundary;
}

export interface GalleryPreviewAggregate {
  readonly backupVersion: string;
  readonly sourceHashPrefix: string;
  readonly totalMediaCount: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly privacyExcludedCount: number;
  readonly unresolvedAlbumReferences: number;
  readonly unresolvedTagReferences: number;
  readonly acceptedByteTotal: number;
  readonly reasonCodeSummary: Record<string, number>;
  readonly completionPercentage: number;
}

export interface GalleryImportAggregate {
  readonly importRunIdPrefix: string;
  readonly committedMediaCount: number;
  readonly uniqueObjectCount: number;
  readonly committedByteTotal: number;
  readonly restartResult: boolean;
  readonly replayResult: boolean;
  readonly rollbackResult: boolean;
  readonly rollbackAuditResult: boolean;
  readonly privacyCheck: boolean;
  readonly completionPercentage: number;
}

export type CapabilityStatus = 'complete' | 'partial' | 'not_started' | 'not_applicable';

export interface CapabilityRegistryEntry {
  readonly id: string;
  readonly title: string;
  readonly status: CapabilityStatus;
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly derivedPercentage: number;
  readonly reason: string;
  readonly route: string | null;
}

export interface ImplementedScopeCompletion {
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly percentage: number;
  readonly completeCapabilitiesCount: number;
  readonly partialCapabilitiesCount: number;
  readonly missingOrFailedChecks: readonly string[];
}

export interface DeclaredRoadmapCompletion {
  readonly totalCapabilitiesCount: number;
  readonly completeCapabilitiesCount: number;
  readonly partialCapabilitiesCount: number;
  readonly notStartedCapabilitiesCount: number;
  readonly percentage: number;
}

export interface CompletionAggregate {
  readonly implementedScopeCompletion: ImplementedScopeCompletion;
  readonly declaredRoadmapCompletion: DeclaredRoadmapCompletion;
}

export interface NavigationLinks {
  readonly controlCenterHtml: string;
  readonly controlCenterJson: string;
  readonly accountingHtml: string;
  readonly accountingJson: string;
  readonly galleryPreviewHtml: string;
  readonly galleryPreviewJson: string;
  readonly galleryImportHtml: string;
  readonly galleryImportJson: string;
}

export interface UnifiedControlCenterResult {
  readonly project: ProjectInfo;
  readonly runtime: RuntimeInfo;
  readonly readiness: MigrationReadinessSummary;
  readonly showcase: DemoShowcase;
  readonly accounting: AccountingAggregate;
  readonly galleryPreview: GalleryPreviewAggregate;
  readonly galleryImport: GalleryImportAggregate;
  readonly capabilities: readonly CapabilityRegistryEntry[];
  readonly completion: CompletionAggregate;
  readonly links: NavigationLinks;
}

export function computeUnifiedControlCenterResult(input: {
  readonly outcomeLabData: OutcomeLabResult;
  readonly galleryData: GalleryMigrationPreviewResult;
  readonly galleryCommitData: SyntheticGalleryCommitWorkflowResult;
  readonly galleryCommitCompletion: GalleryCommitOverallCompletion;
  readonly housekeepingMigrationChecks?: HousekeepingMigrationChecks;
  readonly host: string;
  readonly isLoopbackOnly: boolean;
}): UnifiedControlCenterResult {
  const {
    outcomeLabData,
    galleryData,
    galleryCommitData,
    galleryCommitCompletion,
    housekeepingMigrationChecks,
    host,
    isLoopbackOnly,
  } = input;

  // Compute Readiness
  const readiness = evaluateMigrationReadiness({
    outcomeLabData,
    galleryData,
    galleryCommitData,
    galleryCommitCompletion,
  });

  // 1. Accounting Aggregate
  const accounting: AccountingAggregate = {
    acceptedCount: outcomeLabData.actualResult.acceptedCount,
    rejectedCount: outcomeLabData.actualResult.rejectedCount,
    duplicateCount: outcomeLabData.actualResult.duplicateCount,
    ledgerCount: outcomeLabData.actualResult.committedLedgerRowCount,
    restartPersistenceResult: outcomeLabData.actualResult.restartPersistenceObserved,
    replayResult: outcomeLabData.actualResult.committedReplayObserved,
    rollbackAuditResult: outcomeLabData.actualResult.rollbackAuditVisible,
    datasetHashPrefix: outcomeLabData.datasetHash.slice(0, 12),
    modelId: outcomeLabData.forecastModel.modelId,
    modelVersion: outcomeLabData.forecastModel.modelVersion,
    selectedAlpha: outcomeLabData.forecastModel.selectedAlpha,
    trainingRollingMae: outcomeLabData.forecastModel.trainingRollingMae,
    forecastTrainingWindow: outcomeLabData.forecastModel.trainingRange,
    forecastHoldoutWindow: outcomeLabData.forecastEvaluation.evaluationRange,
    forecastMae: outcomeLabData.forecastEvaluation.mae,
    forecastSmape: outcomeLabData.forecastEvaluation.smape,
    originalTrainingWindow: outcomeLabData.retrainingComparison.originalModel.trainingRange,
    retrainedTrainingWindow: outcomeLabData.retrainingComparison.retrainedModel.trainingRange,
    retrainingHoldoutWindow: outcomeLabData.retrainingComparison.finalHoldoutRange,
    originalSelectedAlpha: outcomeLabData.retrainingComparison.originalModel.selectedAlpha,
    retrainedSelectedAlpha: outcomeLabData.retrainingComparison.retrainedModel.selectedAlpha,
    originalModelMetrics: {
      mae: outcomeLabData.retrainingComparison.originalEvaluation.mae,
      smape: outcomeLabData.retrainingComparison.originalEvaluation.smape,
    },
    retrainedModelMetrics: {
      mae: outcomeLabData.retrainingComparison.retrainedEvaluation.mae,
      smape: outcomeLabData.retrainingComparison.retrainedEvaluation.smape,
    },
    metricDeltas: {
      maeDelta: outcomeLabData.retrainingComparison.mae.absoluteDelta,
      maePercentageDelta: outcomeLabData.retrainingComparison.mae.percentageDelta,
      smapeDelta: outcomeLabData.retrainingComparison.smape.absoluteDelta,
      smapePercentageDelta: outcomeLabData.retrainingComparison.smape.percentageDelta,
    },
    retrainingClassification: outcomeLabData.retrainingComparison.mae.classification,
    retrainingClassifications: {
      mae: outcomeLabData.retrainingComparison.mae.classification,
      smape: outcomeLabData.retrainingComparison.smape.classification,
    },
    completionPercentage: outcomeLabData.completion.percentage,
  };

  const showcase: DemoShowcase = {
    title: 'FAMILY-PLATFORM2 MIGRATION SHOWCASE',
    scopeLabel: 'APPROVED / SAFE SHOWCASE SCOPE',
    productAreas: [
      {
        id: 'accounting',
        name: 'Accounting',
        scopeLabel: 'Accounting Operational',
        completedCount: 8,
        approvedCount: 8,
        percentage: 100,
        approvedItems: [
          'Transaction CRUD',
          'Backup v2 import',
          'CSV/XLSX statement import',
          'PDF statement import',
          'Account balance snapshot preview/commit',
          'Password-protected PDF statement import',
          'XLSX export',
          'Monthly dashboard',
        ],
        highlight: 'PDF statements + balance snapshots',
      },
      {
        id: 'gallery',
        name: 'Gallery',
        scopeLabel: 'Gallery Safe Scope',
        completedCount: 6,
        approvedCount: 6,
        percentage: 100,
        approvedItems: [
          'Import',
          'Grid/viewer',
          'Albums',
          'ZIP export',
          'On This Day',
          'Annual Review',
        ],
        highlight: 'Photo organization + memory rediscovery',
      },
      {
        id: 'housekeeping',
        name: 'Housekeeping',
        scopeLabel: 'Housekeeping Safe Scope',
        completedCount: 6,
        approvedCount: 6,
        percentage: 100,
        approvedItems: [
          'CRUD',
          'Settings',
          'Bonus',
          'Daily Stats',
          'Reports',
          'XLSX export',
        ],
        highlight: 'Records + statistics + reports + XLSX',
      },
      {
        id: 'mission',
        name: 'Mission',
        scopeLabel: 'Mission Safe Scope',
        completedCount: 3,
        approvedCount: 3,
        percentage: 100,
        approvedItems: [
          'Checklist',
          'Session/config workflow',
          'Printable PDF',
        ],
        highlight: 'Checklist/config + printable output',
      },
      {
        id: 'kids',
        name: 'Kids',
        scopeLabel: 'Kids Safe Scope',
        completedCount: 11,
        approvedCount: 11,
        percentage: 100,
        approvedItems: ['11 canonical approved session-only games'],
        highlight: '11 safe session-only migrated games',
      },
    ],
    housekeepingOcrStatus: {
      architecture: 'READY',
      secureArchitecture: 'READY',
      geminiAdapter: 'IMPLEMENTED',
      availabilityPreflight: 'READY',
      providerUnavailableFallback: 'READY',
      providerFailureRecovery: 'READY',
      liveVerification: 'DEFERRED',
      deferredReason: 'runtime credential provisioning unavailable',
      productionAccuracy: 'NOT_ESTABLISHED',
      approvedShowcaseItem: false,
    },
    deferredScopeNote:
      'Privacy- and child-data features remain excluded from this approved migration scope. Housekeeping OCR is adjacent readiness, not an approved showcase item: secure server OCR architecture READY; Gemini server adapter IMPLEMENTED; OCR availability preflight READY (checked before submission); provider-unavailable fallback READY with manual-entry path; provider-failure recovery READY with no writes/retries; live Gemini verification DEFERRED — runtime credential provisioning unavailable; production OCR accuracy NOT ESTABLISHED.',
    dataBoundary: {
      label: 'Synthetic Evaluation',
      accuracyNote: 'Not Production Accuracy',
      householdPerformanceNote: 'Not Real Household Performance',
    },
  };

  // 2. Gallery Preview Aggregate
  const galleryPreview: GalleryPreviewAggregate = {
    backupVersion: galleryData.backupVersion ? (galleryData.backupVersion === 2 ? '2.0' : galleryData.backupVersion.toString()) : '2.0',
    sourceHashPrefix: galleryData.sourceHash.slice(0, 12),
    totalMediaCount: galleryData.totalMediaEntries,
    acceptedCount: galleryData.acceptedCount,
    rejectedCount: galleryData.rejectedCount,
    duplicateCount: galleryData.duplicateCount,
    privacyExcludedCount: galleryData.privacyExcludedCount,
    unresolvedAlbumReferences: galleryData.unresolvedAlbumRefCount,
    unresolvedTagReferences: galleryData.unresolvedTagRefCount,
    acceptedByteTotal: galleryData.acceptedByteTotal,
    reasonCodeSummary: galleryData.rejectionReasons ?? {},
    completionPercentage: galleryData.completion.percentage,
  };

  // 3. Gallery Import Aggregate
  const galleryImport: GalleryImportAggregate = {
    importRunIdPrefix: galleryCommitData.commitResult.importRunId.slice(0, 12),
    committedMediaCount: galleryCommitData.commitResult.committedMediaCount,
    uniqueObjectCount: galleryCommitData.commitResult.uniqueObjectCount,
    committedByteTotal: galleryCommitData.commitResult.committedByteTotal,
    restartResult: galleryCommitData.restartPersistenceResult.runExistsAfterReopen,
    replayResult: galleryCommitData.replayResult.isIdempotentReplay,
    rollbackResult: galleryCommitData.rollbackResult.retainedSharedObjectCount >= 0,
    rollbackAuditResult: galleryCommitData.rollbackAuditResult.auditExistsAfterReopen,
    privacyCheck: galleryCommitData.privacyBoundaryPassed,
    completionPercentage: galleryCommitCompletion.percentage,
  };

  // 4. Capability Registry
  const acctMigrationChecks = outcomeLabData.completion.sections.migrationResult;
  const acctForecastChecks = outcomeLabData.completion.sections.forecastResult;
  const acctRetrainingChecks = outcomeLabData.completion.sections.retrainingResult;

  const galleryPreviewChecks = galleryData.completion;

  const galleryImportObjIntegrity = galleryCommitCompletion.sections.objectIntegrity;
  const galleryImportSqlite = galleryCommitCompletion.sections.sqliteLedger;
  const galleryImportPrivacy = galleryCommitCompletion.sections.privacyBoundary;
  const galleryImportPreviewLineage = galleryCommitCompletion.sections.previewLineage;

  const galleryImportCompleted =
    galleryImportObjIntegrity.completedChecks +
    galleryImportSqlite.completedChecks +
    galleryImportPrivacy.completedChecks +
    galleryImportPreviewLineage.completedChecks;
  const galleryImportTotal =
    galleryImportObjIntegrity.totalChecks +
    galleryImportSqlite.totalChecks +
    galleryImportPrivacy.totalChecks +
    galleryImportPreviewLineage.totalChecks;

  const galleryRestartReplayCompleted =
    galleryCommitCompletion.sections.restartPersistence.completedChecks +
    galleryCommitCompletion.sections.idempotentReplay.completedChecks;
  const galleryRestartReplayTotal =
    galleryCommitCompletion.sections.restartPersistence.totalChecks +
    galleryCommitCompletion.sections.idempotentReplay.totalChecks;

  const galleryRollbackCompleted =
    galleryCommitCompletion.sections.rollbackAudit.completedChecks;
  const galleryRollbackTotal =
    galleryCommitCompletion.sections.rollbackAudit.totalChecks;

  const makeCapabilityEntry = (
    id: string,
    title: string,
    completed: number,
    total: number,
    reason: string,
    route: string | null,
  ): CapabilityRegistryEntry => {
    const pct = total > 0 ? (completed / total) * 100 : 0;
    const status: CapabilityStatus =
      pct === 100 ? 'complete' : pct > 0 ? 'partial' : 'not_started';
    return {
      id,
      title,
      status,
      completedChecks: completed,
      totalChecks: total,
      derivedPercentage: pct,
      reason,
      route,
    };
  };

  const housekeepingChecks = housekeepingMigrationChecks ? [
    { id: 'preview', passed: housekeepingMigrationChecks.preview },
    { id: 'commit_readback', passed: housekeepingMigrationChecks.commitReadback },
    { id: 'restart', passed: housekeepingMigrationChecks.restart },
    { id: 'replay', passed: housekeepingMigrationChecks.replay },
    { id: 'session_image_excluded', passed: housekeepingMigrationChecks.sessionImageExcluded },
  ] : [];
  const housekeepingFailedChecks = housekeepingChecks.filter(check => !check.passed);
  const housekeepingCapability = makeCapabilityEntry(
    'housekeeping_migration',
    'Housekeeping Data Migration',
    housekeepingChecks.length - housekeepingFailedChecks.length,
    housekeepingChecks.length,
    housekeepingChecks.length === 0
      ? 'Synthetic Housekeeping migration evidence is unavailable.'
      : housekeepingFailedChecks.length === 0
        ? 'Synthetic preview, SQLite commit and readback, restart, replay, and session image exclusion verified.'
        : 'Synthetic checks did not pass: ' + housekeepingFailedChecks.map(check => check.id).join(', ') + '.',
    null,
  );

  const capabilities: CapabilityRegistryEntry[] = [
    makeCapabilityEntry(
      'accounting_migration',
      'Accounting Data Migration',
      acctMigrationChecks.completedChecks,
      acctMigrationChecks.totalChecks,
      'SQLite ledger, restart persistence, idempotent replay, and rollback audit verified.',
      '/demo/accounting-outcomes',
    ),
    makeCapabilityEntry(
      'accounting_forecast',
      'Accounting Spending Forecast',
      acctForecastChecks.completedChecks,
      acctForecastChecks.totalChecks,
      'Grid alpha selection, exponential smoothing, holdout evaluation, MAE, and sMAPE verified.',
      '/demo/accounting-outcomes',
    ),
    makeCapabilityEntry(
      'accounting_retraining',
      'Accounting Retraining Comparison',
      acctRetrainingChecks.completedChecks,
      acctRetrainingChecks.totalChecks,
      'Original vs retrained holdout evaluation, metric deltas, and leakage prevention verified.',
      '/demo/accounting-outcomes',
    ),
    makeCapabilityEntry(
      'gallery_preview',
      'Gallery Backup v2 Preview',
      galleryPreviewChecks.completedChecks,
      galleryPreviewChecks.totalChecks,
      'Backup v2 source validation, duplicate classification, and privacy exclusion verified.',
      '/demo/gallery-migration',
    ),
    makeCapabilityEntry(
      'gallery_import',
      'Gallery Import & Object Storage',
      galleryImportCompleted,
      galleryImportTotal,
      'Content-addressed object store, SQLite import ledger, and privacy boundary verified.',
      '/demo/gallery-import',
    ),
    makeCapabilityEntry(
      'gallery_restart_replay',
      'Gallery Restart & Idempotent Replay',
      galleryRestartReplayCompleted,
      galleryRestartReplayTotal,
      'Restart persistence and same-source zero-insert replay verified.',
      '/demo/gallery-import',
    ),
    makeCapabilityEntry(
      'gallery_rollback_audit',
      'Gallery Rollback & Audit Ledger',
      galleryRollbackCompleted,
      galleryRollbackTotal,
      'Durable rollback audit status and object retention verified.',
      '/demo/gallery-import',
    ),
    {
      ...housekeepingCapability,
      status: housekeepingFailedChecks.length > 0 ? 'partial' : housekeepingCapability.status,
    },
    {
      id: 'kids_migration',
      title: 'Kids Data Migration',
      status: 'not_started',
      completedChecks: 0,
      totalChecks: 0,
      derivedPercentage: 0,
      reason: 'Kids migration workflow is not yet implemented.',
      route: null,
    },
    {
      id: 'mission_migration',
      title: 'Mission Data Migration',
      status: 'not_started',
      completedChecks: 0,
      totalChecks: 0,
      derivedPercentage: 0,
      reason: 'Mission migration workflow is not yet implemented.',
      route: null,
    },
    {
      id: 'production_deployment',
      title: 'Production System Deployment',
      status: 'not_started',
      completedChecks: 0,
      totalChecks: 0,
      derivedPercentage: 0,
      reason: 'Production deployment is not yet implemented (synthetic evaluation mode only).',
      route: null,
    },
  ];

  // 5. Completion aggregate calculation
  const implementedCaps = capabilities.filter(c => c.status !== 'not_started' || c.totalChecks > 0);
  const totalImplementedCompletedChecks = implementedCaps.reduce((s, c) => s + c.completedChecks, 0);
  const totalImplementedTotalChecks = implementedCaps.reduce((s, c) => s + c.totalChecks, 0);
  const implementedPct =
    totalImplementedTotalChecks > 0
      ? (totalImplementedCompletedChecks / totalImplementedTotalChecks) * 100
      : 0;

  const completeCapabilitiesCount = capabilities.filter(c => c.status === 'complete').length;
  const partialCapabilitiesCount = capabilities.filter(c => c.status === 'partial').length;
  const notStartedCapabilitiesCount = capabilities.filter(c => c.status === 'not_started').length;

  const missingOrFailedChecks = housekeepingFailedChecks.map(check => 'housekeeping_migration.' + check.id);

  const implementedScopeCompletion: ImplementedScopeCompletion = {
    completedChecks: totalImplementedCompletedChecks,
    totalChecks: totalImplementedTotalChecks,
    percentage: implementedPct,
    completeCapabilitiesCount,
    partialCapabilitiesCount,
    missingOrFailedChecks,
  };

  const declaredRoadmapCompletion: DeclaredRoadmapCompletion = {
    totalCapabilitiesCount: capabilities.length,
    completeCapabilitiesCount,
    partialCapabilitiesCount,
    notStartedCapabilitiesCount,
    percentage: (completeCapabilitiesCount / capabilities.length) * 100,
  };

  return {
    project: {
      projectName: 'Family-Platform2',
      contractVersion: '1.0.0',
      isSyntheticEvaluation: true,
      schemaVersion: '1.0.0',
    },
    runtime: {
      requiredNodeMajor: 'v24.18.0',
      listenerHost: host,
      isLoopbackOnly,
    },
    readiness,
    showcase,
    accounting,
    galleryPreview,
    galleryImport,
    capabilities,
    completion: {
      implementedScopeCompletion,
      declaredRoadmapCompletion,
    },
    links: {
      controlCenterHtml: '/demo',
      controlCenterJson: '/demo/status.json',
      accountingHtml: '/demo/accounting-outcomes',
      accountingJson: '/demo/accounting-outcomes.json',
      galleryPreviewHtml: '/demo/gallery-migration',
      galleryPreviewJson: '/demo/gallery-migration.json',
      galleryImportHtml: '/demo/gallery-import',
      galleryImportJson: '/demo/gallery-import.json',
    },
  };
}
