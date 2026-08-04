import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  evaluateGalleryReferenceIntegrity,
  type GalleryReferenceIntegrityResult,
} from '../src/gallery-migration/reference-integrity.js';

describe('Gallery Reference Integrity Evaluator', () => {
  test('1. Valid album and tag references resolve successfully', () => {
    const albums = [
      { id: 'album-1', name: 'Album One' },
      { id: 'album-2', name: 'Album Two' },
    ];
    const tags = [
      { id: 'tag-1', name: 'Tag One' },
      { id: 'tag-2', name: 'Tag Two' },
    ];
    const photos = [
      { id: 'photo-1', albumIds: ['album-1'], tagIds: ['tag-1', 'tag-2'] },
      { id: 'photo-2', albumIds: ['album-2'], tagIds: ['tag-2'] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, true);
    assert.equal(result.tagReferencesResolved, true);
    assert.equal(result.unresolvedAlbumReferences.length, 0);
    assert.equal(result.unresolvedTagReferences.length, 0);
    assert.equal(result.duplicateAlbumIds.length, 0);
    assert.equal(result.duplicateTagIds.length, 0);
  });

  test('2. Missing album target fails closed with MISSING_TARGET reason', () => {
    const albums = [{ id: 'album-1', name: 'Album One' }];
    const tags: any[] = [];
    const photos = [
      { id: 'photo-1', albumIds: ['album-1', 'album-missing'] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, false);
    assert.equal(result.unresolvedAlbumReferences.length, 1);

    const unresolved = result.unresolvedAlbumReferences[0]!;
    assert.equal(unresolved.mediaId, 'photo-1');
    assert.equal(unresolved.referenceId, 'album-missing');
    assert.equal(unresolved.reason, 'MISSING_TARGET');
  });

  test('3. Missing tag target fails closed with MISSING_TARGET reason', () => {
    const albums: any[] = [];
    const tags = [{ id: 'tag-1', name: 'Tag One' }];
    const photos = [
      { id: 'photo-1', tagIds: ['tag-missing'] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.tagReferencesResolved, false);
    assert.equal(result.unresolvedTagReferences.length, 1);

    const unresolved = result.unresolvedTagReferences[0]!;
    assert.equal(unresolved.mediaId, 'photo-1');
    assert.equal(unresolved.referenceId, 'tag-missing');
    assert.equal(unresolved.reason, 'MISSING_TARGET');
  });

  test('4. Duplicate album ID fails closed with AMBIGUOUS_TARGET reason when referenced', () => {
    const albums = [
      { id: 'album-dup', name: 'First Copy' },
      { id: 'album-dup', name: 'Second Copy' },
    ];
    const tags: any[] = [];
    const photos = [{ id: 'photo-1', albumIds: ['album-dup'] }];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, false);
    assert.deepEqual(result.duplicateAlbumIds, ['album-dup']);
    assert.equal(result.unresolvedAlbumReferences.length, 1);

    const unresolved = result.unresolvedAlbumReferences[0]!;
    assert.equal(unresolved.mediaId, 'photo-1');
    assert.equal(unresolved.referenceId, 'album-dup');
    assert.equal(unresolved.reason, 'AMBIGUOUS_TARGET');
  });

  test('5. Duplicate tag ID fails closed with AMBIGUOUS_TARGET reason when referenced', () => {
    const albums: any[] = [];
    const tags = [
      { id: 'tag-dup', name: 'First Tag' },
      { id: 'tag-dup', name: 'Second Tag' },
    ];
    const photos = [{ id: 'photo-1', tagIds: ['tag-dup'] }];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.tagReferencesResolved, false);
    assert.deepEqual(result.duplicateTagIds, ['tag-dup']);
    assert.equal(result.unresolvedTagReferences.length, 1);

    const unresolved = result.unresolvedTagReferences[0]!;
    assert.equal(unresolved.mediaId, 'photo-1');
    assert.equal(unresolved.referenceId, 'tag-dup');
    assert.equal(unresolved.reason, 'AMBIGUOUS_TARGET');
  });

  test('6. Blank or malformed reference IDs fail closed with MALFORMED_REFERENCE', () => {
    const albums = [{ id: 'album-1', name: 'Album One' }];
    const tags = [{ id: 'tag-1', name: 'Tag One' }];
    const photos = [
      { id: 'photo-1', albumIds: ['   ', 'album-1'], tagIds: [123 as any, ''] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, false);
    assert.equal(result.tagReferencesResolved, false);

    assert.equal(result.unresolvedAlbumReferences.length, 1);
    assert.equal(result.unresolvedAlbumReferences[0]!.reason, 'MALFORMED_REFERENCE');

    assert.equal(result.unresolvedTagReferences.length, 2);
    assert.equal(result.unresolvedTagReferences[0]!.reason, 'MALFORMED_REFERENCE');
    assert.equal(result.unresolvedTagReferences[1]!.reason, 'MALFORMED_REFERENCE');
  });

  test('7. One valid and one invalid reference on the same media record', () => {
    const albums = [{ id: 'album-1', name: 'Album One' }];
    const tags = [{ id: 'tag-1', name: 'Tag One' }];
    const photos = [
      { id: 'photo-1', albumIds: ['album-1', 'album-missing'], tagIds: ['tag-1', 'tag-missing'] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, false);
    assert.equal(result.tagReferencesResolved, false);
    assert.equal(result.unresolvedAlbumReferences.length, 1);
    assert.equal(result.unresolvedAlbumReferences[0]!.referenceId, 'album-missing');
    assert.equal(result.unresolvedTagReferences.length, 1);
    assert.equal(result.unresolvedTagReferences[0]!.referenceId, 'tag-missing');
  });

  test('8. Duplicate same-target tag or album reference on same media is handled deterministically', () => {
    const albums = [{ id: 'album-1', name: 'Album One' }];
    const tags = [{ id: 'tag-1', name: 'Tag One' }];
    const photos = [
      { id: 'photo-1', albumIds: ['album-1', 'album-1'], tagIds: ['tag-1', 'tag-1'] },
    ];

    const result = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(result.albumReferencesResolved, true);
    assert.equal(result.tagReferencesResolved, true);
  });

  test('9. Different input construction order produces identical deterministic output', () => {
    const albums1 = [
      { id: 'album-a', name: 'A' },
      { id: 'album-b', name: 'B' },
    ];
    const albums2 = [
      { id: 'album-b', name: 'B' },
      { id: 'album-a', name: 'A' },
    ];

    const photos1 = [
      { id: 'photo-2', albumIds: ['album-missing-2'] },
      { id: 'photo-1', albumIds: ['album-missing-1'] },
    ];
    const photos2 = [
      { id: 'photo-1', albumIds: ['album-missing-1'] },
      { id: 'photo-2', albumIds: ['album-missing-2'] },
    ];

    const res1 = evaluateGalleryReferenceIntegrity(albums1, [], photos1);
    const res2 = evaluateGalleryReferenceIntegrity(albums2, [], photos2);

    assert.deepEqual(res1, res2);
    assert.equal(res1.unresolvedAlbumReferences[0]!.mediaId, 'photo-1');
    assert.equal(res1.unresolvedAlbumReferences[1]!.mediaId, 'photo-2');
  });

  test('10. Immutability check: source inputs remain unchanged after evaluation', () => {
    const albums = Object.freeze([{ id: 'album-1', name: 'Album One' }]);
    const tags = Object.freeze([{ id: 'tag-1', name: 'Tag One' }]);
    const photos = Object.freeze([
      Object.freeze({ id: 'photo-1', albumIds: Object.freeze(['album-1']) }),
    ]);

    const res = evaluateGalleryReferenceIntegrity(albums, tags, photos);
    assert.equal(res.albumReferencesResolved, true);
    assert.equal(res.tagReferencesResolved, true);
    assert.equal(Object.isFrozen(res), true);
    assert.equal(Object.isFrozen(res.unresolvedAlbumReferences), true);
    assert.equal(Object.isFrozen(res.unresolvedTagReferences), true);
    assert.equal(Object.isFrozen(res.duplicateAlbumIds), true);
    assert.equal(Object.isFrozen(res.duplicateTagIds), true);
  });
});
