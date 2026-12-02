import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';
import JSZip from 'jszip';

import { computeObjectRelativeKey } from '../src/gallery-migration/storage.js';
import { createOutcomeLabServer } from '../src/index.js';

const temporaryDirectories: string[] = [];
const traceTestDirectory = (directory: string): string => {
  if (process.env.FP2_TEST_TMP_TRACE === '1') {
    process.stderr.write(`FP2_TEST_TMP_DIR=${directory}\n`);
  }
  return directory;
};

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const SECOND_MEDIA_BYTES = Buffer.from('fp2-b047-second-canonical-media');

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

const galleryBackup = () => {
  const sha256 = createHash('sha256').update(ONE_BY_ONE_PNG).digest('hex');
  return {
    format: 'family-platform-local-backup',
    version: 2,
    createdAt: 1_784_764_800_000,
    includedDomains: ['gallery'],
    domains: {
      gallery: {
        albums: [{
          id: 'album-b046',
          name: 'B046 Synthetic Album',
          description: 'Migrated B046 album metadata.',
          coverPhotoId: 'media-b046-png',
          photoIds: ['media-b046-png'],
          createdAt: 1_784_764_700_000,
          updatedAt: 1_784_764_800_000,
        }],
        tags: [{ id: 'tag-b046', name: 'B046 Synthetic Tag' }],
        photos: [{
          id: 'media-b046-png',
          mimeType: 'image/png',
          byteLength: ONE_BY_ONE_PNG.byteLength,
          sha256,
          data: ONE_BY_ONE_PNG.toString('base64'),
          filePath: 'synthetic/family-photo.png',
          albumIds: ['album-b046'],
          tagIds: ['tag-b046'],
          createdAt: 1_784_764_800_100,
        }],
      },
    },
  };
};

const galleryBackupWithTwoMedia = () => {
  const source = galleryBackup();
  const sha256 = createHash('sha256').update(SECOND_MEDIA_BYTES).digest('hex');
  source.domains.gallery.photos.push({
    id: 'media-b046-second',
    mimeType: 'image/png',
    byteLength: SECOND_MEDIA_BYTES.byteLength,
    sha256,
    data: SECOND_MEDIA_BYTES.toString('base64'),
    filePath: 'synthetic/second-photo.png',
    albumIds: [],
    tagIds: [],
    createdAt: 1_784_764_800_500,
  });
  return source;
};

const postJson = (baseUrl: string, route: string, payload: unknown): Promise<Response> => fetch(
  `${baseUrl}${route}`,
  {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  },
);

const requestJson = async (
  baseUrl: string,
  route: string,
  method: string,
  payload?: unknown,
): Promise<{ response: Response; body: any }> => {
  const request: RequestInit = { method };
  if (payload !== undefined) {
    request.headers = { 'content-type': 'application/json' };
    request.body = JSON.stringify(payload);
  }
  const response = await fetch(`${baseUrl}${route}`, request);
  let body: any;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { response, body };
};

