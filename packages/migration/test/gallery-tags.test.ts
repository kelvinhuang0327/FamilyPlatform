import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import {
  GalleryTagError, GalleryTagService, evaluateGalleryTagRule, evaluateGalleryTagRules,
  galleryTagPath, galleryTagTree, readGalleryTagRule, type GalleryTagRule,
} from '../src/gallery-tags.js';
import { executeGalleryImportCommit } from '../src/gallery-migration/commit.js';
import { SqliteGalleryImportRepository } from '../src/gallery-migration/repository.js';
import { computeObjectRelativeKey } from '../src/gallery-migration/storage.js';
import type { GalleryBackupEnvelopeV2 } from '../src/family-platform-v2/gallery.js';

const rule = (updates: Record<string, unknown> = {}): GalleryTagRule => ({
  id: 'image-rule', tagId: 'automatic', enabled: true, logicOperator: 'and', priority: 0,
  conditions: [{ type: 'fileType', operator: 'equals', value: 'image' }], ...updates,
} as GalleryTagRule);

const backup = (): GalleryBackupEnvelopeV2 => ({
  format: 'family-platform-local-backup', version: 2, createdAt: 1_780_000_000_000, includedDomains: ['gallery'],
  domains: { gallery: {
    tags: [{ id: 'manual', name: 'Manual fixture' }, { id: 'root', name: 'Root fixture' },
      { id: 'automatic', name: 'Automatic fixture', parentTagId: 'root',
        lineage: { parentTagId: 'root', path: ['untrusted-cache'], childTagIds: ['ignored'], evolution: [{ secret: 'discarded' }] } }],
    albums: [{ id: 'album-fixture', name: 'Fixture album', photoIds: ['media-one'] }],
    photos: ['one', 'two'].map((name, index) => {
      const data = Buffer.from(`synthetic-${name}`);
      return { id: `media-${name}`, mimeType: 'image/png', data: data.toString('base64'), byteLength: data.length,
        sha256: createHash('sha256').update(data).digest('hex'), tagIds: ['manual'], albumIds: index === 0 ? ['album-fixture'] : [] };
    }),
  } },
});

const fixture = () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'gallery-tag-fixture-'));
  const input = { databaseFilePath: path.join(directory, 'gallery.sqlite'), objectRootPath: path.join(directory, 'objects'), inputBackup: backup() };
  const commit = executeGalleryImportCommit(input);
  const repository = new SqliteGalleryImportRepository(input.databaseFilePath);
  return { directory, input, commit, repository, service: new GalleryTagService(repository),
    close: () => { repository.close(); fs.rmSync(directory, { recursive: true, force: true }); } };
};

test('safe evaluator supports AND/OR, priority, deduplication, operators and missing facts', () => {
  const bright = rule({ conditions: [{ type: 'brightness', operator: 'greaterThan', value: 128 }] });
  assert.equal(evaluateGalleryTagRule(bright, { mimeType: 'image/png' }, { brightness: 129 }), true);
  assert.equal(evaluateGalleryTagRule(bright, { mimeType: 'image/png' }, { brightness: 128 }), false);
  assert.equal(evaluateGalleryTagRule(bright, { mimeType: 'image/png' }), false);
  for (const [operator, expected] of [['equals', true], ['notEquals', false], ['greaterThan', false], ['lessThan', false],
    ['greaterThanOrEqual', true], ['lessThanOrEqual', true]] as const) {
    const numeric = rule({ conditions: [{ type: 'greenRatio', operator, value: 0.3 }] });
    assert.equal(evaluateGalleryTagRule(numeric, { mimeType: 'image/png' }, { greenRatio: 0.3 }), expected);
    assert.equal(evaluateGalleryTagRule(numeric, { mimeType: 'image/png' }), false);
  }
  const conditions = [...rule().conditions, ...bright.conditions];
  assert.equal(evaluateGalleryTagRule(rule({ conditions }), { mimeType: 'image/png' }), false);
  assert.equal(evaluateGalleryTagRule(rule({ conditions, logicOperator: 'or' }), { mimeType: 'image/png' }), true);
  assert.equal(evaluateGalleryTagRule(rule({ enabled: false }), { mimeType: 'image/png' }), false);
  assert.equal(evaluateGalleryTagRule(rule(), { mimeType: 'application/pdf' }), false);
  assert.equal(evaluateGalleryTagRule(rule({ conditions: [{ type: 'hasCameraInfo', operator: 'equals', value: false }] }),
    { mimeType: 'image/png' }, { hasCameraInfo: false }), true);
  assert.deepEqual(evaluateGalleryTagRules([rule({ id: 'second', priority: 2 }), rule({ id: 'first', tagId: 'other' }), rule()],
    { mimeType: 'image/png' }), ['other', 'automatic']);
});

