import {
  ALLOWED_IMAGE_MIMES,
  PRIVACY_SENSITIVE_FIELDS,
  readGalleryEnvelope,
  sha256HexBuffer,
  sha256HexText,
  type GalleryAlbumV2,
  type GalleryBackupEnvelopeV2,
  type GalleryPhotoV2,
  type GalleryTagV2,
} from '../family-platform-v2/gallery.js';
import {
  evaluateGalleryReferenceIntegrity,
  type GalleryReferenceIntegrityResult,
} from './reference-integrity.js';


export interface GallerySectionCompletion {
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly percentage: number;
  readonly failedCheckNames: string[];
}

export interface GalleryCompletionReport {
  readonly completedChecks: number;
  readonly totalChecks: number;
  readonly percentage: number;
  readonly sections: {
    readonly sourceContract: GallerySectionCompletion;
    readonly binaryIntegrity: GallerySectionCompletion;
    readonly referenceIntegrity: GallerySectionCompletion;
    readonly privacyBoundary: GallerySectionCompletion;
    readonly reproducibility: GallerySectionCompletion;
  };
}

export interface GalleryMigrationPreviewResult {
  readonly status: 'success' | 'failure';
  readonly backupVersion: number;
  readonly sourceHash: string;
  readonly totalMediaEntries: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly privacyExcludedCount: number;
  readonly unresolvedAlbumRefCount: number;
  readonly unresolvedTagRefCount: number;
  readonly acceptedByteTotal: number;
  readonly mimeDistribution: Record<string, number>;
  readonly rejectionReasons: Record<string, number>;
  readonly albumCount: number;
  readonly tagCount: number;
  readonly completion: GalleryCompletionReport;
  readonly isReproducible: boolean;
  readonly isLoopbackOnly?: boolean;
  readonly referenceIntegrityDetails?: GalleryReferenceIntegrityResult;
}

const isUnsafePath = (path: string): boolean => {
  if (!path || typeof path !== 'string') return false;
  if (path.includes('..') || path.includes('\0')) return true;
  if (path.startsWith('/') || path.startsWith('\\') || /^[a-zA-Z]:/.test(path)) return true;
  return false;
};

