import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import {
  SqliteGalleryContentStorage,
  computeObjectRelativeKey,
  GalleryStorageError,
} from '../src/gallery-migration/storage.js';

describe('Gallery Import Content Storage', () => {
  it('computes correct content-addressed object key sha256/<first-two>/<full-hash>', () => {
    const hash = 'a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e';
    const key = computeObjectRelativeKey(hash);
    assert.equal(key, `sha256/a1/${hash}`);
  });

  it('verifies SHA-256 and byte length during object write', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp2-b020-test-storage-'));
    const storage = new SqliteGalleryContentStorage(tmpDir);

    try {
      const data = Buffer.from('hello world', 'utf8');
      const sha256 = createHash('sha256').update(data).digest('hex');

      // Valid write
      const result = storage.writeObject({
        data,
        byteLength: data.length,
        sha256,
      });

      assert.equal(result.isNewObject, true);
      assert.equal(result.sha256, sha256);
      assert.equal(result.relativeKey, `sha256/${sha256.substring(0, 2)}/${sha256}`);
      assert.equal(fs.existsSync(result.physicalPath), true);

      // Byte length mismatch throws
      assert.throws(
        () =>
          storage.writeObject({
            data,
            byteLength: 999,
            sha256,
          }),
        GalleryStorageError,
      );

      // SHA-256 mismatch throws
      assert.throws(
        () =>
          storage.writeObject({
            data,
            byteLength: data.length,
            sha256: '0000000000000000000000000000000000000000000000000000000000000000',
          }),
        GalleryStorageError,
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reuses existing physical object for duplicate content write without duplicating write', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fp2-b020-test-storage-dup-'));
    const storage = new SqliteGalleryContentStorage(tmpDir);

    try {
      const data = Buffer.from('duplicate test content', 'utf8');
      const sha256 = createHash('sha256').update(data).digest('hex');

      const res1 = storage.writeObject({ data, byteLength: data.length, sha256 });
      assert.equal(res1.isNewObject, true);

      const res2 = storage.writeObject({ data, byteLength: data.length, sha256 });
      assert.equal(res2.isNewObject, false);
      assert.equal(res1.physicalPath, res2.physicalPath);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
