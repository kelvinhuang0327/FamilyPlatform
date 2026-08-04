export interface GalleryUnresolvedReference {
  readonly mediaId: string;
  readonly referenceId: string;
  readonly reason: 'MISSING_TARGET' | 'AMBIGUOUS_TARGET' | 'MALFORMED_REFERENCE';
}

export interface GalleryReferenceIntegrityResult {
  readonly albumReferencesResolved: boolean;
  readonly tagReferencesResolved: boolean;
  readonly unresolvedAlbumReferences: readonly GalleryUnresolvedReference[];
  readonly unresolvedTagReferences: readonly GalleryUnresolvedReference[];
  readonly duplicateAlbumIds: readonly string[];
  readonly duplicateTagIds: readonly string[];
}

function sortUnresolvedReferences(
  refs: GalleryUnresolvedReference[],
): GalleryUnresolvedReference[] {
  return [...refs].sort((a, b) => {
    if (a.mediaId !== b.mediaId) return a.mediaId.localeCompare(b.mediaId);
    if (a.referenceId !== b.referenceId) return a.referenceId.localeCompare(b.referenceId);
    return a.reason.localeCompare(b.reason);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function evaluateGalleryReferenceIntegrity(
  albums: unknown,
  tags: unknown,
  photos: unknown,
): GalleryReferenceIntegrityResult {
  const albumArray = Array.isArray(albums) ? albums : [];
  const tagArray = Array.isArray(tags) ? tags : [];
  const photoArray = Array.isArray(photos) ? photos : [];

  // 1. Build album target map & track duplicates
  const albumTargetMap = new Map<string, number>();
  const duplicateAlbumSet = new Set<string>();

  for (const album of albumArray) {
    if (isRecord(album) && typeof album.id === 'string' && album.id.length > 0) {
      const id = album.id;
      const count = albumTargetMap.get(id) ?? 0;
      albumTargetMap.set(id, count + 1);
      if (count >= 1) {
        duplicateAlbumSet.add(id);
      }
    }
  }

  // 2. Build tag target map & track duplicates
  const tagTargetMap = new Map<string, number>();
  const duplicateTagSet = new Set<string>();

  for (const tag of tagArray) {
    if (isRecord(tag) && typeof tag.id === 'string' && tag.id.length > 0) {
      const id = tag.id;
      const count = tagTargetMap.get(id) ?? 0;
      tagTargetMap.set(id, count + 1);
      if (count >= 1) {
        duplicateTagSet.add(id);
      }
    }
  }

  const unresolvedAlbumReferences: GalleryUnresolvedReference[] = [];
  const unresolvedTagReferences: GalleryUnresolvedReference[] = [];

  // 3. Evaluate photo album & tag references
  for (const rawPhoto of photoArray) {
    if (!isRecord(rawPhoto)) continue;

    const mediaId =
      typeof rawPhoto.id === 'string' && rawPhoto.id.trim() !== ''
        ? rawPhoto.id
        : 'unknown-media';

    // Album references
    if ('albumIds' in rawPhoto && rawPhoto.albumIds !== undefined && rawPhoto.albumIds !== null) {
      const albumIds = rawPhoto.albumIds;
      if (!Array.isArray(albumIds)) {
        unresolvedAlbumReferences.push({
          mediaId,
          referenceId: String(albumIds),
          reason: 'MALFORMED_REFERENCE',
        });
      } else {
        for (const ref of albumIds) {
          if (typeof ref !== 'string' || ref.trim() === '') {
            unresolvedAlbumReferences.push({
              mediaId,
              referenceId: typeof ref === 'string' ? ref : String(ref),
              reason: 'MALFORMED_REFERENCE',
            });
          } else {
            const count = albumTargetMap.get(ref) ?? 0;
            if (count === 0) {
              unresolvedAlbumReferences.push({
                mediaId,
                referenceId: ref,
                reason: 'MISSING_TARGET',
              });
            } else if (count > 1) {
              unresolvedAlbumReferences.push({
                mediaId,
                referenceId: ref,
                reason: 'AMBIGUOUS_TARGET',
              });
            }
          }
        }
      }
    }

    // Tag references
    if ('tagIds' in rawPhoto && rawPhoto.tagIds !== undefined && rawPhoto.tagIds !== null) {
      const tagIds = rawPhoto.tagIds;
      if (!Array.isArray(tagIds)) {
        unresolvedTagReferences.push({
          mediaId,
          referenceId: String(tagIds),
          reason: 'MALFORMED_REFERENCE',
        });
      } else {
        for (const ref of tagIds) {
          if (typeof ref !== 'string' || ref.trim() === '') {
            unresolvedTagReferences.push({
              mediaId,
              referenceId: typeof ref === 'string' ? ref : String(ref),
              reason: 'MALFORMED_REFERENCE',
            });
          } else {
            const count = tagTargetMap.get(ref) ?? 0;
            if (count === 0) {
              unresolvedTagReferences.push({
                mediaId,
                referenceId: ref,
                reason: 'MISSING_TARGET',
              });
            } else if (count > 1) {
              unresolvedTagReferences.push({
                mediaId,
                referenceId: ref,
                reason: 'AMBIGUOUS_TARGET',
              });
            }
          }
        }
      }
    }
  }

  const sortedUnresolvedAlbumReferences = Object.freeze(
    sortUnresolvedReferences(unresolvedAlbumReferences),
  );
  const sortedUnresolvedTagReferences = Object.freeze(
    sortUnresolvedReferences(unresolvedTagReferences),
  );
  const frozenDuplicateAlbumIds = Object.freeze(Array.from(duplicateAlbumSet).sort());
  const frozenDuplicateTagIds = Object.freeze(Array.from(duplicateTagSet).sort());

  const albumReferencesResolved =
    sortedUnresolvedAlbumReferences.length === 0 && frozenDuplicateAlbumIds.length === 0;
  const tagReferencesResolved =
    sortedUnresolvedTagReferences.length === 0 && frozenDuplicateTagIds.length === 0;

  return Object.freeze({
    albumReferencesResolved,
    tagReferencesResolved,
    unresolvedAlbumReferences: sortedUnresolvedAlbumReferences,
    unresolvedTagReferences: sortedUnresolvedTagReferences,
    duplicateAlbumIds: frozenDuplicateAlbumIds,
    duplicateTagIds: frozenDuplicateTagIds,
  });
}
