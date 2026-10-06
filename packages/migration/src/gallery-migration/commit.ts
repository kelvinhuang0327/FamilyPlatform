import { createHash } from 'node:crypto';
import { readGalleryTag, type GalleryTag } from '../gallery-tags.js';

import {
  ALLOWED_IMAGE_MIMES,
  PRIVACY_SENSITIVE_FIELDS,
  readGalleryEnvelope,
  sha256HexBuffer,
  sha256HexText,
  type GalleryAlbumV2,
  type GalleryPhotoV2,
  type GalleryTagV2,
} from '../family-platform-v2/gallery.js';
import {
  executeGalleryMigrationPreviewSinglePass,
} from './preview.js';
import {
  GalleryImportRepositoryError,
  SqliteGalleryImportRepository,
  type GalleryAlbumMetadata,
  type GalleryAlbumRecord,
  type GalleryCommittedMediaRecord,
  type GalleryImportRunRecord,
  type GalleryObjectReferenceRecord,
  type GalleryRollbackAuditRecord,
} from './repository.js';
import {
  GalleryStorageError,
  SqliteGalleryContentStorage,
  computeObjectRelativeKey,
} from './storage.js';

export class GalleryCommitError extends Error {
  readonly errorCode: string;
  constructor(message: string, errorCode = 'ERR_GALLERY_COMMIT_FAILED') {
    super(message);
    this.name = 'GalleryCommitError';
    this.errorCode = errorCode;
    delete this.stack;
  }
}

const publicError = (message: string, errorCode = 'ERR_GALLERY_COMMIT_FAILED'): GalleryCommitError =>
  new GalleryCommitError(message, errorCode);

export function deriveGalleryImportRunId(
  sourceBackupHash: string,
  scopeId: string,
  acceptedMediaHashes: string[],
): string {
  const payload = `v1:${scopeId}:${sourceBackupHash}:${acceptedMediaHashes.join(',')}`;
  const digest = createHash('sha256').update(payload, 'utf8').digest('hex');
  return `import_run_gallery_v1_${digest}`;
}

interface PreparedGalleryAlbum extends GalleryAlbumMetadata {
  readonly sourcePhotoIds: readonly string[];
}

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

const normalizeImportedTags = (tags: readonly GalleryTagV2[]): GalleryTag[] => tags.flatMap(raw => {
  if (typeof raw !== 'object' || raw === null) return [];
  const legacyParent = typeof raw.lineage === 'object' && raw.lineage !== null ? raw.lineage.parentTagId : undefined;
  if (raw.parentTagId !== undefined && legacyParent !== undefined && raw.parentTagId !== legacyParent) {
    throw publicError('Conflicting Gallery tag parent pointers.', 'ERR_INVALID_TAG_LINEAGE');
  }
  const parentTagId = raw.parentTagId ?? legacyParent;
  const tag = readGalleryTag({ id: raw.id, name: raw.name, parentTagId });
  if (!tag && parentTagId !== undefined) throw publicError('Invalid Gallery tag parent pointer.', 'ERR_INVALID_TAG_LINEAGE');
  return tag ? [tag] : [];
});

const normalizeImportedAlbums = (albums: readonly GalleryAlbumV2[]): PreparedGalleryAlbum[] => {
  const prepared: PreparedGalleryAlbum[] = [];
  const seenIds = new Set<string>();
  for (const album of albums) {
    if (!isNonEmptyString(album.id) || !isNonEmptyString(album.name)) continue;
    const id = album.id.trim();
    if (seenIds.has(id)) continue;
    seenIds.add(id);
    const sourcePhotoIds = Array.isArray(album.photoIds)
      ? Array.from(new Set(album.photoIds.filter(isNonEmptyString).map(value => value.trim())))
      : [];
    const metadata: PreparedGalleryAlbum = {
      id,
      name: album.name.trim(),
      sourcePhotoIds,
      ...(typeof album.description === 'string' && album.description.trim().length > 0
        ? { description: album.description.trim() }
        : {}),
      ...(isNonEmptyString(album.coverPhotoId) ? { coverMediaId: album.coverPhotoId.trim() } : {}),
      ...(typeof album.createdAt === 'number' && Number.isSafeInteger(album.createdAt) && album.createdAt >= 0
        ? { createdAt: album.createdAt }
        : {}),
      ...(typeof album.updatedAt === 'number' && Number.isSafeInteger(album.updatedAt) && album.updatedAt >= 0
        ? { updatedAt: album.updatedAt }
        : {}),
    };
    prepared.push(metadata);
  }
  return prepared;
};

