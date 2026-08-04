import { createHash } from 'node:crypto';
import { deepStrictEqual, equal, match, notEqual, ok } from 'node:assert';
import { describe, test } from 'node:test';
import {
  readGalleryEnvelope,
  renderGalleryMigrationHtml,
  runGalleryMigrationPreview,
} from '../src/index.js';
import { syntheticGalleryBackupV2 } from './fixtures/synthetic-gallery-backup-v2.js';

describe('Gallery Migration Preview', () => {
  test('1. exact Backup v2 version acceptance', () => {
    const envelopeRes = readGalleryEnvelope(syntheticGalleryBackupV2);
    equal(envelopeRes.ok, true);
    equal(envelopeRes.envelope?.version, 2);
    equal(envelopeRes.envelope?.format, 'family-platform-local-backup');
  });

  test('2. unsupported-version rejection', () => {
    const badBackup = { ...structuredClone(syntheticGalleryBackupV2), version: 99 };
    const preview = runGalleryMigrationPreview(badBackup);
    equal(preview.status, 'failure');
    equal(preview.rejectedCount, 1);
    equal(preview.rejectionReasons.INVALID_BACKUP_VERSION, 1);
  });

  test('3. stable source hashing', () => {
    const preview1 = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    const preview2 = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    equal(preview1.sourceHash, preview2.sourceHash);
    equal(typeof preview1.sourceHash, 'string');
    equal(preview1.sourceHash.length, 64);
  });

  test('4. valid media acceptance', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    equal(preview.status, 'success');
    ok(preview.acceptedCount >= 2);
    ok(preview.acceptedByteTotal > 0);
  });

  test('5. SHA mismatch rejection', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok((preview.rejectionReasons.SHA256_MISMATCH ?? 0) >= 1);
  });

  test('6. byte-length mismatch rejection', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok((preview.rejectionReasons.BYTE_LENGTH_MISMATCH ?? 0) >= 1);
  });

  test('7. unsupported MIME rejection', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok((preview.rejectionReasons.UNSUPPORTED_MIME_TYPE ?? 0) >= 1);
  });

  test('8. duplicate ID classification', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok((preview.rejectionReasons.DUPLICATE_MEDIA_ID ?? 0) >= 1);
    ok(preview.duplicateCount >= 2);
  });

  test('9. duplicate content-hash classification', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok((preview.rejectionReasons.DUPLICATE_CONTENT_HASH ?? 0) >= 1);
  });

  test('10. broken album reference on invalid input', () => {
    const badBackup = structuredClone(syntheticGalleryBackupV2);
    const buf = Buffer.from('synthetic-image-payload-bad-album-test', 'utf8');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    badBackup.domains.gallery.photos.push({
      id: 'photo-bad-album',
      mimeType: 'image/png',
      byteLength: buf.length,
      sha256,
      data: buf.toString('base64'),
      albumIds: ['non-existent-album-id'],
    } as any);

    const preview = runGalleryMigrationPreview(badBackup);
    ok(preview.unresolvedAlbumRefCount >= 1);
    ok((preview.rejectionReasons.UNRESOLVED_ALBUM_REFERENCE ?? 0) >= 1);
  });

  test('11. broken tag reference on invalid input', () => {
    const badBackup = structuredClone(syntheticGalleryBackupV2);
    const buf = Buffer.from('synthetic-image-payload-bad-tag-test', 'utf8');
    const sha256 = createHash('sha256').update(buf).digest('hex');
    badBackup.domains.gallery.photos.push({
      id: 'photo-bad-tag',
      mimeType: 'image/png',
      byteLength: buf.length,
      sha256,
      data: buf.toString('base64'),
      tagIds: ['non-existent-tag-id'],
    } as any);

    const preview = runGalleryMigrationPreview(badBackup);
    ok(preview.unresolvedTagRefCount >= 1);
    ok((preview.rejectionReasons.UNRESOLVED_TAG_REFERENCE ?? 0) >= 1);
  });

  test('10b. syntheticGalleryBackupV2 resolves all album and tag references', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    equal(preview.unresolvedAlbumRefCount, 0);
    equal(preview.unresolvedTagRefCount, 0);
    equal(preview.completion.sections.referenceIntegrity.completedChecks, 2);
    equal(preview.completion.sections.referenceIntegrity.failedCheckNames.length, 0);
  });

  test('12. privacy-field exclusion and redaction', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok(preview.privacyExcludedCount >= 4);

    const html = renderGalleryMigrationHtml(preview);
    const jsonStr = JSON.stringify(preview);

    // Verify raw sensitive values are not present in HTML or JSON
    equal(html.includes('0.123'), false);
    equal(html.includes('37.7749'), false);
    equal(html.includes('synthetic-secret-token-do-not-expose'), false);
    equal(html.includes('/private/tmp/synthetic-photo.png'), false);

    equal(jsonStr.includes('0.123'), false);
    equal(jsonStr.includes('37.7749'), false);
    equal(jsonStr.includes('synthetic-secret-token-do-not-expose'), false);
    equal(jsonStr.includes('/private/tmp/synthetic-photo.png'), false);
  });

  test('13. deterministic reason codes', () => {
    const preview1 = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    const preview2 = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    deepStrictEqual(preview1.rejectionReasons, preview2.rejectionReasons);
  });

  test('14. check-derived completion', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    ok(typeof preview.completion.percentage === 'number');
    ok(preview.completion.totalChecks > 0);
    equal(
      preview.completion.completedChecks,
      preview.completion.sections.sourceContract.completedChecks +
        preview.completion.sections.binaryIntegrity.completedChecks +
        preview.completion.sections.referenceIntegrity.completedChecks +
        preview.completion.sections.privacyBoundary.completedChecks +
        preview.completion.sections.reproducibility.completedChecks,
    );
  });

  test('15. HTML/JSON substantive parity', () => {
    const preview = runGalleryMigrationPreview(syntheticGalleryBackupV2);
    const html = renderGalleryMigrationHtml(preview);

    match(html, /Synthetic Gallery Migration Preview/);
    match(html, new RegExp(`v${preview.backupVersion}`));
    match(html, new RegExp(String(preview.acceptedCount)));
    match(html, new RegExp(String(preview.rejectedCount)));
    match(html, new RegExp(String(preview.duplicateCount)));
    match(html, new RegExp(String(preview.privacyExcludedCount)));
  });
});
