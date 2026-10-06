import { createHash } from 'node:crypto';
import {
  FAMILY_PLATFORM_BACKUP_FORMAT,
  FAMILY_PLATFORM_BACKUP_VERSION,
} from './envelope.js';

export interface GalleryAlbumV2 {
  id: string;
  name: string;
  description?: string;
  coverPhotoId?: string;
  photoIds?: string[];
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface GalleryTagV2 {
  id: string;
  name: string;
  parentTagId?: string;
  /** Only the parent pointer is imported; cached paths and evolution are discarded. */
  lineage?: { parentTagId?: string; [key: string]: unknown };
  [key: string]: unknown;
}

export interface GalleryPhotoV2 {
  id: string;
  mimeType: string;
  byteLength: number;
  sha256: string;
  data: string;
  filePath?: string;
  albumIds?: string[];
  tagIds?: string[];
  createdAt?: number;
  updatedAt?: number;
  [key: string]: unknown;
}

export interface GalleryDomainSourceV2 {
  photos: GalleryPhotoV2[];
  albums: GalleryAlbumV2[];
  tags: GalleryTagV2[];
  [key: string]: unknown;
}

export interface GalleryBackupEnvelopeV2 {
  format: typeof FAMILY_PLATFORM_BACKUP_FORMAT;
  version: typeof FAMILY_PLATFORM_BACKUP_VERSION;
  createdAt: number;
  includedDomains: string[];
  domains: {
    gallery: GalleryDomainSourceV2;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export const ALLOWED_IMAGE_MIMES = new Set<string>([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic',
]);

export const PRIVACY_SENSITIVE_FIELDS = [
  'faceDescriptors',
  'faceEmbeddings',
  'faceThumbnails',
  'biometricLabels',
  'exifGps',
  'gps',
  'secretToken',
  'secret',
  'token',
  'filesystemHandle',
  'absolutePath',
] as const;

export type PrivacySensitiveFieldName = (typeof PRIVACY_SENSITIVE_FIELDS)[number];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function sha256HexBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

export function sha256HexText(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface GalleryEnvelopeReadResult {
  ok: boolean;
  envelope?: GalleryBackupEnvelopeV2;
  issues: string[];
}

export function readGalleryEnvelope(input: unknown): GalleryEnvelopeReadResult {
  const issues: string[] = [];
  if (!isRecord(input)) {
    return { ok: false, issues: ['Backup must be an object.'] };
  }

  if (input.format !== FAMILY_PLATFORM_BACKUP_FORMAT) {
    issues.push(`Unsupported format: ${String(input.format)}`);
  }

  if (input.version !== FAMILY_PLATFORM_BACKUP_VERSION) {
    issues.push(`Unsupported backup version: ${String(input.version)}`);
  }

  if (typeof input.createdAt !== 'number' || !Number.isFinite(input.createdAt)) {
    issues.push('Backup creation time must be finite.');
  }

  if (!Array.isArray(input.includedDomains) || !input.includedDomains.includes('gallery')) {
    issues.push('Backup must declare the gallery domain in includedDomains.');
  }

  if (!isRecord(input.domains) || !isRecord(input.domains.gallery)) {
    issues.push('Backup must contain the domains.gallery object.');
  } else {
    const gallery = input.domains.gallery;
    if ('photos' in gallery && !Array.isArray(gallery.photos)) {
      issues.push('domains.gallery.photos must be an array when present.');
    }
    if ('albums' in gallery && !Array.isArray(gallery.albums)) {
      issues.push('domains.gallery.albums must be an array when present.');
    }
    if ('tags' in gallery && !Array.isArray(gallery.tags)) {
      issues.push('domains.gallery.tags must be an array when present.');
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues };
  }

  return {
    ok: true,
    envelope: input as unknown as GalleryBackupEnvelopeV2,
    issues: [],
  };
}