export interface GalleryImportCommitInput {
  readonly inputBackup: unknown;
  readonly databaseFilePath: string;
  readonly objectRootPath: string;
  readonly scopeId?: string;
  readonly externalRequestId?: string;
}

export interface GalleryImportCommitResult {
  readonly status: 'success' | 'failure';
  readonly importRunId: string;
  readonly sourceBackupHash: string;
  readonly scopeId: string;
  readonly totalPreviewCount: number;
  readonly acceptedMediaCount: number;
  readonly rejectedMediaCount: number;
  readonly duplicateMediaCount: number;
  readonly privacyExcludedCount: number;
  readonly committedMediaCount: number;
  readonly committedAlbumCount?: number;
  readonly uniqueObjectCount: number;
  readonly deduplicatedRefCount: number;
  readonly committedByteTotal: number;
  readonly isIdempotentReplay: boolean;
  readonly committedMedia: GalleryCommittedMediaRecord[];
  readonly committedAlbums?: GalleryAlbumRecord[];
  readonly committedAt: number;
}

export interface GalleryImportRollbackInput {
  readonly importRunId: string;
  readonly databaseFilePath: string;
  readonly objectRootPath: string;
}

export interface GalleryImportRollbackResult {
  readonly status: 'success';
  readonly auditId: string;
  readonly importRunId: string;
  readonly removedMediaCount: number;
  readonly retainedSharedObjectCount: number;
  readonly deletedUnreferencedObjectCount: number;
  readonly rolledBackAt: number;
  readonly alreadyRolledBack: boolean;
}