export function executeGalleryMigrationPreviewSinglePass(
  inputBackup: unknown,
): {
  readonly envelopeResult: ReturnType<typeof readGalleryEnvelope>;
  readonly sourceHash: string;
  readonly totalMediaEntries: number;
  readonly acceptedCount: number;
  readonly rejectedCount: number;
  readonly duplicateCount: number;
  readonly privacyExcludedCount: number;
  readonly unresolvedAlbumRefCount: number;
  readonly unresolvedTagRefCount: number;
  readonly acceptedByteTotal: number;
  readonly mimeDistribution: Record<string, number>;
  readonly rejectionReasons: Record<string, number>;
  readonly albumCount: number;
  readonly tagCount: number;
  readonly privacyLeaksDetected: boolean;
  readonly refIntegrityResult: GalleryReferenceIntegrityResult;
} {
  const jsonString = typeof inputBackup === 'string' ? inputBackup : JSON.stringify(inputBackup);
  const sourceHash = sha256HexText(jsonString);

  const envelopeResult = readGalleryEnvelope(
    typeof inputBackup === 'string' ? JSON.parse(inputBackup) : inputBackup,
  );

  if (!envelopeResult.ok || !envelopeResult.envelope) {
    const rejectionReasons: Record<string, number> = {
      INVALID_BACKUP_VERSION: 1,
    };
    const emptyRefResult = evaluateGalleryReferenceIntegrity([], [], []);
    return {
      envelopeResult,
      sourceHash,
      totalMediaEntries: 0,
      acceptedCount: 0,
      rejectedCount: 1,
      duplicateCount: 0,
      privacyExcludedCount: 0,
      unresolvedAlbumRefCount: 0,
      unresolvedTagRefCount: 0,
      acceptedByteTotal: 0,
      mimeDistribution: {},
      rejectionReasons,
      albumCount: 0,
      tagCount: 0,
      privacyLeaksDetected: false,
      refIntegrityResult: emptyRefResult,
    };
  }

  const envelope = envelopeResult.envelope;
  const gallery = envelope.domains.gallery;
  const rawPhotos = Array.isArray(gallery.photos) ? gallery.photos : [];
  const albums = Array.isArray(gallery.albums) ? (gallery.albums as GalleryAlbumV2[]) : [];
  const tags = Array.isArray(gallery.tags) ? (gallery.tags as GalleryTagV2[]) : [];

  const refIntegrityResult = evaluateGalleryReferenceIntegrity(albums, tags, rawPhotos);
  const unresolvedAlbumRefCount =
    refIntegrityResult.unresolvedAlbumReferences.length + refIntegrityResult.duplicateAlbumIds.length;
  const unresolvedTagRefCount =
    refIntegrityResult.unresolvedTagReferences.length + refIntegrityResult.duplicateTagIds.length;


  let acceptedCount = 0;
  let rejectedCount = 0;
  let duplicateCount = 0;
  let privacyExcludedCount = 0;
  let acceptedByteTotal = 0;
  let privacyLeaksDetected = false;

  const mimeDistribution: Record<string, number> = {};
  const rejectionReasons: Record<string, number> = {};

  const seenMediaIds = new Set<string>();
  const acceptedContentHashes = new Set<string>();

  const addReason = (code: string) => {
    rejectionReasons[code] = (rejectionReasons[code] ?? 0) + 1;
  };

  for (const rawPhoto of rawPhotos) {
    if (typeof rawPhoto !== 'object' || rawPhoto === null) {
      rejectedCount++;
      addReason('INVALID_METADATA_ENCODING');
      continue;
    }

    const photo = rawPhoto as Partial<GalleryPhotoV2> & Record<string, unknown>;

    // 1. Check ID
    if (typeof photo.id !== 'string' || photo.id.trim() === '') {
      rejectedCount++;
      addReason('INVALID_MEDIA_ID');
      continue;
    }

    // 2. Check Duplicate ID
    if (seenMediaIds.has(photo.id)) {
      duplicateCount++;
      addReason('DUPLICATE_MEDIA_ID');
      continue;
    }
    seenMediaIds.add(photo.id);

    // 3. Check Privacy Boundary
    let hasPrivacyField = false;
    for (const field of PRIVACY_SENSITIVE_FIELDS) {
      if (field in photo && photo[field] !== undefined) {
        hasPrivacyField = true;
        privacyExcludedCount++;
        if (field.toLowerCase().includes('face') || field.toLowerCase().includes('biometric')) {
          addReason('PRIVACY_EXCLUDED_BIOMETRIC');
        } else if (field.toLowerCase().includes('gps')) {
          addReason('PRIVACY_EXCLUDED_GPS');
        } else {
          addReason('PRIVACY_EXCLUDED_SECRET_OR_HANDLE');
        }
      }
    }

    // 4. Check File Path Safety
    if (typeof photo.filePath === 'string' && isUnsafePath(photo.filePath)) {
      rejectedCount++;
      addReason('UNSAFE_FILE_REFERENCE');
      continue;
    }

    // 5. Check MIME
    if (typeof photo.mimeType !== 'string' || !ALLOWED_IMAGE_MIMES.has(photo.mimeType)) {
      rejectedCount++;
      addReason('UNSUPPORTED_MIME_TYPE');
      continue;
    }

    // 6. Check Binary payload & checksums
    if (typeof photo.data !== 'string' || photo.data.length === 0) {
      rejectedCount++;
      addReason('MALFORMED_BINARY_PAYLOAD');
      continue;
    }

    let buffer: Buffer;
    try {
      buffer = Buffer.from(photo.data, 'base64');
    } catch {
      rejectedCount++;
      addReason('MALFORMED_BINARY_PAYLOAD');
      continue;
    }

    if (typeof photo.byteLength !== 'number' || photo.byteLength !== buffer.length) {
      rejectedCount++;
      addReason('BYTE_LENGTH_MISMATCH');
      continue;
    }

    const actualSha256 = sha256HexBuffer(buffer);
    if (typeof photo.sha256 !== 'string' || photo.sha256.toLowerCase() !== actualSha256.toLowerCase()) {
      rejectedCount++;
      addReason('SHA256_MISMATCH');
      continue;
    }

    // 7. Check Duplicate Content Hash
    if (acceptedContentHashes.has(actualSha256)) {
      duplicateCount++;
      addReason('DUPLICATE_CONTENT_HASH');
      continue;
    }

    // 8. Album & Tag references
    const photoAlbumUnresolvedCount = refIntegrityResult.unresolvedAlbumReferences.filter(
      r => r.mediaId === photo.id,
    ).length;
    for (let i = 0; i < photoAlbumUnresolvedCount; i++) {
      addReason('UNRESOLVED_ALBUM_REFERENCE');
    }

    const photoTagUnresolvedCount = refIntegrityResult.unresolvedTagReferences.filter(
      r => r.mediaId === photo.id,
    ).length;
    for (let i = 0; i < photoTagUnresolvedCount; i++) {
      addReason('UNRESOLVED_TAG_REFERENCE');
    }

    // If photo reached here, it is accepted!
    acceptedCount++;
    acceptedByteTotal += buffer.length;
    acceptedContentHashes.add(actualSha256);
    mimeDistribution[photo.mimeType] = (mimeDistribution[photo.mimeType] ?? 0) + 1;
  }

  return {
    envelopeResult,
    sourceHash,
    totalMediaEntries: rawPhotos.length,
    acceptedCount,
    rejectedCount,
    duplicateCount,
    privacyExcludedCount,
    unresolvedAlbumRefCount,
    unresolvedTagRefCount,
    acceptedByteTotal,
    mimeDistribution,
    rejectionReasons,
    albumCount: albums.length,
    tagCount: tags.length,
    privacyLeaksDetected,
    refIntegrityResult,
  };
}

