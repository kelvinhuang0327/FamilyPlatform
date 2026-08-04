import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { syntheticGalleryBackupV2 } from './fixtures/synthetic-gallery-backup-v2.js';
import {
  executeGalleryImportCommit,
  executeGalleryImportRollback,
  deriveGalleryImportRunId,
  GalleryCommitError,
} from '../src/gallery-migration/commit.js';
import { SqliteGalleryImportRepository } from '../src/gallery-migration/repository.js';
import { SqliteGalleryContentStorage } from '../src/gallery-migration/storage.js';

describe('Gallery Import Commit Workflow', () => {
  it('commits accepted entries only and ignores rejected, duplicate, and privacy entries', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-commit-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'ledger.sqlite');
    const objectRoot = path.join(tmpDir, 'objects');

    try {
      const result = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });

      assert.equal(result.status, 'success');
      assert.equal(result.acceptedMediaCount, 5);
      assert.equal(result.committedMediaCount, 4);
      assert.equal(result.rejectedMediaCount, 3);
      assert.equal(result.duplicateMediaCount, 2);
      assert.equal(result.privacyExcludedCount >= 1, true);
      assert.equal(result.isIdempotentReplay, false);

      // Verify privacy sensitive fields are NOT in committed media list
      for (const item of result.committedMedia) {
        assert.equal('faceDescriptors' in item, false);
        assert.equal('exifGps' in item, false);
        assert.equal('secretToken' in item, false);
        assert.equal('absolutePath' in item, false);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('computes deterministic import identity for same source & scope', () => {
    const runId1 = deriveGalleryImportRunId('hash123', 'scopeA', ['shaA', 'shaB']);
    const runId2 = deriveGalleryImportRunId('hash123', 'scopeA', ['shaA', 'shaB']);
    const runIdDiffScope = deriveGalleryImportRunId('hash123', 'scopeB', ['shaA', 'shaB']);

    assert.equal(runId1, runId2);
    assert.notEqual(runId1, runIdDiffScope);
  });

  it('performs same-source idempotent replay with zero additional inserts', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-replay-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'ledger.sqlite');
    const objectRoot = path.join(tmpDir, 'objects');

    try {
      const res1 = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });
      assert.equal(res1.isIdempotentReplay, false);

      const res2 = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });
      assert.equal(res2.isIdempotentReplay, true);
      assert.equal(res1.importRunId, res2.importRunId);
      assert.equal(res1.committedMediaCount, res2.committedMediaCount);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed on conflicting-source replay with externalRequestId', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-conflict-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'ledger.sqlite');
    const objectRoot = path.join(tmpDir, 'objects');

    try {
      executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
        externalRequestId: 'req-1',
      });

      // Different backup content with same request ID fails closed
      const modifiedBackup = JSON.parse(JSON.stringify(syntheticGalleryBackupV2));
      modifiedBackup.domains.gallery.photos.pop();

      assert.throws(
        () =>
          executeGalleryImportCommit({
            inputBackup: modifiedBackup,
            databaseFilePath: dbPath,
            objectRootPath: objectRoot,
            externalRequestId: 'req-1',
          }),
        GalleryCommitError,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports restart persistence and rollback audit', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-restart-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'ledger.sqlite');
    const objectRoot = path.join(tmpDir, 'objects');

    try {
      const commitRes = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });

      // Verify close & reopen
      {
        const repo = new SqliteGalleryImportRepository(dbPath);
        const run = repo.findRunById(commitRes.importRunId);
        assert.equal(run?.status, 'committed');
        repo.close();
      }

      // Perform rollback
      const rollbackRes = executeGalleryImportRollback({
        importRunId: commitRes.importRunId,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });
      assert.equal(rollbackRes.status, 'success');
      assert.equal(rollbackRes.removedMediaCount, 4);

      // Verify rollback survives reopen
      {
        const repo = new SqliteGalleryImportRepository(dbPath);
        const run = repo.findRunById(commitRes.importRunId);
        assert.equal(run?.status, 'rolled_back');
        const audit = repo.findRollbackAuditByRun(commitRes.importRunId);
        assert.equal(audit?.auditId, rollbackRes.auditId);
        repo.close();
      }

      // Idempotent rollback
      const rollbackRes2 = executeGalleryImportRollback({
        importRunId: commitRes.importRunId,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });
      assert.equal(rollbackRes2.alreadyRolledBack, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('retains shared objects during rollback if another run references them', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-shared-obj-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'ledger.sqlite');
    const objectRoot = path.join(tmpDir, 'objects');

    try {
      const res1 = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
        scopeId: 'scope-1',
      });

      const res2 = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
        scopeId: 'scope-2',
      });

      // Rollback run 1
      const rollbackRes1 = executeGalleryImportRollback({
        importRunId: res1.importRunId,
        databaseFilePath: dbPath,
        objectRootPath: objectRoot,
      });

      // Run 2 still references the objects, so retainedSharedObjectCount > 0, deletedUnreferencedObjectCount = 0
      assert.equal(rollbackRes1.retainedSharedObjectCount, 4);
      assert.equal(rollbackRes1.deletedUnreferencedObjectCount, 0);

      // Objects still exist physically on disk
      const storage = new SqliteGalleryContentStorage(objectRoot);
      for (const item of res1.committedMedia) {
        assert.equal(storage.hasObject(item.contentSha256), true);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
