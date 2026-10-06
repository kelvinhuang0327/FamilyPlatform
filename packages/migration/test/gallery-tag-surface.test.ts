import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { Script } from 'node:vm';
import { test } from 'node:test';
import { createGalleryUserSurface } from '../src/gallery-user-surface.js';
import { SqliteGalleryImportRepository } from '../src/gallery-migration/repository.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const backup = () => ({
  format: 'family-platform-local-backup', version: 2, createdAt: 1_780_000_000_000, includedDomains: ['gallery'],
  domains: { gallery: {
    tags: [{ id: 'manual', name: 'Manual fixture' }], albums: [{ id: 'fixture-album', name: 'Fixture album', photoIds: ['fixture-png'] }],
    photos: [{ id: 'fixture-png', mimeType: 'image/png', byteLength: png.length, sha256: createHash('sha256').update(png).digest('hex'),
      data: png.toString('base64'), tagIds: ['manual'], filePath: 'synthetic.png' }],
  } },
});
const createFixture = async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-tag-http-'));
  const databaseFilePath = path.join(directory, 'gallery.sqlite');
  const options = { databaseFilePath, objectRootPath: path.join(directory, 'objects') };
  let surface = createGalleryUserSurface(options);
  const server = http.createServer((req, res) => { void surface.handleRequest(req, res); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const request = async (route: string, method = 'GET', body?: unknown) => {
    const response = await fetch(`${baseUrl}${route}`, {
      method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    });
    return { status: response.status, body: await response.json() as any };
  };
  const importMedia = async () => {
    const preview = await request('/gallery/preview', 'POST', { backup: backup() });
    assert.equal(preview.status, 200);
    const payload = { previewToken: preview.body.data.previewToken };
    const commit = await request('/gallery/commit', 'POST', payload);
    assert.equal(commit.status, 200);
    return payload;
  };
  return { directory, databaseFilePath, baseUrl, request, importMedia,
    restartSurface: () => { surface.close(); surface = createGalleryUserSurface(options); },
    close: async () => { surface.close(); await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())); fs.rmSync(directory, { recursive: true, force: true }); } };
};

test('empty Gallery exposes tag management and lazy read routes without creating a database', async () => {
  const f = await createFixture();
  try {
    const gallery = await (await fetch(`${f.baseUrl}/gallery`)).text();
    assert.match(gallery, /href="\/gallery\/tag-manager"/);
    assert.deepEqual((await f.request('/gallery/tags')).body.data, { tags: [], tree: [] });
    assert.deepEqual((await f.request('/gallery/tag-rules')).body.data, { rules: [] });
    const manager = await (await fetch(`${f.baseUrl}/gallery/tag-manager`)).text();
    assert.match(manager, /data-testid="gallery-tag-management"/);
    for (const id of ['tag-create', 'tag-move', 'tag-delete', 'tag-manual', 'rule-create', 'rule-apply']) assert.ok(manager.includes(`id="${id}"`));
    for (const script of manager.matchAll(/<script>([\s\S]*?)<\/script>/g)) assert.doesNotThrow(() => new Script(script[1]!));
    assert.equal((await f.request('/gallery/tags/missing')).status, 404);
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', {})).status, 404);
    assert.equal(fs.existsSync(f.databaseFilePath), false);
  } finally { await f.close(); }
});

test('real Gallery HTTP flow creates hierarchy, scopes rules to albums, keeps manual tags, persists and replays', async () => {
  const f = await createFixture();
  try {
    const importPayload = await f.importMedia();
    assert.equal((await f.request('/gallery/tags', 'POST', { id: 'parent', name: 'Scenes' })).status, 201);
    assert.equal((await f.request('/gallery/tags', 'POST', { id: 'automatic', name: 'Images', parentTagId: 'parent' })).status, 201);
    const saved = await f.request('/gallery/tag-rules', 'POST', { id: 'fixture-rule', tagId: 'automatic', enabled: true,
      priority: 0, logicOperator: 'and', conditions: [{ type: 'fileType', operator: 'equals', value: 'image' }] });
    assert.equal(saved.status, 200);
    assert.deepEqual((await f.request('/gallery/tag-rules/apply', 'POST', { albumId: 'fixture-album' })).body.data,
      { evaluatedMediaCount: 1, changedMediaCount: 1, addedTagCount: 1 });
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags')).body.data.tagIds, ['manual', 'automatic']);
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', { albumId: 'fixture-album' })).body.data.changedMediaCount, 0);
    const viewer = await (await fetch(`${f.baseUrl}/gallery/media/fixture-png`)).text();
    assert.match(viewer, /Scenes \/ Images/);
    assert.match(viewer, /Manual fixture/);
    assert.match(viewer, /gallery-media-tags-link/);
    const album = await (await fetch(`${f.baseUrl}/gallery/albums/fixture-album`)).text();
    assert.match(album, /href="\/gallery\/tag-manager\?albumId=fixture-album"/);
    const manager = await (await fetch(`${f.baseUrl}/gallery/tag-manager?albumId=fixture-album&mediaId=fixture-png`)).text();
    assert.match(manager, /value="fixture-album" selected/);
    assert.match(manager, /value="fixture-png" selected/);
    assert.match(manager, /Scenes \/ Images/);
    assert.equal((await f.request('/gallery/commit', 'POST', importPayload)).body.data.isIdempotentReplay, true);
    f.restartSurface();
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags')).body.data.tagIds, ['manual', 'automatic']);
    assert.equal((await f.request('/gallery/commit', 'POST', importPayload)).status, 409);
    const restartedPreview = await f.request('/gallery/preview', 'POST', { backup: backup() });
    assert.equal((await f.request('/gallery/commit', 'POST', { previewToken: restartedPreview.body.data.previewToken })).body.data.isIdempotentReplay, true);
  } finally { await f.close(); }
});

