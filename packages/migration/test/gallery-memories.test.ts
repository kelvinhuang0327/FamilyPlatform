import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';

import type { GalleryBackupEnvelopeV2 } from '../src/family-platform-v2/gallery.js';
import {
  executeGalleryImportCommit,
} from '../src/gallery-migration/commit.js';
import type { GalleryCommittedMediaRecord } from '../src/gallery-migration/repository.js';
import { deriveGalleryMemories } from '../src/gallery-memories.js';
import { createGalleryUserSurface } from '../src/gallery-user-surface.js';

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const temporaryRuntimeDirectories: string[] = [];

const mediaRecord = (
  mediaId: string,
  sourceCreatedAt: number | undefined,
  displayName = `synthetic/${mediaId}.png`,
): GalleryCommittedMediaRecord => ({
  importRunId: 'run-b058',
  mediaId,
  contentSha256: 'a'.repeat(64),
  mimeType: 'image/png',
  byteLength: 1,
  objectRelativeKey: `sha256/aa/${'a'.repeat(64)}`,
  displayName,
  ...(sourceCreatedAt === undefined ? {} : { sourceCreatedAt }),
  committedAt: 1_700_000_000_000,
});

const dateAt = (year: number, month: number, day: number, hour = 12): number =>
  new Date(year, month - 1, day, hour).getTime();

const snapshotFile = (filePath: string): string => {
  if (!fs.existsSync(filePath)) return 'missing';
  return createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
};

const snapshotDirectory = (directoryPath: string): string => {
  if (!fs.existsSync(directoryPath)) return 'missing';
  const entries: string[] = [];
  const visit = (currentPath: string): void => {
    for (const name of fs.readdirSync(currentPath).sort()) {
      const childPath = path.join(currentPath, name);
      const relativePath = path.relative(directoryPath, childPath);
      const stat = fs.statSync(childPath);
      if (stat.isDirectory()) {
        entries.push(`directory:${relativePath}`);
        visit(childPath);
      } else {
        entries.push(`file:${relativePath}:${snapshotFile(childPath)}`);
      }
    }
  };
  visit(directoryPath);
  return entries.join('\n');
};