const createServerFixture = async () => {
  const directory = traceTestDirectory(
    fs.mkdtempSync(path.join(tmpdir(), 'fp2-b046-gallery-surface-')),
  );
  temporaryDirectories.push(directory);
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const objectRootPath = path.join(directory, 'objects');
  const server = createOutcomeLabServer({
    port: 0,
    housekeepingDatabaseFilePath: path.join(directory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: path.join(directory, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: path.join(directory, 'household-shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: path.join(directory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: databaseFilePath,
    galleryObjectRootPath: objectRootPath,
    galleryScopeId: 'trusted-b046-scope',
  });
  await server.start();
  return { directory, databaseFilePath, objectRootPath, server };
};

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
test('Gallery vertical slice is empty, preview-only, explicit-commit, replayable, and restart-persistent', async () => {
  const fixture = await createServerFixture();
  const source = galleryBackup();

  try {
    const initialEntries = fs.readdirSync(fixture.directory).sort();
    const homeResponse = await fetch(`${fixture.server.baseUrl}/`);
    const home = await homeResponse.text();
    assert.equal(homeResponse.status, 200);
    assert.match(home, /href="\/gallery"/);
    assert.match(home, /Gallery/);

    const emptyResponse = await fetch(`${fixture.server.baseUrl}/gallery`);
    const emptyPage = await emptyResponse.text();
    assert.equal(emptyResponse.status, 200);
    assert.match(emptyPage, /data-testid="gallery-empty"/);
    assert.match(emptyPage, /data-testid="gallery-preview-button"/);
    assert.deepEqual(fs.readdirSync(fixture.directory).sort(), initialEntries);
    assert.equal(fs.existsSync(fixture.databaseFilePath), false);
    assert.equal(fs.existsSync(fixture.objectRootPath), false);

    const missingAlbumDelete = await requestJson(fixture.server.baseUrl!, '/gallery/albums/missing', 'DELETE');
    assert.equal(missingAlbumDelete.response.status, 404);
    const missingAlbumPatch = await requestJson(fixture.server.baseUrl!, '/gallery/albums/missing', 'PATCH', { name: 'Still Missing' });
    assert.equal(missingAlbumPatch.response.status, 404);
    const missingAlbumMediaAdd = await requestJson(fixture.server.baseUrl!, '/gallery/albums/missing/media', 'POST', { mediaId: 'missing-media' });
    assert.equal(missingAlbumMediaAdd.response.status, 404);
    assert.equal(fs.existsSync(fixture.databaseFilePath), false);
    assert.equal(fs.existsSync(fixture.objectRootPath), false);

    const previewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: source });
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: {
        previewToken: string;
        acceptedMediaCount: number;
        warningCount: number;
        commitReady: boolean;
      };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.acceptedMediaCount, 1);
    assert.equal(previewBody.data.warningCount, 0);
    assert.equal(previewBody.data.commitReady, true);
    assert.match(previewBody.data.previewToken, /^gallery-preview-/);
    assert.deepEqual(fs.readdirSync(fixture.directory).sort(), initialEntries);
    assert.equal(fs.existsSync(fixture.databaseFilePath), false);
    assert.equal(fs.existsSync(fixture.objectRootPath), false);

    const beforeCommit = await (await fetch(`${fixture.server.baseUrl}/gallery`)).text();
    assert.match(beforeCommit, /data-testid="gallery-empty"/);
    assert.deepEqual(fs.readdirSync(fixture.directory).sort(), initialEntries);

    const missingToken = await postJson(fixture.server.baseUrl!, '/gallery/commit', {});
    assert.equal(missingToken.status, 400);
    assert.equal(fs.existsSync(fixture.databaseFilePath), false);

    const commitResponse = await postJson(fixture.server.baseUrl!, '/gallery/commit', {
      previewToken: previewBody.data.previewToken,
    });
    const commitBody = await commitResponse.json() as {
      ok: boolean;
      data: {
        committedMediaCount: number;
        committedAlbumCount: number;
        uniqueObjectCount: number;
        deduplicatedRefCount: number;
        isIdempotentReplay: boolean;
      };
    };
    assert.equal(commitResponse.status, 200);
    assert.equal(commitBody.ok, true);
    assert.equal(commitBody.data.committedMediaCount, 1);
    assert.equal(commitBody.data.committedAlbumCount, 1);
    assert.equal(commitBody.data.uniqueObjectCount, 1);
    assert.equal(commitBody.data.isIdempotentReplay, false);
    assert.equal(fs.existsSync(fixture.databaseFilePath), true);
    assert.equal(fs.existsSync(fixture.objectRootPath), true);

    const galleryResponse = await fetch(`${fixture.server.baseUrl}/gallery?imported=1`);
    const galleryPage = await galleryResponse.text();
    assert.equal(galleryResponse.status, 200);
    assert.match(galleryPage, /data-testid="gallery-import-success"/);
    assert.match(galleryPage, /data-testid="gallery-grid"/);
    assert.match(galleryPage, /photo\.png/);
    assert.match(galleryPage, /B046 Synthetic Album/);
    assert.match(galleryPage, /data-testid="gallery-media-select"/);
    assert.match(galleryPage, /data-testid="gallery-selected-count">0 selected/);
    assert.match(galleryPage, /data-testid="gallery-export-button" disabled/);
    assert.match(galleryPage, /data-testid="gallery-clear-selection" disabled/);
    assert.doesNotMatch(galleryPage, /localStorage|sessionStorage|indexedDB/);
    assert.doesNotMatch(galleryPage, /synthetic\/family-photo\.png/);
    assert.doesNotMatch(galleryPage, /gallery\.sqlite|objectRelativeKey|sourceBackupHash/);

    const mediaContentPath = '/gallery/media/media-b046-png/content';
    const contentResponse = await fetch(`${fixture.server.baseUrl}${mediaContentPath}`);
    assert.equal(contentResponse.status, 200);
    assert.equal(contentResponse.headers.get('content-type'), 'image/png');
    assert.equal(contentResponse.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await contentResponse.arrayBuffer()), ONE_BY_ONE_PNG);

    const viewerResponse = await fetch(`${fixture.server.baseUrl}/gallery/media/media-b046-png`);
    const viewerPage = await viewerResponse.text();
    assert.equal(viewerResponse.status, 200);
    assert.match(viewerPage, /data-testid="gallery-media"/);
    assert.match(viewerPage, /album-b046/);
    assert.match(viewerPage, /tag-b046/);
    assert.match(viewerPage, /href="\/gallery"/);
    assert.match(viewerPage, /Family Platform Home/);
    assert.doesNotMatch(viewerPage, /synthetic\/family-photo\.png|sourceBackupHash|objectRootPath/);

    const replayPreviewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: source });
    const replayPreviewBody = await replayPreviewResponse.json() as { data: { previewToken: string } };
    const replayResponse = await postJson(fixture.server.baseUrl!, '/gallery/commit', {
      previewToken: replayPreviewBody.data.previewToken,
    });
    const replayBody = await replayResponse.json() as {
      ok: boolean;
      data: { isIdempotentReplay: boolean; deduplicatedRefCount: number };
    };
    assert.equal(replayResponse.status, 200);
    assert.equal(replayBody.ok, true);
    assert.equal(replayBody.data.isIdempotentReplay, true);
    assert.equal(replayBody.data.deduplicatedRefCount, 0);
    const replayedPage = await (await fetch(`${fixture.server.baseUrl}/gallery`)).text();
    assert.match(replayedPage, /data-testid="gallery-media-count">1 item/);
  } finally {
    await fixture.server.stop();
  }

  const restarted = createOutcomeLabServer({
    port: 0,
    housekeepingDatabaseFilePath: path.join(fixture.directory, 'housekeeping.sqlite'),
    householdInventoryDatabaseFilePath: path.join(fixture.directory, 'household-inventory.sqlite'),
    householdShoppingListDatabaseFilePath: path.join(fixture.directory, 'household-shopping-list.sqlite'),
    inventoryShoppingDatabaseFilePath: path.join(fixture.directory, 'inventory-shopping.sqlite'),
    galleryDatabaseFilePath: fixture.databaseFilePath,
    galleryObjectRootPath: fixture.objectRootPath,
    galleryScopeId: 'trusted-b046-scope',
  });
  await restarted.start();
  try {
    const afterRestart = await (await fetch(`${restarted.baseUrl}/gallery`)).text();
    assert.match(afterRestart, /data-testid="gallery-grid"/);
    const contentAfterRestart = await fetch(`${restarted.baseUrl}/gallery/media/media-b046-png/content`);
    assert.equal(contentAfterRestart.status, 200);
    assert.deepEqual(Buffer.from(await contentAfterRestart.arrayBuffer()), ONE_BY_ONE_PNG);
  } finally {
    await restarted.stop();
  }
});

