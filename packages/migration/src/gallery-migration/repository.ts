import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  readGalleryTag, readGalleryTagRule, validateGalleryTags,
  type GalleryTag, type GalleryTagRule, type GalleryTagStorageTransaction,
} from '../gallery-tags.js';

const SCHEMA_VERSION = 2;

export class GalleryImportRepositoryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GalleryImportRepositoryError';
    delete this.stack;
  }
}

const publicError = (message: string): GalleryImportRepositoryError =>
  new GalleryImportRepositoryError(message);

const databaseCall = <T>(operation: () => T): T => {
  try {
    return operation();
  } catch (error) {
    if (error instanceof GalleryImportRepositoryError) throw error;
    throw publicError('Gallery import SQLite repository operation failed.');
  }
};

export interface GalleryImportRunRecord {
  readonly importRunId: string;
  readonly sourceBackupHash: string;
  readonly scopeId: string;
  readonly externalRequestId?: string | undefined;
  readonly status: 'committed' | 'rolled_back';
  readonly createdAt: number;
  readonly committedAt: number;
  readonly totalPreviewCount: number;
  readonly acceptedMediaCount: number;
  readonly rejectedMediaCount: number;
  readonly duplicateMediaCount: number;
  readonly privacyExcludedCount: number;
  readonly committedMediaCount: number;
  readonly uniqueObjectCount: number;
  readonly deduplicatedRefCount: number;
  readonly committedByteTotal: number;
}

export interface GalleryCommittedMediaRecord {
  readonly importRunId: string;
  readonly mediaId: string;
  readonly contentSha256: string;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly objectRelativeKey: string;
  readonly displayName?: string | undefined;
  readonly albumIds?: string[] | undefined;
  readonly tagIds?: string[] | undefined;
  readonly sourceCreatedAt?: number | undefined;
  readonly committedAt: number;
}

export interface GalleryAlbumMetadata {
  readonly id: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly coverMediaId?: string | undefined;
  readonly createdAt?: number | undefined;
  readonly updatedAt?: number | undefined;
}

export interface GalleryAlbumRecord extends GalleryAlbumMetadata {
  readonly mediaIds: readonly string[];
}

export interface CreateGalleryAlbumInput {
  readonly id?: string | undefined;
  readonly name: string;
  readonly description?: string | undefined;
}

export interface UpdateGalleryAlbumInput {
  readonly name?: string | undefined;
  readonly description?: string | null | undefined;
  readonly coverMediaId?: string | null | undefined;
}

export interface GalleryObjectReferenceRecord {
  readonly contentSha256: string;
  readonly importRunId: string;
  readonly mediaId: string;
  readonly objectRelativeKey: string;
  readonly createdAt: number;
}

export interface GalleryRollbackAuditRecord {
  readonly auditId: string;
  readonly importRunId: string;
  readonly removedMediaCount: number;
  readonly retainedSharedObjectCount: number;
  readonly deletedUnreferencedObjectCount: number;
  readonly rolledBackAt: number;
}