test('unknown, person, location and malformed conditions reject the whole rule even in OR', () => {
  for (const type of ['unknown', 'hasLocation', 'faceCount', 'containsPerson', 'personCount', 'skinRatio']) {
    const unsafe = rule({ logicOperator: 'or', conditions: [...rule().conditions, { type, operator: 'equals', value: true }] });
    assert.equal(readGalleryTagRule(unsafe), undefined);
    assert.equal(evaluateGalleryTagRule(unsafe, { mimeType: 'image/png' }), false);
  }
  for (const condition of [
    { type: 'brightness', operator: 'greaterThan', value: '128' },
    { type: 'brightness', operator: 'greaterThan', value: NaN },
    { type: 'brightness', operator: 'greaterThan', value: Infinity },
    { type: 'greenRatio', operator: 'equals', value: 1.01 },
    { type: 'fileType', operator: 'contains', value: 'image' },
    { type: 'fileType', operator: 'equals', value: true },
    { type: 'hasCameraInfo', operator: 'equals', value: 'false' },
    { type: 'brightness', operator: 'unexpected', value: 1 },
  ]) assert.equal(evaluateGalleryTagRule(rule({ logicOperator: 'or', conditions: [...rule().conditions, condition] }), { mimeType: 'image/png' }), false);
  assert.equal(evaluateGalleryTagRule(rule({ conditions: [] }), { mimeType: 'image/png' }), false);
  assert.equal(evaluateGalleryTagRule(rule({ logicOperator: 'xor' }), { mimeType: 'image/png' }), false);
  assert.equal(evaluateGalleryTagRule(rule(), { mimeType: 'image/png' }, { brightness: -1 }), false);
  assert.equal(readGalleryTagRule({ ...rule(), faceEmbeddings: ['synthetic-unsupported'] }), undefined);
});

test('adapter creates, moves and derives subtrees atomically; missing parents and cycles leave state intact', () => {
  const f = fixture();
  try {
    f.service.createTag({ id: 'child', name: 'Child', parentTagId: 'automatic' });
    f.service.createTag({ id: 'grandchild', name: 'Grandchild', parentTagId: 'child' });
    assert.deepEqual(galleryTagPath(f.repository.listTags(), 'grandchild').map(tag => tag.id), ['root', 'automatic', 'child', 'grandchild']);
    const before = f.repository.listTags();
    for (const [id, parent] of [['root', 'grandchild'], ['child', 'child'], ['automatic', 'missing-parent']]) {
      assert.throws(() => f.service.moveTag(id!, parent!), GalleryTagError);
      assert.deepEqual(f.repository.listTags(), before);
    }
    f.service.moveTag('child', 'manual');
    assert.deepEqual(galleryTagPath(f.repository.listTags(), 'grandchild').map(tag => tag.id), ['manual', 'child', 'grandchild']);
    f.service.moveTag('child', 'manual');
    assert.deepEqual(galleryTagTree(f.repository.listTags())[0]?.children[0]?.children[0]?.path, ['manual', 'child']);
    f.service.moveTag('child', null);
    assert.deepEqual(galleryTagPath(f.repository.listTags(), 'grandchild').map(tag => tag.id), ['child', 'grandchild']);
    assert.throws(() => f.service.createTag({ id: 'orphan', name: 'Orphan', parentTagId: 'missing' }), GalleryTagError);
    assert.equal(f.repository.listTags().some(tag => tag.id === 'orphan'), false);
    assert.deepEqual(f.service.createTag({ id: 'child', name: 'Child' }), { id: 'child', name: 'Child' });
    assert.throws(() => f.service.createTag({ id: 'child', name: 'Conflicting' }), GalleryTagError);
  } finally { f.close(); }
});

