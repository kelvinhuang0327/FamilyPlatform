import assert from 'node:assert/strict';
import JSZip from 'jszip';
import { test } from 'node:test';

import {
  createGalleryZipArchive,
  sanitizeGalleryZipEntryName,
} from '../src/gallery-zip-export.js';

test('Gallery ZIP export preserves original bytes and hardens legacy names with metadata', async () => {
  const firstBytes = Buffer.from('first original bytes');
  const secondBytes = Buffer.from('second original bytes');
  const archive = await createGalleryZipArchive([
    {
      mediaId: 'media-1',
      displayName: '../holiday.jpg',
      mimeType: 'image/jpeg',
      sourceCreatedAt: 1_784_764_800_100,
      originalBytes: firstBytes,
    },
    {
      mediaId: 'media-2',
      displayName: '..\\holiday.jpg',
      mimeType: 'image/jpeg',
      sourceCreatedAt: 1_784_764_800_500,
      originalBytes: secondBytes,
    },
  ], { includeMetadata: true, timestamp: 1_784_764_801_000 });

  assert.equal(archive.fileName, 'photos_export_1784764801000.zip');
  assert.deepEqual(archive.entryNames, [
    'holiday.jpg',
    'holiday.jpg.json',
    'holiday (2).jpg',
    'holiday (2).jpg.json',
  ]);

  const zip = await JSZip.loadAsync(archive.data);
  assert.deepEqual(Buffer.from(await zip.file('holiday.jpg')!.async('nodebuffer')), firstBytes);
  assert.deepEqual(Buffer.from(await zip.file('holiday (2).jpg')!.async('nodebuffer')), secondBytes);
  assert.deepEqual(JSON.parse(await zip.file('holiday.jpg.json')!.async('string')), {
    id: 'media-1',
    fileName: 'holiday.jpg',
    mimeType: 'image/jpeg',
    uploadedAt: 1_784_764_800_100,
    tags: [],
  });
  assert.doesNotMatch(await zip.file('holiday.jpg.json')!.async('string'), /tagIds|objectRelativeKey|sha256/);
});

test('Gallery ZIP export keeps media-only archives when metadata is disabled', async () => {
  const archive = await createGalleryZipArchive([
    {
      mediaId: 'media-3',
      displayName: '/portraits/portrait.png',
      mimeType: 'image/png',
      originalBytes: Buffer.from('portrait bytes'),
    },
    {
      mediaId: 'media-4',
      displayName: 'landscape.png',
      mimeType: 'image/png',
      originalBytes: Buffer.from('landscape bytes'),
    },
  ], { includeMetadata: false, timestamp: 1 });

  assert.deepEqual(archive.entryNames, ['portrait.png', 'landscape.png']);
  const zip = await JSZip.loadAsync(archive.data);
  assert.deepEqual(Object.keys(zip.files), ['portrait.png', 'landscape.png']);
  assert.deepEqual(Buffer.from(await zip.file('portrait.png')!.async('nodebuffer')), Buffer.from('portrait bytes'));
  assert.equal(sanitizeGalleryZipEntryName('..\\absolute\\file.png'), 'file.png');
  assert.equal(sanitizeGalleryZipEntryName(''), 'Gallery media');
});
