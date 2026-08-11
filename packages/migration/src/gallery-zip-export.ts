import JSZip from 'jszip';

export interface GalleryZipExportItem {
  readonly mediaId: string;
  readonly displayName?: string | undefined;
  readonly mimeType: string;
  readonly sourceCreatedAt?: number | undefined;
  readonly originalBytes: Buffer;
}

export interface GalleryZipExportOptions {
  readonly includeMetadata: boolean;
  readonly timestamp?: number | undefined;
}

export interface GalleryZipExportArchive {
  readonly fileName: string;
  readonly data: Buffer;
  readonly entryNames: readonly string[];
}

const MAX_ENTRY_NAME_LENGTH = 160;

export const createLegacyGalleryZipFileName = (timestamp = Date.now()): string =>
  `photos_export_${timestamp}.zip`;

export const sanitizeGalleryZipEntryName = (displayName: string | undefined): string => {
  const normalized = (displayName ?? '').replaceAll('\\', '/');
  const lastPathSegment = normalized.split('/').at(-1) ?? '';
  const cleaned = lastPathSegment.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (cleaned.length === 0 || cleaned === '.' || cleaned === '..') return 'Gallery media';
  return cleaned.slice(0, MAX_ENTRY_NAME_LENGTH);
};

const addCollisionSuffix = (fileName: string, ordinal: number): string => {
  const extensionIndex = fileName.lastIndexOf('.');
  if (extensionIndex > 0 && extensionIndex < fileName.length - 1) {
    return `${fileName.slice(0, extensionIndex)} (${ordinal})${fileName.slice(extensionIndex)}`;
  }
  return `${fileName} (${ordinal})`;
};

const allocateEntryName = (requestedName: string, usedNames: Set<string>): string => {
  if (!usedNames.has(requestedName)) {
    usedNames.add(requestedName);
    return requestedName;
  }

  let ordinal = 2;
  let candidate = addCollisionSuffix(requestedName, ordinal);
  while (usedNames.has(candidate)) {
    ordinal += 1;
    candidate = addCollisionSuffix(requestedName, ordinal);
  }
  usedNames.add(candidate);
  return candidate;
};

const buildLegacyMetadata = (item: GalleryZipExportItem, fileName: string): string => JSON.stringify({
  id: item.mediaId,
  fileName,
  mimeType: item.mimeType,
  ...(item.sourceCreatedAt === undefined ? {} : { uploadedAt: item.sourceCreatedAt }),
  // The current canonical Gallery has no durable Tag entity; never expose internal tag IDs.
  tags: [],
}, null, 2);

export async function createGalleryZipArchive(
  items: readonly GalleryZipExportItem[],
  options: GalleryZipExportOptions,
): Promise<GalleryZipExportArchive> {
  const zip = new JSZip();
  const usedNames = new Set<string>();
  const entryNames: string[] = [];

  for (const item of items) {
    const mediaName = allocateEntryName(sanitizeGalleryZipEntryName(item.displayName), usedNames);
    zip.file(mediaName, item.originalBytes, { binary: true, compression: 'STORE' });
    entryNames.push(mediaName);

    if (options.includeMetadata) {
      const metadataName = allocateEntryName(`${mediaName}.json`, usedNames);
      zip.file(metadataName, buildLegacyMetadata(item, mediaName), { compression: 'STORE' });
      entryNames.push(metadataName);
    }
  }

  const data = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'STORE',
  });

  return {
    fileName: createLegacyGalleryZipFileName(options.timestamp),
    data,
    entryNames,
  };
}