test('Gallery exports selected canonical originals with optional legacy metadata and zero writes', async () => {
  const fixture = await createServerFixture();
  const source = galleryBackupWithTwoMedia();

  try {
    const previewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: source });
    const previewBody = await previewResponse.json() as { data: { previewToken: string } };
    const commitResponse = await postJson(fixture.server.baseUrl!, '/gallery/commit', {
      previewToken: previewBody.data.previewToken,
    });
    assert.equal(commitResponse.status, 200);

    const beforeDatabase = snapshotFile(fixture.databaseFilePath);
    const beforeObjects = snapshotDirectory(fixture.objectRootPath);
    const beforeAlbums = await requestJson(fixture.server.baseUrl!, '/gallery/albums', 'GET');
    const page = await (await fetch(`${fixture.server.baseUrl}/gallery`)).text();
    assert.match(page, /data-testid="gallery-media-select" data-media-id="media-b046-png"/);
    assert.match(page, /data-testid="gallery-media-select" data-media-id="media-b046-second"/);

    const exportResponse = await postJson(fixture.server.baseUrl!, '/gallery/export', {
      mediaIds: ['media-b046-png', 'media-b046-second'],
      includeMetadata: true,
    });
    assert.equal(exportResponse.status, 200);
    assert.equal(exportResponse.headers.get('content-type'), 'application/zip');
    assert.match(exportResponse.headers.get('content-disposition') ?? '', /^attachment; filename="photos_export_\d+\.zip"$/);
    assert.equal(exportResponse.headers.get('x-content-type-options'), 'nosniff');

    const archive = await JSZip.loadAsync(Buffer.from(await exportResponse.arrayBuffer()));
    assert.deepEqual(Object.keys(archive.files), [
      'family-photo.png',
      'family-photo.png.json',
      'second-photo.png',
      'second-photo.png.json',
    ]);
    assert.deepEqual(Buffer.from(await archive.file('family-photo.png')!.async('nodebuffer')), ONE_BY_ONE_PNG);
    assert.deepEqual(Buffer.from(await archive.file('second-photo.png')!.async('nodebuffer')), SECOND_MEDIA_BYTES);
    assert.deepEqual(JSON.parse(await archive.file('family-photo.png.json')!.async('string')), {
      id: 'media-b046-png',
      fileName: 'family-photo.png',
      mimeType: 'image/png',
      uploadedAt: 1_784_764_800_100,
      tags: [],
    });
    assert.doesNotMatch(await archive.file('family-photo.png.json')!.async('string'), /gallery\.sqlite|objectRelativeKey|sourceBackupHash|tagIds|sha256/);

    assert.equal(snapshotFile(fixture.databaseFilePath), beforeDatabase);
    assert.equal(snapshotDirectory(fixture.objectRootPath), beforeObjects);
    const afterAlbums = await requestJson(fixture.server.baseUrl!, '/gallery/albums', 'GET');
    assert.deepEqual(afterAlbums.body.data.albums, beforeAlbums.body.data.albums);

    const mediaOnlyResponse = await postJson(fixture.server.baseUrl!, '/gallery/export', {
      mediaIds: ['media-b046-png'],
      includeMetadata: false,
    });
    const mediaOnlyArchive = await JSZip.loadAsync(Buffer.from(await mediaOnlyResponse.arrayBuffer()));
    assert.deepEqual(Object.keys(mediaOnlyArchive.files), ['family-photo.png']);
    assert.deepEqual(Buffer.from(await mediaOnlyArchive.file('family-photo.png')!.async('nodebuffer')), ONE_BY_ONE_PNG);

    const emptySelection = await postJson(fixture.server.baseUrl!, '/gallery/export', { mediaIds: [] });
    assert.equal(emptySelection.status, 400);
    assert.deepEqual(await emptySelection.json(), { ok: false, error: { code: 'invalid_export_request' } });

    const duplicateSelection = await postJson(fixture.server.baseUrl!, '/gallery/export', {
      mediaIds: ['media-b046-png', 'media-b046-png'],
    });
    assert.equal(duplicateSelection.status, 400);

    const malformedId = await postJson(fixture.server.baseUrl!, '/gallery/export', { mediaIds: ['../objects'] });
    assert.equal(malformedId.status, 400);

    const unsupportedMetadata = await postJson(fixture.server.baseUrl!, '/gallery/export', {
      mediaIds: ['media-b046-png'],
      includeMetadata: 'true',
    });
    assert.equal(unsupportedMetadata.status, 400);

    const unknownMedia = await postJson(fixture.server.baseUrl!, '/gallery/export', { mediaIds: ['missing-media'] });
    assert.equal(unknownMedia.status, 404);
    assert.deepEqual(await unknownMedia.json(), { ok: false, error: { code: 'media_not_found' } });
  } finally {
    await fixture.server.stop();
  }
});