export function executeGalleryImportCommit(
  input: GalleryImportCommitInput,
): GalleryImportCommitResult {
  if (
    typeof input.databaseFilePath !== 'string' ||
    input.databaseFilePath.trim().length === 0 ||
    input.databaseFilePath === ':memory:'
  ) {
    throw publicError('An explicit database file path is required.', 'ERR_INVALID_DATABASE_PATH');
  }

  if (
    typeof input.objectRootPath !== 'string' ||
    input.objectRootPath.trim().length === 0
  ) {
    throw publicError('An explicit object root path is required.', 'ERR_INVALID_OBJECT_ROOT_PATH');
  }

  const repository = new SqliteGalleryImportRepository(input.databaseFilePath);
  const storage = new SqliteGalleryContentStorage(input.objectRootPath);

  try {
    const scopeId = input.scopeId ?? 'default-scope';
    const preview = executeGalleryMigrationPreviewSinglePass(input.inputBackup);

    if (!preview.envelopeResult.ok || !preview.envelopeResult.envelope) {
      throw publicError('Invalid backup envelope structure.', 'ERR_INVALID_BACKUP_ENVELOPE');
    }

    const envelope = preview.envelopeResult.envelope;
    const gallery = envelope.domains.gallery;
    const rawPhotos = Array.isArray(gallery.photos) ? gallery.photos : [];
    const albums = Array.isArray(gallery.albums) ? (gallery.albums as GalleryAlbumV2[]) : [];
    const tags = Array.isArray(gallery.tags) ? (gallery.tags as GalleryTagV2[]) : [];
    const preparedTags = normalizeImportedTags(tags);
    const preparedAlbums = normalizeImportedAlbums(albums);
    const albumMetadata = preparedAlbums.map(({ sourcePhotoIds: _sourcePhotoIds, ...metadata }) => metadata);

    const albumIdsSet = new Set(preparedAlbums.map(album => album.id));
    const tagIdsSet = new Set(preparedTags.map(tag => tag.id));

    // Gather accepted entries strictly matching FP2-B019 preview rules
    const acceptedMediaList: {
      photo: GalleryPhotoV2;
      buffer: Buffer;
      sha256: string;
      validAlbumIds: string[];
      validTagIds: string[];
    }[] = [];

    const seenMediaIds = new Set<string>();
    const acceptedContentHashes = new Set<string>();

    for (const rawPhoto of rawPhotos) {
      if (typeof rawPhoto !== 'object' || rawPhoto === null) continue;
      const photo = rawPhoto as Partial<GalleryPhotoV2> & Record<string, unknown>;

      if (typeof photo.id !== 'string' || photo.id.trim() === '') continue;
      if (seenMediaIds.has(photo.id)) continue;
      seenMediaIds.add(photo.id);

      // Check privacy fields
      let hasPrivacy = false;
      for (const field of PRIVACY_SENSITIVE_FIELDS) {
        if (field in photo && photo[field] !== undefined) {
          hasPrivacy = true;
          break;
        }
      }
      if (hasPrivacy) continue;

      // Check unsafe path
      if (
        typeof photo.filePath === 'string' &&
        (photo.filePath.includes('..') ||
          photo.filePath.includes('\0') ||
          photo.filePath.startsWith('/') ||
          photo.filePath.startsWith('\\') ||
          /^[a-zA-Z]:/.test(photo.filePath))
      ) {
        continue;
      }

      // Check MIME
      if (typeof photo.mimeType !== 'string' || !ALLOWED_IMAGE_MIMES.has(photo.mimeType)) continue;

      // Check Binary Payload & Hashes
      if (typeof photo.data !== 'string' || photo.data.length === 0) continue;
      let buffer: Buffer;
      try {
        buffer = Buffer.from(photo.data, 'base64');
      } catch {
        continue;
      }

      if (typeof photo.byteLength !== 'number' || photo.byteLength !== buffer.length) continue;
      const actualSha256 = sha256HexBuffer(buffer);
      if (typeof photo.sha256 !== 'string' || photo.sha256.toLowerCase() !== actualSha256.toLowerCase()) {
        continue;
      }

      // Check duplicate content hash
      if (acceptedContentHashes.has(actualSha256)) continue;

      acceptedContentHashes.add(actualSha256);

      const validAlbumIdsSet = new Set(
        Array.isArray(photo.albumIds)
          ? photo.albumIds.filter(id => typeof id === 'string' && albumIdsSet.has(id))
          : [],
      );
      for (const album of preparedAlbums) {
        if (album.sourcePhotoIds.includes(photo.id)) validAlbumIdsSet.add(album.id);
      }
      const validAlbumIds = Array.from(validAlbumIdsSet);
      const validTagIds = Array.isArray(photo.tagIds)
        ? photo.tagIds.filter(id => typeof id === 'string' && tagIdsSet.has(id))
        : [];

      acceptedMediaList.push({
        photo: photo as GalleryPhotoV2,
        buffer,
        sha256: actualSha256,
        validAlbumIds,
        validTagIds,
      });
    }

    const acceptedMediaHashes = acceptedMediaList.map(m => m.sha256).sort();
    const importRunId = deriveGalleryImportRunId(preview.sourceHash, scopeId, acceptedMediaHashes);

    // Check if conflicting source replay check is needed for externalRequestId
    if (input.externalRequestId) {
      const existingRunByReq = repository.findRunByExternalRequestId(input.externalRequestId);
      if (existingRunByReq && existingRunByReq.sourceBackupHash !== preview.sourceHash) {
        throw publicError('Conflicting source replay detected for external request.', 'ERR_CONFLICTING_SOURCE_REPLAY');
      }
    }

    // Check for existing run (Idempotent replay)
    const existingRun = repository.findRunById(importRunId);
    if (existingRun && existingRun.status === 'committed') {
      // Backfill metadata once for runs created before tag support. Subsequent replays
      // preserve local moves/deletions and do not resurrect deleted tags.
      if (!repository.hasTagMetadataForRun(importRunId)) {
        repository.transaction(tx => {
          tx.saveTags(preparedTags);
          tx.markTagMetadataForRun(importRunId);
        });
      }
      const committedMedia = repository.listMediaByRun(importRunId);
      const committedAlbums = repository.listAlbums().filter(album => albumMetadata.some(item => item.id === album.id));
      return {
        status: 'success',
        importRunId: existingRun.importRunId,
        sourceBackupHash: existingRun.sourceBackupHash,
        scopeId: existingRun.scopeId,
        totalPreviewCount: existingRun.totalPreviewCount,
        acceptedMediaCount: existingRun.acceptedMediaCount,
        rejectedMediaCount: existingRun.rejectedMediaCount,
        duplicateMediaCount: existingRun.duplicateMediaCount,
        privacyExcludedCount: existingRun.privacyExcludedCount,
        committedMediaCount: existingRun.committedMediaCount,
        committedAlbumCount: committedAlbums.length,
        uniqueObjectCount: existingRun.uniqueObjectCount,
        deduplicatedRefCount: existingRun.deduplicatedRefCount,
        committedByteTotal: existingRun.committedByteTotal,
        isIdempotentReplay: true,
        committedMedia,
        committedAlbums,
        committedAt: existingRun.committedAt,
      };
    }

    const committedAt = Date.now();
    const newlyCreatedObjects: string[] = [];
    const uniqueObjectsSet = new Set<string>();
    let deduplicatedRefCount = 0;
    let committedByteTotal = 0;

    const mediaRecords: GalleryCommittedMediaRecord[] = [];
    const objectRefRecords: GalleryObjectReferenceRecord[] = [];

    // Step 1: Write objects to storage (atomically publish per object)
    try {
      for (const item of acceptedMediaList) {
        const objectResult = storage.writeObject({
          sha256: item.sha256,
          byteLength: item.buffer.length,
          data: item.buffer,
        });

        if (objectResult.isNewObject) {
          newlyCreatedObjects.push(item.sha256);
        } else {
          deduplicatedRefCount++;
        }

        uniqueObjectsSet.add(item.sha256);
        committedByteTotal += item.buffer.length;

        const mediaRecord: GalleryCommittedMediaRecord = {
          importRunId,
          mediaId: item.photo.id,
          contentSha256: item.sha256,
          mimeType: item.photo.mimeType,
          byteLength: item.buffer.length,
          objectRelativeKey: objectResult.relativeKey,
          displayName: typeof item.photo.filePath === 'string' ? item.photo.filePath : undefined,
          albumIds: item.validAlbumIds.length > 0 ? item.validAlbumIds : undefined,
          tagIds: item.validTagIds.length > 0 ? item.validTagIds : undefined,
          sourceCreatedAt: item.photo.createdAt,
          committedAt,
        };
        mediaRecords.push(mediaRecord);

        const refRecord: GalleryObjectReferenceRecord = {
          contentSha256: item.sha256,
          importRunId,
          mediaId: item.photo.id,
          objectRelativeKey: objectResult.relativeKey,
          createdAt: committedAt,
        };
        objectRefRecords.push(refRecord);
      }
    } catch (writeErr) {
      // Clean up newly created objects if storage write failed before SQLite commit
      for (const sha256 of newlyCreatedObjects) {
        try {
          storage.deleteObjectIfUnreferenced(sha256);
        } catch {
          // ignore
        }
      }
      throw writeErr;
    }

    const runRecord: GalleryImportRunRecord = {
      importRunId,
      sourceBackupHash: preview.sourceHash,
      scopeId,
      externalRequestId: input.externalRequestId,
      status: 'committed',
      createdAt: committedAt,
      committedAt,
      totalPreviewCount: preview.totalMediaEntries,
      acceptedMediaCount: preview.acceptedCount,
      rejectedMediaCount: preview.rejectedCount,
      duplicateMediaCount: preview.duplicateCount,
      privacyExcludedCount: preview.privacyExcludedCount,
      committedMediaCount: mediaRecords.length,
      uniqueObjectCount: uniqueObjectsSet.size,
      deduplicatedRefCount,
      committedByteTotal,
    };

    // Step 2: Transactionally save metadata and run record in SQLite
    try {
      repository.transaction(tx => {
        tx.saveRun(runRecord);
        tx.saveMediaList(mediaRecords);
        tx.saveAlbums(albumMetadata);
        tx.saveTags(preparedTags);
        tx.markTagMetadataForRun(importRunId);
        tx.saveObjectReferences(objectRefRecords);
      });
    } catch (dbErr) {
      // Atomicity cleanup: remove ONLY newly created objects from this failed operation
      // when no pre-existing committed record references them
      for (const sha256 of newlyCreatedObjects) {
        const otherRefs = repository.countOtherCommittedReferencesForSha256(sha256, importRunId);
        if (otherRefs === 0) {
          try {
            storage.deleteObjectIfUnreferenced(sha256);
          } catch {
            // ignore
          }
        }
      }
      if (dbErr instanceof GalleryImportRepositoryError) {
        const errorCode = dbErr.message.includes('Conflicting Gallery album identity')
          ? 'ERR_CONFLICTING_ALBUM_IDENTITY'
          : 'ERR_GALLERY_COMMIT_FAILED';
        throw publicError(dbErr.message, errorCode);
      }
      throw dbErr;
    }

    const committedAlbums = repository.listAlbums().filter(album => albumMetadata.some(item => item.id === album.id));
    return {
      status: 'success',
      importRunId,
      sourceBackupHash: preview.sourceHash,
      scopeId,
      totalPreviewCount: preview.totalMediaEntries,
      acceptedMediaCount: preview.acceptedCount,
      rejectedMediaCount: preview.rejectedCount,
      duplicateMediaCount: preview.duplicateCount,
      privacyExcludedCount: preview.privacyExcludedCount,
      committedMediaCount: mediaRecords.length,
      committedAlbumCount: committedAlbums.length,
      uniqueObjectCount: uniqueObjectsSet.size,
      deduplicatedRefCount,
      committedByteTotal,
      isIdempotentReplay: false,
      committedMedia: mediaRecords,
      committedAlbums,
      committedAt,
    };
  } finally {
    repository.close();
  }
}

