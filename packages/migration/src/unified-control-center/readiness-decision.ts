import type { OutcomeLabResult } from '../accounting-outcome-lab/outcome-lab-service.js';
import type { GalleryMigrationPreviewResult } from '../gallery-migration/preview.js';
import type { SyntheticGalleryCommitWorkflowResult } from '../gallery-migration/actual-result.js';
import type { GalleryCommitOverallCompletion } from '../gallery-migration/completion.js';

export type MigrationReadinessDecision =
  | 'READY'
  | 'BLOCKED'
  | 'REVIEW_REQUIRED';

export type MigrationReadinessSeverity =
  | 'BLOCKER'
  | 'WARNING'
  | 'INFO';

export interface MigrationReadinessFinding {
  readonly id: string;
  readonly source:
    | 'accounting'
    | 'gallery-migration'
    | 'gallery-import'
    | 'unified';
  readonly severity: MigrationReadinessSeverity;
  readonly title: string;
  readonly reason: string;
  readonly nextAction: string;
  readonly relatedCheck?: string;
  readonly detailHtmlPath?: string;
  readonly detailJsonPath?: string;
}

export interface MigrationReadinessSummary {
  readonly decision: MigrationReadinessDecision;
  readonly blockerCount: number;
  readonly warningCount: number;
  readonly infoCount: number;
  readonly findings: readonly MigrationReadinessFinding[];
}

export interface EvaluateReadinessInput {
  readonly outcomeLabData?: OutcomeLabResult | null;
  readonly galleryData?: GalleryMigrationPreviewResult | null;
  readonly galleryCommitData?: SyntheticGalleryCommitWorkflowResult | null;
  readonly galleryCommitCompletion?: GalleryCommitOverallCompletion | null;
}

const SEVERITY_ORDER: Record<MigrationReadinessSeverity, number> = {
  BLOCKER: 0,
  WARNING: 1,
  INFO: 2,
};

const SOURCE_ORDER: Record<string, number> = {
  accounting: 0,
  'gallery-migration': 1,
  'gallery-import': 2,
  unified: 3,
};

function sortFindings(findings: readonly MigrationReadinessFinding[]): MigrationReadinessFinding[] {
  return [...findings].sort((a, b) => {
    const sevA = SEVERITY_ORDER[a.severity] ?? 99;
    const sevB = SEVERITY_ORDER[b.severity] ?? 99;
    if (sevA !== sevB) return sevA - sevB;

    const srcA = SOURCE_ORDER[a.source] ?? 99;
    const srcB = SOURCE_ORDER[b.source] ?? 99;
    if (srcA !== srcB) return srcA - srcB;

    return a.id.localeCompare(b.id);
  });
}