test('album rule application is additive, idempotent, durable and does not change media content', () => {
  const f = fixture();
  try {
    const media = f.repository.listCommittedMedia();
    const objectPath = path.join(f.input.objectRootPath, computeObjectRelativeKey(media[0]!.contentSha256));
    const bytes = fs.readFileSync(objectPath);
    f.service.saveRule(rule());
    f.service.saveRule(rule({ id: 'duplicate-target', priority: 5 }));
    assert.deepEqual(f.service.applyRules({ albumId: 'album-fixture' }), { evaluatedMediaCount: 1, changedMediaCount: 1, addedTagCount: 1 });
    assert.deepEqual(f.repository.findCommittedMediaById('media-one')?.tagIds, ['manual', 'automatic']);
    assert.deepEqual(f.repository.findCommittedMediaById('media-two')?.tagIds, ['manual']);
    assert.deepEqual(f.service.applyRules({ albumId: 'album-fixture' }), { evaluatedMediaCount: 1, changedMediaCount: 0, addedTagCount: 0 });
    f.repository.close();
    const reopened = new SqliteGalleryImportRepository(f.input.databaseFilePath);
    try {
      assert.deepEqual(reopened.findCommittedMediaById('media-one')?.tagIds, ['manual', 'automatic']);
      assert.equal(reopened.listTagRules().length, 2);
      assert.deepEqual(new GalleryTagService(reopened).applyRules(), { evaluatedMediaCount: 2, changedMediaCount: 1, addedTagCount: 1 });
    } finally { reopened.close(); }
    assert.deepEqual(fs.readFileSync(objectPath), bytes);
  } finally { f.close(); }
});

test('explicit safe measurements apply metrics without persisting them; invalid facts cause no partial writes', () => {
  const f = fixture();
  try {
    f.service.saveRule(rule({ conditions: [{ type: 'brightness', operator: 'greaterThanOrEqual', value: 200 }] }));
    assert.equal(f.service.applyRules().addedTagCount, 0);
    assert.equal(f.service.applyRules({ factsByMediaId: { 'media-one': { brightness: 200 }, 'media-two': { brightness: 100 } } }).addedTagCount, 1);
    const before = f.repository.listCommittedMedia();
    for (const factsByMediaId of [{ 'media-two': { brightness: 256 } }, { missing: { brightness: 200 } }, { 'media-two': { faceCount: 0 } }]) {
      assert.throws(() => f.service.applyRules({ factsByMediaId: factsByMediaId as any }), GalleryTagError);
      assert.deepEqual(f.repository.listCommittedMedia(), before);
    }
    const database = new DatabaseSync(f.input.databaseFilePath);
    try {
      const payloads = database.prepare('SELECT payload FROM gallery_committed_media').all();
      assert.ok(payloads.every(row => !String(row.payload).includes('brightness')));
    } finally { database.close(); }
  } finally { f.close(); }
});

test('rule edit, disable, deletion and manual membership do not erase other labels', () => {
  const f = fixture();
  try {
    f.service.saveRule(rule({ enabled: false }));
    assert.equal(f.service.applyRules().addedTagCount, 0);
    f.service.saveRule(rule());
    assert.equal(f.service.applyRules().addedTagCount, 2);
    assert.deepEqual(f.service.setManualTag('media-one', 'root', true), ['manual', 'automatic', 'root']);
    assert.deepEqual(f.service.setManualTag('media-one', 'root', true), ['manual', 'automatic', 'root']);
    assert.deepEqual(f.service.setManualTag('media-one', 'automatic', false), ['manual', 'root']);
    f.service.deleteRule('image-rule');
    assert.equal(f.service.applyRules().addedTagCount, 0);
    assert.throws(() => f.service.saveRule(rule({ tagId: 'missing' })), GalleryTagError);
    assert.throws(() => f.service.setManualTag('missing', 'manual', true), GalleryTagError);
    assert.throws(() => f.service.applyRules({ albumId: 'missing' }), GalleryTagError);
    assert.deepEqual(f.repository.listTagRules(), []);
    assert.deepEqual(f.repository.findCommittedMediaById('media-one')?.tagIds, ['manual', 'root']);
  } finally { f.close(); }
});

test('deletion splices children, removes targeted rules and references, preserves descendants/manual labels and replay does not resurrect', () => {
  const f = fixture();
  try {
    f.service.createTag({ id: 'child', name: 'Child', parentTagId: 'automatic' });
    f.service.createTag({ id: 'grandchild', name: 'Grandchild', parentTagId: 'child' });
    f.service.saveRule(rule());
    f.service.applyRules();
    f.service.deleteTag('automatic');
    assert.deepEqual(galleryTagPath(f.repository.listTags(), 'grandchild').map(tag => tag.id), ['root', 'child', 'grandchild']);
    assert.deepEqual(f.repository.listTagRules(), []);
    assert.ok(f.repository.listCommittedMedia().every(media => JSON.stringify(media.tagIds) === '["manual"]'));
    const replay = executeGalleryImportCommit(f.input);
    assert.equal(replay.isIdempotentReplay, true);
    assert.equal(f.repository.listTags().some(tag => tag.id === 'automatic'), false);
    f.service.deleteTag('root');
    assert.deepEqual(galleryTagPath(f.repository.listTags(), 'grandchild').map(tag => tag.id), ['child', 'grandchild']);
  } finally { f.close(); }
});