const startSurface = async (surface: ReturnType<typeof createGalleryUserSurface>) => {
  const server = http.createServer((req, res) => {
    void surface.handleRequest(req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    throw new Error('Memories test server did not expose a TCP port.');
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    stop: async () => {
      surface.close();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
};

const createGalleryBackup = (createdAt: number): GalleryBackupEnvelopeV2 => ({
  format: 'family-platform-local-backup',
  version: 2,
  createdAt: dateAt(2026, 8, 1),
  includedDomains: ['gallery'],
  domains: {
    gallery: {
      albums: [],
      tags: [],
      photos: [{
        id: 'media-b058-memory',
        mimeType: 'image/png',
        byteLength: ONE_BY_ONE_PNG.byteLength,
        sha256: createHash('sha256').update(ONE_BY_ONE_PNG).digest('hex'),
        data: ONE_BY_ONE_PNG.toString('base64'),
        filePath: 'synthetic/memory-photo.png',
        createdAt,
      }],
    },
  },
});

afterEach(() => {
  for (const directory of temporaryRuntimeDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('Gallery Memories recover legacy grouping, labels, ordering, annual summary, and determinism', () => {
  const effectiveDate = new Date(2026, 7, 12, 12);
  const input = [
    mediaRecord('year-2025-late', dateAt(2025, 8, 12, 18)),
    mediaRecord('year-2024', dateAt(2024, 8, 12, 9)),
    mediaRecord('year-2025-early', dateAt(2025, 8, 12, 8)),
    mediaRecord('year-2025-january', dateAt(2025, 1, 5)),
    mediaRecord('year-2024-other', dateAt(2024, 3, 10)),
    mediaRecord('undated', undefined),
  ];

  const projection = deriveGalleryMemories(input, effectiveDate);
  const repeatedProjection = deriveGalleryMemories(input, effectiveDate);

  assert.deepEqual(projection, repeatedProjection);
  assert.equal(projection.effectiveDate, '2026-08-12');
  assert.deepEqual(projection.onThisDay.map(memory => ({
    key: memory.key,
    title: memory.title,
    description: memory.description,
    mediaIds: memory.media.map(media => media.mediaId),
  })), [
    {
      key: 'on-this-day-2025',
      title: '1 年前的今天',
      description: '2025 年 8 月 12 日的回憶',
      mediaIds: ['year-2025-early', 'year-2025-late'],
    },
    {
      key: 'on-this-day-2024',
      title: '2 年前的今天',
      description: '2024 年 8 月 12 日的回憶',
      mediaIds: ['year-2024'],
    },
  ]);
  assert.deepEqual(projection.yearReviews.map(memory => memory.year), [2025, 2024]);
  assert.deepEqual(projection.yearReviews[0]?.summary, {
    totalMedia: 3,
    firstDate: dateAt(2025, 1, 5),
    lastDate: dateAt(2025, 8, 12, 18),
    monthDistribution: [
      { month: 1, count: 1 },
      { month: 8, count: 2 },
    ],
  });
  assert.equal(projection.yearReviews[0]?.title, '2025 年度回顧');
  assert.equal(projection.yearReviews[0]?.description, '回顧 2025 年的精彩時刻');
  assert.equal(projection.yearReviews[0]?.media[0]?.displayName, 'year-2025-january.png');
  assert.equal('contentSha256' in (projection.yearReviews[0]?.media[0] ?? {}), false);
  assert.equal('objectRelativeKey' in (projection.yearReviews[0]?.media[0] ?? {}), false);

  const qualifyingAdded = mediaRecord('year-2023', dateAt(2023, 8, 12));
  const afterAdd = deriveGalleryMemories([...input, qualifyingAdded], effectiveDate);
  assert.equal(afterAdd.onThisDay[2]?.media[0]?.mediaId, 'year-2023');
  assert.equal(afterAdd.yearReviews.find(memory => memory.year === 2023)?.summary.totalMedia, 1);

  const afterRemove = deriveGalleryMemories(input.filter(media => media.mediaId !== 'year-2025-late'), effectiveDate);
  assert.deepEqual(afterRemove.onThisDay[0]?.media.map(media => media.mediaId), ['year-2025-early']);
  assert.equal(afterRemove.yearReviews[0]?.summary.totalMedia, 2);
});

test('Gallery Memories GETs render canonical links, empty states, and perform zero writes', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fp2-b058-gallery-memories-'));
  temporaryRuntimeDirectories.push(directory);
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const objectRootPath = path.join(directory, 'objects');
  executeGalleryImportCommit({
    inputBackup: createGalleryBackup(dateAt(2025, 8, 11)),
    databaseFilePath,
    objectRootPath,
    scopeId: 'b058-test-scope',
  });

  const surface = createGalleryUserSurface({
    databaseFilePath,
    objectRootPath,
    clock: () => new Date(2026, 7, 12, 12),
  });
  const server = await startSurface(surface);

  try {
    const gallery = await fetch(`${server.baseUrl}/gallery`);
    const galleryHtml = await gallery.text();
    assert.equal(gallery.status, 200);
    assert.match(galleryHtml, /href="\/gallery\/memories"/);

    const beforeDatabase = snapshotFile(databaseFilePath);
    const beforeObjects = snapshotDirectory(objectRootPath);
    const memories = await fetch(`${server.baseUrl}/gallery/memories`);
    const memoriesHtml = await memories.text();
    assert.equal(memories.status, 200);
    assert.match(memoriesHtml, /data-testid="gallery-memories-page"/);
    assert.match(memoriesHtml, /data-testid="gallery-year-memory-card"/);
    assert.match(memoriesHtml, /2025 年度回顧/);
    assert.match(memoriesHtml, /gallery-memories-on-this-day-empty/);
    assert.doesNotMatch(memoriesHtml, /localStorage|sessionStorage|indexedDB/);
    assert.doesNotMatch(memoriesHtml, /objectRelativeKey|sourceBackupHash|sha256|synthetic\//i);

    const detail = await fetch(`${server.baseUrl}/gallery/memories/year-2025`);
    const detailHtml = await detail.text();
    assert.equal(detail.status, 200);
    assert.match(detailHtml, /data-testid="gallery-memory-detail"/);
    assert.match(detailHtml, /data-testid="gallery-memory-annual-summary"/);
    assert.match(detailHtml, /data-testid="gallery-memory-media-card"/);
    assert.match(detailHtml, /href="\/gallery\/media\/media-b058-memory"/);
    assert.match(detailHtml, /href="\/gallery"/);
    assert.match(detailHtml, /href="\/gallery\/memories"/);
    assert.doesNotMatch(detailHtml, /objectRelativeKey|sourceBackupHash|sha256|synthetic\//i);

    const viewer = await fetch(`${server.baseUrl}/gallery/media/media-b058-memory`);
    const viewerHtml = await viewer.text();
    assert.equal(viewer.status, 200);
    assert.match(viewerHtml, /data-testid="gallery-media"/);
    assert.match(viewerHtml, /href="\/gallery"/);

    const emptyYear = await fetch(`${server.baseUrl}/gallery/memories/year-2099`);
    const emptyYearHtml = await emptyYear.text();
    assert.equal(emptyYear.status, 200);
    assert.match(emptyYearHtml, /data-testid="gallery-memory-empty-year"/);

    assert.equal(snapshotFile(databaseFilePath), beforeDatabase);
    assert.equal(snapshotDirectory(objectRootPath), beforeObjects);
  } finally {
    await server.stop();
  }
});

test('Gallery Memories render a clean empty Gallery state without creating storage', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fp2-b058-gallery-memories-empty-'));
  temporaryRuntimeDirectories.push(directory);
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const objectRootPath = path.join(directory, 'objects');
  const surface = createGalleryUserSurface({
    databaseFilePath,
    objectRootPath,
    clock: () => new Date(2026, 7, 12, 12),
  });
  const server = await startSurface(surface);

  try {
    const response = await fetch(`${server.baseUrl}/gallery/memories`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /data-testid="gallery-memories-empty"/);
    assert.match(html, /data-testid="gallery-memories-on-this-day-empty"/);
    assert.match(html, /data-testid="gallery-memories-year-empty"/);
    assert.equal(fs.existsSync(databaseFilePath), false);
    assert.equal(fs.existsSync(objectRootPath), false);
  } finally {
    await server.stop();
  }
});
