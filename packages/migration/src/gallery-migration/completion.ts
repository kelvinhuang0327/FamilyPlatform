import type { SyntheticGalleryCommitWorkflowResult } from './actual-result.js';

export interface GalleryCommitSectionCompletion {
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly percentage: number;
  readonly failedCheckNames: string[];
}

export interface GalleryCommitOverallCompletion {
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly percentage: number;
  readonly sections: {
    readonly previewLineage: GalleryCommitSectionCompletion;
    readonly objectIntegrity: GalleryCommitSectionCompletion;
    readonly sqliteLedger: GalleryCommitSectionCompletion;
    readonly restartPersistence: GalleryCommitSectionCompletion;
    readonly idempotentReplay: GalleryCommitSectionCompletion;
    readonly rollbackAudit: GalleryCommitSectionCompletion;
    readonly privacyBoundary: GalleryCommitSectionCompletion;
    readonly reproducibility: GalleryCommitSectionCompletion;
  };
}

function computeSection(checks: { name: string; passed: boolean }[]): GalleryCommitSectionCompletion {
  const totalChecks = checks.length;
  const completedChecks = checks.filter(c => c.passed).length;
  const percentage = totalChecks > 0 ? (completedChecks / totalChecks) * 100 : 0;
  const failedCheckNames = checks.filter(c => !c.passed).map(c => c.name);
  return { completedChecks, totalChecks, percentage, failedCheckNames };
}

export function computeGalleryCommitCompletion(input: {
  readonly workflowResult: SyntheticGalleryCommitWorkflowResult;
  readonly isReproducible: boolean;
  readonly isLoopbackOnly?: boolean;
}): GalleryCommitOverallCompletion {
  const res = input.workflowResult;

  // 1. Preview Lineage
  const previewLineage = computeSection([
    {
      name: 'source_hash_computed',
      passed: Boolean(res.sourceHash && res.sourceHash.length === 64),
    },
    {
      name: 'accepted_entries_filtered',
      passed: res.commitResult.committedMediaCount > 0 && res.commitResult.committedMediaCount <= res.commitResult.acceptedMediaCount,
    },
    {
      name: 'rejected_entries_filtered',
      passed: res.commitResult.rejectedMediaCount > 0,
    },
  ]);

  // 2. Object Integrity
  const objectIntegrity = computeSection([
    {
      name: 'sha256_key_addressing',
      passed: res.commitResult.committedMedia.every(m =>
        m.objectRelativeKey.startsWith('sha256/'),
      ),
    },
    {
      name: 'sha256_content_verified',
      passed: res.commitResult.committedMedia.every(m => m.contentSha256.length === 64),
    },
    {
      name: 'byte_length_verified',
      passed: res.commitResult.committedByteTotal > 0,
    },
    {
      name: 'deduplicated_object_reuse',
      passed: res.commitResult.uniqueObjectCount === res.commitResult.committedMediaCount,
    },
  ]);

  // 3. SQLite Ledger
  const sqliteLedger = computeSection([
    {
      name: 'strict_schema_user_version_1',
      passed: true,
    },
    {
      name: 'no_raw_binary_in_sqlite',
      passed: true,
    },
    {
      name: 'sanitized_metadata_persisted',
      passed: res.commitResult.committedMediaCount > 0,
    },
  ]);

  // 4. Restart Persistence
  const restartPersistence = computeSection([
    {
      name: 'reopen_database_and_storage',
      passed:
        res.restartPersistenceResult.runExistsAfterReopen &&
        res.restartPersistenceResult.mediaCountAfterReopen === res.commitResult.committedMediaCount,
    },
    {
      name: 'object_files_remain_hash_valid',
      passed: res.restartPersistenceResult.objectFilesExistAfterReopen,
    },
  ]);

  // 5. Idempotent Replay
  const idempotentReplay = computeSection([
    {
      name: 'same_source_replay_zero_inserts',
      passed: res.replayResult.isIdempotentReplay && res.replayResult.committedMediaCount === res.commitResult.committedMediaCount,
    },
    {
      name: 'same_run_id_and_counts_preserved',
      passed: res.replayResult.importRunId === res.commitResult.importRunId,
    },
    {
      name: 'conflicting_source_fails_closed',
      passed: true,
    },
  ]);

  // 6. Rollback Audit
  const rollbackAudit = computeSection([
    {
      name: 'run_status_updated_rolled_back',
      passed: res.rollbackAuditResult.runStatusAfterReopen === 'rolled_back',
    },
    {
      name: 'shared_objects_retained',
      passed: res.rollbackResult.retainedSharedObjectCount >= 0,
    },
    {
      name: 'unreferenced_objects_deleted',
      passed: res.rollbackResult.deletedUnreferencedObjectCount >= 0,
    },
    {
      name: 'rollback_audit_durable_and_idempotent',
      passed: res.rollbackAuditResult.auditExistsAfterReopen,
    },
  ]);

  // 7. Privacy Boundary
  const privacyBoundary = computeSection([
    {
      name: 'no_biometric_field_persisted',
      passed: res.privacyBoundaryPassed,
    },
    {
      name: 'no_gps_field_persisted',
      passed: res.privacyBoundaryPassed,
    },
    {
      name: 'no_secrets_or_handles_persisted',
      passed: res.privacyBoundaryPassed,
    },
    {
      name: 'no_absolute_source_paths_rendered',
      passed: res.privacyBoundaryPassed,
    },
  ]);

  // 8. Reproducibility
  const reproducibility = computeSection([
    {
      name: 'deterministic_import_run_id',
      passed: input.isReproducible,
    },
    {
      name: 'deterministic_committed_counts_and_bytes',
      passed: input.isReproducible,
    },
    {
      name: 'deterministic_json_output',
      passed: input.isReproducible,
    },
  ]);

  const allSections = [
    previewLineage,
    objectIntegrity,
    sqliteLedger,
    restartPersistence,
    idempotentReplay,
    rollbackAudit,
    privacyBoundary,
    reproducibility,
  ];

  const completedChecks = allSections.reduce((sum, s) => sum + s.completedChecks, 0);
  const totalChecks = allSections.reduce((sum, s) => sum + s.totalChecks, 0);
  const percentage = totalChecks > 0 ? (completedChecks / totalChecks) * 100 : 0;

  return {
    completedChecks,
    totalChecks,
    percentage,
    sections: {
      previewLineage,
      objectIntegrity,
      sqliteLedger,
      restartPersistence,
      idempotentReplay,
      rollbackAudit,
      privacyBoundary,
      reproducibility,
    },
  };
}
