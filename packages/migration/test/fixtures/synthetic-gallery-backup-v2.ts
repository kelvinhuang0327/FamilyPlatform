import { createHash } from 'node:crypto';
import type { GalleryBackupEnvelopeV2 } from '../../src/family-platform-v2/gallery.ts';

function createSyntheticPayload(label: string): {
  base64: string;
  byteLength: number;
  sha256: string;
} {
  const buf = Buffer.from(`synthetic-image-payload-${label}`, 'utf8');
  return {
    base64: buf.toString('base64'),
    byteLength: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex'),
  };
}

const payloadValidPng1 = createSyntheticPayload('valid-png-1');
const payloadValidJpeg2 = createSyntheticPayload('valid-jpeg-2');
const payloadBrokenAlbum = createSyntheticPayload('broken-album');
const payloadBrokenTag = createSyntheticPayload('broken-tag');
const payloadPrivacy = createSyntheticPayload('privacy');

export const syntheticGalleryBackupV2: GalleryBackupEnvelopeV2 = {
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: 1_784_764_800_000,
  includedDomains: ['accounting', 'gallery', 'housekeeping'],
  domains: {
    gallery: {
      albums: [
        { id: 'album-synthetic-vacation', name: 'Synthetic Vacation' },
        { id: 'album-synthetic-pets', name: 'Synthetic Pets' },
      ],
      tags: [
        { id: 'tag-synthetic-favorite', name: 'Favorite' },
        { id: 'tag-synthetic-landscape', name: 'Landscape' },
      ],
      photos: [
        // 1. Valid photo 1 (PNG)
        {
          id: 'photo-valid-png-1',
          mimeType: 'image/png',
          byteLength: payloadValidPng1.byteLength,
          sha256: payloadValidPng1.sha256,
          data: payloadValidPng1.base64,
          albumIds: ['album-synthetic-vacation'],
          tagIds: ['tag-synthetic-favorite'],
          createdAt: 1_784_764_800_100,
          updatedAt: 1_784_764_800_200,
        },
        // 2. Valid photo 2 (JPEG)
        {
          id: 'photo-valid-jpeg-2',
          mimeType: 'image/jpeg',
          byteLength: payloadValidJpeg2.byteLength,
          sha256: payloadValidJpeg2.sha256,
          data: payloadValidJpeg2.base64,
          albumIds: ['album-synthetic-pets'],
          tagIds: ['tag-synthetic-landscape'],
          createdAt: 1_784_764_800_300,
          updatedAt: 1_784_764_800_400,
        },
        // 3. Duplicate media ID (photo-valid-png-1)
        {
          id: 'photo-valid-png-1',
          mimeType: 'image/png',
          byteLength: payloadValidPng1.byteLength,
          sha256: payloadValidPng1.sha256,
          data: payloadValidPng1.base64,
          createdAt: 1_784_764_800_500,
        },
        // 4. Duplicate content hash (same JPEG buffer with different ID)
        {
          id: 'photo-dup-content-hash',
          mimeType: 'image/jpeg',
          byteLength: payloadValidJpeg2.byteLength,
          sha256: payloadValidJpeg2.sha256,
          data: payloadValidJpeg2.base64,
          createdAt: 1_784_764_800_600,
        },
        // 5. Invalid SHA-256 mismatch
        {
          id: 'photo-invalid-sha256',
          mimeType: 'image/png',
          byteLength: payloadValidPng1.byteLength,
          sha256: '0000000000000000000000000000000000000000000000000000000000000000',
          data: payloadValidPng1.base64,
          createdAt: 1_784_764_800_700,
        },
        // 6. Byte length mismatch
        {
          id: 'photo-invalid-length',
          mimeType: 'image/png',
          byteLength: 99999,
          sha256: payloadValidPng1.sha256,
          data: payloadValidPng1.base64,
          createdAt: 1_784_764_800_800,
        },
        // 7. Unsupported MIME type
        {
          id: 'photo-unsupported-mime',
          mimeType: 'application/x-msdownload',
          byteLength: payloadValidPng1.byteLength,
          sha256: payloadValidPng1.sha256,
          data: payloadValidPng1.base64,
          createdAt: 1_784_764_800_900,
        },
        // 8. Synthetic photo with valid album reference
        {
          id: 'photo-broken-album-ref',
          mimeType: 'image/png',
          byteLength: payloadBrokenAlbum.byteLength,
          sha256: payloadBrokenAlbum.sha256,
          data: payloadBrokenAlbum.base64,
          albumIds: ['album-synthetic-vacation'],
          createdAt: 1_784_764_801_000,
        },
        // 9. Synthetic photo with valid tag reference
        {
          id: 'photo-broken-tag-ref',
          mimeType: 'image/png',
          byteLength: payloadBrokenTag.byteLength,
          sha256: payloadBrokenTag.sha256,
          data: payloadBrokenTag.base64,
          tagIds: ['tag-synthetic-favorite'],
          createdAt: 1_784_764_801_100,
        },
        // 10. Privacy-excluded metadata fields
        {
          id: 'photo-privacy-excluded-metadata',
          mimeType: 'image/png',
          byteLength: payloadPrivacy.byteLength,
          sha256: payloadPrivacy.sha256,
          data: payloadPrivacy.base64,
          faceDescriptors: [0.123, 0.456, 0.789],
          exifGps: { latitude: 37.7749, longitude: -122.4194 },
          secretToken: 'synthetic-secret-token-do-not-expose',
          absolutePath: '/private/tmp/synthetic-photo.png',
          createdAt: 1_784_764_801_200,
        },
      ],
    },
  },
};
