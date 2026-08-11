import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

import {
  GalleryImportRepositoryError,
  SqliteGalleryImportRepository,
} from '../src/gallery-migration/repository.js';
import {
  SqliteGalleryContentStorage,
  computeObjectRelativeKey,
} from '../src/gallery-migration/storage.js';

const createRepositoryFixture = () => {
  const directory = path.join('/private/tmp', `fp2-b047-album-repo-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  fs.mkdirSync(directory, { recursive: true });
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const objectRootPath = path.join(directory, 'objects');
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  const storage = new SqliteGalleryContentStorage(objectRootPath);
  const data = Buffer.from('fp2-b047-canonical-media');
  const contentSha256 = createHash('sha256').update(data).digest('hex');
  const object = storage.writeObject({ data, byteLength: data.length, sha256: contentSha256 });
  const now = 1_784_764_800_000;

  repository.transaction(tx => {
    tx.saveRun({
      importRunId: 'run-album-operations',
      sourceBackupHash: 'backup-album-operations',
      scopeId: 'scope-album-operations',
      status: 'committed',
      createdAt: now,
      committedAt: now,
      totalPreviewCount: 1,
      acceptedMediaCount: 1,
      rejectedMediaCount: 0,
      duplicateMediaCount: 0,
      privacyExcludedCount: 0,
      committedMediaCount: 1,
      uniqueObjectCount: 1,
      deduplicatedRefCount: 0,
      committedByteTotal: data.length,
    });
    tx.saveMediaList([{
      importRunId: 'run-album-operations',
      mediaId: 'media-album-operations',
      contentSha256,
      mimeType: 'image/png',
      byteLength: data.length,
      objectRelativeKey: object.relativeKey,
      displayName: 'album-operations.png',
      albumIds: ['legacy-unresolved-album-id'],
      committedAt: now,
    }]);
    tx.saveObjectReferences([{
      contentSha256,
      importRunId: 'run-album-operations',
      mediaId: 'media-album-operations',
      objectRelativeKey: object.relativeKey,
      createdAt: now,
    }]);
  });

  return { directory, databaseFilePath, objectRootPath, repository, contentSha256 };
};

describe('Gallery durable album operations', () => {
  it('supports CRUD, membership, cover validity, duplicate no-op, and deletion invariants', () => {
    const fixture = createRepositoryFixture();
    try {
      assert.deepEqual(fixture.repository.listAlbums(), []);
      const album = fixture.repository.createAlbum({
        id: 'album-operations',
        name: 'Operations Album',
        description: 'A durable test album',
      });
      assert.equal(album.name, 'Operations Album');
      assert.deepEqual(album.mediaIds, []);

      const member = fixture.repository.addMediaToAlbum('album-operations', 'media-album-operations');
      assert.deepEqual(member.mediaIds, ['media-album-operations']);
      const duplicateMember = fixture.repository.addMediaToAlbum('album-operations', 'media-album-operations');
      assert.deepEqual(duplicateMember.mediaIds, ['media-album-operations']);
      assert.deepEqual(fixture.repository.findCommittedMediaById('media-album-operations')?.albumIds, [
        'legacy-unresolved-album-id',
        'album-operations',
      ]);

      const covered = fixture.repository.updateAlbum('album-operations', {
        name: 'Renamed Operations Album',
        coverMediaId: 'media-album-operations',
      });
      assert.equal(covered.name, 'Renamed Operations Album');
      assert.equal(covered.coverMediaId, 'media-album-operations');

      const removed = fixture.repository.removeMediaFromAlbum('album-operations', 'media-album-operations');
      assert.deepEqual(removed.mediaIds, []);
      assert.equal(removed.coverMediaId, undefined);
      assert.deepEqual(fixture.repository.findCommittedMediaById('media-album-operations')?.albumIds, [
        'legacy-unresolved-album-id',
      ]);

      const secondAlbum = fixture.repository.createAlbum({ id: 'album-delete', name: 'Delete Me' });
      fixture.repository.addMediaToAlbum(secondAlbum.id, 'media-album-operations');
      fixture.repository.deleteAlbum(secondAlbum.id);

      assert.equal(fixture.repository.getAlbum('album-delete'), undefined);
      assert.equal(fixture.repository.getAlbum('legacy-unresolved-album-id'), undefined);
      assert.deepEqual(fixture.repository.findCommittedMediaById('media-album-operations')?.albumIds, [
        'legacy-unresolved-album-id',
      ]);
      assert.equal(
        fs.existsSync(path.join(fixture.objectRootPath, computeObjectRelativeKey(fixture.contentSha256))),
        true,
      );
      assert.equal(fixture.repository.findCommittedMediaById('media-album-operations')?.contentSha256, fixture.contentSha256);
    } finally {
      fixture.repository.close();
      fs.rmSync(fixture.directory, { recursive: true, force: true });
    }
  });

  it('rejects invalid IDs and missing entities without creating dangling relations', () => {
    const fixture = createRepositoryFixture();
    try {
      assert.throws(
        () => fixture.repository.createAlbum({ id: '../unsafe', name: 'Unsafe' }),
        GalleryImportRepositoryError,
      );
      assert.throws(
        () => fixture.repository.addMediaToAlbum('missing-album', 'media-album-operations'),
        GalleryImportRepositoryError,
      );
      assert.throws(
        () => fixture.repository.addMediaToAlbum('missing-album', 'missing-media'),
        GalleryImportRepositoryError,
      );

      fixture.repository.createAlbum({ id: 'album-valid', name: 'Valid' });
      assert.throws(
        () => fixture.repository.updateAlbum('album-valid', { coverMediaId: 'media-album-operations' }),
        GalleryImportRepositoryError,
      );
      assert.throws(
        () => fixture.repository.deleteAlbum('missing-album'),
        GalleryImportRepositoryError,
      );
      assert.deepEqual(fixture.repository.findCommittedMediaById('media-album-operations')?.albumIds, [
        'legacy-unresolved-album-id',
      ]);
      assert.deepEqual(fixture.repository.listAlbums().map(album => album.id), ['album-valid']);
    } finally {
      fixture.repository.close();
      fs.rmSync(fixture.directory, { recursive: true, force: true });
    }
  });
});