test('Gallery albums support import, CRUD, membership, restart persistence, and media preservation', async () => {
  const fixture = await createServerFixture();
  const source = galleryBackupWithTwoMedia();
  const albumId = 'album-created-b047';
  let serverToStop = fixture.server;

  try {
    const previewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: source });
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: { albumCount: number; previewToken: string; commitReady: boolean };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.albumCount, 1);
    assert.equal(previewBody.data.commitReady, true);

    const commitResponse = await postJson(fixture.server.baseUrl!, '/gallery/commit', {
      previewToken: previewBody.data.previewToken,
    });
    const commitBody = await commitResponse.json() as {
      ok: boolean;
      data: { committedMediaCount: number; committedAlbumCount: number };
    };
    assert.equal(commitResponse.status, 200);
    assert.equal(commitBody.ok, true);
    assert.equal(commitBody.data.committedMediaCount, 2);
    assert.equal(commitBody.data.committedAlbumCount, 1);

    const importedAlbumPage = await (await fetch(`${fixture.server.baseUrl}/gallery/albums/album-b046`)).text();
    assert.match(importedAlbumPage, /B046 Synthetic Album/);
    assert.match(importedAlbumPage, /Migrated B046 album metadata/);
    assert.match(importedAlbumPage, /data-testid="gallery-album-cover"/);

    const created = await requestJson(fixture.server.baseUrl!, '/gallery/albums', 'POST', {
      id: albumId,
      name: 'B047 Working Album',
      description: 'Created through the canonical surface.',
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.body.ok, true);
    assert.equal(created.body.data.album.id, albumId);

    const firstAdd = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}/media`, 'POST', {
      mediaId: 'media-b046-png',
    });
    assert.equal(firstAdd.response.status, 200);
    assert.deepEqual(firstAdd.body.data.album.mediaIds, ['media-b046-png']);
    const duplicateAdd = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}/media`, 'POST', {
      mediaId: 'media-b046-png',
    });
    assert.equal(duplicateAdd.response.status, 200);
    assert.deepEqual(duplicateAdd.body.data.album.mediaIds, ['media-b046-png']);

    const secondAdd = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}/media`, 'POST', {
      mediaId: 'media-b046-second',
    });
    assert.equal(secondAdd.response.status, 200);
    assert.deepEqual(secondAdd.body.data.album.mediaIds, ['media-b046-png', 'media-b046-second']);

    const renamed = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}`, 'PATCH', {
      name: 'B047 Renamed Album',
      description: 'Renamed and persisted.',
    });
    assert.equal(renamed.response.status, 200);
    assert.equal(renamed.body.data.album.name, 'B047 Renamed Album');
    assert.equal(renamed.body.data.album.description, 'Renamed and persisted.');

    const covered = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}`, 'PATCH', {
      coverMediaId: 'media-b046-second',
    });
    assert.equal(covered.response.status, 200);
    assert.equal(covered.body.data.album.coverMediaId, 'media-b046-second');
    const albumPage = await (await fetch(`${fixture.server.baseUrl}/gallery/albums/${albumId}`)).text();
    assert.match(albumPage, /B047 Renamed Album/);
    assert.match(albumPage, /data-testid="gallery-album-cover"/);
    assert.match(albumPage, /media-b046-second/);

    const removed = await requestJson(fixture.server.baseUrl!, `/gallery/albums/${albumId}/media/media-b046-second`, 'DELETE');
    assert.equal(removed.response.status, 200);
    assert.deepEqual(removed.body.data.album.mediaIds, ['media-b046-png']);
    assert.equal(removed.body.data.album.coverMediaId, undefined);
    const removedMediaViewer = await fetch(`${fixture.server.baseUrl}/gallery/media/media-b046-second`);
    assert.equal(removedMediaViewer.status, 200);
    const removedMediaContent = await fetch(`${fixture.server.baseUrl}/gallery/media/media-b046-second/content`);
    assert.equal(removedMediaContent.status, 200);
    assert.deepEqual(Buffer.from(await removedMediaContent.arrayBuffer()), SECOND_MEDIA_BYTES);

    await fixture.server.stop();
    const restarted = createOutcomeLabServer({
      port: 0,
      housekeepingDatabaseFilePath: path.join(fixture.directory, 'housekeeping.sqlite'),
      householdInventoryDatabaseFilePath: path.join(fixture.directory, 'household-inventory.sqlite'),
      householdShoppingListDatabaseFilePath: path.join(fixture.directory, 'household-shopping-list.sqlite'),
      inventoryShoppingDatabaseFilePath: path.join(fixture.directory, 'inventory-shopping.sqlite'),
      galleryDatabaseFilePath: fixture.databaseFilePath,
      galleryObjectRootPath: fixture.objectRootPath,
      galleryScopeId: 'trusted-b046-scope',
    });
    await restarted.start();
    serverToStop = restarted;
    const afterRestartPage = await (await fetch(`${restarted.baseUrl}/gallery/albums/${albumId}`)).text();
    assert.match(afterRestartPage, /B047 Renamed Album/);
    assert.match(afterRestartPage, /data-testid="gallery-album-media-grid"/);
    assert.match(afterRestartPage, /data-testid="gallery-album-available-media" data-media-id="media-b046-second"/);

    const deleted = await requestJson(restarted.baseUrl!, `/gallery/albums/${albumId}`, 'DELETE');
    assert.equal(deleted.response.status, 200);
    const mainAfterDelete = await (await fetch(`${restarted.baseUrl}/gallery`)).text();
    assert.doesNotMatch(mainAfterDelete, /B047 Renamed Album/);
    assert.match(mainAfterDelete, /data-testid="gallery-media-count">2 items/);
    assert.equal((await fetch(`${restarted.baseUrl}/gallery/media/media-b046-png`)).status, 200);
    assert.equal((await fetch(`${restarted.baseUrl}/gallery/media/media-b046-second`)).status, 200);
  } finally {
    await serverToStop.stop();
  }
});

test('Gallery rejects unsafe source references and protects canonical binary access', async () => {
  const fixture = await createServerFixture();
  try {
    const unsafeSource = galleryBackup();
    unsafeSource.domains.gallery.photos[0]!.filePath = '/private/tmp/family-photo.png';
    const previewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: unsafeSource });
    const previewBody = await previewResponse.json() as {
      ok: boolean;
      data: { commitReady: boolean; rejectedMediaCount: number };
    };
    assert.equal(previewResponse.status, 200);
    assert.equal(previewBody.ok, true);
    assert.equal(previewBody.data.commitReady, true);
    assert.equal(previewBody.data.rejectedMediaCount, 1);
    assert.equal(fs.existsSync(fixture.databaseFilePath), false);

    const unknown = await fetch(`${fixture.server.baseUrl}/gallery/media/not-a-real-media`);
    assert.equal(unknown.status, 404);
    assert.match(await unknown.text(), /gallery-media-not-found/);

    const malformed = await fetch(`${fixture.server.baseUrl}/gallery/media/%E0%A4%A`);
    assert.equal(malformed.status, 404);
    assert.doesNotMatch(await malformed.text(), /stack|private\/tmp|object/i);

    const traversal = await fetch(`${fixture.server.baseUrl}/gallery/media/..%2Fobjects`);
    assert.equal(traversal.status, 404);
    assert.doesNotMatch(await traversal.text(), /private|sqlite|objects/i);

    const arbitraryObjectRoute = await fetch(`${fixture.server.baseUrl}/objects/sha256/aa/unknown`);
    assert.equal(arbitraryObjectRoute.status, 404);
  } finally {
    await fixture.server.stop();
  }
});

test('Gallery reports a missing canonical object without exposing filesystem details', async () => {
  const fixture = await createServerFixture();
  const source = galleryBackup();
  try {
    const previewResponse = await postJson(fixture.server.baseUrl!, '/gallery/preview', { backup: source });
    const previewBody = await previewResponse.json() as { data: { previewToken: string } };
    await postJson(fixture.server.baseUrl!, '/gallery/commit', { previewToken: previewBody.data.previewToken });

    const sha256 = createHash('sha256').update(ONE_BY_ONE_PNG).digest('hex');
    const objectPath = path.join(fixture.objectRootPath, computeObjectRelativeKey(sha256));
    fs.unlinkSync(objectPath);

    const viewer = await fetch(`${fixture.server.baseUrl}/gallery/media/media-b046-png`);
    assert.equal(viewer.status, 503);
    const viewerBody = await viewer.text();
    assert.match(viewerBody, /gallery-media-unavailable/);
    assert.doesNotMatch(viewerBody, /gallery\.sqlite|objectRootPath|sha256\//);

    const content = await fetch(`${fixture.server.baseUrl}/gallery/media/media-b046-png/content`);
    assert.equal(content.status, 404);
    assert.deepEqual(await content.json(), { ok: false, error: { code: 'media_unavailable' } });

    const exportResponse = await postJson(fixture.server.baseUrl!, '/gallery/export', {
      mediaIds: ['media-b046-png'],
    });
    assert.equal(exportResponse.status, 503);
    assert.deepEqual(await exportResponse.json(), { ok: false, error: { code: 'media_unavailable' } });
  } finally {
    await fixture.server.stop();
  }
});