test('import persists only projected lineage, rejects invalid hierarchy atomically and preserves local moves on replay', () => {
  const f = fixture();
  try {
    assert.deepEqual(f.repository.listTags().find(tag => tag.id === 'automatic'), { id: 'automatic', name: 'Automatic fixture', parentTagId: 'root' });
    f.service.moveTag('automatic', 'manual');
    executeGalleryImportCommit(f.input);
    assert.equal(f.repository.listTags().find(tag => tag.id === 'automatic')?.parentTagId, 'manual');
    const invalid = backup();
    invalid.createdAt++;
    invalid.domains.gallery.tags.push({ id: 'orphan', name: 'Orphan', parentTagId: 'missing' });
    const before = f.repository.listCommittedMedia();
    assert.throws(() => executeGalleryImportCommit({ ...f.input, inputBackup: invalid }));
    assert.deepEqual(f.repository.listCommittedMedia(), before);
    assert.equal(f.repository.listTags().some(tag => tag.id === 'orphan'), false);
    const db = new DatabaseSync(f.input.databaseFilePath);
    try {
      assert.equal(JSON.stringify(db.prepare('SELECT * FROM gallery_tags').all()).includes('untrusted-cache'), false);
    } finally { db.close(); }
  } finally { f.close(); }
});

test('pre-tag databases backfill metadata once on replay and survive restart without replacing manual IDs', () => {
  const f = fixture();
  try {
    f.repository.close();
    const old = new DatabaseSync(f.input.databaseFilePath);
    old.exec('DROP TABLE gallery_tags; DROP TABLE gallery_tag_rules; DROP TABLE gallery_tag_import_runs;');
    old.close();
    const replay = executeGalleryImportCommit(f.input);
    assert.equal(replay.isIdempotentReplay, true);
    const reopened = new SqliteGalleryImportRepository(f.input.databaseFilePath);
    try {
      assert.equal(reopened.listTags().length, 3);
      assert.deepEqual(reopened.findCommittedMediaById('media-one')?.tagIds, ['manual']);
      new GalleryTagService(reopened).deleteTag('automatic');
    } finally { reopened.close(); }
    executeGalleryImportCommit(f.input);
    const final = new SqliteGalleryImportRepository(f.input.databaseFilePath);
    try { assert.equal(final.listTags().some(tag => tag.id === 'automatic'), false); } finally { final.close(); }
  } finally { f.close(); }
});

test('corrupt persisted hierarchy and addon schema fail closed without recursive traversal', () => {
  const f = fixture();
  try {
    const db = new DatabaseSync(f.input.databaseFilePath);
    db.prepare('UPDATE gallery_tags SET parent_tag_id = ? WHERE tag_id = ?').run('automatic', 'root');
    assert.throws(() => f.repository.listTags());
    db.prepare('UPDATE gallery_tags SET parent_tag_id = NULL WHERE tag_id = ?').run('root');
    assert.equal(f.repository.listTags().length, 3);
    f.repository.close();
    db.exec('DROP TABLE gallery_tag_rules; CREATE TABLE gallery_tag_rules (payload TEXT) STRICT;');
    db.close();
    assert.throws(() => new SqliteGalleryImportRepository(f.input.databaseFilePath));
  } finally { f.close(); }
});

test('storage failure during batch rule application rolls back earlier media changes', () => {
  const f = fixture();
  try {
    f.service.saveRule(rule());
    const db = new DatabaseSync(f.input.databaseFilePath);
    db.exec(`CREATE TRIGGER fixture_fail_second_tag_update BEFORE UPDATE OF tag_ids_json ON gallery_committed_media
      WHEN OLD.media_id = 'media-two' BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END;`);
    try {
      assert.throws(() => f.service.applyRules());
      assert.deepEqual(f.repository.listCommittedMedia().map(media => media.tagIds), [['manual'], ['manual']]);
      db.exec('DROP TRIGGER fixture_fail_second_tag_update;');
      assert.equal(f.service.applyRules().addedTagCount, 2);
    } finally { db.close(); }
  } finally { f.close(); }
});
