import type * as http from 'node:http';
import * as fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { SqliteGalleryImportRepository } from './gallery-migration/repository.js';
import {
  GalleryTagError, GalleryTagService, galleryTagPath, galleryTagTree, isGalleryTagId,
  type GalleryRuleFacts, type GalleryTag, type GalleryTagRule,
} from './gallery-tags.js';

const escapeHtml = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const json = (res: http.ServerResponse, status: number, payload: unknown): void => {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(payload));
};
const error = (res: http.ServerResponse, status: number, code: string): void => json(res, status, { ok: false, error: { code } });
const methodError = (res: http.ServerResponse, allowed: string): void => {
  res.setHeader('Allow', allowed);
  error(res, 405, 'method_not_allowed');
};
const decodeId = (raw: string | undefined): string | undefined => {
  try {
    const id = decodeURIComponent(raw ?? '');
    return isGalleryTagId(id) ? id : undefined;
  } catch { return undefined; }
};

const renderManagement = (
  tags: readonly GalleryTag[], rules: readonly GalleryTagRule[],
  albums: readonly { readonly id: string; readonly name: string }[],
  media: readonly { readonly mediaId: string }[], url: URL,
): string => {
  const tagOptions = tags.map(tag => `<option value="${escapeHtml(tag.id)}">${escapeHtml(galleryTagPath(tags, tag.id).map(item => item.name).join(' / '))}</option>`).join('');
  const tree = galleryTagTree(tags);
  // Render iteratively: a valid deep tree must not exhaust the call stack.
  const treeRows: string[] = [];
  const pending = [...tree].reverse();
  while (pending.length) {
    const node = pending.pop()!;
    treeRows.push(`<li data-tag-id="${escapeHtml(node.tag.id)}">${escapeHtml(galleryTagPath(tags, node.tag.id).map(item => item.name).join(' / '))}</li>`);
    pending.push(...[...node.children].reverse());
  }
  const selected = (value: string, query: string): string => url.searchParams.get(query) === value ? ' selected' : '';
  const ruleRows = rules.map(rule => `<li><strong>${escapeHtml(tags.find(tag => tag.id === rule.tagId)?.name ?? rule.tagId)}</strong>:
    ${escapeHtml(rule.conditions.map(condition => `${condition.type} ${condition.operator} ${String(condition.value)}`).join(` ${rule.logicOperator} `))}
    (${rule.enabled ? 'enabled' : 'disabled'})
    <button type="button" data-rule-toggle="${escapeHtml(rule.id)}">${rule.enabled ? 'Disable' : 'Enable'}</button>
    <button type="button" data-rule-delete="${escapeHtml(rule.id)}">Delete rule</button></li>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Gallery tags | Family Platform</title><style>
    :root{font-family:system-ui,sans-serif;color:#17202a;background:#f4f7f8;color-scheme:light}*{box-sizing:border-box}
    main{max-width:960px;margin:auto;padding:24px}section{background:#fff;border:1px solid #d7e0e5;border-radius:12px;padding:20px;margin:16px 0}
    form{display:flex;flex-wrap:wrap;align-items:end;gap:12px;margin:16px 0}label{display:grid;gap:6px}input,select,button{font:inherit;max-width:100%;padding:9px;border-radius:6px;border:1px solid #c5d3da}
    button{background:#18556a;color:white;cursor:pointer}button:disabled{opacity:.5;cursor:not-allowed}li{margin:12px 0;overflow-wrap:anywhere}li button{margin:4px}
    a{color:#18556a}#tag-status{position:sticky;top:0;background:#edf6f4;padding:12px;min-height:44px}h1,h2{margin-top:0}
    </style></head><body><main data-testid="gallery-tag-management"><h1>Gallery tags</h1>
    <nav aria-label="Gallery navigation"><a href="/gallery">Back to Gallery</a>${url.searchParams.has('albumId') ? ` · <a href="/gallery/albums/${encodeURIComponent(url.searchParams.get('albumId')!)}">Back to album</a>` : ''}</nav>
    <p id="tag-status" role="status" aria-live="polite"></p>
    <section><h2>Tag hierarchy</h2><ul data-testid="gallery-tag-tree">${treeRows.join('') || '<li>No tags yet.</li>'}</ul>
    <form id="tag-create"><label>Tag name<input name="name" maxlength="240" required></label><label>Parent<select name="parentTagId"><option value="">Root</option>${tagOptions}</select></label><button>Create tag</button></form>
    <form id="tag-move"><label>Tag<select name="tagId" required>${tagOptions}</select></label><label>New parent<select name="parentTagId"><option value="">Root</option>${tagOptions}</select></label><button${tags.length ? '' : ' disabled'}>Move tag</button></form>
    <form id="tag-delete"><label>Tag to delete<select name="tagId" required>${tagOptions}</select></label><button${tags.length ? '' : ' disabled'}>Delete tag</button><span>Children are kept under its parent. This tag's labels and rules are removed.</span></form></section>
    <section><h2>Manual tags</h2><form id="tag-manual"><label>Media<select name="mediaId" required>${media.map(item => `<option value="${escapeHtml(item.mediaId)}"${selected(item.mediaId, 'mediaId')}>${escapeHtml(item.mediaId)}</option>`).join('')}</select></label><label>Tag<select name="tagId" required>${tagOptions}</select></label><button name="action" value="add"${tags.length && media.length ? '' : ' disabled'}>Add tag</button><button name="action" value="remove"${tags.length && media.length ? '' : ' disabled'}>Remove tag</button></form></section>
    <section><h2>Tag rules</h2><p>Rules add matching tags and keep existing labels. Color and camera rules only match when their measurements are provided.</p>
    <ul data-testid="gallery-tag-rules">${ruleRows || '<li>No rules yet.</li>'}</ul>
    <form id="rule-create"><label>Target tag<select name="tagId" required>${tagOptions}</select></label>
    <label>Condition<select name="type"><option value="fileType">File type</option><option value="hasCameraInfo">Has camera information</option>
    <option value="brightness">Brightness (0–255)</option><option value="greenRatio">Green ratio (0–1)</option><option value="blueRatio">Blue ratio (0–1)</option><option value="redRatio">Red ratio (0–1)</option><option value="whiteRatio">White ratio (0–1)</option><option value="darkRatio">Dark ratio (0–1)</option><option value="colorVariance">Color variance</option></select></label>
    <label>Comparison<select name="operator"><option value="equals">Equals</option><option value="notEquals">Does not equal</option><option value="greaterThan">Greater than</option><option value="lessThan">Less than</option><option value="greaterThanOrEqual">At least</option><option value="lessThanOrEqual">At most</option></select></label>
    <label>Value<input name="value" value="image" required aria-describedby="rule-value-help"></label><button${tags.length ? '' : ' disabled'}>Save rule</button>
    <span id="rule-value-help">File type: image or video. Camera information: true or false. Other conditions: a number.</span></form>
    <form id="rule-apply"><label>Apply to<select name="albumId"><option value="">All media</option>${albums.map(album => `<option value="${escapeHtml(album.id)}"${selected(album.id, 'albumId')}>${escapeHtml(album.name)}</option>`).join('')}</select></label><button data-testid="gallery-apply-tag-rules"${rules.length && media.length ? '' : ' disabled'}>Apply rules</button></form></section>
    <script>(() => {
      const status = document.getElementById('tag-status');
      const request = async (route, method, body) => {
        const response = await fetch(route, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
        const payload = await response.json();
        if (!response.ok || !payload.ok) throw new Error(payload.error?.code || 'request_failed');
        return payload.data;
      };
      const bind = (id, action) => document.getElementById(id).addEventListener('submit', async event => {
        event.preventDefault(); const form = event.currentTarget; const button = event.submitter; if (button) button.disabled = true;
        status.textContent = 'Saving…';
        try { await action(new FormData(form), event); window.location.reload(); }
        catch (error) { status.textContent = 'Could not save: ' + error.message; if (button) button.disabled = false; }
      });
      bind('tag-create', data => request('/gallery/tags', 'POST', { name: data.get('name'), parentTagId: data.get('parentTagId') || null }));
      bind('tag-move', data => request('/gallery/tags/' + encodeURIComponent(data.get('tagId')), 'PATCH', { parentTagId: data.get('parentTagId') || null }));
      bind('tag-delete', data => request('/gallery/tags/' + encodeURIComponent(data.get('tagId')), 'DELETE'));
      bind('tag-manual', (data, event) => {
        const base = '/gallery/media/' + encodeURIComponent(data.get('mediaId')) + '/tags';
        return event.submitter.value === 'remove' ? request(base + '/' + encodeURIComponent(data.get('tagId')), 'DELETE') : request(base, 'POST', { tagId: data.get('tagId') });
      });
      const conditionForm = document.getElementById('rule-create');
      const updateComparison = () => {
        const type = conditionForm.elements.type.value; const equalityOnly = type === 'fileType' || type === 'hasCameraInfo';
        for (const option of conditionForm.elements.operator.options) option.disabled = equalityOnly && !['equals','notEquals'].includes(option.value);
        conditionForm.elements.operator.value = 'equals';
        conditionForm.elements.value.value = type === 'fileType' ? 'image' : type === 'hasCameraInfo' ? 'true' : type === 'brightness' ? '128' : '0.2';
      };
      conditionForm.elements.type.addEventListener('change', updateComparison); updateComparison();
      bind('rule-create', data => {
        const type = data.get('type'); const raw = data.get('value');
        const value = type === 'fileType' ? raw : type === 'hasCameraInfo' ? (raw === 'true' ? true : raw === 'false' ? false : raw) : (raw.trim() ? Number(raw) : null);
        return request('/gallery/tag-rules', 'POST', { tagId: data.get('tagId'), enabled: true, priority: 0, logicOperator: 'and', conditions: [{ type, operator: data.get('operator'), value }] });
      });
      bind('rule-apply', data => request('/gallery/tag-rules/apply', 'POST', { ...(data.get('albumId') ? { albumId: data.get('albumId') } : {}) }));
      const ruleAction = async (button, action) => {
        button.disabled = true;
        try { await action(); window.location.reload(); } catch (error) { status.textContent = 'Could not save: ' + error.message; button.disabled = false; }
      };
      document.querySelectorAll('[data-rule-delete]').forEach(button => button.addEventListener('click', () => ruleAction(button, () => request('/gallery/tag-rules/' + encodeURIComponent(button.dataset.ruleDelete), 'DELETE'))));
      document.querySelectorAll('[data-rule-toggle]').forEach(button => button.addEventListener('click', () => ruleAction(button, async () => {
        const { rules } = await request('/gallery/tag-rules', 'GET'); const rule = rules.find(item => item.id === button.dataset.ruleToggle);
        await request('/gallery/tag-rules/' + encodeURIComponent(rule.id), 'PUT', { ...rule, enabled: !rule.enabled });
      })));
    })();</script></main></body></html>`;
};

/** Returns false only for routes owned by another part of the existing Gallery surface. */
export async function handleGalleryTagRequest(
  req: http.IncomingMessage, res: http.ServerResponse, url: URL, databaseFilePath: string,
  readBody: (req: http.IncomingMessage) => Promise<string>,
): Promise<boolean> {
  const management = url.pathname === '/gallery/tag-manager';
  const tagPath = url.pathname === '/gallery/tags' || url.pathname.startsWith('/gallery/tags/');
  const rulePath = url.pathname === '/gallery/tag-rules' || url.pathname.startsWith('/gallery/tag-rules/');
  const mediaMatch = /^\/gallery\/media\/([^/]+)\/tags(?:\/([^/]+))?$/.exec(url.pathname);
  if (!tagPath && !rulePath && !mediaMatch && !management) return false;
  const collection = url.pathname === '/gallery/tags' || url.pathname === '/gallery/tag-rules';
  const apply = url.pathname === '/gallery/tag-rules/apply';
  const rawId = collection || management || apply ? undefined : url.pathname.split('/')[3];
  const id = decodeId(mediaMatch?.[1] ?? rawId);
  const manualTagId = decodeId(mediaMatch?.[2]);
  const allowed = management ? ['GET'] : apply ? ['POST'] : mediaMatch ? (mediaMatch[2] ? ['DELETE'] : ['GET', 'POST'])
    : collection ? ['GET', 'POST'] : tagPath ? ['GET', 'PATCH', 'DELETE'] : ['PUT', 'DELETE'];
  if (!allowed.includes(req.method ?? '')) { methodError(res, allowed.join(', ')); return true; }
  if ((!collection && !management && !apply && (!id || (!mediaMatch && url.pathname.split('/').length !== 4)))
    || (mediaMatch?.[2] !== undefined && !manualTagId)) { error(res, 404, 'not_found'); return true; }
  let body: Record<string, unknown> = {};
  if (req.method === 'POST' || req.method === 'PUT' || req.method === 'PATCH') {
    try {
      const parsed: unknown = JSON.parse(await readBody(req));
      if (!isRecord(parsed)) { error(res, 400, 'invalid_request'); return true; }
      body = parsed;
    } catch { error(res, 400, 'invalid_request'); return true; }
  }
  if (!fs.existsSync(databaseFilePath) && req.method === 'GET') {
    if (management) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(renderManagement([], [], [], [], url));
    } else if (collection) json(res, 200, { ok: true, data: tagPath ? { tags: [], tree: [] } : { rules: [] } });
    else error(res, 404, 'not_found');
    return true;
  }
  if (!fs.existsSync(databaseFilePath) && !collection) { error(res, 404, 'not_found'); return true; }
  let repository: SqliteGalleryImportRepository | undefined;
  try {
    repository = new SqliteGalleryImportRepository(databaseFilePath);
    const service = new GalleryTagService(repository);
    if (management) {
      const page = renderManagement(repository.listTags(), repository.listTagRules(), repository.listAlbums(), repository.listCommittedMedia(), url);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(page);
    } else if (mediaMatch) {
      if (req.method === 'GET') {
        const media = repository.findCommittedMediaById(id!);
        if (!media) throw new GalleryTagError('media_not_found');
        json(res, 200, { ok: true, data: { tagIds: media.tagIds ?? [] } });
      } else {
        const tagId = req.method === 'DELETE' ? manualTagId : body.tagId;
        if (!isGalleryTagId(tagId)) throw new GalleryTagError('invalid_tag');
        json(res, 200, { ok: true, data: { tagIds: service.setManualTag(id!, tagId, req.method === 'POST') } });
      }
    } else if (tagPath) {
      if (req.method === 'GET') {
        const tags = repository.listTags();
        json(res, 200, { ok: true, data: collection ? { tags, tree: galleryTagTree(tags) } : { path: galleryTagPath(tags, id!) } });
      } else if (collection) {
        const tag = service.createTag({ ...body, id: body.id ?? randomUUID(), parentTagId: body.parentTagId === null ? undefined : body.parentTagId });
        json(res, 201, { ok: true, data: { tag } });
      } else if (req.method === 'PATCH') {
        if (body.parentTagId !== null && !isGalleryTagId(body.parentTagId)) throw new GalleryTagError('invalid_tag');
        json(res, 200, { ok: true, data: { tag: service.moveTag(id!, body.parentTagId) } });
      } else { service.deleteTag(id!); json(res, 200, { ok: true, data: { deleted: true } }); }
    } else if (apply) {
      if (Object.keys(body).some(key => !['albumId', 'factsByMediaId'].includes(key))
        || (body.albumId !== undefined && !isGalleryTagId(body.albumId))
        || (body.factsByMediaId !== undefined && !isRecord(body.factsByMediaId))) throw new GalleryTagError('invalid_facts');
      const result = service.applyRules({
        ...(body.albumId === undefined ? {} : { albumId: body.albumId as string }),
        ...(body.factsByMediaId === undefined ? {} : { factsByMediaId: body.factsByMediaId as Record<string, GalleryRuleFacts> }),
      });
      json(res, 200, { ok: true, data: result });
    } else if (req.method === 'GET') json(res, 200, { ok: true, data: { rules: repository.listTagRules() } });
    else if (req.method === 'DELETE') { service.deleteRule(id!); json(res, 200, { ok: true, data: { deleted: true } }); }
    else {
      if (req.method === 'PUT' && body.id !== undefined && body.id !== id) throw new GalleryTagError('invalid_rule');
      const rule = service.saveRule({ ...body, id: collection ? body.id ?? randomUUID() : id });
      json(res, 200, { ok: true, data: { rule } });
    }
  } catch (cause) {
    if (cause instanceof GalleryTagError) error(res, cause.code.endsWith('_not_found') ? 404 : cause.code === 'tag_conflict' ? 409 : 400, cause.code);
    else error(res, 503, 'gallery_unavailable');
  } finally { repository?.close(); }
  return true;
}