const expectedColumns = {
  gallery_import_runs: [
    ['entry_order', 'INTEGER', 0, 1],
    ['import_run_id', 'TEXT', 1, 0],
    ['source_backup_hash', 'TEXT', 1, 0],
    ['scope_id', 'TEXT', 1, 0],
    ['status', 'TEXT', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
    ['committed_at', 'INTEGER', 1, 0],
    ['total_preview_count', 'INTEGER', 1, 0],
    ['accepted_media_count', 'INTEGER', 1, 0],
    ['rejected_media_count', 'INTEGER', 1, 0],
    ['duplicate_media_count', 'INTEGER', 1, 0],
    ['privacy_excluded_count', 'INTEGER', 1, 0],
    ['committed_media_count', 'INTEGER', 1, 0],
    ['unique_object_count', 'INTEGER', 1, 0],
    ['deduplicated_ref_count', 'INTEGER', 1, 0],
    ['committed_byte_total', 'INTEGER', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  gallery_committed_media: [
    ['entry_order', 'INTEGER', 0, 1],
    ['import_run_id', 'TEXT', 1, 0],
    ['media_id', 'TEXT', 1, 0],
    ['content_sha256', 'TEXT', 1, 0],
    ['mime_type', 'TEXT', 1, 0],
    ['byte_length', 'INTEGER', 1, 0],
    ['object_relative_key', 'TEXT', 1, 0],
    ['display_name', 'TEXT', 0, 0],
    ['album_ids_json', 'TEXT', 0, 0],
    ['tag_ids_json', 'TEXT', 0, 0],
    ['source_created_at', 'INTEGER', 0, 0],
    ['committed_at', 'INTEGER', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  gallery_object_references: [
    ['entry_order', 'INTEGER', 0, 1],
    ['content_sha256', 'TEXT', 1, 0],
    ['import_run_id', 'TEXT', 1, 0],
    ['media_id', 'TEXT', 1, 0],
    ['object_relative_key', 'TEXT', 1, 0],
    ['created_at', 'INTEGER', 1, 0],
  ],
  gallery_rollback_audits: [
    ['entry_order', 'INTEGER', 0, 1],
    ['audit_id', 'TEXT', 1, 0],
    ['import_run_id', 'TEXT', 1, 0],
    ['removed_media_count', 'INTEGER', 1, 0],
    ['retained_shared_object_count', 'INTEGER', 1, 0],
    ['deleted_unreferenced_object_count', 'INTEGER', 1, 0],
    ['rolled_back_at', 'INTEGER', 1, 0],
    ['payload', 'TEXT', 1, 0],
  ],
  gallery_albums: [
    ['entry_order', 'INTEGER', 0, 1],
    ['album_id', 'TEXT', 1, 0],
    ['name', 'TEXT', 1, 0],
    ['description', 'TEXT', 0, 0],
    ['cover_media_id', 'TEXT', 0, 0],
    ['created_at', 'INTEGER', 0, 0],
    ['updated_at', 'INTEGER', 0, 0],
    ['payload', 'TEXT', 1, 0],
  ],
} as const;

const preAlbumExpectedColumns = {
  gallery_import_runs: expectedColumns.gallery_import_runs,
  gallery_committed_media: expectedColumns.gallery_committed_media,
  gallery_object_references: expectedColumns.gallery_object_references,
  gallery_rollback_audits: expectedColumns.gallery_rollback_audits,
} as const;

const assertCompatibleSchema = (
  database: DatabaseSync,
  columnsByTable: Record<string, readonly (readonly [string, string, number, number])[]>,
): void => {
  for (const [table, expected] of Object.entries(columnsByTable)) {
    const sqlRow = database.prepare(
      "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?",
    ).get(table);
    if (sqlRow === undefined || typeof sqlRow.sql !== 'string') {
      throw publicError('The Gallery import SQLite schema is incompatible.');
    }
    if (!sqlRow.sql.toUpperCase().trimEnd().endsWith('STRICT')) {
      throw publicError('The Gallery import SQLite schema is incompatible.');
    }
    const columns = database.prepare(`PRAGMA table_info('${table}')`).all();
    if (columns.length !== expected.length) {
      throw publicError('The Gallery import SQLite schema is incompatible.');
    }
    for (const [index, [name, type, notNull, primaryKey]] of expected.entries()) {
      const column = columns[index];
      if (
        column === undefined ||
        column.name !== name ||
        column.type !== type ||
        column.notnull !== notNull ||
        column.pk !== primaryKey
      ) {
        throw publicError('The Gallery import SQLite schema is incompatible.');
      }
    }
  }
};

const initializeDatabase = (database: DatabaseSync): void => {
  const versionRow = database.prepare('PRAGMA user_version').get();
  const version = versionRow?.user_version;
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    throw publicError('The Gallery import SQLite schema is incompatible.');
  }
  if (version !== 0 && version !== 1 && version !== SCHEMA_VERSION) {
    throw publicError('The Gallery import SQLite schema is incompatible.');
  }

  if (version === 0) {
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS gallery_import_runs (
        entry_order INTEGER PRIMARY KEY,
        import_run_id TEXT NOT NULL,
        source_backup_hash TEXT NOT NULL,
        scope_id TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('committed', 'rolled_back')),
        created_at INTEGER NOT NULL,
        committed_at INTEGER NOT NULL,
        total_preview_count INTEGER NOT NULL,
        accepted_media_count INTEGER NOT NULL,
        rejected_media_count INTEGER NOT NULL,
        duplicate_media_count INTEGER NOT NULL,
        privacy_excluded_count INTEGER NOT NULL,
        committed_media_count INTEGER NOT NULL,
        unique_object_count INTEGER NOT NULL,
        deduplicated_ref_count INTEGER NOT NULL,
        committed_byte_total INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS gallery_import_runs_id
        ON gallery_import_runs (import_run_id);
      CREATE INDEX IF NOT EXISTS gallery_import_runs_source
        ON gallery_import_runs (source_backup_hash, scope_id);

      CREATE TABLE IF NOT EXISTS gallery_committed_media (
        entry_order INTEGER PRIMARY KEY,
        import_run_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        content_sha256 TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        byte_length INTEGER NOT NULL,
        object_relative_key TEXT NOT NULL,
        display_name TEXT,
        album_ids_json TEXT,
        tag_ids_json TEXT,
        source_created_at INTEGER,
        committed_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS gallery_committed_media_run
        ON gallery_committed_media (import_run_id);
      CREATE INDEX IF NOT EXISTS gallery_committed_media_sha
        ON gallery_committed_media (content_sha256);

      CREATE TABLE IF NOT EXISTS gallery_object_references (
        entry_order INTEGER PRIMARY KEY,
        content_sha256 TEXT NOT NULL,
        import_run_id TEXT NOT NULL,
        media_id TEXT NOT NULL,
        object_relative_key TEXT NOT NULL,
        created_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS gallery_object_references_sha
        ON gallery_object_references (content_sha256);
      CREATE INDEX IF NOT EXISTS gallery_object_references_run
        ON gallery_object_references (import_run_id);

      CREATE TABLE IF NOT EXISTS gallery_rollback_audits (
        entry_order INTEGER PRIMARY KEY,
        audit_id TEXT NOT NULL,
        import_run_id TEXT NOT NULL,
        removed_media_count INTEGER NOT NULL,
        retained_shared_object_count INTEGER NOT NULL,
        deleted_unreferenced_object_count INTEGER NOT NULL,
        rolled_back_at INTEGER NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS gallery_rollback_audits_id
        ON gallery_rollback_audits (audit_id);
      CREATE INDEX IF NOT EXISTS gallery_rollback_audits_run
        ON gallery_rollback_audits (import_run_id);

      CREATE TABLE IF NOT EXISTS gallery_albums (
        entry_order INTEGER PRIMARY KEY,
        album_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        cover_media_id TEXT,
        created_at INTEGER,
        updated_at INTEGER,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS gallery_albums_id
        ON gallery_albums (album_id);

      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  } else if (version === 1) {
    assertCompatibleSchema(database, preAlbumExpectedColumns);
    database.exec(`
      BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS gallery_albums (
        entry_order INTEGER PRIMARY KEY,
        album_id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT,
        cover_media_id TEXT,
        created_at INTEGER,
        updated_at INTEGER,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS gallery_albums_id
        ON gallery_albums (album_id);
      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  }

  assertCompatibleSchema(database, expectedColumns);
  initializeGalleryTagSchema(database);
};

// Additive tables leave the existing v1/v2 import schema and media payloads intact.
const initializeGalleryTagSchema = (database: DatabaseSync): void => {
  database.exec('BEGIN IMMEDIATE');
  try {
    database.exec(`
      CREATE TABLE IF NOT EXISTS gallery_tags (
        tag_id TEXT PRIMARY KEY NOT NULL,
        name TEXT NOT NULL,
        parent_tag_id TEXT
      ) STRICT;
      CREATE TABLE IF NOT EXISTS gallery_tag_rules (
        rule_id TEXT PRIMARY KEY NOT NULL,
        tag_id TEXT NOT NULL,
        payload TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS gallery_tag_import_runs (
        import_run_id TEXT PRIMARY KEY NOT NULL
      ) STRICT;
    `);
    assertCompatibleSchema(database, {
      gallery_tags: [['tag_id', 'TEXT', 1, 1], ['name', 'TEXT', 1, 0], ['parent_tag_id', 'TEXT', 0, 0]],
      gallery_tag_rules: [['rule_id', 'TEXT', 1, 1], ['tag_id', 'TEXT', 1, 0], ['payload', 'TEXT', 1, 0]],
      gallery_tag_import_runs: [['import_run_id', 'TEXT', 1, 1]],
    });
    database.exec('COMMIT');
  } catch (error) {
    if (database.isTransaction) database.exec('ROLLBACK');
    throw error;
  }
};

export interface SqliteGalleryImportRepositoryTransaction extends GalleryTagStorageTransaction {
  markTagMetadataForRun(importRunId: string): void;
  saveRun(run: GalleryImportRunRecord): void;
  updateRunStatus(importRunId: string, status: 'committed' | 'rolled_back'): void;
  saveAlbums(albums: GalleryAlbumMetadata[]): void;
  updateAlbumMetadata(album: GalleryAlbumMetadata): void;
  saveMediaList(mediaList: GalleryCommittedMediaRecord[]): void;
  updateMediaAlbumIds(importRunId: string, mediaId: string, albumIds: string[]): number;
  saveObjectReferences(refs: GalleryObjectReferenceRecord[]): void;
  saveRollbackAudit(audit: GalleryRollbackAuditRecord): void;
  removeMediaByRun(importRunId: string): number;
  removeObjectReferencesByRun(importRunId: string): number;
  removeAlbumMembership(albumId: string): number;
  deleteAlbum(albumId: string): void;
}

const MAX_ALBUM_ID_LENGTH = 256;
const MAX_ALBUM_NAME_LENGTH = 240;
const MAX_ALBUM_DESCRIPTION_LENGTH = 4000;

const normalizeAlbumId = (value: string | undefined, allowMissing = false): string | undefined => {
  if (value === undefined && allowMissing) return undefined;
  if (typeof value !== 'string') throw publicError('Gallery album ID is invalid.');
  const normalized = value.trim();
  if (
    normalized.length === 0
    || normalized.length > MAX_ALBUM_ID_LENGTH
    || normalized.includes('/')
    || normalized.includes('\\')
    || normalized.includes('\0')
    || normalized.includes('..')
  ) {
    throw publicError('Gallery album ID is invalid.');
  }
  return normalized;
};

const requireAlbumId = (value: string): string => {
  const normalized = normalizeAlbumId(value);
  if (normalized === undefined) throw publicError('Gallery album ID is invalid.');
  return normalized;
};

const normalizeAlbumName = (value: string): string => {
  if (typeof value !== 'string') throw publicError('Gallery album name is invalid.');
  const normalized = value.trim();
  if (normalized.length === 0 || normalized.length > MAX_ALBUM_NAME_LENGTH) {
    throw publicError('Gallery album name is invalid.');
  }
  return normalized;
};

const normalizeAlbumDescription = (value: string | null | undefined): string | undefined => {
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string' || value.length > MAX_ALBUM_DESCRIPTION_LENGTH) {
    throw publicError('Gallery album description is invalid.');
  }
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : undefined;
};

const normalizeTimestamp = (value: number | undefined, label: string): number | undefined => {
  if (value === undefined) return undefined;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw publicError(`Gallery album ${label} is invalid.`);
  }
  return value;
};

const decodeAlbumIds = (value: unknown): string[] => {
  if (typeof value !== 'string' || value.length === 0) return [];
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string' || item.length === 0 || seen.has(item)) continue;
      seen.add(item);
      result.push(item);
    }
    return result;
  } catch {
    return [];
  }
};

const optionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined;

const optionalNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;

const serializeAlbumMetadata = (metadata: GalleryAlbumMetadata): string => JSON.stringify(metadata);

export class SqliteGalleryImportRepository {
  readonly #database: DatabaseSync;
  #closed = false;

  constructor(databaseFilePath: string) {
    if (
      typeof databaseFilePath !== 'string' ||
      databaseFilePath.trim().length === 0 ||
      databaseFilePath === ':memory:'
    ) {
      throw publicError('An explicit SQLite database file path is required.');
    }

    let database: DatabaseSync | undefined;
    try {
      database = new DatabaseSync(databaseFilePath, {
        allowExtension: false,
        defensive: true,
        enableForeignKeyConstraints: true,
      });
      initializeDatabase(database);
    } catch (error) {
      if (database?.isOpen) {
        try {
          database.close();
        } catch {
          // ignore
        }
      }
      if (error instanceof GalleryImportRepositoryError) throw error;
      throw publicError('Failed to initialize Gallery import SQLite repository.');
    }
    this.#database = database;
  }

  close(): void {
    if (this.#closed) return;
    try {
      this.#database.close();
      this.#closed = true;
    } catch {
      throw publicError('Failed to close Gallery import SQLite repository.');
    }
  }

  transaction<T>(operation: (tx: SqliteGalleryImportRepositoryTransaction) => T): T {
    this.#assertOpen();
    databaseCall(() => this.#database.exec('BEGIN IMMEDIATE'));
    try {
      const result = operation(this.#createTransaction());
      databaseCall(() => this.#database.exec('COMMIT'));
      return structuredClone(result);
    } catch (error) {
      if (this.#database.isTransaction) {
        try {
          this.#database.exec('ROLLBACK');
        } catch {
          throw publicError('Gallery import SQLite repository transaction rollback failed.');
        }
      }
      throw error;
    }
  }

  findRunById(importRunId: string): GalleryImportRunRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT import_run_id, source_backup_hash, scope_id, status, created_at, committed_at,
               total_preview_count, accepted_media_count, rejected_media_count, duplicate_media_count,
               privacy_excluded_count, committed_media_count, unique_object_count, deduplicated_ref_count,
               committed_byte_total
        FROM gallery_import_runs
        WHERE import_run_id = ?
        LIMIT 1
      `).get(importRunId);
      if (!row) return undefined;
      return this.#decodeRunRow(row);
    });
  }

  findRunBySourceAndScope(sourceBackupHash: string, scopeId: string): GalleryImportRunRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT import_run_id, source_backup_hash, scope_id, status, created_at, committed_at,
               total_preview_count, accepted_media_count, rejected_media_count, duplicate_media_count,
               privacy_excluded_count, committed_media_count, unique_object_count, deduplicated_ref_count,
               committed_byte_total, payload
        FROM gallery_import_runs
        WHERE source_backup_hash = ? AND scope_id = ?
        ORDER BY entry_order DESC
        LIMIT 1
      `).get(sourceBackupHash, scopeId);
      if (!row) return undefined;
      return this.#decodeRunRow(row);
    });
  }

  findRunByExternalRequestId(externalRequestId: string): GalleryImportRunRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const rows = this.#database.prepare(`
        SELECT import_run_id, source_backup_hash, scope_id, status, created_at, committed_at,
               total_preview_count, accepted_media_count, rejected_media_count, duplicate_media_count,
               privacy_excluded_count, committed_media_count, unique_object_count, deduplicated_ref_count,
               committed_byte_total, payload
        FROM gallery_import_runs
        ORDER BY entry_order DESC
      `).all();
      for (const row of rows) {
        if (typeof row.payload === 'string') {
          try {
            const parsed = JSON.parse(row.payload as string);
            if (parsed.externalRequestId === externalRequestId) {
              return this.#decodeRunRow(row);
            }
          } catch {
            // ignore
          }
        }
      }
      return undefined;
    });
  }

  listMediaByRun(importRunId: string): GalleryCommittedMediaRecord[] {
    this.#assertOpen();
    return databaseCall(() => {
      const rows = this.#database.prepare(`
        SELECT import_run_id, media_id, content_sha256, mime_type, byte_length, object_relative_key,
               display_name, album_ids_json, tag_ids_json, source_created_at, committed_at
        FROM gallery_committed_media
        WHERE import_run_id = ?
        ORDER BY entry_order ASC
      `).all(importRunId);
      return rows.map(r => this.#decodeMediaRow(r));
    });
  }

  listCommittedMedia(): GalleryCommittedMediaRecord[] {
    this.#assertOpen();
    return databaseCall(() => {
      const rows = this.#database.prepare(`
        SELECT media.import_run_id, media.media_id, media.content_sha256, media.mime_type,
               media.byte_length, media.object_relative_key, media.display_name,
               media.album_ids_json, media.tag_ids_json, media.source_created_at, media.committed_at
        FROM gallery_committed_media media
        JOIN gallery_import_runs run ON run.import_run_id = media.import_run_id
        WHERE run.status = 'committed'
        ORDER BY media.entry_order ASC
      `).all();
      return rows.map(row => this.#decodeMediaRow(row));
    });
  }

  findCommittedMediaById(mediaId: string): GalleryCommittedMediaRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT media.import_run_id, media.media_id, media.content_sha256, media.mime_type,
               media.byte_length, media.object_relative_key, media.display_name,
               media.album_ids_json, media.tag_ids_json, media.source_created_at, media.committed_at
        FROM gallery_committed_media media
        JOIN gallery_import_runs run ON run.import_run_id = media.import_run_id
        WHERE run.status = 'committed' AND media.media_id = ?
        ORDER BY media.entry_order DESC
        LIMIT 1
      `).get(mediaId);
      if (!row) return undefined;
      return this.#decodeMediaRow(row);
    });
  }

  listTags(): GalleryTag[] {
    this.#assertOpen();
    return databaseCall(() => {
      const tags = this.#database.prepare('SELECT tag_id, name, parent_tag_id FROM gallery_tags ORDER BY rowid').all()
        .map(row => ({ id: String(row.tag_id), name: String(row.name),
          ...(row.parent_tag_id === null ? {} : { parentTagId: String(row.parent_tag_id) }) }));
      validateGalleryTags(tags);
      return tags;
    });
  }

  hasTagMetadataForRun(importRunId: string): boolean {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare('SELECT 1 FROM gallery_tag_import_runs WHERE import_run_id = ?').get(importRunId) !== undefined);
  }

  listTagRules(): GalleryTagRule[] {
    this.#assertOpen();
    return databaseCall(() => this.#database.prepare('SELECT rule_id, tag_id, payload FROM gallery_tag_rules ORDER BY rule_id').all()
      .map(row => {
        const rule = readGalleryTagRule(JSON.parse(String(row.payload)));
        if (!rule || rule.id !== row.rule_id || rule.tagId !== row.tag_id) throw publicError('Gallery tag rule is invalid.');
        return rule;
      }));
  }

  listAlbums(): GalleryAlbumRecord[] {
    this.#assertOpen();
    return databaseCall(() => {
      const mediaIdsByAlbum = this.#albumMediaIdsById();
      const rows = this.#database.prepare(`
        SELECT album_id, name, description, cover_media_id, created_at, updated_at
        FROM gallery_albums
        ORDER BY CASE WHEN created_at IS NULL THEN 1 ELSE 0 END,
                 created_at DESC,
                 entry_order DESC
      `).all();
      return rows.map(row => this.#decodeAlbumRow(row, mediaIdsByAlbum));
    });
  }

  getAlbum(albumId: string): GalleryAlbumRecord | undefined {
    this.#assertOpen();
    const normalizedId = requireAlbumId(albumId);
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT album_id, name, description, cover_media_id, created_at, updated_at
        FROM gallery_albums
        WHERE album_id = ?
        LIMIT 1
      `).get(normalizedId);
      if (!row) return undefined;
      return this.#decodeAlbumRow(row, this.#albumMediaIdsById());
    });
  }

  createAlbum(input: CreateGalleryAlbumInput): GalleryAlbumRecord {
    this.#assertOpen();
    const id = normalizeAlbumId(input.id, true) ?? randomUUID();
    const metadata: GalleryAlbumMetadata = {
      id,
      name: normalizeAlbumName(input.name),
      description: normalizeAlbumDescription(input.description),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    this.transaction(tx => tx.saveAlbums([metadata]));
    const created = this.getAlbum(id);
    if (!created) throw publicError('Gallery album could not be created.');
    return created;
  }

  renameAlbum(albumId: string, name: string): GalleryAlbumRecord {
    return this.updateAlbum(albumId, { name });
  }

  updateAlbum(albumId: string, updates: UpdateGalleryAlbumInput): GalleryAlbumRecord {
    this.#assertOpen();
    const normalizedId = requireAlbumId(albumId);
    const existing = this.getAlbum(normalizedId);
    if (!existing) throw publicError('Gallery album was not found.');

    const description = Object.hasOwn(updates, 'description')
      ? normalizeAlbumDescription(updates.description)
      : existing.description;
    const coverMediaId = Object.hasOwn(updates, 'coverMediaId')
      ? normalizeAlbumId(updates.coverMediaId ?? undefined, true)
      : existing.coverMediaId;
    if (coverMediaId !== undefined) {
      const coverMedia = this.findCommittedMediaById(coverMediaId);
      if (!coverMedia || !(coverMedia.albumIds ?? []).includes(normalizedId)) {
        throw publicError('Gallery album cover must reference media in the album.');
      }
    }

    const metadata: GalleryAlbumMetadata = {
      id: normalizedId,
      name: Object.hasOwn(updates, 'name')
        ? normalizeAlbumName(updates.name ?? '')
        : existing.name,
      description,
      coverMediaId,
      createdAt: existing.createdAt,
      updatedAt: Date.now(),
    };
    this.transaction(tx => tx.updateAlbumMetadata(metadata));
    const updated = this.getAlbum(normalizedId);
    if (!updated) throw publicError('Gallery album could not be updated.');
    return updated;
  }

  deleteAlbum(albumId: string): void {
    this.#assertOpen();
    const normalizedId = requireAlbumId(albumId);
    if (!this.getAlbum(normalizedId)) throw publicError('Gallery album was not found.');
    this.transaction(tx => {
      tx.removeAlbumMembership(normalizedId);
      tx.deleteAlbum(normalizedId);
    });
  }

  addMediaToAlbum(albumId: string, mediaId: string): GalleryAlbumRecord {
    this.#assertOpen();
    const normalizedAlbumId = requireAlbumId(albumId);
    const normalizedMediaId = requireAlbumId(mediaId);
    const album = this.getAlbum(normalizedAlbumId);
    if (!album) throw publicError('Gallery album was not found.');
    const media = this.findCommittedMediaById(normalizedMediaId);
    if (!media) throw publicError('Gallery media was not found.');
    const albumIds = decodeAlbumIds(media.albumIds ? JSON.stringify(media.albumIds) : undefined);
    if (!albumIds.includes(normalizedAlbumId)) {
      albumIds.push(normalizedAlbumId);
      this.transaction(tx => tx.updateMediaAlbumIds(media.importRunId, media.mediaId, albumIds));
    }
    const updated = this.getAlbum(normalizedAlbumId);
    if (!updated) throw publicError('Gallery album was not found.');
    return updated;
  }

  removeMediaFromAlbum(albumId: string, mediaId: string): GalleryAlbumRecord {
    this.#assertOpen();
    const normalizedAlbumId = requireAlbumId(albumId);
    const normalizedMediaId = requireAlbumId(mediaId);
    const album = this.getAlbum(normalizedAlbumId);
    if (!album) throw publicError('Gallery album was not found.');
    const media = this.findCommittedMediaById(normalizedMediaId);
    if (!media) throw publicError('Gallery media was not found.');
    const albumIds = decodeAlbumIds(media.albumIds ? JSON.stringify(media.albumIds) : undefined)
      .filter(id => id !== normalizedAlbumId);
    this.transaction(tx => {
      tx.updateMediaAlbumIds(media.importRunId, media.mediaId, albumIds);
      if (album.coverMediaId === normalizedMediaId) {
        tx.updateAlbumMetadata({
          id: album.id,
          name: album.name,
          description: album.description,
          createdAt: album.createdAt,
          updatedAt: Date.now(),
        });
      }
    });
    const updated = this.getAlbum(normalizedAlbumId);
    if (!updated) throw publicError('Gallery album was not found.');
    return updated;
  }

  listObjectReferencesByRun(importRunId: string): GalleryObjectReferenceRecord[] {
    this.#assertOpen();
    return databaseCall(() => {
      const rows = this.#database.prepare(`
        SELECT content_sha256, import_run_id, media_id, object_relative_key, created_at
        FROM gallery_object_references
        WHERE import_run_id = ?
        ORDER BY entry_order ASC
      `).all(importRunId);
      return rows.map(r => ({
        contentSha256: r.content_sha256 as string,
        importRunId: r.import_run_id as string,
        mediaId: r.media_id as string,
        objectRelativeKey: r.object_relative_key as string,
        createdAt: r.created_at as number,
      }));
    });
  }

  countOtherCommittedReferencesForSha256(contentSha256: string, excludeRunId: string): number {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT COUNT(*) as count
        FROM gallery_object_references ref
        JOIN gallery_import_runs run ON ref.import_run_id = run.import_run_id
        WHERE ref.content_sha256 = ?
          AND ref.import_run_id != ?
          AND run.status = 'committed'
      `).get(contentSha256, excludeRunId);
      return Number(row?.count ?? 0);
    });
  }

  findRollbackAuditByRun(importRunId: string): GalleryRollbackAuditRecord | undefined {
    this.#assertOpen();
    return databaseCall(() => {
      const row = this.#database.prepare(`
        SELECT audit_id, import_run_id, removed_media_count, retained_shared_object_count,
               deleted_unreferenced_object_count, rolled_back_at
        FROM gallery_rollback_audits
        WHERE import_run_id = ?
        ORDER BY entry_order DESC
        LIMIT 1
      `).get(importRunId);
      if (!row) return undefined;
      return {
        auditId: row.audit_id as string,
        importRunId: row.import_run_id as string,
        removedMediaCount: row.removed_media_count as number,
        retainedSharedObjectCount: row.retained_shared_object_count as number,
        deletedUnreferencedObjectCount: row.deleted_unreferenced_object_count as number,
        rolledBackAt: row.rolled_back_at as number,
      };
    });
  }

  #albumMediaIdsById(): Map<string, string[]> {
    const result = new Map<string, string[]>();
    const rows = this.#database.prepare(`
      SELECT media.media_id, media.album_ids_json
      FROM gallery_committed_media media
      JOIN gallery_import_runs run ON run.import_run_id = media.import_run_id
      WHERE run.status = 'committed'
      ORDER BY media.entry_order ASC
    `).all();
    for (const row of rows) {
      const mediaId = typeof row.media_id === 'string' ? row.media_id : undefined;
      if (!mediaId) continue;
      for (const albumId of decodeAlbumIds(row.album_ids_json)) {
        const mediaIds = result.get(albumId) ?? [];
        if (!mediaIds.includes(mediaId)) mediaIds.push(mediaId);
        result.set(albumId, mediaIds);
      }
    }
    return result;
  }

  #decodeAlbumRow(
    row: Record<string, unknown>,
    mediaIdsByAlbum: Map<string, string[]>,
  ): GalleryAlbumRecord {
    const metadata: GalleryAlbumMetadata = {
      id: row.album_id as string,
      name: row.name as string,
      description: optionalString(row.description),
      coverMediaId: optionalString(row.cover_media_id),
      createdAt: optionalNumber(row.created_at),
      updatedAt: optionalNumber(row.updated_at),
    };
    return {
      ...metadata,
      mediaIds: Object.freeze([...(mediaIdsByAlbum.get(metadata.id) ?? [])]),
    };
  }

  #mediaReferencesAlbum(mediaId: string, albumId: string): boolean {
    const rows = this.#database.prepare(`
      SELECT media.album_ids_json
      FROM gallery_committed_media media
      JOIN gallery_import_runs run ON run.import_run_id = media.import_run_id
      WHERE run.status = 'committed' AND media.media_id = ?
    `).all(mediaId);
    return rows.some(row => decodeAlbumIds(row.album_ids_json).includes(albumId));
  }

  #assertOpen(): void {
    if (this.#closed || !this.#database.isOpen) {
      throw publicError('The Gallery import SQLite repository is closed.');
    }
  }

  #decodeRunRow(row: Record<string, unknown>): GalleryImportRunRecord {
    let externalRequestId: string | undefined = undefined;
    if (typeof row.payload === 'string') {
      try {
        const parsed = JSON.parse(row.payload as string);
        if (typeof parsed.externalRequestId === 'string') {
          externalRequestId = parsed.externalRequestId;
        }
      } catch {
        // ignore
      }
    }
    return {
      importRunId: row.import_run_id as string,
      sourceBackupHash: row.source_backup_hash as string,
      scopeId: row.scope_id as string,
      externalRequestId,
      status: row.status as 'committed' | 'rolled_back',
      createdAt: row.created_at as number,
      committedAt: row.committed_at as number,
      totalPreviewCount: row.total_preview_count as number,
      acceptedMediaCount: row.accepted_media_count as number,
      rejectedMediaCount: row.rejected_media_count as number,
      duplicateMediaCount: row.duplicate_media_count as number,
      privacyExcludedCount: row.privacy_excluded_count as number,
      committedMediaCount: row.committed_media_count as number,
      uniqueObjectCount: row.unique_object_count as number,
      deduplicatedRefCount: row.deduplicated_ref_count as number,
      committedByteTotal: row.committed_byte_total as number,
    };
  }

  #decodeMediaRow(row: Record<string, unknown>): GalleryCommittedMediaRecord {
    return {
      importRunId: row.import_run_id as string,
      mediaId: row.media_id as string,
      contentSha256: row.content_sha256 as string,
      mimeType: row.mime_type as string,
      byteLength: row.byte_length as number,
      objectRelativeKey: row.object_relative_key as string,
      displayName: row.display_name ? (row.display_name as string) : undefined,
      albumIds: row.album_ids_json ? (JSON.parse(row.album_ids_json as string) as string[]) : undefined,
      tagIds: row.tag_ids_json ? (JSON.parse(row.tag_ids_json as string) as string[]) : undefined,
      sourceCreatedAt: row.source_created_at ? (row.source_created_at as number) : undefined,
      committedAt: row.committed_at as number,
    };
  }

  #createTransaction(): SqliteGalleryImportRepositoryTransaction {
    return {
      saveRun: run => databaseCall(() => {
        this.#database.prepare(`
          INSERT INTO gallery_import_runs (
            import_run_id, source_backup_hash, scope_id, status, created_at, committed_at,
            total_preview_count, accepted_media_count, rejected_media_count, duplicate_media_count,
            privacy_excluded_count, committed_media_count, unique_object_count, deduplicated_ref_count,
            committed_byte_total, payload
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          run.importRunId,
          run.sourceBackupHash,
          run.scopeId,
          run.status,
          run.createdAt,
          run.committedAt,
          run.totalPreviewCount,
          run.acceptedMediaCount,
          run.rejectedMediaCount,
          run.duplicateMediaCount,
          run.privacyExcludedCount,
          run.committedMediaCount,
          run.uniqueObjectCount,
          run.deduplicatedRefCount,
          run.committedByteTotal,
          JSON.stringify(run),
        );
      }),
      updateRunStatus: (importRunId, status) => databaseCall(() => {
        this.#database.prepare(`
          UPDATE gallery_import_runs
          SET status = ?
          WHERE import_run_id = ?
        `).run(status, importRunId);
      }),
      saveAlbums: albums => databaseCall(() => {
        const select = this.#database.prepare(`
          SELECT album_id, name, description, cover_media_id, created_at, updated_at
          FROM gallery_albums
          WHERE album_id = ?
          LIMIT 1
        `);
        const insert = this.#database.prepare(`
          INSERT INTO gallery_albums (
            album_id, name, description, cover_media_id, created_at, updated_at, payload
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `);
        const update = this.#database.prepare(`
          UPDATE gallery_albums
          SET name = ?, description = ?, cover_media_id = ?, created_at = ?, updated_at = ?, payload = ?
          WHERE album_id = ?
        `);

        for (const input of albums) {
          const id = requireAlbumId(input.id);
          const name = normalizeAlbumName(input.name);
          const description = normalizeAlbumDescription(input.description);
          const incomingCoverMediaId = normalizeAlbumId(input.coverMediaId, true);
          const createdAt = normalizeTimestamp(input.createdAt, 'createdAt');
          const updatedAt = normalizeTimestamp(input.updatedAt, 'updatedAt');
          const existing = select.get(id);

          if (!existing) {
            const coverMediaId = incomingCoverMediaId !== undefined
              && this.#mediaReferencesAlbum(incomingCoverMediaId, id)
              ? incomingCoverMediaId
              : undefined;
            const metadata: GalleryAlbumMetadata = {
              id,
              name,
              description,
              coverMediaId,
              createdAt,
              updatedAt,
            };
            insert.run(
              id,
              name,
              description ?? null,
              coverMediaId ?? null,
              createdAt ?? null,
              updatedAt ?? null,
              serializeAlbumMetadata(metadata),
            );
            continue;
          }

          const existingName = existing.name as string;
          if (existingName !== name) {
            throw publicError('Conflicting Gallery album identity metadata.');
          }
          const existingDescription = optionalString(existing.description);
          const existingCoverMediaId = optionalString(existing.cover_media_id);
          const existingCreatedAt = optionalNumber(existing.created_at);
          const existingUpdatedAt = optionalNumber(existing.updated_at);
          const coverMediaId = incomingCoverMediaId !== undefined
            ? (this.#mediaReferencesAlbum(incomingCoverMediaId, id) ? incomingCoverMediaId : existingCoverMediaId)
            : existingCoverMediaId;
          const metadata: GalleryAlbumMetadata = {
            id,
            name,
            description: description ?? existingDescription,
            coverMediaId,
            createdAt: createdAt ?? existingCreatedAt,
            updatedAt: updatedAt ?? existingUpdatedAt,
          };
          update.run(
            metadata.name,
            metadata.description ?? null,
            metadata.coverMediaId ?? null,
            metadata.createdAt ?? null,
            metadata.updatedAt ?? null,
            serializeAlbumMetadata(metadata),
            id,
          );
        }
      }),
      updateAlbumMetadata: album => databaseCall(() => {
        const id = requireAlbumId(album.id);
        const name = normalizeAlbumName(album.name);
        const description = normalizeAlbumDescription(album.description);
        const coverMediaId = normalizeAlbumId(album.coverMediaId, true);
        const createdAt = normalizeTimestamp(album.createdAt, 'createdAt');
        const updatedAt = normalizeTimestamp(album.updatedAt, 'updatedAt');
        const result = this.#database.prepare(`
          UPDATE gallery_albums
          SET name = ?, description = ?, cover_media_id = ?, created_at = ?, updated_at = ?, payload = ?
          WHERE album_id = ?
        `).run(
          name,
          description ?? null,
          coverMediaId ?? null,
          createdAt ?? null,
          updatedAt ?? null,
          serializeAlbumMetadata({ id, name, description, coverMediaId, createdAt, updatedAt }),
          id,
        );
        if (Number(result.changes) !== 1) throw publicError('Gallery album was not found.');
      }),
      saveMediaList: mediaList => databaseCall(() => {
        if (mediaList.length === 0) return;
        const stmt = this.#database.prepare(`
          INSERT INTO gallery_committed_media (
            import_run_id, media_id, content_sha256, mime_type, byte_length, object_relative_key,
            display_name, album_ids_json, tag_ids_json, source_created_at, committed_at, payload
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const item of mediaList) {
          stmt.run(
            item.importRunId,
            item.mediaId,
            item.contentSha256,
            item.mimeType,
            item.byteLength,
            item.objectRelativeKey,
            item.displayName ?? null,
            item.albumIds ? JSON.stringify(item.albumIds) : null,
            item.tagIds ? JSON.stringify(item.tagIds) : null,
            item.sourceCreatedAt ?? null,
            item.committedAt,
            JSON.stringify(item),
          );
        }
      }),
      updateMediaAlbumIds: (importRunId, mediaId, albumIds) => databaseCall(() => {
        const normalizedIds = Array.from(new Set(albumIds.filter(id => typeof id === 'string' && id.length > 0)));
        const result = this.#database.prepare(`
          UPDATE gallery_committed_media
          SET album_ids_json = ?, payload = json_set(payload, '$.albumIds', json(?))
          WHERE import_run_id = ? AND media_id = ?
        `).run(
          normalizedIds.length > 0 ? JSON.stringify(normalizedIds) : null,
          JSON.stringify(normalizedIds),
          importRunId,
          mediaId,
        );
        if (Number(result.changes) !== 1) throw publicError('Gallery media was not found.');
        return Number(result.changes);
      }),
      saveTags: inputs => databaseCall(() => {
        const existing = this.listTags();
        const tags = [...existing];
        const incoming: GalleryTag[] = [];
        for (const input of inputs) {
          const tag = readGalleryTag(input);
          if (!tag) throw publicError('Gallery tag is invalid.');
          const prior = tags.find(item => item.id === tag.id);
          if (prior) {
            if (prior.name !== tag.name) throw publicError('Conflicting Gallery tag identity.');
            // Importing another backup must preserve any local hierarchy edits.
            continue;
          }
          tags.push(tag);
          incoming.push(tag);
        }
        validateGalleryTags(tags);
        const insert = this.#database.prepare('INSERT INTO gallery_tags (tag_id, name, parent_tag_id) VALUES (?, ?, ?)');
        for (const tag of incoming) insert.run(tag.id, tag.name, tag.parentTagId ?? null);
      }),
      markTagMetadataForRun: importRunId => databaseCall(() => {
        this.#database.prepare('INSERT OR IGNORE INTO gallery_tag_import_runs (import_run_id) VALUES (?)').run(importRunId);
      }),
      updateTag: input => databaseCall(() => {
        const tag = readGalleryTag(input);
        if (!tag) throw publicError('Gallery tag is invalid.');
        const tags = this.listTags();
        if (!tags.some(item => item.id === tag.id)) throw publicError('Gallery tag was not found.');
        validateGalleryTags(tags.map(item => item.id === tag.id ? tag : item));
        this.#database.prepare('UPDATE gallery_tags SET name = ?, parent_tag_id = ? WHERE tag_id = ?')
          .run(tag.name, tag.parentTagId ?? null, tag.id);
      }),
      deleteTag: tagId => databaseCall(() => {
        if (this.listTags().some(tag => tag.parentTagId === tagId)) throw publicError('Gallery tag still has children.');
        const rows = this.#database.prepare('SELECT entry_order, tag_ids_json FROM gallery_committed_media WHERE tag_ids_json IS NOT NULL').all();
        const update = this.#database.prepare(`
          UPDATE gallery_committed_media SET tag_ids_json = ?, payload = json_set(payload, '$.tagIds', json(?))
          WHERE entry_order = ?
        `);
        for (const row of rows) {
          const oldIds = decodeAlbumIds(row.tag_ids_json);
          const ids = oldIds.filter(id => id !== tagId);
          if (oldIds.length !== ids.length) update.run(ids.length ? JSON.stringify(ids) : null, JSON.stringify(ids), Number(row.entry_order));
        }
        this.#database.prepare('DELETE FROM gallery_tag_rules WHERE tag_id = ?').run(tagId);
        const result = this.#database.prepare('DELETE FROM gallery_tags WHERE tag_id = ?').run(tagId);
        if (Number(result.changes) !== 1) throw publicError('Gallery tag was not found.');
      }),
      saveTagRule: input => databaseCall(() => {
        const rule = readGalleryTagRule(input);
        if (!rule || !this.listTags().some(tag => tag.id === rule.tagId)) throw publicError('Gallery tag rule is invalid.');
        this.#database.prepare(`
          INSERT INTO gallery_tag_rules (rule_id, tag_id, payload) VALUES (?, ?, ?)
          ON CONFLICT(rule_id) DO UPDATE SET tag_id = excluded.tag_id, payload = excluded.payload
        `).run(rule.id, rule.tagId, JSON.stringify(rule));
      }),
      deleteTagRule: ruleId => databaseCall(() => {
        const result = this.#database.prepare('DELETE FROM gallery_tag_rules WHERE rule_id = ?').run(ruleId);
        if (Number(result.changes) !== 1) throw publicError('Gallery tag rule was not found.');
      }),
      updateMediaTagIds: (importRunId, mediaId, tagIds) => databaseCall(() => {
        const ids = [...new Set(tagIds)];
        const result = this.#database.prepare(`
          UPDATE gallery_committed_media SET tag_ids_json = ?, payload = json_set(payload, '$.tagIds', json(?))
          WHERE import_run_id = ? AND media_id = ?
        `).run(ids.length ? JSON.stringify(ids) : null, JSON.stringify(ids), importRunId, mediaId);
        if (Number(result.changes) !== 1) throw publicError('Gallery media was not found.');
        return Number(result.changes);
      }),
      saveObjectReferences: refs => databaseCall(() => {
        if (refs.length === 0) return;
        const stmt = this.#database.prepare(`
          INSERT INTO gallery_object_references (
            content_sha256, import_run_id, media_id, object_relative_key, created_at
          ) VALUES (?, ?, ?, ?, ?)
        `);
        for (const ref of refs) {
          stmt.run(
            ref.contentSha256,
            ref.importRunId,
            ref.mediaId,
            ref.objectRelativeKey,
            ref.createdAt,
          );
        }
      }),
      saveRollbackAudit: audit => databaseCall(() => {
        this.#database.prepare(`
          INSERT INTO gallery_rollback_audits (
            audit_id, import_run_id, removed_media_count, retained_shared_object_count,
            deleted_unreferenced_object_count, rolled_back_at, payload
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          audit.auditId,
          audit.importRunId,
          audit.removedMediaCount,
          audit.retainedSharedObjectCount,
          audit.deletedUnreferencedObjectCount,
          audit.rolledBackAt,
          JSON.stringify(audit),
        );
      }),
      removeMediaByRun: importRunId => databaseCall(() => {
        const res = this.#database.prepare(`
          DELETE FROM gallery_committed_media WHERE import_run_id = ?
        `).run(importRunId);
        return Number(res.changes);
      }),
      removeObjectReferencesByRun: importRunId => databaseCall(() => {
        const res = this.#database.prepare(`
          DELETE FROM gallery_object_references WHERE import_run_id = ?
        `).run(importRunId);
        return Number(res.changes);
      }),
      removeAlbumMembership: albumId => databaseCall(() => {
        const rows = this.#database.prepare(`
          SELECT entry_order, album_ids_json
          FROM gallery_committed_media
          WHERE album_ids_json IS NOT NULL
        `).all();
        const update = this.#database.prepare(`
          UPDATE gallery_committed_media
          SET album_ids_json = ?, payload = json_set(payload, '$.albumIds', json(?))
          WHERE entry_order = ?
        `);
        let changed = 0;
        for (const row of rows) {
          const nextIds = decodeAlbumIds(row.album_ids_json).filter(id => id !== albumId);
          if (nextIds.length === decodeAlbumIds(row.album_ids_json).length) continue;
          update.run(
            nextIds.length > 0 ? JSON.stringify(nextIds) : null,
            JSON.stringify(nextIds),
            Number(row.entry_order),
          );
          changed++;
        }
        return changed;
      }),
      deleteAlbum: albumId => databaseCall(() => {
        const result = this.#database.prepare(`
          DELETE FROM gallery_albums WHERE album_id = ?
        `).run(albumId);
        if (Number(result.changes) !== 1) throw publicError('Gallery album was not found.');
      }),
    };
  }
}
