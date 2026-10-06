import * as http from 'node:http';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { handleGalleryTagRequest } from './gallery-tag-surface.js';
import { galleryTagPath, type GalleryTag } from './gallery-tags.js';

import { ALLOWED_IMAGE_MIMES } from './family-platform-v2/gallery.js';
import {
  executeGalleryImportCommit,
  GalleryCommitError,
  type GalleryImportCommitResult,
} from './gallery-migration/commit.js';
import {
  runGalleryMigrationPreview,
  type GalleryMigrationPreviewResult,
} from './gallery-migration/preview.js';
import {
  SqliteGalleryImportRepository,
  type GalleryAlbumRecord,
  type GalleryCommittedMediaRecord,
} from './gallery-migration/repository.js';
import {
  computeObjectRelativeKey,
  SqliteGalleryContentStorage,
} from './gallery-migration/storage.js';
import { createGalleryZipArchive } from './gallery-zip-export.js';
import {
  deriveGalleryMemories,
  formatGalleryMemoryDate,
  type GalleryMemory,
  type GalleryMemoriesProjection,
  type GalleryMemoryMedia,
} from './gallery-memories.js';

export const GALLERY_USER_SURFACE_PATH = '/gallery';
export const GALLERY_PREVIEW_PATH = `${GALLERY_USER_SURFACE_PATH}/preview`;
export const GALLERY_COMMIT_PATH = `${GALLERY_USER_SURFACE_PATH}/commit`;
export const GALLERY_ALBUMS_PATH = `${GALLERY_USER_SURFACE_PATH}/albums`;
export const GALLERY_EXPORT_PATH = `${GALLERY_USER_SURFACE_PATH}/export`;
export const GALLERY_MEMORIES_PATH = `${GALLERY_USER_SURFACE_PATH}/memories`;

const GALLERY_MEDIA_PATH_PREFIX = `${GALLERY_USER_SURFACE_PATH}/media/`;
const GALLERY_ALBUM_PATH_PREFIX = `${GALLERY_ALBUMS_PATH}/`;
const GALLERY_MEMORY_PATH_PREFIX = `${GALLERY_MEMORIES_PATH}/`;
const MAX_IMPORT_BODY_BYTES = 2 * 1024 * 1024;
const MAX_MEDIA_ID_LENGTH = 256;
const MAX_EXPORT_MEDIA_COUNT = 100;
const MAX_MEMORY_KEY_LENGTH = 128;

interface GalleryPreviewSession {
  readonly backup: unknown;
  readonly preview: GalleryMigrationPreviewResult;
}

type GalleryMemoryPageState =
  | { readonly status: 'available'; readonly projection: GalleryMemoriesProjection; readonly memory?: GalleryMemory }
  | { readonly status: 'empty'; readonly projection: GalleryMemoriesProjection; readonly requestedYear?: number }
  | { readonly status: 'error'; readonly message: string };

type GalleryPageState =
  | {
      readonly status: 'success';
      readonly media: readonly GalleryCommittedMediaRecord[];
      readonly albums: readonly GalleryAlbumRecord[];
    }
  | { readonly status: 'error'; readonly message: string };

type GalleryMediaPageState =
  | { readonly status: 'available'; readonly media: GalleryCommittedMediaRecord; readonly tags: readonly GalleryTag[] }
  | { readonly status: 'not_found' }
  | { readonly status: 'unavailable' };

interface GalleryPreviewResponse {
  readonly status: GalleryMigrationPreviewResult['status'];
  readonly acceptedMediaCount: number;
  readonly rejectedMediaCount: number;
  readonly duplicateMediaCount: number;
  readonly privacyExcludedCount: number;
  readonly acceptedByteTotal: number;
  readonly albumCount: number;
  readonly tagCount: number;
  readonly unresolvedAlbumRefCount: number;
  readonly unresolvedTagRefCount: number;
  readonly warningCount: number;
  readonly commitReady: boolean;
}

