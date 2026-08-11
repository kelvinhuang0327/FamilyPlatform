import { DatabaseSync } from 'node:sqlite';

const SCHEMA_VERSION = 1;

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
} as const;

const assertCompatibleSchema = (database: DatabaseSync): void => {
  for (const [table, expected] of Object.entries(expectedColumns)) {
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
  if (version !== 0 && version !== SCHEMA_VERSION) {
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

      PRAGMA user_version = ${SCHEMA_VERSION};
      COMMIT;
    `);
  }

  assertCompatibleSchema(database);
};

export interface SqliteGalleryImportRepositoryTransaction {
  saveRun(run: GalleryImportRunRecord): void;
  updateRunStatus(importRunId: string, status: 'committed' | 'rolled_back'): void;
  saveMediaList(mediaList: GalleryCommittedMediaRecord[]): void;
  saveObjectReferences(refs: GalleryObjectReferenceRecord[]): void;
  saveRollbackAudit(audit: GalleryRollbackAuditRecord): void;
  removeMediaByRun(importRunId: string): number;
  removeObjectReferencesByRun(importRunId: string): number;
}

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
    };
  }
}
