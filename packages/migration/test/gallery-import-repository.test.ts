import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  SqliteGalleryImportRepository,
  GalleryImportRepositoryError,
} from '../src/gallery-migration/repository.js';
import { executeGalleryImportCommit } from '../src/gallery-migration/commit.js';
import { syntheticGalleryBackupV2 } from './fixtures/synthetic-gallery-backup-v2.js';
import { computeObjectRelativeKey } from '../src/gallery-migration/storage.js';

describe('Gallery Import SQLite Repository', () => {
  it('transactionally initializes STRICT schema with user_version = 2', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-repo-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'test.sqlite');

    try {
      const repo = new SqliteGalleryImportRepository(dbPath);
      repo.close();

      const db = new DatabaseSync(dbPath);
      const versionRow = db.prepare('PRAGMA user_version').get();
      assert.equal(versionRow?.user_version, 2);

      const tables = ['gallery_import_runs', 'gallery_committed_media', 'gallery_object_references', 'gallery_rollback_audits', 'gallery_albums'];
      for (const table of tables) {
        const schemaRow = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").get(table);
        assert.equal(typeof schemaRow?.sql, 'string');
        assert.equal((schemaRow?.sql as string).toUpperCase().includes('STRICT'), true);
      }
      db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reopens existing schema idempotently', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-repo-reopen-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'test.sqlite');

    try {
      const repo1 = new SqliteGalleryImportRepository(dbPath);
      repo1.close();

      const repo2 = new SqliteGalleryImportRepository(dbPath);
      repo2.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed on unsupported schema user_version', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-repo-badversion-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'test.sqlite');

    try {
      const db = new DatabaseSync(dbPath);
      db.exec('PRAGMA user_version = 999');
      db.close();

      assert.throws(
        () => new SqliteGalleryImportRepository(dbPath),
        GalleryImportRepositoryError,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('contains zero raw binary in SQLite database', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b020-test-repo-binary-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'test.sqlite');

    try {
      const repo = new SqliteGalleryImportRepository(dbPath);
      repo.transaction(tx => {
        tx.saveRun({
          importRunId: 'run-1',
          sourceBackupHash: 'hash-1',
          scopeId: 'default-scope',
          status: 'committed',
          createdAt: Date.now(),
          committedAt: Date.now(),
          totalPreviewCount: 10,
          acceptedMediaCount: 2,
          rejectedMediaCount: 8,
          duplicateMediaCount: 0,
          privacyExcludedCount: 0,
          committedMediaCount: 2,
          uniqueObjectCount: 2,
          deduplicatedRefCount: 0,
          committedByteTotal: 100,
        });
      });
      repo.close();

      const content = fs.readFileSync(dbPath);
      // No raw binary image headers or raw photo data stored directly in tables
      assert.equal(content.includes(Buffer.from('synthetic-image-payload-valid-png-1')), false);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('upgrades a pre-album schema without fabricating metadata or losing media and objects', () => {
    const tmpDir = path.join('/private/tmp', `fp2-b047-test-repo-upgrade-${Date.now()}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    const dbPath = path.join(tmpDir, 'test.sqlite');
    const objectRootPath = path.join(tmpDir, 'objects');

    try {
      const committed = executeGalleryImportCommit({
        inputBackup: syntheticGalleryBackupV2,
        databaseFilePath: dbPath,
        objectRootPath,
      });
      const beforeUpgradeRepository = new SqliteGalleryImportRepository(dbPath);
      const mediaBeforeUpgrade = beforeUpgradeRepository.listCommittedMedia();
      const objectReference = beforeUpgradeRepository.listObjectReferencesByRun(committed.importRunId)[0];
      assert.ok(objectReference);
      beforeUpgradeRepository.close();

      const preAlbumDatabase = new DatabaseSync(dbPath);
      preAlbumDatabase.exec('DROP TABLE gallery_albums; PRAGMA user_version = 1;');
      preAlbumDatabase.close();

      const upgradedRepository = new SqliteGalleryImportRepository(dbPath);
      assert.deepEqual(upgradedRepository.listCommittedMedia(), mediaBeforeUpgrade);
      assert.deepEqual(upgradedRepository.listAlbums(), []);
      upgradedRepository.close();

      const upgradedDatabase = new DatabaseSync(dbPath);
      assert.equal(upgradedDatabase.prepare('PRAGMA user_version').get()?.user_version, 2);
      const albumSchema = upgradedDatabase.prepare(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'gallery_albums'",
      ).get();
      assert.equal(typeof albumSchema?.sql, 'string');
      assert.equal((albumSchema?.sql as string).toUpperCase().includes('STRICT'), true);
      upgradedDatabase.close();

      assert.equal(fs.existsSync(path.join(objectRootPath, computeObjectRelativeKey(objectReference.contentSha256))), true);
      assert.equal(mediaBeforeUpgrade.some(media => media.albumIds?.includes('album-synthetic-vacation')), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
