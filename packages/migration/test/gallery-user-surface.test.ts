import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { afterEach, test } from 'node:test';

import { computeObjectRelativeKey } from '../src/gallery-migration/storage.js';
import { createOutcomeLabServer } from '../src/index.js';

const runtimeRoot = path.join(process.cwd(), '.runtime');
const temporaryRuntimeDirectories: string[] = [];
fs.mkdirSync(runtimeRoot, { recursive: true });

const ONE_BY_ONE_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

const galleryBackup = () => {
  const sha256 = createHash('sha256').update(ONE_BY_ONE_PNG).digest('hex');
  return {
    format: 'family-platform-local-backup',
    version: 2,
    createdAt: 1_784_764_800_000,
    includedDomains: ['gallery'],
    domains: {
      gallery: {
        albums: [{ id: 'album-b046', name: 'B046 Synthetic Album' }],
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

const postJson = (baseUrl: string, route: string, payload: unknown): Promise<Response> => fetch(
  `${baseUrl}${route}`,
  {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  },
);

const createServerFixture = async () => {
  const directory = fs.mkdtempSync(path.join(runtimeRoot, 'fp2-b046-gallery-surface-'));
  temporaryRuntimeDirectories.push(directory);
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const objectRootPath = path.join(directory, 'objects');
  const server = createOutcomeLabServer({
    port: 0,
    galleryDatabaseFilePath: databaseFilePath,
    galleryObjectRootPath: objectRootPath,
    galleryScopeId: 'trusted-b046-scope',
  });
  await server.start();
  return { directory, databaseFilePath, objectRootPath, server };
};

afterEach(() => {
  for (const directory of temporaryRuntimeDirectories.splice(0)) {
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
        uniqueObjectCount: number;
        deduplicatedRefCount: number;
        isIdempotentReplay: boolean;
      };
    };
    assert.equal(commitResponse.status, 200);
    assert.equal(commitBody.ok, true);
    assert.equal(commitBody.data.committedMediaCount, 1);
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
    assert.equal(previewBody.data.commitReady, false);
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
  } finally {
    await fixture.server.stop();
  }
});
