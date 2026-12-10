import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { syntheticGalleryBackupV2 } from '../../test/fixtures/synthetic-gallery-backup-v2.js';
import {
  executeGalleryImportCommit,
  executeGalleryImportRollback,
  type GalleryImportCommitResult,
  type GalleryImportRollbackResult,
} from './commit.js';
import {
  runGalleryMigrationPreview,
  type GalleryMigrationPreviewResult,
} from './preview.js';
import { SqliteGalleryImportRepository } from './repository.js';
import { SqliteGalleryContentStorage } from './storage.js';

export interface SyntheticGalleryCommitWorkflowResult {
  readonly status: 'success';
  readonly sourceHash: string;
  readonly previewResult: GalleryMigrationPreviewResult;
  readonly commitResult: GalleryImportCommitResult;
  readonly restartPersistenceResult: {
    readonly runExistsAfterReopen: boolean;
    readonly mediaCountAfterReopen: number;
    readonly objectRefCountAfterReopen: number;
    readonly objectFilesExistAfterReopen: boolean;
  };
  readonly replayResult: GalleryImportCommitResult;
  readonly rollbackResult: GalleryImportRollbackResult;
  readonly rollbackAuditResult: {
    readonly auditExistsAfterReopen: boolean;
    readonly runStatusAfterReopen: string;
    readonly mediaCountAfterRollbackReopen: number;
  };
  readonly privacyBoundaryPassed: boolean;
  readonly temporaryDbPath: string;
  readonly temporaryObjectRootPath: string;
}

export function executeSyntheticGalleryMigrationCommitWorkflow(
  options: { keepTempFiles?: boolean; tempDirPrefix?: string } = {},
): SyntheticGalleryCommitWorkflowResult {
  const prefix = options.tempDirPrefix ?? `fp2-b020-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
  const baseTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}-`));

  const databaseFilePath = path.join(baseTmpDir, 'gallery-import-ledger.sqlite');
  const objectRootPath = path.join(baseTmpDir, 'object-storage');

  try {
    // 1. Preview
    const previewResult = runGalleryMigrationPreview(syntheticGalleryBackupV2, true);

    // 2. Commit
    const commitResult = executeGalleryImportCommit({
      inputBackup: syntheticGalleryBackupV2,
      databaseFilePath,
      objectRootPath,
      scopeId: 'default-scope',
    });

    // 3. Close & Reopen (Restart Persistence Check)
    let runExistsAfterReopen = false;
    let mediaCountAfterReopen = 0;
    let objectRefCountAfterReopen = 0;
    let objectFilesExistAfterReopen = true;

    {
      const repo = new SqliteGalleryImportRepository(databaseFilePath);
      const storage = new SqliteGalleryContentStorage(objectRootPath);
      try {
        const run = repo.findRunById(commitResult.importRunId);
        runExistsAfterReopen = Boolean(run && run.status === 'committed');
        const media = repo.listMediaByRun(commitResult.importRunId);
        mediaCountAfterReopen = media.length;
        const refs = repo.listObjectReferencesByRun(commitResult.importRunId);
        objectRefCountAfterReopen = refs.length;

        for (const ref of refs) {
          if (!storage.hasObject(ref.contentSha256)) {
            objectFilesExistAfterReopen = false;
            break;
          }
        }
      } finally {
        repo.close();
      }
    }

    // 4. Idempotent Replay
    const replayResult = executeGalleryImportCommit({
      inputBackup: syntheticGalleryBackupV2,
      databaseFilePath,
      objectRootPath,
      scopeId: 'default-scope',
    });

    // 5. Rollback
    const rollbackResult = executeGalleryImportRollback({
      importRunId: commitResult.importRunId,
      databaseFilePath,
      objectRootPath,
    });

    // 6. Close & Reopen (Rollback Audit Verification)
    let auditExistsAfterReopen = false;
    let runStatusAfterReopen = 'unknown';
    let mediaCountAfterRollbackReopen = 0;

    {
      const repo = new SqliteGalleryImportRepository(databaseFilePath);
      try {
        const run = repo.findRunById(commitResult.importRunId);
        if (run) runStatusAfterReopen = run.status;
        const audit = repo.findRollbackAuditByRun(commitResult.importRunId);
        auditExistsAfterReopen = Boolean(audit && audit.auditId === rollbackResult.auditId);
        const media = repo.listMediaByRun(commitResult.importRunId);
        mediaCountAfterRollbackReopen = media.length;
      } finally {
        repo.close();
      }
    }

    // 7. Privacy Boundary Check
    const dbPayloadsJson = fs.readFileSync(databaseFilePath, 'utf8');
    const hasBiometricLeak = dbPayloadsJson.includes('faceDescriptors') || dbPayloadsJson.includes('faceEmbeddings');
    const hasGpsLeak = dbPayloadsJson.includes('exifGps') || dbPayloadsJson.includes('latitude');
    const hasSecretLeak = dbPayloadsJson.includes('secretToken') || dbPayloadsJson.includes('synthetic-secret-token');

    const privacyBoundaryPassed = !hasBiometricLeak && !hasGpsLeak && !hasSecretLeak;

    const result: SyntheticGalleryCommitWorkflowResult = {
      status: 'success',
      sourceHash: previewResult.sourceHash,
      previewResult,
      commitResult,
      restartPersistenceResult: {
        runExistsAfterReopen,
        mediaCountAfterReopen,
        objectRefCountAfterReopen,
        objectFilesExistAfterReopen,
      },
      replayResult,
      rollbackResult,
      rollbackAuditResult: {
        auditExistsAfterReopen,
        runStatusAfterReopen,
        mediaCountAfterRollbackReopen,
      },
      privacyBoundaryPassed,
      temporaryDbPath: databaseFilePath,
      temporaryObjectRootPath: objectRootPath,
    };

    return result;
  } finally {
    if (!options.keepTempFiles) {
      try {
        fs.rmSync(baseTmpDir, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }
  }
}