export function executeGalleryImportRollback(
  input: GalleryImportRollbackInput,
): GalleryImportRollbackResult {
  if (
    typeof input.databaseFilePath !== 'string' ||
    input.databaseFilePath.trim().length === 0 ||
    input.databaseFilePath === ':memory:'
  ) {
    throw publicError('An explicit database file path is required.', 'ERR_INVALID_DATABASE_PATH');
  }

  if (
    typeof input.objectRootPath !== 'string' ||
    input.objectRootPath.trim().length === 0
  ) {
    throw publicError('An explicit object root path is required.', 'ERR_INVALID_OBJECT_ROOT_PATH');
  }

  const repository = new SqliteGalleryImportRepository(input.databaseFilePath);
  const storage = new SqliteGalleryContentStorage(input.objectRootPath);

  try {
    const run = repository.findRunById(input.importRunId);
    if (!run) {
      throw publicError(`Gallery import run ${input.importRunId} not found.`, 'ERR_IMPORT_RUN_NOT_FOUND');
    }

    // Check if already rolled back (Idempotent rollback)
    if (run.status === 'rolled_back') {
      const existingAudit = repository.findRollbackAuditByRun(input.importRunId);
      if (existingAudit) {
        return {
          status: 'success',
          auditId: existingAudit.auditId,
          importRunId: existingAudit.importRunId,
          removedMediaCount: existingAudit.removedMediaCount,
          retainedSharedObjectCount: existingAudit.retainedSharedObjectCount,
          deletedUnreferencedObjectCount: existingAudit.deletedUnreferencedObjectCount,
          rolledBackAt: existingAudit.rolledBackAt,
          alreadyRolledBack: true,
        };
      }
    }

    const objectRefs = repository.listObjectReferencesByRun(input.importRunId);
    const mediaList = repository.listMediaByRun(input.importRunId);

    // Group object references by SHA-256
    const sha256Set = new Set<string>();
    for (const ref of objectRefs) {
      sha256Set.add(ref.contentSha256);
    }

    let retainedSharedObjectCount = 0;
    let deletedUnreferencedObjectCount = 0;

    for (const sha256 of sha256Set) {
      const otherRefsCount = repository.countOtherCommittedReferencesForSha256(sha256, input.importRunId);
      if (otherRefsCount > 0) {
        retainedSharedObjectCount++;
      } else {
        const deleted = storage.deleteObjectIfUnreferenced(sha256);
        if (deleted) {
          deletedUnreferencedObjectCount++;
        }
      }
    }

    const rolledBackAt = Date.now();
    const auditId = `rollback_audit_${input.importRunId}_${rolledBackAt}`;

    const auditRecord: GalleryRollbackAuditRecord = {
      auditId,
      importRunId: input.importRunId,
      removedMediaCount: mediaList.length,
      retainedSharedObjectCount,
      deletedUnreferencedObjectCount,
      rolledBackAt,
    };

    repository.transaction(tx => {
      tx.updateRunStatus(input.importRunId, 'rolled_back');
      tx.removeMediaByRun(input.importRunId);
      tx.removeObjectReferencesByRun(input.importRunId);
      tx.saveRollbackAudit(auditRecord);
    });

    return {
      status: 'success',
      auditId,
      importRunId: input.importRunId,
      removedMediaCount: mediaList.length,
      retainedSharedObjectCount,
      deletedUnreferencedObjectCount,
      rolledBackAt,
      alreadyRolledBack: false,
    };
  } finally {
    repository.close();
  }
}