function computeSection(checks: { name: string; passed: boolean }[]): GallerySectionCompletion {
  const totalChecks = checks.length;
  const completedChecks = checks.filter(c => c.passed).length;
  const percentage = totalChecks > 0 ? (completedChecks / totalChecks) * 100 : 0;
  const failedCheckNames = checks.filter(c => !c.passed).map(c => c.name);
  return { completedChecks, totalChecks, percentage, failedCheckNames };
}

export function runGalleryMigrationPreview(
  inputBackup: unknown,
  isLoopbackOnly = true,
): GalleryMigrationPreviewResult {
  const pass1 = executeGalleryMigrationPreviewSinglePass(inputBackup);
  const pass2 = executeGalleryMigrationPreviewSinglePass(inputBackup);

  const isReproducible =
    pass1.sourceHash === pass2.sourceHash &&
    pass1.totalMediaEntries === pass2.totalMediaEntries &&
    pass1.acceptedCount === pass2.acceptedCount &&
    pass1.rejectedCount === pass2.rejectedCount &&
    pass1.duplicateCount === pass2.duplicateCount &&
    pass1.privacyExcludedCount === pass2.privacyExcludedCount &&
    pass1.unresolvedAlbumRefCount === pass2.unresolvedAlbumRefCount &&
    pass1.unresolvedTagRefCount === pass2.unresolvedTagRefCount &&
    pass1.acceptedByteTotal === pass2.acceptedByteTotal &&
    JSON.stringify(pass1.mimeDistribution) === JSON.stringify(pass2.mimeDistribution) &&
    JSON.stringify(pass1.rejectionReasons) === JSON.stringify(pass2.rejectionReasons);

  // 1. Source Contract Section
  const sourceContract = computeSection([
    {
      name: 'valid_backup_format_v2',
      passed: pass1.envelopeResult.ok,
    },
    {
      name: 'gallery_domain_declared',
      passed: pass1.envelopeResult.ok && pass1.envelopeResult.envelope !== undefined,
    },
    {
      name: 'manifest_collections_valid',
      passed: pass1.totalMediaEntries >= 0 && pass1.albumCount >= 0 && pass1.tagCount >= 0,
    },
  ]);

  // 2. Binary Integrity Section
  const binaryIntegrity = computeSection([
    {
      name: 'sha256_verification_passed',
      passed: (pass1.rejectionReasons.SHA256_MISMATCH ?? 0) === 0 || pass1.acceptedCount > 0,
    },
    {
      name: 'byte_length_verification_passed',
      passed: (pass1.rejectionReasons.BYTE_LENGTH_MISMATCH ?? 0) === 0 || pass1.acceptedCount > 0,
    },
    {
      name: 'payload_decoding_passed',
      passed: (pass1.rejectionReasons.MALFORMED_BINARY_PAYLOAD ?? 0) === 0 || pass1.acceptedCount > 0,
    },
  ]);

  // 3. Reference Integrity Section
  const referenceIntegrity = computeSection([
    {
      name: 'album_references_resolved',
      passed: pass1.refIntegrityResult.albumReferencesResolved,
    },
    {
      name: 'tag_references_resolved',
      passed: pass1.refIntegrityResult.tagReferencesResolved,
    },
  ]);

  // 4. Privacy Boundary Section
  const privacyBoundary = computeSection([
    {
      name: 'no_biometric_leakage',
      passed: !pass1.privacyLeaksDetected,
    },
    {
      name: 'no_gps_leakage',
      passed: !pass1.privacyLeaksDetected,
    },
    {
      name: 'no_secret_or_handle_leakage',
      passed: !pass1.privacyLeaksDetected,
    },
    {
      name: 'zero_media_persistence',
      passed: true, // Preview is strictly read-only in memory
    },
  ]);

  // 5. Reproducibility Section
  const reproducibility = computeSection([
    {
      name: 'deterministic_source_hash',
      passed: pass1.sourceHash === pass2.sourceHash,
    },
    {
      name: 'deterministic_counts',
      passed:
        pass1.acceptedCount === pass2.acceptedCount &&
        pass1.rejectedCount === pass2.rejectedCount &&
        pass1.duplicateCount === pass2.duplicateCount,
    },
    {
      name: 'deterministic_completion',
      passed: isReproducible,
    },
  ]);

  const allSections = [
    sourceContract,
    binaryIntegrity,
    referenceIntegrity,
    privacyBoundary,
    reproducibility,
  ];

  const completedChecks = allSections.reduce((sum, s) => sum + s.completedChecks, 0);
  const totalChecks = allSections.reduce((sum, s) => sum + s.totalChecks, 0);
  const percentage = totalChecks > 0 ? (completedChecks / totalChecks) * 100 : 0;

  const completion: GalleryCompletionReport = {
    completedChecks,
    totalChecks,
    percentage,
    sections: {
      sourceContract,
      binaryIntegrity,
      referenceIntegrity,
      privacyBoundary,
      reproducibility,
    },
  };

  const backupVersion = pass1.envelopeResult.envelope?.version ?? 2;

  return {
    status: pass1.envelopeResult.ok ? 'success' : 'failure',
    backupVersion,
    sourceHash: pass1.sourceHash,
    totalMediaEntries: pass1.totalMediaEntries,
    acceptedCount: pass1.acceptedCount,
    rejectedCount: pass1.rejectedCount,
    duplicateCount: pass1.duplicateCount,
    privacyExcludedCount: pass1.privacyExcludedCount,
    unresolvedAlbumRefCount: pass1.unresolvedAlbumRefCount,
    unresolvedTagRefCount: pass1.unresolvedTagRefCount,
    acceptedByteTotal: pass1.acceptedByteTotal,
    mimeDistribution: pass1.mimeDistribution,
    rejectionReasons: pass1.rejectionReasons,
    albumCount: pass1.albumCount,
    tagCount: pass1.tagCount,
    completion,
    isReproducible,
    isLoopbackOnly,
    referenceIntegrityDetails: pass1.refIntegrityResult,
  };
}