test('HTTP rejects unknown conditions, invalid entities, traversal, cycles and method mistakes without corrupting stored state', async () => {
  const f = await createFixture();
  try {
    await f.importMedia();
    await f.request('/gallery/tags', 'POST', { id: 'parent', name: 'Parent' });
    await f.request('/gallery/tags', 'POST', { id: 'child', name: 'Child', parentTagId: 'parent' });
    const before = (await f.request('/gallery/tags')).body;
    assert.equal((await f.request('/gallery/tags/parent', 'PATCH', { parentTagId: 'child' })).body.error.code, 'tag_cycle');
    assert.equal((await f.request('/gallery/tags/child', 'PATCH', { parentTagId: 'missing' })).status, 404);
    assert.equal((await f.request('/gallery/tags/child', 'PATCH', { parentTagId: false })).status, 400);
    assert.equal((await f.request('/gallery/tags', 'POST', { id: '../escape', name: 'Unsafe' })).status, 400);
    assert.equal((await f.request('/gallery/tags/child/extra', 'DELETE')).status, 404);
    assert.equal((await f.request('/gallery/tags/%2Fescape', 'DELETE')).status, 404);
    assert.equal((await f.request('/gallery/tags', 'PUT', {})).status, 405);
    for (const type of ['hasLocation', 'faceCount', 'containsPerson', 'personCount', 'unknown']) {
      const bad = await f.request('/gallery/tag-rules', 'POST', { tagId: 'child', enabled: true, priority: 0, logicOperator: 'or',
        conditions: [{ type: 'fileType', operator: 'equals', value: 'image' }, { type, operator: 'equals', value: true }] });
      assert.equal(bad.status, 400);
      assert.equal(bad.body.error.code, 'invalid_rule');
    }
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', { factsByMediaId: { 'fixture-png': { faceCount: 0 } } })).status, 400);
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', { albumId: 'missing' })).status, 404);
    assert.equal((await f.request('/gallery/media/missing/tags', 'POST', { tagId: 'manual' })).status, 404);
    assert.deepEqual((await f.request('/gallery/tags')).body, before);
    assert.deepEqual((await f.request('/gallery/tag-rules')).body.data.rules, []);
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags')).body.data.tagIds, ['manual']);
  } finally { await f.close(); }
});

test('HTTP manual membership, rule editing and tag deletion keep media bytes and descendant hierarchy', async () => {
  const f = await createFixture();
  try {
    await f.importMedia();
    await f.request('/gallery/tags', 'POST', { id: 'automatic', name: '<script>fixture</script>', parentTagId: 'manual' });
    await f.request('/gallery/tags', 'POST', { id: 'child', name: 'Child', parentTagId: 'automatic' });
    const ruleInput = { id: 'fixture-rule', tagId: 'automatic', enabled: false, priority: 0, logicOperator: 'and',
      conditions: [{ type: 'fileType', operator: 'equals', value: 'image' }] };
    assert.equal((await f.request('/gallery/tag-rules', 'POST', ruleInput)).status, 200);
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', {})).body.data.addedTagCount, 0);
    assert.equal((await f.request('/gallery/tag-rules/fixture-rule', 'PUT', { ...ruleInput, enabled: true })).status, 200);
    assert.equal((await f.request('/gallery/tag-rules/apply', 'POST', {})).body.data.addedTagCount, 1);
    assert.equal((await f.request('/gallery/tag-rules/fixture-rule', 'PUT', { ...ruleInput, id: 'wrong' })).status, 400);
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags', 'POST', { tagId: 'child' })).body.data.tagIds, ['manual', 'automatic', 'child']);
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags/child', 'DELETE')).body.data.tagIds, ['manual', 'automatic']);
    const manager = await (await fetch(`${f.baseUrl}/gallery/tag-manager`)).text();
    assert.match(manager, /&lt;script&gt;fixture&lt;\/script&gt;/);
    assert.doesNotMatch(manager, /<script>fixture<\/script>/);
    assert.equal((await f.request('/gallery/tags/automatic', 'DELETE')).status, 200);
    assert.deepEqual((await f.request('/gallery/tags/child')).body.data.path.map((tag: any) => tag.id), ['manual', 'child']);
    assert.deepEqual((await f.request('/gallery/tag-rules')).body.data.rules, []);
    assert.deepEqual((await f.request('/gallery/media/fixture-png/tags')).body.data.tagIds, ['manual']);
    assert.deepEqual(Buffer.from(await (await fetch(`${f.baseUrl}/gallery/media/fixture-png/content`)).arrayBuffer()), png);
    const repository = new SqliteGalleryImportRepository(f.databaseFilePath);
    try { assert.equal(repository.listCommittedMedia().length, 1); } finally { repository.close(); }
  } finally { await f.close(); }
});