interface GalleryCommitResponse {
  readonly status: GalleryImportCommitResult['status'];
  readonly committedMediaCount: number;
  readonly uniqueObjectCount: number;
  readonly deduplicatedRefCount: number;
  readonly committedAlbumCount?: number | undefined;
  readonly isIdempotentReplay: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const escapeHtml = (value: string): string => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;')
  .replaceAll("'", '&#39;');

const sendJson = (res: http.ServerResponse, status: number, payload: unknown): void => {
  if (res.headersSent || !res.writable) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

const sendJsonError = (res: http.ServerResponse, status: number, code: string): void => {
  sendJson(res, status, { ok: false, error: { code } });
};

const sendHtml = (res: http.ServerResponse, status: number, body: string): void => {
  if (res.headersSent || !res.writable) return;
  res.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
};

const sendMethodNotAllowed = (res: http.ServerResponse, allowed: string): void => {
  res.setHeader('Allow', allowed);
  sendJsonError(res, 405, 'method_not_allowed');
};

const readRequestBody = (req: http.IncomingMessage): Promise<string> => new Promise((resolve, reject) => {
  const declaredLength = req.headers['content-length'];
  if (typeof declaredLength === 'string') {
    const parsedLength = Number(declaredLength);
    if (Number.isFinite(parsedLength) && parsedLength > MAX_IMPORT_BODY_BYTES) {
      req.resume();
      reject(new Error('request body too large'));
      return;
    }
  }

  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let settled = false;

  const settleError = (error: Error): void => {
    if (settled) return;
    settled = true;
    chunks.length = 0;
    reject(error);
  };

  req.on('data', (chunk: Buffer) => {
    if (settled) return;
    totalBytes += chunk.length;
    if (totalBytes > MAX_IMPORT_BODY_BYTES) {
      req.resume();
      settleError(new Error('request body too large'));
      return;
    }
    chunks.push(chunk);
  });
  req.on('aborted', () => settleError(new Error('request aborted')));
  req.on('error', error => settleError(error instanceof Error ? error : new Error('request failed')));
  req.on('end', () => {
    if (settled) return;
    settled = true;
    resolve(Buffer.concat(chunks).toString('utf8'));
  });
});

const parseJsonBody = (body: string): Record<string, unknown> | undefined => {
  try {
    const parsed: unknown = JSON.parse(body);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

const formatTimestamp = (value: number | undefined): string | undefined => {
  if (value === undefined) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
};

const safeDisplayName = (media: GalleryCommittedMediaRecord): string => {
  const raw = typeof media.displayName === 'string' ? media.displayName : '';
  const normalized = raw.replaceAll('\\', '/');
  const candidate = normalized.split('/').at(-1)?.replace(/[\u0000-\u001f\u007f]/g, '').trim() ?? '';
  if (candidate.length === 0 || candidate === '.' || candidate === '..') return 'Gallery media';
  return candidate.slice(0, 160);
};

const safeReferenceList = (references: readonly string[] | undefined): string => {
  if (!references || references.length === 0) return '<span class="record-meta">None recorded</span>';
  return references
    .map(reference => `<span class="reference-chip">${escapeHtml(reference)}</span>`)
    .join(' ');
};

const mediaPagePath = (mediaId: string): string =>
  `${GALLERY_MEDIA_PATH_PREFIX}${encodeURIComponent(mediaId)}`;

const mediaContentPath = (mediaId: string): string => `${mediaPagePath(mediaId)}/content`;

const albumPagePath = (albumId: string): string =>
  `${GALLERY_ALBUM_PATH_PREFIX}${encodeURIComponent(albumId)}`;

const safeMediaIdFromPath = (rawId: string): string | undefined => {
  try {
    const mediaId = decodeURIComponent(rawId);
    if (
      mediaId.length === 0
      || mediaId.length > MAX_MEDIA_ID_LENGTH
      || mediaId.includes('/')
      || mediaId.includes('\\')
      || mediaId.includes('\0')
      || mediaId.includes('..')
    ) {
      return undefined;
    }
    return mediaId;
  } catch {
    return undefined;
  }
};

const safeMediaIdFromRequest = (value: unknown): string | undefined => {
  if (typeof value !== 'string') return undefined;
  if (
    value.length === 0
    || value.length > MAX_MEDIA_ID_LENGTH
    || value.includes('/')
    || value.includes('\\')
    || value.includes('\0')
    || value.includes('..')
  ) {
    return undefined;
  }
  return value;
};

const safeAlbumIdFromPath = (rawId: string): string | undefined => {
  try {
    const albumId = decodeURIComponent(rawId);
    if (
      albumId.length === 0
      || albumId.length > MAX_MEDIA_ID_LENGTH
      || albumId.includes('/')
      || albumId.includes('\\')
      || albumId.includes('\0')
      || albumId.includes('..')
    ) {
      return undefined;
    }
    return albumId;
  } catch {
    return undefined;
  }
};

const safeMemoryKeyFromPath = (rawKey: string): string | undefined => {
  try {
    const memoryKey = decodeURIComponent(rawKey);
    if (
      memoryKey.length === 0
      || memoryKey.length > MAX_MEMORY_KEY_LENGTH
      || !/^(?:on-this-day|year)-\d{1,6}$/.test(memoryKey)
    ) {
      return undefined;
    }
    return memoryKey;
  } catch {
    return undefined;
  }
};

const listCanonicalMedia = (databaseFilePath: string): GalleryCommittedMediaRecord[] => {
  if (!fs.existsSync(databaseFilePath)) return [];
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  try {
    return repository.listCommittedMedia();
  } finally {
    repository.close();
  }
};

const listCanonicalAlbums = (databaseFilePath: string): GalleryAlbumRecord[] => {
  if (!fs.existsSync(databaseFilePath)) return [];
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  try {
    return repository.listAlbums();
  } finally {
    repository.close();
  }
};

const listCanonicalTags = (databaseFilePath: string): GalleryTag[] => {
  if (!fs.existsSync(databaseFilePath)) return [];
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  try { return repository.listTags(); } finally { repository.close(); }
};

const findCanonicalMedia = (
  databaseFilePath: string,
  mediaId: string,
): GalleryCommittedMediaRecord | undefined => {
  if (!fs.existsSync(databaseFilePath)) return undefined;
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  try {
    return repository.findCommittedMediaById(mediaId);
  } finally {
    repository.close();
  }
};

const findCanonicalAlbum = (
  databaseFilePath: string,
  albumId: string,
): GalleryAlbumRecord | undefined => {
  if (!fs.existsSync(databaseFilePath)) return undefined;
  const repository = new SqliteGalleryImportRepository(databaseFilePath);
  try {
    return repository.getAlbum(albumId);
  } finally {
    repository.close();
  }
};

const readCanonicalMediaObject = (
  objectRootPath: string,
  media: GalleryCommittedMediaRecord,
): Buffer => {
  if (!ALLOWED_IMAGE_MIMES.has(media.mimeType)) {
    throw new Error('unsupported canonical media type');
  }
  if (media.objectRelativeKey !== computeObjectRelativeKey(media.contentSha256)) {
    throw new Error('canonical object reference mismatch');
  }
  if (!fs.existsSync(objectRootPath)) {
    throw new Error('canonical object store unavailable');
  }
  const storage = new SqliteGalleryContentStorage(objectRootPath);
  const data = storage.readObject(media.contentSha256);
  if (data.byteLength !== media.byteLength) {
    throw new Error('canonical object length mismatch');
  }
  return data;
};

const safePreviewResponse = (preview: GalleryMigrationPreviewResult): GalleryPreviewResponse => {
  const warningCount = preview.rejectedCount
    + preview.duplicateCount
    + preview.privacyExcludedCount
    + preview.unresolvedAlbumRefCount
    + preview.unresolvedTagRefCount;
  return {
    status: preview.status,
    acceptedMediaCount: preview.acceptedCount,
    rejectedMediaCount: preview.rejectedCount,
    duplicateMediaCount: preview.duplicateCount,
    privacyExcludedCount: preview.privacyExcludedCount,
    acceptedByteTotal: preview.acceptedByteTotal,
    albumCount: preview.albumCount,
    tagCount: preview.tagCount,
    unresolvedAlbumRefCount: preview.unresolvedAlbumRefCount,
    unresolvedTagRefCount: preview.unresolvedTagRefCount,
    warningCount,
    commitReady: preview.status === 'success' && (preview.acceptedCount > 0 || preview.albumCount > 0),
  };
};

const safeCommitResponse = (result: GalleryImportCommitResult): GalleryCommitResponse => ({
  status: result.status,
  committedMediaCount: result.committedMediaCount,
  committedAlbumCount: result.committedAlbumCount,
  uniqueObjectCount: result.uniqueObjectCount,
  deduplicatedRefCount: result.deduplicatedRefCount,
  isIdempotentReplay: result.isIdempotentReplay,
});

const renderMediaCards = (media: readonly GalleryCommittedMediaRecord[]): string => {
  if (media.length === 0) {
    return '<p class="empty-state" data-testid="gallery-empty">No canonical Gallery media has been committed yet.</p>';
  }

  return `<div class="media-grid" data-testid="gallery-grid">
${media.map(item => {
  const title = safeDisplayName(item);
  return `        <article class="media-card" data-testid="gallery-media-card" data-media-id="${escapeHtml(item.mediaId)}">
          <label class="media-select"><input type="checkbox" data-testid="gallery-media-select" data-media-id="${escapeHtml(item.mediaId)}"><span>Select</span></label>
          <a class="media-card-link" href="${escapeHtml(mediaPagePath(item.mediaId))}">
            <img src="${escapeHtml(mediaContentPath(item.mediaId))}" alt="${escapeHtml(title)}" loading="lazy" data-testid="gallery-media-thumbnail">
            <span class="media-card-copy"><strong>${escapeHtml(title)}</strong><span>${escapeHtml(formatTimestamp(item.sourceCreatedAt) ?? 'Date unavailable')}</span></span>
          </a>
        </article>`;
}).join('\n')}
      </div>`;
};

const MEMORY_MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

const renderMemoryMediaCards = (media: readonly GalleryMemoryMedia[]): string => {
  if (media.length === 0) {
    return '<p class="empty-state" data-testid="gallery-memory-media-empty">This memory has no media.</p>';
  }

  return `<div class="memory-media-grid" data-testid="gallery-memory-media-grid">
${media.map(item => `        <article class="memory-media-card" data-testid="gallery-memory-media-card" data-media-id="${escapeHtml(item.mediaId)}">
          <a class="memory-media-link" href="${escapeHtml(mediaPagePath(item.mediaId))}">
            <img src="${escapeHtml(mediaContentPath(item.mediaId))}" alt="${escapeHtml(item.displayName)}" loading="lazy">
            <span class="memory-media-copy"><strong>${escapeHtml(item.displayName)}</strong><span>${escapeHtml(formatGalleryMemoryDate(item.sourceCreatedAt))}</span></span>
          </a>
        </article>`).join('\n')}
      </div>`;
};

const renderMemoryIndex = (projection: GalleryMemoriesProjection): string => {
  const hasDatedMedia = projection.yearReviews.length > 0;
  return `${!hasDatedMedia ? '<p class="empty-state" data-testid="gallery-memories-empty">No dated canonical Gallery media is available for Memories yet.</p>' : ''}
      <section class="panel" aria-labelledby="gallery-memories-on-this-day-title" data-testid="gallery-memories-on-this-day">
        <div class="section-heading"><div><p class="eyebrow">DATE-DERIVED MEMORY</p><h2 id="gallery-memories-on-this-day-title">On This Day · 今天多年前</h2><p class="record-meta">${escapeHtml(projection.effectiveDate)} · matching legacy date-taken memories</p></div><span class="count-badge" data-testid="gallery-memories-on-this-day-count">${projection.onThisDay.length} ${projection.onThisDay.length === 1 ? 'memory' : 'memories'}</span></div>
        ${projection.onThisDay.length === 0
    ? '<p class="empty-state" data-testid="gallery-memories-on-this-day-empty">今天沒有多年前的回憶</p>'
    : `<div class="memory-grid" data-testid="gallery-memory-grid">${projection.onThisDay.map(memory => `<a class="memory-card" href="${escapeHtml(`${GALLERY_MEMORIES_PATH}/${encodeURIComponent(memory.key)}`)}" data-testid="gallery-memory-card" data-memory-type="on-this-day" data-memory-key="${escapeHtml(memory.key)}"><span class="memory-card-icon" aria-hidden="true">📅</span><span class="memory-card-copy"><strong>${escapeHtml(memory.title)}</strong><span>${escapeHtml(memory.description)}</span><span>${memory.media.length} media item${memory.media.length === 1 ? '' : 's'}</span></span></a>`).join('\n')}</div>`}
      </section>
      <section class="panel" aria-labelledby="gallery-memories-annual-title" data-testid="gallery-memories-annual">
        <div class="section-heading"><div><p class="eyebrow">ANNUAL SUMMARY</p><h2 id="gallery-memories-annual-title">年度回顧 · Annual Reviews</h2><p class="record-meta">Derived from the canonical media date field; no Memory records are stored.</p></div><span class="count-badge" data-testid="gallery-memories-year-count">${projection.yearReviews.length} year${projection.yearReviews.length === 1 ? '' : 's'}</span></div>
        ${projection.yearReviews.length === 0
    ? '<p class="empty-state" data-testid="gallery-memories-year-empty">還沒有足夠的相片建立年度回顧</p>'
    : `<div class="memory-grid" data-testid="gallery-year-memory-grid">${projection.yearReviews.map(memory => `<a class="memory-card" href="${escapeHtml(`${GALLERY_MEMORIES_PATH}/${encodeURIComponent(memory.key)}`)}" data-testid="gallery-year-memory-card" data-memory-type="year-review" data-memory-key="${escapeHtml(memory.key)}"><span class="memory-card-icon annual" aria-hidden="true">🎉</span><span class="memory-card-copy"><strong>${escapeHtml(memory.title)}</strong><span>${escapeHtml(memory.description)}</span><span>${memory.summary.totalMedia} media item${memory.summary.totalMedia === 1 ? '' : 's'} · ${escapeHtml(formatGalleryMemoryDate(memory.summary.firstDate))} – ${escapeHtml(formatGalleryMemoryDate(memory.summary.lastDate))}</span></span></a>`).join('\n')}</div>`}
      </section>`;
};

const renderMemoryDetail = (
  memory: GalleryMemory | undefined,
  requestedYear: number | undefined,
): string => {
  if (!memory) {
    const label = requestedYear === undefined ? 'this date' : String(requestedYear);
    return `<p class="empty-state" data-testid="${requestedYear === undefined ? 'gallery-memory-empty' : 'gallery-memory-empty-year'}">No dated canonical media was found for ${escapeHtml(label)}.</p><p class="memory-detail-links"><a href="${GALLERY_MEMORIES_PATH}">← Back to Memories</a><a href="${GALLERY_USER_SURFACE_PATH}">← Back to Gallery</a></p>`;
  }

  const annualSummary = memory.type === 'year-review'
    ? `<div class="summary-grid" data-testid="gallery-memory-annual-summary"><div class="summary-card"><strong>Total media</strong><span>${memory.summary.totalMedia}</span></div><div class="summary-card"><strong>Date range</strong><span>${escapeHtml(formatGalleryMemoryDate(memory.summary.firstDate))} – ${escapeHtml(formatGalleryMemoryDate(memory.summary.lastDate))}</span></div><div class="summary-card"><strong>Active months</strong><span>${memory.summary.monthDistribution.length}</span></div></div><p class="record-meta" data-testid="gallery-memory-month-distribution">${memory.summary.monthDistribution.map(item => `${escapeHtml(MEMORY_MONTH_LABELS[item.month - 1] ?? 'Month')}: ${item.count}`).join(' · ')}</p>`
    : `<p class="record-meta" data-testid="gallery-memory-date-label">${escapeHtml(memory.description)}</p>`;

  return `<section class="panel memory-detail" data-testid="gallery-memory-detail" data-memory-type="${escapeHtml(memory.type)}" data-memory-key="${escapeHtml(memory.key)}">
        <div class="section-heading"><div><p class="eyebrow">${memory.type === 'year-review' ? 'ANNUAL SUMMARY' : 'DATE-DERIVED MEMORY'}</p><h2 data-testid="gallery-memory-title">${escapeHtml(memory.title)}</h2><p class="lede">${escapeHtml(memory.description)}</p></div><span class="count-badge" data-testid="gallery-memory-count">${memory.media.length} media item${memory.media.length === 1 ? '' : 's'}</span></div>
        ${annualSummary}
        ${renderMemoryMediaCards(memory.media)}
      </section>
      <p class="memory-detail-links"><a href="${GALLERY_MEMORIES_PATH}">← Back to Memories</a><a href="${GALLERY_USER_SURFACE_PATH}">← Back to Gallery</a></p>`;
};

const renderGalleryMemoriesPage = (state: GalleryMemoryPageState): string => {
  const title = state.status === 'available' && state.memory
    ? state.memory.title
    : 'Memories';
  const body = state.status === 'error'
    ? `<p class="error-state" data-testid="gallery-memories-error">${escapeHtml(state.message)}</p>`
    : state.status === 'empty'
      ? renderMemoryDetail(undefined, state.requestedYear)
      : state.memory
        ? renderMemoryDetail(state.memory, undefined)
        : renderMemoryIndex(state.projection);

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)} | Gallery</title>
    <style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f7f8 0%, #eaf4f4 100%); }
      main { width: min(1160px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
      h1, h2, p { margin-top: 0; } h1 { margin-bottom: 8px; font-size: clamp(1.9rem, 4vw, 3rem); } h2 { margin-bottom: 6px; font-size: 1.25rem; }
      .app-header, .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .header-links, .memory-detail-links { display: flex; flex-wrap: wrap; gap: 14px; }
      a { color: #18556a; font-weight: 750; text-decoration: none; } a:hover, a:focus-visible { text-decoration: underline; }
      .lede, .record-meta { color: #52606d; } .lede { max-width: 740px; line-height: 1.55; }
      .eyebrow { margin-bottom: 6px; color: #327e82; font-size: .76rem; font-weight: 850; letter-spacing: .12em; }
      .panel { margin-top: 18px; padding: 22px; border: 1px solid #d7e0e5; border-radius: 16px; background: rgba(255, 255, 255, .94); box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
      .count-badge { display: inline-block; padding: 7px 10px; border-radius: 999px; background: #edf6f4; color: #22666a; font-size: .82rem; font-weight: 750; white-space: nowrap; }
      .memory-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; margin-top: 18px; }
      .memory-card { display: flex; align-items: flex-start; gap: 12px; min-width: 0; padding: 16px; border: 1px solid #d7e0e5; border-radius: 14px; color: inherit; background: #fff; box-shadow: 0 5px 16px rgb(28 48 64 / 5%); text-decoration: none; }
      .memory-card:hover, .memory-card:focus-visible { border-color: #4d9b9b; box-shadow: 0 8px 20px rgb(28 48 64 / 11%); text-decoration: none; transform: translateY(-1px); }
      .memory-card-icon { display: grid; flex: 0 0 38px; place-items: center; width: 38px; height: 38px; border-radius: 11px; background: #e8f2ff; font-size: 1.25rem; } .memory-card-icon.annual { background: #fff2df; }
      .memory-card-copy { display: grid; min-width: 0; gap: 4px; } .memory-card-copy strong { overflow-wrap: anywhere; } .memory-card-copy span { color: #52606d; font-size: .84rem; overflow-wrap: anywhere; }
      .memory-media-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; margin-top: 18px; }
      .memory-media-card { min-width: 0; overflow: hidden; border: 1px solid #d7e0e5; border-radius: 14px; background: #fff; box-shadow: 0 5px 16px rgb(28 48 64 / 5%); }
      .memory-media-link { display: block; color: inherit; } .memory-media-link img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: #eaf1f2; } .memory-media-copy { display: grid; gap: 4px; padding: 10px 12px 12px; } .memory-media-copy span { color: #52606d; font-size: .82rem; }
      .summary-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 16px; } .summary-card { min-width: 0; padding: 12px; border-radius: 10px; background: #f0f5f6; } .summary-card strong, .summary-card span { display: block; } .summary-card strong { margin-bottom: 5px; color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; } .summary-card span { overflow-wrap: anywhere; }
      .empty-state, .error-state { margin: 0; padding: 16px; border-radius: 10px; } .empty-state { background: #f0f5f6; color: #52606d; } .error-state { background: #fff4f4; color: #8a2730; } .memory-detail-links { margin: 18px 0 0; }
      @media (max-width: 760px) { .summary-grid { grid-template-columns: 1fr; } }
      @media (max-width: 640px) { main { width: min(100% - 20px, 1160px); padding-top: 20px; } .app-header, .section-heading, .header-links { display: grid; } .header-links { gap: 8px; } .panel { padding: 16px; border-radius: 12px; } }
    </style>
  </head>
  <body>
    <main data-testid="gallery-memories-page">
      <header class="app-header"><div><p class="eyebrow">CANONICAL GALLERY</p><h1>Memories</h1><p class="lede">Revisit date-derived memories from canonical family media.</p></div><nav class="header-links" aria-label="Gallery Memories navigation"><a href="${GALLERY_USER_SURFACE_PATH}">← Back to Gallery</a><a href="/">Family Platform Home</a></nav></header>
${body}
    </main>
  </body>
</html>`;
};

const renderExportPanel = (): string => `
      <section class="panel selection-panel" aria-labelledby="gallery-export-title" data-testid="gallery-selection-panel">
        <div class="section-heading"><div><p class="eyebrow">USER ARTIFACT</p><h2 id="gallery-export-title">Export selected media</h2><p class="record-meta">Create a ZIP of the selected original Gallery files. This does not change Gallery data.</p></div><span class="count-badge" data-testid="gallery-selected-count">0 selected</span></div>
        <div class="selection-actions">
          <label class="media-select"><input type="checkbox" data-testid="gallery-export-metadata"><span>Include legacy metadata</span></label>
          <button type="button" data-testid="gallery-export-button" disabled>Export ZIP</button>
          <button type="button" data-testid="gallery-clear-selection" disabled>Clear selection</button>
        </div>
        <p class="state" data-testid="gallery-export-status" aria-live="polite">Select one or more media items to export.</p>
      </section>
      <script>
        (() => {
          const mediaCheckboxes = Array.from(document.querySelectorAll('[data-testid="gallery-media-select"]'));
          const selectedCount = document.querySelector('[data-testid="gallery-selected-count"]');
          const exportButton = document.querySelector('[data-testid="gallery-export-button"]');
          const clearButton = document.querySelector('[data-testid="gallery-clear-selection"]');
          const includeMetadata = document.querySelector('[data-testid="gallery-export-metadata"]');
          const status = document.querySelector('[data-testid="gallery-export-status"]');

          const updateSelection = () => {
            const selected = mediaCheckboxes.filter((checkbox) => checkbox.checked);
            const hasSelection = selected.length > 0;
            selectedCount.textContent = selected.length + ' selected';
            exportButton.disabled = !hasSelection;
            clearButton.disabled = !hasSelection;
            mediaCheckboxes.forEach((checkbox) => {
              checkbox.closest('[data-testid="gallery-media-card"]').dataset.selected = checkbox.checked ? 'true' : 'false';
            });
          };

          mediaCheckboxes.forEach((checkbox) => checkbox.addEventListener('change', updateSelection));
          clearButton.addEventListener('click', () => {
            mediaCheckboxes.forEach((checkbox) => { checkbox.checked = false; });
            updateSelection();
          });

          exportButton.addEventListener('click', async () => {
            const mediaIds = mediaCheckboxes.filter((checkbox) => checkbox.checked).map((checkbox) => checkbox.dataset.mediaId);
            if (mediaIds.length === 0) return;
            exportButton.disabled = true;
            clearButton.disabled = true;
            status.textContent = 'Preparing ZIP…';
            try {
              const response = await fetch('/gallery/export', {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ mediaIds, includeMetadata: includeMetadata.checked }),
              });
              if (!response.ok) throw new Error('export failed');
              const blob = await response.blob();
              const disposition = response.headers.get('content-disposition') || '';
              const match = disposition.match(/filename="([^"]+)"/);
              const downloadName = match ? match[1] : 'photos_export.zip';
              const url = URL.createObjectURL(blob);
              const anchor = document.createElement('a');
              anchor.href = url;
              anchor.download = downloadName;
              document.body.append(anchor);
              anchor.click();
              anchor.remove();
              window.setTimeout(() => URL.revokeObjectURL(url), 0);
              status.textContent = 'ZIP download started.';
            } catch {
              status.textContent = 'The ZIP could not be created. Nothing in Gallery was changed.';
            } finally {
              updateSelection();
            }
          });

          updateSelection();
        })();
      </script>`;

const renderAlbumCards = (albums: readonly GalleryAlbumRecord[]): string => {
  if (albums.length === 0) {
    return '<p class="empty-state" data-testid="gallery-albums-empty">No Albums have been created yet.</p>';
  }
  return `<div class="album-grid" data-testid="gallery-album-grid">
${albums.map(album => `        <a class="album-card" href="${escapeHtml(albumPagePath(album.id))}" data-testid="gallery-album-card" data-album-id="${escapeHtml(album.id)}">
          <span class="album-card-icon" aria-hidden="true">▣</span><span class="album-card-copy"><strong>${escapeHtml(album.name)}</strong><span>${album.mediaIds.length} media item${album.mediaIds.length === 1 ? '' : 's'}</span>${album.description ? `<span>${escapeHtml(album.description)}</span>` : ''}</span>
        </a>`).join('\n')}
      </div>`;
};

const renderAlbumsPanel = (albums: readonly GalleryAlbumRecord[]): string => `
      <section class="panel albums-panel" aria-labelledby="gallery-albums-title" data-testid="gallery-albums">
        <div class="section-heading"><div><p class="eyebrow">DURABLE ALBUMS</p><h2 id="gallery-albums-title">Albums</h2><p class="record-meta">Organize canonical media without moving or copying the underlying files.</p></div><span class="count-badge" data-testid="gallery-album-count">${albums.length} album${albums.length === 1 ? '' : 's'}</span></div>
        <form class="album-create-form" data-testid="gallery-create-album-form">
          <label class="field-label" for="gallery-create-album-name">Create an album</label>
          <div class="album-form-grid"><input id="gallery-create-album-name" data-testid="gallery-create-album-name" name="name" required maxlength="240" placeholder="Album name"><input id="gallery-create-album-description" data-testid="gallery-create-album-description" name="description" maxlength="4000" placeholder="Description (optional)"><button type="submit" data-testid="gallery-create-album-button">Create album</button></div>
          <p class="state" data-testid="gallery-album-status" aria-live="polite"></p>
        </form>
        ${renderAlbumCards(albums)}
      </section>
      <script>
        (() => {
          const form = document.querySelector('[data-testid="gallery-create-album-form"]');
          const nameInput = document.querySelector('[data-testid="gallery-create-album-name"]');
          const descriptionInput = document.querySelector('[data-testid="gallery-create-album-description"]');
          const status = document.querySelector('[data-testid="gallery-album-status"]');
          form.addEventListener('submit', async (event) => {
            event.preventDefault();
            status.textContent = 'Creating album…';
            try {
              const response = await fetch('/gallery/albums', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: nameInput.value, description: descriptionInput.value }) });
              const body = await response.json();
              if (!response.ok || !body.ok) throw new Error('create failed');
              window.location.assign('/gallery/albums/' + encodeURIComponent(body.data.album.id));
            } catch {
              status.textContent = 'The album could not be created.';
            }
          });
        })();
      </script>`;

const renderImportPanel = (): string => `
      <section class="panel import-panel" aria-labelledby="gallery-import-title">
        <h2 id="gallery-import-title">Import a supported Gallery backup</h2>
        <p class="record-meta">Supported source: <code>family-platform-local-backup</code> version 2 JSON with a Gallery domain. Preview is non-mutating; Commit Import is the only Gallery mutation.</p>
        <label class="field-label" for="gallery-source-input">Backup JSON</label>
        <textarea id="gallery-source-input" data-testid="gallery-source-input" rows="8" spellcheck="false" placeholder="Paste one supported Gallery Backup v2 JSON source"></textarea>
        <div class="import-actions">
          <button type="button" data-testid="gallery-preview-button">Preview import</button>
          <button type="button" data-testid="gallery-commit-button" disabled>Commit Import</button>
        </div>
        <p class="state" data-testid="gallery-import-status" aria-live="polite">Choose a supported source, then preview it.</p>
        <p class="import-summary" data-testid="gallery-preview-summary" hidden></p>
      </section>
      <script>
        (() => {
          const sourceInput = document.querySelector('[data-testid="gallery-source-input"]');
          const previewButton = document.querySelector('[data-testid="gallery-preview-button"]');
          const commitButton = document.querySelector('[data-testid="gallery-commit-button"]');
          const status = document.querySelector('[data-testid="gallery-import-status"]');
          const summary = document.querySelector('[data-testid="gallery-preview-summary"]');
          let previewToken = null;

          const setStatus = (message, state) => {
            status.textContent = message;
            status.dataset.state = state;
          };

          const resetPreview = () => {
            previewToken = null;
            commitButton.disabled = true;
            summary.hidden = true;
            summary.textContent = '';
          };

          const postJson = async (url, payload) => {
            const response = await fetch(url, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify(payload),
            });
            let body;
            try { body = await response.json(); } catch { body = { ok: false, error: { code: 'invalid_response' } }; }
            return { response, body };
          };

          previewButton.addEventListener('click', async () => {
            resetPreview();
            let backup;
            try {
              backup = JSON.parse(sourceInput.value);
            } catch {
              setStatus('Source must be valid JSON.', 'error');
              return;
            }
            setStatus('Validating source and preparing a non-mutating preview…', 'pending');
            try {
              const result = await postJson('/gallery/preview', { backup });
              const data = result.body.data;
              if (data) {
                summary.textContent = 'Preview: ' + data.acceptedMediaCount + ' media item(s), ' + data.warningCount + ' warning(s), ' + data.acceptedByteTotal + ' byte(s).';
                summary.hidden = false;
              }
              if (!result.body.ok) {
                setStatus('The source was rejected safely. Check the supported Gallery Backup v2 structure.', 'error');
                return;
              }
              previewToken = data.previewToken;
              if (!data.commitReady) {
                setStatus('Preview found no committable media. Correct the source and preview it again.', 'error');
                return;
              }
              commitButton.disabled = false;
              setStatus('Preview succeeded. Choose Commit Import explicitly to persist canonical media.', 'success');
            } catch {
              setStatus('The preview could not be created.', 'error');
            }
          });

          commitButton.addEventListener('click', async () => {
            if (previewToken === null) return;
            commitButton.disabled = true;
            setStatus('Committing through the canonical Gallery importer…', 'pending');
            try {
              const result = await postJson('/gallery/commit', { previewToken });
              if (!result.body.ok) {
                setStatus('The import could not be committed. Preview the source again and retry.', 'error');
                commitButton.disabled = false;
                return;
              }
              window.location.assign('/gallery?imported=1');
            } catch {
              setStatus('The import could not be committed.', 'error');
              commitButton.disabled = false;
            }
          });

          sourceInput.addEventListener('input', resetPreview);
        })();
      </script>`;

const renderGalleryPage = (state: GalleryPageState, imported: boolean): string => {
  const body = state.status === 'error'
    ? `<p class="error-state" data-testid="gallery-error">${escapeHtml(state.message)}</p>`
    : `${imported ? '<p class="success-state" data-testid="gallery-import-success">Gallery import committed. Canonical media is now available below.</p>' : ''}
      <section class="panel" aria-labelledby="gallery-media-title">
        <div class="section-heading"><div><p class="eyebrow">CANONICAL GALLERY</p><h2 id="gallery-media-title">Your media</h2></div><span class="count-badge" data-testid="gallery-media-count">${state.media.length} item${state.media.length === 1 ? '' : 's'}</span></div>
        ${renderMediaCards(state.media)}
      </section>
      ${renderExportPanel()}
      <section class="panel"><h2>Tags and rules</h2><p>Organize tags into a hierarchy and apply matching rules while keeping your manual labels.</p><a href="/gallery/tag-manager" data-testid="gallery-tags-link">Manage tags and rules</a></section>
      ${renderAlbumsPanel(state.albums)}
      ${renderImportPanel()}`;

  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Gallery | Family Platform</title>
    <style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
      * { box-sizing: border-box; }
      body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f7f8 0%, #eaf4f4 100%); }
      main { width: min(1160px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; }
      h1, h2, p { margin-top: 0; } h1 { margin-bottom: 8px; font-size: clamp(1.9rem, 4vw, 3rem); } h2 { margin-bottom: 6px; font-size: 1.25rem; }
      .app-header, .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
      .header-links { display: flex; flex-wrap: wrap; gap: 14px; } .home-link { color: #18556a; font-weight: 750; text-decoration: none; white-space: nowrap; } .home-link:hover, .home-link:focus-visible { text-decoration: underline; }
      .lede, .record-meta, .state { color: #52606d; } .lede { max-width: 740px; line-height: 1.55; }
      .eyebrow { margin-bottom: 6px; color: #327e82; font-size: .76rem; font-weight: 850; letter-spacing: .12em; }
      .panel { margin-top: 18px; padding: 22px; border: 1px solid #d7e0e5; border-radius: 16px; background: rgba(255, 255, 255, .94); box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
      .count-badge, .reference-chip { display: inline-block; border-radius: 999px; background: #edf6f4; color: #22666a; font-size: .82rem; font-weight: 750; }
      .count-badge { padding: 7px 10px; white-space: nowrap; } .media-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-top: 18px; }
      .media-card { min-width: 0; overflow: hidden; border: 1px solid #d7e0e5; border-radius: 14px; color: inherit; background: #fff; box-shadow: 0 5px 16px rgb(28 48 64 / 5%); }
      .media-card[data-selected="true"] { border-color: #327e82; box-shadow: 0 8px 20px rgb(50 126 130 / 18%); }
      .media-card:hover, .media-card:focus-within { border-color: #4d9b9b; box-shadow: 0 8px 20px rgb(28 48 64 / 11%); }
      .media-card-link { display: block; color: inherit; text-decoration: none; } .media-card img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: #eaf1f2; }
      .media-card-copy { display: grid; gap: 4px; padding: 12px; } .media-card-copy span { color: #52606d; font-size: .82rem; }
      .selection-panel { display: grid; gap: 12px; } .selection-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; } .media-select { display: inline-flex; align-items: center; gap: 8px; color: #52606d; font-size: .85rem; font-weight: 700; cursor: pointer; } .media-select input { min-width: auto; width: 16px; height: 16px; padding: 0; border: 0; }
      .album-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; margin-top: 18px; } .album-card { display: flex; min-width: 0; gap: 12px; padding: 14px; border: 1px solid #d7e0e5; border-radius: 12px; color: inherit; background: #fff; text-decoration: none; } .album-card:hover, .album-card:focus-visible { border-color: #4d9b9b; } .album-card-icon { display: grid; flex: 0 0 34px; place-items: center; width: 34px; height: 34px; border-radius: 10px; color: #fff; background: #327e82; } .album-card-copy { display: grid; min-width: 0; gap: 4px; } .album-card-copy span { color: #52606d; font-size: .82rem; overflow-wrap: anywhere; } .album-create-form { display: grid; gap: 10px; margin-top: 18px; } .album-form-grid { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr) auto; gap: 10px; } input { min-width: 0; padding: 10px 12px; border: 1px solid #c5d3da; border-radius: 8px; color: #17202a; background: #fbfdfe; font: inherit; }
      .empty-state, .error-state, .success-state { margin: 0; padding: 16px; border-radius: 10px; } .empty-state { background: #f0f5f6; color: #52606d; } .error-state { background: #fff4f4; color: #8a2730; } .success-state { background: #edf8f1; color: #21613a; }
      .import-panel { display: grid; gap: 10px; } .field-label { color: #52606d; font-size: .85rem; font-weight: 700; }
      textarea { width: 100%; resize: vertical; padding: 10px 12px; border: 1px solid #c5d3da; border-radius: 8px; color: #17202a; background: #fbfdfe; font: inherit; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .85rem; }
      .import-actions { display: flex; flex-wrap: wrap; gap: 10px; margin-top: 4px; } button { padding: 10px 14px; border: 0; border-radius: 8px; color: #fff; background: #18556a; font: inherit; font-weight: 750; cursor: pointer; } button:disabled { cursor: not-allowed; opacity: .5; }
      .import-summary { margin: 0; padding: 10px 12px; border-radius: 8px; background: #eef6f8; color: #18556a; font-weight: 700; }
      .reference-chip { margin: 0 4px 4px 0; padding: 4px 8px; overflow-wrap: anywhere; } .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
      @media (max-width: 760px) { .album-form-grid { grid-template-columns: 1fr; } } @media (max-width: 640px) { main { width: min(100% - 20px, 1160px); padding-top: 20px; } .app-header, .section-heading, .header-links { display: grid; } .header-links { gap: 8px; } .panel { padding: 16px; border-radius: 12px; } }
    </style>
  </head>
  <body>
    <main data-testid="gallery-page">
      <header class="app-header"><div><p class="eyebrow">FAMILY PLATFORM</p><h1>Gallery</h1><p class="lede">Browse canonical family media and import one supported Gallery Backup v2 source.</p></div><nav class="header-links" aria-label="Gallery navigation"><a href="${GALLERY_MEMORIES_PATH}" data-testid="gallery-memories-link">✨ Memories</a><a class="home-link" href="/">← Family Platform Home</a></nav></header>
${body}
    </main>
  </body>
</html>`;
};

const renderAlbumMediaCard = (
  media: GalleryCommittedMediaRecord,
  album: GalleryAlbumRecord,
): string => {
  const title = safeDisplayName(media);
  const isCover = album.coverMediaId === media.mediaId;
  return `<article class="album-media-card" data-testid="gallery-album-media-card" data-media-id="${escapeHtml(media.mediaId)}">
          <a class="album-media-link" href="${escapeHtml(mediaPagePath(media.mediaId))}"><img src="${escapeHtml(mediaContentPath(media.mediaId))}" alt="${escapeHtml(title)}" loading="lazy"><strong>${escapeHtml(title)}</strong></a>
          <div class="album-media-actions"><button type="button" data-action="remove" data-media-id="${escapeHtml(media.mediaId)}">Remove</button>${isCover ? '<span class="cover-badge" data-testid="gallery-album-cover">Cover</span>' : `<button type="button" data-action="cover" data-media-id="${escapeHtml(media.mediaId)}">Set cover</button>`}</div>
        </article>`;
};

const renderAlbumAvailableMediaCard = (media: GalleryCommittedMediaRecord): string => {
  const title = safeDisplayName(media);
  return `<article class="album-media-card" data-testid="gallery-album-available-media" data-media-id="${escapeHtml(media.mediaId)}">
          <a class="album-media-link" href="${escapeHtml(mediaPagePath(media.mediaId))}"><img src="${escapeHtml(mediaContentPath(media.mediaId))}" alt="${escapeHtml(title)}" loading="lazy"><strong>${escapeHtml(title)}</strong></a>
          <div class="album-media-actions"><button type="button" data-action="add" data-media-id="${escapeHtml(media.mediaId)}">Add to album</button></div>
        </article>`;
};

const renderAlbumPage = (
  album: GalleryAlbumRecord,
  albumMedia: readonly GalleryCommittedMediaRecord[],
  availableMedia: readonly GalleryCommittedMediaRecord[],
): string => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(album.name)} | Gallery</title>
    <style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; }
      * { box-sizing: border-box; } body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f7f8 0%, #eaf4f4 100%); }
      main { width: min(1160px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; } h1, h2, p { margin-top: 0; }
      h1 { margin-bottom: 8px; font-size: clamp(1.9rem, 4vw, 3rem); overflow-wrap: anywhere; } h2 { margin-bottom: 6px; font-size: 1.25rem; }
      .app-header, .section-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; } .home-link, a { color: #18556a; font-weight: 750; text-decoration: none; } .home-link:hover, a:hover, a:focus-visible { text-decoration: underline; }
      .eyebrow { margin-bottom: 6px; color: #327e82; font-size: .76rem; font-weight: 850; letter-spacing: .12em; } .record-meta, .state { color: #52606d; }
      .panel { margin-top: 18px; padding: 22px; border: 1px solid #d7e0e5; border-radius: 16px; background: rgba(255,255,255,.94); box-shadow: 0 8px 24px rgb(28 48 64 / 6%); }
      .album-editor { display: grid; gap: 10px; } .album-editor-grid { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 10px; } input { min-width: 0; padding: 10px 12px; border: 1px solid #c5d3da; border-radius: 8px; color: #17202a; background: #fbfdfe; font: inherit; }
      button { padding: 9px 12px; border: 0; border-radius: 8px; color: #fff; background: #18556a; font: inherit; font-weight: 750; cursor: pointer; } button[data-action="remove"], button[data-action="delete"] { background: #9b3b45; } button:disabled { cursor: not-allowed; opacity: .5; }
      .album-actions, .album-media-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; } .album-actions { margin-top: 14px; } .cover-badge { padding: 7px 10px; border-radius: 999px; color: #21613a; background: #edf8f1; font-size: .82rem; font-weight: 750; }
      .media-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 14px; margin-top: 18px; } .album-media-card { min-width: 0; overflow: hidden; border: 1px solid #d7e0e5; border-radius: 14px; background: #fff; box-shadow: 0 5px 16px rgb(28 48 64 / 5%); } .album-media-link { display: block; color: inherit; } .album-media-link img { display: block; width: 100%; aspect-ratio: 4 / 3; object-fit: cover; background: #eaf1f2; } .album-media-link strong { display: block; padding: 10px 12px 2px; overflow-wrap: anywhere; } .album-media-actions { padding: 8px 12px 12px; }
      .empty-state { margin: 0; padding: 16px; border-radius: 10px; background: #f0f5f6; color: #52606d; } .status { min-height: 1.4em; margin: 0; }
      @media (max-width: 640px) { main { width: min(100% - 20px, 1160px); padding-top: 20px; } .app-header, .section-heading, .album-editor-grid { display: grid; } .panel { padding: 16px; border-radius: 12px; } }
    </style>
  </head>
  <body>
    <main data-testid="gallery-album-page" data-album-id="${escapeHtml(album.id)}">
      <p><a href="/gallery/tag-manager?albumId=${encodeURIComponent(album.id)}" data-testid="gallery-album-tags-link">Manage tags and apply rules to this album</a></p>
      <header class="app-header"><div><p class="eyebrow">GALLERY ALBUM</p><h1 data-testid="gallery-album-title">${escapeHtml(album.name)}</h1><p class="record-meta">${album.description ? escapeHtml(album.description) : 'A durable collection of canonical family media.'}</p><p class="record-meta">${album.mediaIds.length} media item${album.mediaIds.length === 1 ? '' : 's'}${album.coverMediaId ? ' · cover selected' : ''}</p></div><a class="home-link" href="/gallery">← Back to Gallery</a></header>
      <section class="panel album-editor" aria-labelledby="gallery-album-edit-title">
        <h2 id="gallery-album-edit-title">Album settings</h2>
        <form data-testid="gallery-rename-album-form"><div class="album-editor-grid"><input data-testid="gallery-rename-album-name" name="name" value="${escapeHtml(album.name)}" maxlength="240" required><button type="submit" data-testid="gallery-rename-album-button">Rename album</button></div></form>
        <div class="album-actions"><button type="button" data-action="delete" data-testid="gallery-delete-album-button">Delete album</button><p class="status" data-testid="gallery-album-status" aria-live="polite"></p></div>
      </section>
      <section class="panel" aria-labelledby="gallery-album-media-title"><div class="section-heading"><div><p class="eyebrow">IN THIS ALBUM</p><h2 id="gallery-album-media-title">Album media</h2></div><span class="record-meta">${albumMedia.length} item${albumMedia.length === 1 ? '' : 's'}</span></div>${albumMedia.length > 0 ? `<div class="media-grid" data-testid="gallery-album-media-grid">${albumMedia.map(media => renderAlbumMediaCard(media, album)).join('\n')}</div>` : '<p class="empty-state" data-testid="gallery-album-empty">This album has no media yet.</p>'}</section>
      <section class="panel" aria-labelledby="gallery-album-add-title"><div class="section-heading"><div><p class="eyebrow">CANONICAL MEDIA</p><h2 id="gallery-album-add-title">Add media</h2><p class="record-meta">Adding media changes only the album relationship; it does not copy or move the binary.</p></div></div>${availableMedia.length > 0 ? `<div class="media-grid" data-testid="gallery-album-available-grid">${availableMedia.map(renderAlbumAvailableMediaCard).join('\n')}</div>` : '<p class="empty-state" data-testid="gallery-album-no-available-media">All canonical media is already in this album.</p>'}</section>
    </main>
    <script>
      (() => {
        const root = document.querySelector('[data-testid="gallery-album-page"]');
        const albumId = root.dataset.albumId;
        const apiBase = '/gallery/albums/' + encodeURIComponent(albumId);
        const status = document.querySelector('[data-testid="gallery-album-status"]');
        const request = async (url, method, payload) => {
          const response = await fetch(url, { method, headers: payload ? { 'content-type': 'application/json' } : undefined, body: payload ? JSON.stringify(payload) : undefined });
          let body = null;
          try { body = await response.json(); } catch {}
          if (!response.ok || !body || !body.ok) throw new Error('request failed');
          return body;
        };
        document.querySelector('[data-testid="gallery-rename-album-form"]').addEventListener('submit', async (event) => {
          event.preventDefault();
          const name = event.currentTarget.querySelector('input[name="name"]').value;
          status.textContent = 'Renaming album…';
          try { await request(apiBase, 'PATCH', { name }); window.location.reload(); } catch { status.textContent = 'The album could not be renamed.'; }
        });
        document.querySelectorAll('[data-action="add"]').forEach((button) => button.addEventListener('click', async () => {
          status.textContent = 'Adding media…';
          try { await request(apiBase + '/media', 'POST', { mediaId: button.dataset.mediaId }); window.location.reload(); } catch { status.textContent = 'The media could not be added.'; }
        }));
        document.querySelectorAll('[data-action="remove"]').forEach((button) => button.addEventListener('click', async () => {
          status.textContent = 'Removing media…';
          try { await request(apiBase + '/media/' + encodeURIComponent(button.dataset.mediaId), 'DELETE'); window.location.reload(); } catch { status.textContent = 'The media could not be removed.'; }
        }));
        document.querySelectorAll('[data-action="cover"]').forEach((button) => button.addEventListener('click', async () => {
          status.textContent = 'Updating cover…';
          try { await request(apiBase, 'PATCH', { coverMediaId: button.dataset.mediaId }); window.location.reload(); } catch { status.textContent = 'The cover could not be updated.'; }
        }));
        document.querySelector('[data-action="delete"]').addEventListener('click', async () => {
          if (!window.confirm('Delete this album? The media will remain in Gallery.')) return;
          status.textContent = 'Deleting album…';
          try { await request(apiBase, 'DELETE'); window.location.assign('/gallery'); } catch { status.textContent = 'The album could not be deleted.'; }
        });
      })();
    </script>
  </body>
</html>`;

const renderMediaViewer = (state: GalleryMediaPageState): string => {
  const title = state.status === 'available' ? safeDisplayName(state.media) : 'Gallery media';
  const message = state.status === 'not_found'
    ? 'This Gallery media item was not found.'
    : 'This Gallery media item is temporarily unavailable.';
  if (state.status !== 'available') {
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} | Gallery</title><style>body{margin:0;min-width:320px;font-family:Inter,ui-sans-serif,system-ui,sans-serif;color:#17202a;background:#f4f7f8}main{width:min(760px,calc(100% - 32px));margin:0 auto;padding:32px 0}.links{display:flex;gap:14px;flex-wrap:wrap}.links a{color:#18556a;font-weight:750}.state{padding:16px;border-radius:10px;background:${state.status === 'not_found' ? '#fff4f4' : '#fff8e8'};color:#6f4c14}</style></head><body><main data-testid="gallery-media-page"><h1>${escapeHtml(title)}</h1><p class="state" data-testid="gallery-media-${state.status === 'not_found' ? 'not-found' : 'unavailable'}">${message}</p><p class="links"><a href="/gallery">← Back to Gallery</a><a href="/">Family Platform Home</a></p></main></body></html>`;
  }

  const media = state.media;
  const date = formatTimestamp(media.sourceCreatedAt);
  const tagChips = (media.tagIds ?? []).map(id => {
    const label = state.tags.some(tag => tag.id === id) ? galleryTagPath(state.tags, id).map(tag => tag.name).join(' / ') : id;
    return `<span class="reference-chip" data-tag-id="${escapeHtml(id)}">${escapeHtml(label)}</span>`;
  }).join(' ') || '<span class="record-meta">None recorded</span>';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} | Gallery</title><style>
      :root { color-scheme: light; font-family: Inter, ui-sans-serif, system-ui, sans-serif; color: #17202a; background: #f4f7f8; } * { box-sizing: border-box; } body { margin: 0; min-width: 320px; background: linear-gradient(145deg, #f4f7f8 0%, #eaf4f4 100%); } main { width: min(1120px, calc(100% - 32px)); margin: 0 auto; padding: 32px 0 56px; } h1, h2, p { margin-top: 0; } h1 { margin-bottom: 8px; font-size: clamp(1.8rem, 4vw, 2.7rem); overflow-wrap: anywhere; } .app-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; } .home-link, a { color: #18556a; font-weight: 750; text-decoration: none; } .home-link:hover, a:hover, a:focus-visible { text-decoration: underline; } .viewer { margin-top: 22px; padding: 18px; border: 1px solid #d7e0e5; border-radius: 16px; background: #fff; box-shadow: 0 8px 24px rgb(28 48 64 / 6%); } .viewer img { display: block; width: 100%; max-height: 70vh; object-fit: contain; border-radius: 10px; background: #eaf1f2; } .metadata { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; margin-top: 18px; } .metadata-block { min-width: 0; padding: 12px; border-radius: 10px; background: #f0f5f6; } .metadata-block strong, .metadata-block span { display: block; } .metadata-block strong { margin-bottom: 6px; color: #52606d; font-size: .78rem; text-transform: uppercase; letter-spacing: .04em; } .metadata-block span { overflow-wrap: anywhere; } .reference-chip { display: inline-block; margin: 0 4px 4px 0; padding: 4px 8px; border-radius: 999px; background: #edf6f4; color: #22666a; font-size: .82rem; } .viewer-links { display: flex; gap: 14px; flex-wrap: wrap; margin-top: 18px; } @media (max-width: 640px) { main { width: min(100% - 20px, 1120px); padding-top: 20px; } .app-header { display: grid; } .viewer { padding: 12px; } .metadata { grid-template-columns: 1fr; } }
    </style></head><body><main data-testid="gallery-media-page"><header class="app-header"><div><p>CANONICAL GALLERY</p><h1>${escapeHtml(title)}</h1></div><a class="home-link" href="/">← Family Platform Home</a></header><section class="viewer"><img src="${escapeHtml(mediaContentPath(media.mediaId))}" alt="${escapeHtml(title)}" data-testid="gallery-media"><div class="metadata"><div class="metadata-block"><strong>Format</strong><span>${escapeHtml(media.mimeType)}</span></div><div class="metadata-block"><strong>Date</strong><span>${escapeHtml(date ?? 'Unavailable')}</span></div><div class="metadata-block"><strong>Size</strong><span>${escapeHtml(String(media.byteLength))} bytes</span></div><div class="metadata-block"><strong>Albums</strong><span>${safeReferenceList(media.albumIds)}</span></div><div class="metadata-block"><strong>Tags</strong><span>${tagChips}</span></div></div><nav class="viewer-links" aria-label="Gallery navigation"><a href="/gallery">← Back to Gallery</a><a href="/gallery/tag-manager?mediaId=${encodeURIComponent(media.mediaId)}" data-testid="gallery-media-tags-link">Edit tags</a><a href="/">Family Platform Home</a></nav></section></main></body></html>`;
};

export interface GalleryUserSurfaceOptions {
  readonly databaseFilePath: string;
  readonly objectRootPath: string;
  readonly scopeId?: string | undefined;
  readonly clock?: (() => Date) | undefined;
}

export interface GalleryUserSurface {
  handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void>;
  close(): void;
}

export function createGalleryUserSurface(options: GalleryUserSurfaceOptions): GalleryUserSurface {
  if (typeof options?.databaseFilePath !== 'string' || options.databaseFilePath.trim().length === 0) {
    throw new TypeError('Gallery database file path is required.');
  }
  if (options.databaseFilePath === ':memory:') {
    throw new TypeError('Gallery database file path must be durable.');
  }
  if (typeof options?.objectRootPath !== 'string' || options.objectRootPath.trim().length === 0) {
    throw new TypeError('Gallery object root path is required.');
  }

  const databaseFilePath = path.resolve(options.databaseFilePath);
  const objectRootPath = path.resolve(options.objectRootPath);
  const scopeId = options.scopeId?.trim() || 'default-scope';
  const clock = options.clock ?? (() => new Date());
  const previewSessions = new Map<string, GalleryPreviewSession>();

  const renderPage = (imported: boolean): string => {
    try {
      return renderGalleryPage({
        status: 'success',
        media: listCanonicalMedia(databaseFilePath),
        albums: listCanonicalAlbums(databaseFilePath),
      }, imported);
    } catch {
      return renderGalleryPage({
        status: 'error',
        message: 'Gallery is unavailable in the current trusted runtime.',
      }, false);
    }
  };

  const renderMemoriesPage = (memoryKey?: string): string => {
    try {
      const projection = deriveGalleryMemories(listCanonicalMedia(databaseFilePath), clock());
      if (memoryKey === undefined) {
        return renderGalleryMemoriesPage({ status: 'available', projection });
      }
      const memory = [...projection.onThisDay, ...projection.yearReviews]
        .find(item => item.key === memoryKey);
      if (memory) {
        return renderGalleryMemoriesPage({ status: 'available', projection, memory });
      }
      const requestedYear = memoryKey.startsWith('year-')
        ? Number(memoryKey.slice('year-'.length))
        : undefined;
      return renderGalleryMemoriesPage(
        requestedYear === undefined
          ? { status: 'empty', projection }
          : { status: 'empty', projection, requestedYear },
      );
    } catch {
      return renderGalleryMemoriesPage({
        status: 'error',
        message: 'Gallery Memories are unavailable in the current trusted runtime.',
      });
    }
  };

  const handlePreview = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    let body: Record<string, unknown> | undefined;
    try {
      body = parseJsonBody(await readRequestBody(req));
    } catch {
      sendJsonError(res, 413, 'invalid_request');
      return;
    }
    if (!body || !Object.hasOwn(body, 'backup')) {
      sendJsonError(res, 400, 'invalid_request');
      return;
    }

    let preview: GalleryMigrationPreviewResult;
    try {
      preview = runGalleryMigrationPreview(body.backup, true);
    } catch {
      sendJsonError(res, 400, 'invalid_source');
      return;
    }

    const data = safePreviewResponse(preview);
    if (preview.status !== 'success') {
      sendJson(res, 400, { ok: false, error: { code: 'invalid_source' }, data });
      return;
    }

    const previewToken = `gallery-preview-${randomUUID()}`;
    previewSessions.set(previewToken, {
      backup: structuredClone(body.backup),
      preview,
    });
    sendJson(res, 200, {
      ok: true,
      data: {
        ...data,
        previewToken,
      },
    });
  };

  const handleCommit = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    let body: Record<string, unknown> | undefined;
    try {
      body = parseJsonBody(await readRequestBody(req));
    } catch {
      sendJsonError(res, 413, 'invalid_request');
      return;
    }
    const previewToken = typeof body?.previewToken === 'string' ? body.previewToken.trim() : '';
    if (!previewToken) {
      sendJsonError(res, 400, 'invalid_request');
      return;
    }
    const session = previewSessions.get(previewToken);
    if (!session || !session.preview.status || !safePreviewResponse(session.preview).commitReady) {
      sendJsonError(res, 409, 'preview_unavailable');
      return;
    }

    try {
      const result = executeGalleryImportCommit({
        inputBackup: structuredClone(session.backup),
        databaseFilePath,
        objectRootPath,
        scopeId,
      });
      sendJson(res, 200, { ok: true, data: safeCommitResponse(result) });
    } catch (error) {
      if (error instanceof GalleryCommitError && error.errorCode === 'ERR_INVALID_BACKUP_ENVELOPE') {
        sendJsonError(res, 400, 'invalid_source');
        return;
      }
      if (error instanceof GalleryCommitError && error.errorCode === 'ERR_CONFLICTING_SOURCE_REPLAY') {
        sendJsonError(res, 409, 'conflicting_source_replay');
        return;
      }
      sendJsonError(res, 503, 'gallery_unavailable');
    }
  };

  const handleExport = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    let body: Record<string, unknown> | undefined;
    try {
      body = parseJsonBody(await readRequestBody(req));
    } catch {
      sendJsonError(res, 413, 'invalid_request');
      return;
    }

    const allowedFields = new Set(['mediaIds', 'includeMetadata']);
    const rawMediaIds = body?.mediaIds;
    if (
      !body
      || Object.keys(body).some(key => !allowedFields.has(key))
      || !Array.isArray(rawMediaIds)
      || rawMediaIds.length === 0
      || rawMediaIds.length > MAX_EXPORT_MEDIA_COUNT
      || (body.includeMetadata !== undefined && typeof body.includeMetadata !== 'boolean')
    ) {
      sendJsonError(res, 400, 'invalid_export_request');
      return;
    }

    const mediaIds: string[] = [];
    const seenIds = new Set<string>();
    for (const rawMediaId of rawMediaIds) {
      const mediaId = safeMediaIdFromRequest(rawMediaId);
      if (!mediaId || seenIds.has(mediaId)) {
        sendJsonError(res, 400, 'invalid_export_request');
        return;
      }
      seenIds.add(mediaId);
      mediaIds.push(mediaId);
    }

    const mediaRecords: GalleryCommittedMediaRecord[] = [];
    for (const mediaId of mediaIds) {
      const media = findCanonicalMedia(databaseFilePath, mediaId);
      if (!media) {
        sendJsonError(res, 404, 'media_not_found');
        return;
      }
      mediaRecords.push(media);
    }

    try {
      const archive = await createGalleryZipArchive(
        mediaRecords.map(media => ({
          mediaId: media.mediaId,
          displayName: safeDisplayName(media),
          mimeType: media.mimeType,
          sourceCreatedAt: media.sourceCreatedAt,
          originalBytes: readCanonicalMediaObject(objectRootPath, media),
        })),
        { includeMetadata: body.includeMetadata === true },
      );
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(archive.data.byteLength),
        'Content-Disposition': `attachment; filename="${archive.fileName}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(archive.data);
    } catch {
      sendJsonError(res, 503, 'media_unavailable');
    }
  };

  const handleAlbumCollection = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    if (req.method === 'GET') {
      try {
        sendJson(res, 200, { ok: true, data: { albums: listCanonicalAlbums(databaseFilePath) } });
      } catch {
        sendJsonError(res, 503, 'gallery_unavailable');
      }
      return;
    }
    if (req.method !== 'POST') {
      sendMethodNotAllowed(res, 'GET, POST');
      return;
    }

    let body: Record<string, unknown> | undefined;
    try {
      body = parseJsonBody(await readRequestBody(req));
    } catch {
      sendJsonError(res, 413, 'invalid_request');
      return;
    }
    if (!body || typeof body.name !== 'string' || body.name.trim().length === 0) {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    if (body.description !== undefined && typeof body.description !== 'string') {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    if (body.id !== undefined && typeof body.id !== 'string') {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }

    const repository = new SqliteGalleryImportRepository(databaseFilePath);
    try {
      const album = repository.createAlbum({
        id: typeof body.id === 'string' ? body.id : undefined,
        name: body.name,
        description: typeof body.description === 'string' ? body.description : undefined,
      });
      sendJson(res, 201, { ok: true, data: { album } });
    } catch {
      sendJsonError(res, 400, 'invalid_album');
    } finally {
      repository.close();
    }
  };

  const handleAlbumItem = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawAlbumId: string,
  ): Promise<void> => {
    const albumId = safeAlbumIdFromPath(rawAlbumId);
    if (albumId === undefined) {
      sendJsonError(res, 404, 'not_found');
      return;
    }

    if (req.method === 'GET') {
      if (!fs.existsSync(databaseFilePath)) {
        sendJsonError(res, 404, 'not_found');
        return;
      }
      const repository = new SqliteGalleryImportRepository(databaseFilePath);
      try {
        const album = repository.getAlbum(albumId);
        if (!album) {
          sendJsonError(res, 404, 'not_found');
          return;
        }
        const media = repository.listCommittedMedia();
        const memberIds = new Set(album.mediaIds);
        sendHtml(
          res,
          200,
          renderAlbumPage(
            album,
            media.filter(item => memberIds.has(item.mediaId)),
            media.filter(item => !memberIds.has(item.mediaId)),
          ),
        );
      } catch {
        sendJsonError(res, 503, 'gallery_unavailable');
      } finally {
        repository.close();
      }
      return;
    }

    if (req.method === 'DELETE') {
      if (!fs.existsSync(databaseFilePath)) {
        sendJsonError(res, 404, 'not_found');
        return;
      }
      const repository = new SqliteGalleryImportRepository(databaseFilePath);
      try {
        repository.deleteAlbum(albumId);
        sendJson(res, 200, { ok: true, data: { albumId } });
      } catch (error) {
        sendJsonError(res, error instanceof Error && error.message.includes('not found') ? 404 : 400, 'album_unavailable');
      } finally {
        repository.close();
      }
      return;
    }

    if (req.method !== 'PATCH') {
      sendMethodNotAllowed(res, 'GET, PATCH, DELETE');
      return;
    }

    let body: Record<string, unknown> | undefined;
    try {
      body = parseJsonBody(await readRequestBody(req));
    } catch {
      sendJsonError(res, 413, 'invalid_request');
      return;
    }
    if (!body) {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    const allowedFields = new Set(['name', 'description', 'coverMediaId']);
    if (Object.keys(body).some(key => !allowedFields.has(key))) {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    if (body.name !== undefined && typeof body.name !== 'string') {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    if (body.description !== undefined && body.description !== null && typeof body.description !== 'string') {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }
    if (body.coverMediaId !== undefined && body.coverMediaId !== null && typeof body.coverMediaId !== 'string') {
      sendJsonError(res, 400, 'invalid_album');
      return;
    }

    if (!fs.existsSync(databaseFilePath)) {
      sendJsonError(res, 404, 'not_found');
      return;
    }
    const repository = new SqliteGalleryImportRepository(databaseFilePath);
    try {
      const album = repository.updateAlbum(albumId, {
        ...(typeof body.name === 'string' ? { name: body.name } : {}),
        ...(body.description === null || typeof body.description === 'string' ? { description: body.description } : {}),
        ...(body.coverMediaId === null || typeof body.coverMediaId === 'string' ? { coverMediaId: body.coverMediaId } : {}),
      });
      sendJson(res, 200, { ok: true, data: { album } });
    } catch (error) {
      sendJsonError(res, error instanceof Error && error.message.includes('not found') ? 404 : 400, 'album_unavailable');
    } finally {
      repository.close();
    }
  };

  const handleAlbumMedia = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
    rawAlbumId: string,
    rawMediaId?: string,
  ): Promise<void> => {
    const albumId = safeAlbumIdFromPath(rawAlbumId);
    const mediaId = rawMediaId === undefined ? undefined : safeMediaIdFromPath(rawMediaId);
    if (albumId === undefined || (rawMediaId !== undefined && mediaId === undefined)) {
      sendJsonError(res, 404, 'not_found');
      return;
    }
    if (rawMediaId === undefined && req.method !== 'POST') {
      sendMethodNotAllowed(res, 'POST');
      return;
    }
    if (rawMediaId !== undefined && req.method !== 'DELETE') {
      sendMethodNotAllowed(res, 'DELETE');
      return;
    }

    let requestedMediaId = mediaId;
    if (req.method === 'POST') {
      let body: Record<string, unknown> | undefined;
      try {
        body = parseJsonBody(await readRequestBody(req));
      } catch {
        sendJsonError(res, 413, 'invalid_request');
        return;
      }
      requestedMediaId = typeof body?.mediaId === 'string' ? safeMediaIdFromPath(body.mediaId) : undefined;
      if (requestedMediaId === undefined) {
        sendJsonError(res, 400, 'invalid_media');
        return;
      }
    }

    if (!fs.existsSync(databaseFilePath)) {
      sendJsonError(res, 404, 'not_found');
      return;
    }
    const repository = new SqliteGalleryImportRepository(databaseFilePath);
    try {
      const album = req.method === 'POST'
        ? repository.addMediaToAlbum(albumId, requestedMediaId!)
        : repository.removeMediaFromAlbum(albumId, requestedMediaId!);
      sendJson(res, 200, { ok: true, data: { album } });
    } catch (error) {
      sendJsonError(res, error instanceof Error && error.message.includes('not found') ? 404 : 400, 'album_media_unavailable');
    } finally {
      repository.close();
    }
  };

  const handleContent = (res: http.ServerResponse, rawId: string): void => {
    const mediaId = safeMediaIdFromPath(rawId);
    if (mediaId === undefined) {
      sendJsonError(res, 404, 'not_found');
      return;
    }
    try {
      const media = findCanonicalMedia(databaseFilePath, mediaId);
      if (!media) {
        sendJsonError(res, 404, 'not_found');
        return;
      }
      const data = readCanonicalMediaObject(objectRootPath, media);
      res.writeHead(200, {
        'Content-Type': media.mimeType,
        'Content-Length': String(data.byteLength),
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(data);
    } catch {
      sendJsonError(res, 404, 'media_unavailable');
    }
  };

  const handleViewer = (res: http.ServerResponse, rawId: string): void => {
    const mediaId = safeMediaIdFromPath(rawId);
    if (mediaId === undefined) {
      sendHtml(res, 404, renderMediaViewer({ status: 'not_found' }));
      return;
    }
    try {
      const media = findCanonicalMedia(databaseFilePath, mediaId);
      if (!media) {
        sendHtml(res, 404, renderMediaViewer({ status: 'not_found' }));
        return;
      }
      readCanonicalMediaObject(objectRootPath, media);
      sendHtml(res, 200, renderMediaViewer({ status: 'available', media, tags: listCanonicalTags(databaseFilePath) }));
    } catch {
      sendHtml(res, 503, renderMediaViewer({ status: 'unavailable' }));
    }
  };

  return {
    async handleRequest(req, res) {
      const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      const isGalleryPath = url.pathname === GALLERY_USER_SURFACE_PATH
        || url.pathname === `${GALLERY_USER_SURFACE_PATH}/`
        || url.pathname.startsWith(`${GALLERY_USER_SURFACE_PATH}/`);
      if (!isGalleryPath) {
        sendJsonError(res, 404, 'not_found');
        return;
      }

      if (await handleGalleryTagRequest(req, res, url, databaseFilePath, readRequestBody)) return;

      if (req.method === 'POST' && url.pathname === GALLERY_PREVIEW_PATH) {
        await handlePreview(req, res);
        return;
      }
      if (req.method === 'POST' && url.pathname === GALLERY_COMMIT_PATH) {
        await handleCommit(req, res);
        return;
      }
      if (url.pathname === GALLERY_EXPORT_PATH) {
        if (req.method !== 'POST') {
          sendMethodNotAllowed(res, 'POST');
          return;
        }
        await handleExport(req, res);
        return;
      }
      if (url.pathname === GALLERY_MEMORIES_PATH || url.pathname === `${GALLERY_MEMORIES_PATH}/`) {
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET');
          return;
        }
        sendHtml(res, 200, renderMemoriesPage());
        return;
      }
      if (url.pathname.startsWith(GALLERY_MEMORY_PATH_PREFIX)) {
        if (req.method !== 'GET') {
          sendMethodNotAllowed(res, 'GET');
          return;
        }
        const suffix = url.pathname.slice(GALLERY_MEMORY_PATH_PREFIX.length);
        const segments = suffix.split('/');
        if (segments.length !== 1 || !segments[0]) {
          sendJsonError(res, 404, 'not_found');
          return;
        }
        const memoryKey = safeMemoryKeyFromPath(segments[0]);
        if (!memoryKey) {
          sendJsonError(res, 404, 'not_found');
          return;
        }
        sendHtml(res, 200, renderMemoriesPage(memoryKey));
        return;
      }
      if (url.pathname === GALLERY_ALBUMS_PATH) {
        await handleAlbumCollection(req, res);
        return;
      }
      if (url.pathname.startsWith(GALLERY_ALBUM_PATH_PREFIX)) {
        const suffix = url.pathname.slice(GALLERY_ALBUM_PATH_PREFIX.length);
        const segments = suffix.split('/');
        if (segments.length === 1 && segments[0]) {
          await handleAlbumItem(req, res, segments[0]);
          return;
        }
        if (segments.length === 2 && segments[0] && segments[1] === 'media') {
          await handleAlbumMedia(req, res, segments[0]);
          return;
        }
        if (segments.length === 3 && segments[0] && segments[1] === 'media' && segments[2]) {
          await handleAlbumMedia(req, res, segments[0], segments[2]);
          return;
        }
        sendJsonError(res, 404, 'not_found');
        return;
      }

      if (req.method !== 'GET') {
        sendMethodNotAllowed(res, 'GET, POST');
        return;
      }

      if (url.pathname === GALLERY_USER_SURFACE_PATH || url.pathname === `${GALLERY_USER_SURFACE_PATH}/`) {
        sendHtml(res, 200, renderPage(url.searchParams.get('imported') === '1'));
        return;
      }

      if (url.pathname.startsWith(`${GALLERY_MEDIA_PATH_PREFIX}`)) {
        const suffix = url.pathname.slice(GALLERY_MEDIA_PATH_PREFIX.length);
        if (suffix.endsWith('/content')) {
          handleContent(res, suffix.slice(0, -'/content'.length));
          return;
        }
        handleViewer(res, suffix);
        return;
      }

      sendJsonError(res, 404, 'not_found');
    },
    close() {
      previewSessions.clear();
    },
  };
}
