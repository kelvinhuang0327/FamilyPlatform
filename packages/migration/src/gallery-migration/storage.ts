import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

export class GalleryStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GalleryStorageError';
    delete this.stack;
  }
}

const publicError = (message: string): GalleryStorageError =>
  new GalleryStorageError(message);

export interface ObjectStorageWriteInput {
  readonly sha256: string;
  readonly byteLength: number;
  readonly data: Buffer;
}

export interface ObjectStorageWriteResult {
  readonly relativeKey: string;
  readonly physicalPath: string;
  readonly isNewObject: boolean;
  readonly byteLength: number;
  readonly sha256: string;
}

export function computeObjectRelativeKey(sha256: string): string {
  const normalized = sha256.trim().toLowerCase();
  if (normalized.length !== 64 || !/^[0-9a-f]{64}$/.test(normalized)) {
    throw publicError('Invalid SHA-256 hash formatting.');
  }
  const prefix = normalized.substring(0, 2);
  return `sha256/${prefix}/${normalized}`;
}

export class SqliteGalleryContentStorage {
  readonly #objectRootPath: string;

  constructor(objectRootPath: string) {
    if (
      typeof objectRootPath !== 'string' ||
      objectRootPath.trim().length === 0
    ) {
      throw publicError('An explicit object root path is required.');
    }
    this.#objectRootPath = path.resolve(objectRootPath);
    try {
      fs.mkdirSync(this.#objectRootPath, { recursive: true });
    } catch {
      throw publicError('Failed to initialize object root directory.');
    }
  }

  get objectRootPath(): string {
    return this.#objectRootPath;
  }

  getPhysicalPath(relativeKey: string): string {
    if (!relativeKey || relativeKey.includes('..') || relativeKey.includes('\0')) {
      throw publicError('Invalid relative object key.');
    }
    return path.join(this.#objectRootPath, relativeKey);
  }

  hasObject(sha256: string): boolean {
    const relativeKey = computeObjectRelativeKey(sha256);
    const physicalPath = this.getPhysicalPath(relativeKey);
    return fs.existsSync(physicalPath);
  }

  readObject(sha256: string): Buffer {
    const relativeKey = computeObjectRelativeKey(sha256);
    const physicalPath = this.getPhysicalPath(relativeKey);
    if (!fs.existsSync(physicalPath)) {
      throw publicError('Object not found in storage.');
    }
    try {
      const data = fs.readFileSync(physicalPath);
      const actualHash = createHash('sha256').update(data).digest('hex');
      if (actualHash.toLowerCase() !== sha256.toLowerCase()) {
        throw publicError('Stored object hash verification failed.');
      }
      return data;
    } catch (error) {
      if (error instanceof GalleryStorageError) throw error;
      throw publicError('Failed to read object from storage.');
    }
  }

  writeObject(input: ObjectStorageWriteInput): ObjectStorageWriteResult {
    const normalizedHash = input.sha256.trim().toLowerCase();
    if (normalizedHash.length !== 64 || !/^[0-9a-f]{64}$/.test(normalizedHash)) {
      throw publicError('Invalid SHA-256 hash formatting.');
    }

    if (input.data.length !== input.byteLength) {
      throw publicError('Data byte length does not match specified byte length.');
    }

    const calculatedHash = createHash('sha256').update(input.data).digest('hex');
    if (calculatedHash.toLowerCase() !== normalizedHash) {
      throw publicError('Data SHA-256 hash does not match specified sha256.');
    }

    const relativeKey = computeObjectRelativeKey(normalizedHash);
    const physicalPath = this.getPhysicalPath(relativeKey);

    // If file already exists, check hash and length
    if (fs.existsSync(physicalPath)) {
      try {
        const existingData = fs.readFileSync(physicalPath);
        const existingHash = createHash('sha256').update(existingData).digest('hex');
        if (
          existingData.length === input.byteLength &&
          existingHash.toLowerCase() === normalizedHash
        ) {
          return {
            relativeKey,
            physicalPath,
            isNewObject: false,
            byteLength: input.byteLength,
            sha256: normalizedHash,
          };
        } else {
          throw publicError('Existing object at target path has conflicting checksum.');
        }
      } catch (error) {
        if (error instanceof GalleryStorageError) throw error;
        throw publicError('Failed to verify existing object.');
      }
    }

    // Atomic write to temp path, then fsync, then rename
    const targetDir = path.dirname(physicalPath);
    const tmpDir = path.join(this.#objectRootPath, 'tmp');
    try {
      fs.mkdirSync(targetDir, { recursive: true });
      fs.mkdirSync(tmpDir, { recursive: true });
    } catch {
      throw publicError('Failed to create storage directories.');
    }

    const randomSuffix = Math.random().toString(36).substring(2, 10);
    const tempPath = path.join(tmpDir, `write-${normalizedHash}-${Date.now()}-${randomSuffix}.tmp`);

    try {
      const fd = fs.openSync(tempPath, 'w');
      fs.writeFileSync(fd, input.data);
      fs.fsyncSync(fd);
      fs.closeSync(fd);

      fs.renameSync(tempPath, physicalPath);
    } catch (error) {
      if (fs.existsSync(tempPath)) {
        try {
          fs.unlinkSync(tempPath);
        } catch {
          // ignore cleanup error
        }
      }
      if (error instanceof GalleryStorageError) throw error;
      throw publicError('Failed to write object atomically.');
    }

    // Verify written file
    try {
      const writtenData = fs.readFileSync(physicalPath);
      const writtenHash = createHash('sha256').update(writtenData).digest('hex');
      if (
        writtenData.length !== input.byteLength ||
        writtenHash.toLowerCase() !== normalizedHash
      ) {
        fs.unlinkSync(physicalPath);
        throw publicError('Post-write object hash verification failed.');
      }
    } catch (error) {
      if (error instanceof GalleryStorageError) throw error;
      throw publicError('Failed to verify object after write.');
    }

    return {
      relativeKey,
      physicalPath,
      isNewObject: true,
      byteLength: input.byteLength,
      sha256: normalizedHash,
    };
  }

  deleteObjectIfUnreferenced(sha256: string): boolean {
    const relativeKey = computeObjectRelativeKey(sha256);
    const physicalPath = this.getPhysicalPath(relativeKey);
    if (!fs.existsSync(physicalPath)) {
      return false;
    }
    try {
      fs.unlinkSync(physicalPath);
      return true;
    } catch {
      throw publicError('Failed to delete unreferenced object.');
    }
  }
}