function humanizeName(name: string): string {
  const words = name.replace(/([a-z])([A-Z])/g, '$1_$2').split('_');
  return words
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function camelToSnake(name: string): string {
  return name.replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase();
}

export function evaluateMigrationReadiness(
  input: EvaluateReadinessInput,
): MigrationReadinessSummary {
  const findings: MigrationReadinessFinding[] = [];

  const {
    outcomeLabData,
    galleryData,
    galleryCommitData,
    galleryCommitCompletion,
  } = input;

  // 1. Unified Subsystem Availability Checks
  if (!outcomeLabData) {
    findings.push({
      id: 'unified_accounting_data_missing',
      source: 'unified',
      severity: 'BLOCKER',
      title: 'Missing Accounting Subsystem Result',
      reason: 'Accounting outcome lab result is missing or failed to compute.',
      nextAction: 'Re-run accounting outcome lab simulation to produce required outcome data.',
      detailHtmlPath: '/demo/accounting-outcomes',
      detailJsonPath: '/demo/accounting-outcomes.json',
    });
  }

  if (!galleryData) {
    findings.push({
      id: 'unified_gallery_migration_data_missing',
      source: 'unified',
      severity: 'BLOCKER',
      title: 'Missing Gallery Migration Preview Result',
      reason: 'Gallery backup v2 preview result is missing or failed to compute.',
      nextAction: 'Re-run gallery migration preview to generate backup v2 inspection result.',
      detailHtmlPath: '/demo/gallery-migration',
      detailJsonPath: '/demo/gallery-migration.json',
    });
  }

  if (!galleryCommitData || !galleryCommitCompletion) {
    findings.push({
      id: 'unified_gallery_import_data_missing',
      source: 'unified',
      severity: 'BLOCKER',
      title: 'Missing Gallery Import Workflow Result',
      reason: 'Gallery import commit workflow or completion report is missing or failed to compute.',
      nextAction: 'Re-run gallery import commit workflow to generate object store and ledger audit data.',
      detailHtmlPath: '/demo/gallery-import',
      detailJsonPath: '/demo/gallery-import.json',
    });
  }

  // 2. Accounting Subsystem Findings
  if (outcomeLabData) {
    const sections = outcomeLabData.completion.sections;
    for (const [sectionKey, section] of Object.entries(sections)) {
      const snakeSec = camelToSnake(sectionKey);
      for (const checkName of section.missingOrFailedChecks) {
        findings.push({
          id: `accounting_${snakeSec}_${camelToSnake(checkName)}_failed`,
          source: 'accounting',
          severity: 'BLOCKER',
          title: `Accounting Check Failed: ${humanizeName(checkName)}`,
          reason: `Accounting validation check '${checkName}' in section '${humanizeName(sectionKey)}' failed verification.`,
          nextAction: `Re-run accounting comparison after verifying ${humanizeName(checkName).toLowerCase()} criteria are satisfied.`,
          relatedCheck: checkName,
          detailHtmlPath: '/demo/accounting-outcomes',
          detailJsonPath: '/demo/accounting-outcomes.json',
        });
      }
    }

    if (!outcomeLabData.actualResult.restartPersistenceObserved && !sections.migrationResult.missingOrFailedChecks.includes('restart_persistence_observed')) {
      findings.push({
        id: 'accounting_restart_persistence_failed',
        source: 'accounting',
        severity: 'BLOCKER',
        title: 'Accounting Restart Persistence Check Failed',
        reason: 'Accounting SQLite database did not retain ledger rows after reopening.',
        nextAction: 'Re-run accounting migration and ensure SQLite database file path is persistent across process restarts.',
        relatedCheck: 'restart_persistence_observed',
        detailHtmlPath: '/demo/accounting-outcomes',
        detailJsonPath: '/demo/accounting-outcomes.json',
      });
    }

    if (!outcomeLabData.actualResult.committedReplayObserved && !sections.migrationResult.missingOrFailedChecks.includes('committed_replay_idempotent')) {
      findings.push({
        id: 'accounting_replay_failed',
        source: 'accounting',
        severity: 'BLOCKER',
        title: 'Accounting Replay Idempotency Failed',
        reason: 'Re-running accounting migration inserted duplicate ledger rows.',
        nextAction: 'Verify accounting migration unique transaction constraints before re-submitting.',
        relatedCheck: 'committed_replay_idempotent',
        detailHtmlPath: '/demo/accounting-outcomes',
        detailJsonPath: '/demo/accounting-outcomes.json',
      });
    }

    if (!outcomeLabData.actualResult.rollbackAuditVisible && !sections.migrationResult.missingOrFailedChecks.includes('rollback_audit_visible')) {
      findings.push({
        id: 'accounting_rollback_audit_failed',
        source: 'accounting',
        severity: 'BLOCKER',
        title: 'Accounting Rollback Audit Failed',
        reason: 'Accounting rollback audit trail was not recorded in the SQLite database.',
        nextAction: 'Audit accounting transaction logging before executing production rollback.',
        relatedCheck: 'rollback_audit_visible',
        detailHtmlPath: '/demo/accounting-outcomes',
        detailJsonPath: '/demo/accounting-outcomes.json',
      });
    }

    if (
      outcomeLabData.retrainingComparison.mae.classification === 'regressed' &&
      !sections.retrainingResult.missingOrFailedChecks.length
    ) {
      findings.push({
        id: 'accounting_retraining_regressed',
        source: 'accounting',
        severity: 'WARNING',
        title: 'Accounting Retraining Model Performance Regressed',
        reason: 'Retrained exponential smoothing model MAE regressed on holdout dataset compared to original model.',
        nextAction: 'Review retraining hyperparameters and grid search alpha window before updating production model weights.',
        relatedCheck: 'retraining_comparison_valid',
        detailHtmlPath: '/demo/accounting-outcomes',
        detailJsonPath: '/demo/accounting-outcomes.json',
      });
    }
  }

  // 3. Gallery Migration Preview Subsystem Findings
  if (galleryData) {
    if (galleryData.backupVersion !== 2) {
      findings.push({
        id: 'gallery_migration_unsupported_backup_version',
        source: 'gallery-migration',
        severity: 'BLOCKER',
        title: 'Unsupported Gallery Backup Version',
        reason: `Gallery backup declared version is '${galleryData.backupVersion}' but only Backup v2 (2.0) is supported.`,
        nextAction: 'Upgrade source gallery backup format to Backup v2 schema before migration.',
        relatedCheck: 'backup_version_v2',
        detailHtmlPath: '/demo/gallery-migration',
        detailJsonPath: '/demo/gallery-migration.json',
      });
    }

    const sections = galleryData.completion.sections;
    for (const [sectionKey, section] of Object.entries(sections)) {
      const snakeSec = camelToSnake(sectionKey);
      const isReviewOnlySection = sectionKey === 'referenceIntegrity';
      const severity: MigrationReadinessSeverity = isReviewOnlySection ? 'WARNING' : 'BLOCKER';
      for (const checkName of section.failedCheckNames) {
        const fid = `gallery_migration_${snakeSec}_${camelToSnake(checkName)}_failed`;
        if (!findings.some(f => f.id === fid)) {
          findings.push({
            id: fid,
            source: 'gallery-migration',
            severity,
            title: isReviewOnlySection
              ? `Gallery Preview Review Required: ${humanizeName(checkName)}`
              : `Gallery Preview Check Failed: ${humanizeName(checkName)}`,
            reason: `Gallery backup v2 preview check '${checkName}' in section '${humanizeName(sectionKey)}' did not pass verification.`,
            nextAction: isReviewOnlySection
              ? `Review unresolved gallery ${humanizeName(checkName).toLowerCase()} before executing import.`
              : `Review gallery backup manifest and media files to resolve ${humanizeName(checkName).toLowerCase()} failure.`,
            relatedCheck: checkName,
            detailHtmlPath: '/demo/gallery-migration',
            detailJsonPath: '/demo/gallery-migration.json',
          });
        }
      }
    }
  }

  // 4. Gallery Import Subsystem Findings
  if (galleryCommitData && galleryCommitCompletion) {
    if (!galleryCommitData.privacyBoundaryPassed) {
      const fid = 'gallery_import_privacy_boundary_passed_failed';
      if (!findings.some(f => f.id === fid)) {
        findings.push({
          id: fid,
          source: 'gallery-import',
          severity: 'BLOCKER',
          title: 'Gallery Import Privacy Boundary Failed',
          reason: 'Gallery import privacy boundary check failed due to unredacted sensitive metadata or forbidden location fields.',
          nextAction: 'Audit source media metadata scrubbing pipeline to enforce strict privacy boundary before import.',
          relatedCheck: 'privacy_boundary_passed',
          detailHtmlPath: '/demo/gallery-import',
          detailJsonPath: '/demo/gallery-import.json',
        });
      }
    }

    const sections = galleryCommitCompletion.sections;
    for (const [sectionKey, section] of Object.entries(sections)) {
      const snakeSec = camelToSnake(sectionKey);
      for (const checkName of section.failedCheckNames) {
        const fid = `gallery_import_${snakeSec}_${camelToSnake(checkName)}_failed`;
        if (!findings.some(f => f.id === fid)) {
          findings.push({
            id: fid,
            source: 'gallery-import',
            severity: 'BLOCKER',
            title: `Gallery Import Check Failed: ${humanizeName(checkName)}`,
            reason: `Gallery import check '${checkName}' in section '${humanizeName(sectionKey)}' failed privacy or integrity verification.`,
            nextAction: `Re-run gallery import verification after resolving ${humanizeName(checkName).toLowerCase()} issue.`,
            relatedCheck: checkName,
            detailHtmlPath: '/demo/gallery-import',
            detailJsonPath: '/demo/gallery-import.json',
          });
        }
      }
    }
  }

  // Sort findings deterministically
  const sorted = sortFindings(findings);

  const blockerCount = sorted.filter(f => f.severity === 'BLOCKER').length;
  const warningCount = sorted.filter(f => f.severity === 'WARNING').length;
  const infoCount = sorted.filter(f => f.severity === 'INFO').length;

  let decision: MigrationReadinessDecision = 'READY';
  if (blockerCount > 0) {
    decision = 'BLOCKED';
  } else if (warningCount > 0) {
    decision = 'REVIEW_REQUIRED';
  }

  return {
    decision,
    blockerCount,
    warningCount,
    infoCount,
    findings: sorted,
  };
}
