/**
 * dsh-lark-doc-editor — Host half (v2).
 *
 * Mounts an HTTP API under /dsh-lark-doc-editor:
 *   library tree CRUD, per-doc drafts/versions, Feishu fetch (docs +fetch XML),
 *   overwrite sync with revision guard (docs +update overwrite), SSE change
 *   stream, and document creation. Model interaction goes through DSH's own
 *   chat window: @mention source and selection "+引用" insert text into the
 *   composer. No model tool is registered directly by this plugin.
 */
import fs from 'node:fs';
import { Store, CodedError, parseDocRef } from './store.js';
import * as lark from './lark.js';
import { syncMirror, absPathForNode } from './mirror.js';
import { createDocToolDefinition, DOC_TOOL_NAME } from './tool.js';
import { diffSheetSnapshots } from '../src/shared/sheet.js';

export const name = 'dsh-lark-doc-editor';
export const inject = ['webServer'];

export const ROUTE_PREFIX = '/dsh-lark-doc-editor';
const APP_VERSION = '2.0.0';

function timeLabel(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function escapeXmlText(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Convert an authoring-friendly schema (required: true on properties) to registry schema. */
function statusFor(err) {
  const code = err?.code || 'INTERNAL';
  switch (code) {
    case 'BAD_REQUEST':
    case 'INVALID_URL':
    case 'UNSUPPORTED_LINK':
    case 'LAST_VERSION':
    case 'SHEET_OUT_OF_RANGE':
      return 400;
    case 'AUTH_REQUIRED':
    case 'AUTH_EXPIRED':
      return 401;
    case 'AUTH_PENDING':
      return 428;
    case 'SCOPE_REQUIRED':
      return 403;
    case 'NODE_NOT_FOUND':
    case 'DOC_NOT_FOUND':
    case 'VERSION_NOT_FOUND':
      return 404;
    case 'CONFIRMATION_REQUIRED':
      return 428;
    case 'REVISION_CONFLICT':
      return 409;
    case 'TOO_LARGE':
      return 413;
    default:
      if (/^(LARK_|CLI_|SPAWN_|WRITE_|BAD_RESPONSE|TIMEOUT)/.test(code)) return 502;
      return 500;
  }
}

/* ------------------------------------------------------------------ */
/* HTTP helpers                                                        */
/* ------------------------------------------------------------------ */

function sendJson(res, status, body) {
  if (res.writableEnded) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function readJsonBody(req, limit = 16 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > limit) {
        failed = true;
        reject(new CodedError('TOO_LARGE', '请求体过大'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      if (!chunks.length) { resolve({}); return; }
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new CodedError('BAD_REQUEST', '请求体不是合法 JSON')); }
    });
    req.on('error', (error) => { if (!failed) reject(new CodedError('BAD_REQUEST', String(error?.message ?? error))); });
  });
}

function docView(store, doc, node) {
  const nodeNow = node || store.getNode(doc.id) || {};
  const active = doc.versions.find((v) => v.id === doc.activeVersionId) || null;
  let mirrorPath = '';
  try { if (nodeNow.id) mirrorPath = absPathForNode(store, nodeNow).abs; } catch { /* ignore */ }
  const isSheet = doc.format === 'sheet';
  const activeContent = active?.content ?? '';
  const baseContent = typeof doc.remote?.baseContent === 'string' ? doc.remote.baseContent : null;
  return {
    id: doc.id,
    title: nodeNow.title ?? '',
    docTitle: doc.title || '',
    mirrorPath,
    url: nodeNow.url || '',
    token: nodeNow.token || '',
    kind: nodeNow.kind || 'docx',
    format: isSheet ? 'sheet' : 'xml',
    sheetDirty: isSheet && !!active && baseContent !== null ? activeContent !== baseContent : false,
    remote: {
      revisionId: doc.remote?.revisionId ?? null,
      title: doc.remote?.title ?? null,
      fetchedAt: doc.remote?.fetchedAt ?? null,
      lastSyncedAt: doc.remote?.lastSyncedAt ?? null,
    },
    activeVersionId: doc.activeVersionId || null,
    content: active?.content ?? '',
    versions: doc.versions.map((v) => ({
      id: v.id,
      label: v.label,
      source: v.source,
      note: v.note || '',
      createdAt: v.createdAt,
      bytes: (v.content || '').length,
    })),
    needsRefresh: doc.versions.length === 0,
    updatedAt: doc.updatedAt || null,
  };
}

/* ------------------------------------------------------------------ */
/* Plugin entry                                                        */
/* ------------------------------------------------------------------ */

export function apply(ctx, config = {}) {
  const store = new Store(config?.dataDir || undefined);
  const identity = config?.identity || process.env.DSH_LARK_DOC_IDENTITY || 'user';
  const clients = new Set();

  const broadcast = (event) => {
    const payload = `event: message\ndata: ${JSON.stringify(event)}\n\n`;
    for (const res of [...clients]) {
      try { res.write(payload); } catch { clients.delete(res); }
    }
  };

  // Keep the DocxXML mirror directory aligned with the library + active drafts.
  // External edits to mirror files are imported back as model draft versions.
  const syncMirrorNow = () => {
    try {
      return syncMirror(store, {
        onDocUpdated: (docId, saved) => {
          broadcast({ type: 'doc-updated', docId, versionId: saved?.version?.id, source: 'model' });
          broadcast({ type: 'library-changed' });
        },
      });
    } catch (error) {
      ctx.logger?.warn?.('dsh-lark-doc-editor: mirror sync failed: %s', String(error?.message ?? error));
      return null;
    }
  };

  // Watch the mirror directory so external edits (e.g. the model editing the
  // .xml with file tools) become model drafts + SSE events immediately, not
  // only when some API request happens to call syncMirrorNow().
  let mirrorWatcher = null;
  let mirrorWatchTimer = null;
  let mirrorWatchRoot = '';
  const stopMirrorWatch = () => {
    if (mirrorWatchTimer) { clearTimeout(mirrorWatchTimer); mirrorWatchTimer = null; }
    try { mirrorWatcher?.close(); } catch { /* ignore */ }
    mirrorWatcher = null;
    mirrorWatchRoot = '';
  };
  const startMirrorWatch = () => {
    let root = '';
    try { root = store.getMirrorRoot(); } catch { return; }
    if (mirrorWatcher && mirrorWatchRoot === root) return;
    stopMirrorWatch();
    try { fs.mkdirSync(root, { recursive: true }); } catch { /* syncMirrorNow reports write failures */ }
    try {
      const watcher = fs.watch(root, { recursive: true }, () => {
        if (mirrorWatchTimer) clearTimeout(mirrorWatchTimer);
        mirrorWatchTimer = setTimeout(() => {
          mirrorWatchTimer = null;
          syncMirrorNow();
        }, 200);
        try { mirrorWatchTimer.unref?.(); } catch { /* ignore */ }
      });
      watcher.on?.('error', () => {
        try { watcher.close(); } catch { /* ignore */ }
        if (mirrorWatcher === watcher) { mirrorWatcher = null; mirrorWatchRoot = ''; }
      });
      mirrorWatcher = watcher;
      mirrorWatchRoot = root;
    } catch (error) {
      ctx.logger?.warn?.('dsh-lark-doc-editor: mirror watch unavailable: %s', String(error?.message ?? error));
    }
  };

  const requireDocNode = (id) => {
    if (!id) throw new CodedError('BAD_REQUEST', '缺少文档 id');
    const node = store.getNode(id);
    if (!node || node.type !== 'doc') throw new CodedError('NODE_NOT_FOUND', '文档条目不存在（可能已被删除）');
    return node;
  };
  const requireDoc = (docId) => {
    const node = requireDocNode(docId);
    const doc = store.ensureDoc(node);
    return { node, doc };
  };
  const adoptTitle = (node, doc) => {
    if (!doc?.title) return;
    const current = String(node.title || '').trim();
    if (!current || current === '未命名文档' || /^未命名(文档)?\d*$/.test(current)) {
      store.updateNode(node.id, { title: doc.title.slice(0, 80) });
      broadcast({ type: 'library-changed' });
    }
  };
  const throwLark = (error) => {
    throw new CodedError(error?.code || 'LARK_ERROR', error?.message || '飞书操作失败', error?.hint ? { hint: error.hint } : undefined);
  };
  /** Fetch a spreadsheet into local snapshot form and mark the doc as sheet. */
  const refreshSheetNode = async (node) => {
    const fetched = await lark.fetchSheetSnapshot({ docUrl: node.url, identity });
    if (!fetched.ok) throwLark(fetched.error);
    return store.applyRemote({
      docId: node.id,
      content: fetched.data.content,
      revisionId: fetched.data.revisionId,
      baseContent: fetched.data.content,
      format: 'sheet',
      label: fetched.data.revisionId !== null ? `电子表格（飞书 rev ${fetched.data.revisionId}）` : '电子表格（飞书）',
    });
  };
  /**
   * Pull the remote head into the local store for a doc node. Handles docx,
   * direct /sheets/ links, and wiki links whose underlying object is a sheet.
   */
  const refreshDocNode = async (node) => {
    const current = store.ensureDoc(node);
    if (node.kind === 'sheet' || current.format === 'sheet') return refreshSheetNode(node);
    const fetched = await lark.fetchDocXml({ docUrl: node.url, identity });
    if (fetched.ok) {
      const saved = store.applyRemote({ docId: node.id, content: fetched.data.content, revisionId: fetched.data.revisionId });
      adoptTitle(store.getNode(node.id), saved.doc);
      return saved;
    }
    if (lark.isUnsupportedSheetError(fetched.error)) {
      const sheetSaved = await refreshSheetNode(node);
      return sheetSaved;
    }
    throwLark(fetched.error);
  };
  const markInLibrary = (items) => {
    const tokens = new Set();
    for (const n of store.listNodes()) {
      if (n.type !== 'doc') continue;
      if (n.token) tokens.add(n.token);
      if (n.url) tokens.add(n.url);
    }
    return (items || []).map((it) => ({
      ...it,
      inLibrary: !!(it.token && tokens.has(it.token)) || (!!it.url && tokens.has(it.url)),
    }));
  };

  async function handleApi(req, res, url) {
    const sub = url.pathname.startsWith(ROUTE_PREFIX) ? url.pathname.slice(ROUTE_PREFIX.length) : url.pathname;
    const method = req.method || 'GET';

    if (sub === '/api/health' && method === 'GET') {
      let hostMtime = null;
      try { hostMtime = fs.statSync(new URL('./index.js', import.meta.url)).mtime.toISOString(); } catch { /* ignore */ }
      sendJson(res, 200, { ok: true, data: {
        version: APP_VERSION,
        identity,
        dataDir: store.dir,
        mirrorRoot: store.getMirrorRoot(),
        modelTool: DOC_TOOL_NAME,
        larkCli: lark.resolveCli(),
        hostMtime,
        routes: ['/api/health', '/api/events', '/api/library', '/api/library/node', '/api/library/node/update', '/api/library/node/delete', '/api/settings', '/api/doc', '/api/doc/create', '/api/doc/refresh', '/api/doc/version', '/api/doc/activate', '/api/doc/version/delete', '/api/doc/cleanup', '/api/doc/sync', '/api/feishu/search', '/api/feishu/browse', '/api/feishu/import', '/api/auth/status', '/api/auth/login/start', '/api/auth/login/complete'],
      } });
      return;
    }

    if (sub === '/api/events' && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      res.write(`event: hello\ndata: ${JSON.stringify({ ok: true })}\n\n`);
      clients.add(res);
      const timer = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* ignore */ } }, 25000);
      const cleanup = () => { clearInterval(timer); clients.delete(res); };
      req.on?.('close', cleanup);
      res.on?.('close', cleanup);
      res.on?.('error', cleanup);
      return;
    }

    if (sub === '/api/library' && method === 'GET') {
      syncMirrorNow();
      const nodes = store.listNodes().map((n) => {
        if (n.type !== 'doc') return n;
        try { return { ...n, mirrorPath: absPathForNode(store, n).abs }; } catch { return n; }
      });
      sendJson(res, 200, { ok: true, data: { nodes, mirrorRoot: store.getMirrorRoot() } });
      return;
    }

    if (sub === '/api/library/node' && method === 'POST') {
      const body = await readJsonBody(req);
      const node = store.createNode({ type: body.type, parentId: body.parentId || null, title: body.title || '', url: body.url || '' });
      syncMirrorNow();
      broadcast({ type: 'library-changed' });
      sendJson(res, 200, { ok: true, data: { node } });
      return;
    }

    if (sub === '/api/library/node/update' && method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.id) throw new CodedError('BAD_REQUEST', '缺少节点 id');
      const node = store.updateNode(body.id, {
        ...(body.title !== undefined ? { title: body.title } : {}),
        ...(body.url !== undefined ? { url: body.url } : {}),
        ...(body.parentId !== undefined ? { parentId: body.parentId || null } : {}),
      });
      syncMirrorNow();
      broadcast({ type: 'library-changed' });
      sendJson(res, 200, { ok: true, data: { node } });
      return;
    }

    if (sub === '/api/library/node/delete' && method === 'POST') {
      const body = await readJsonBody(req);
      if (!body.id) throw new CodedError('BAD_REQUEST', '缺少节点 id');
      const result = store.deleteNode(body.id);
      syncMirrorNow();
      broadcast({ type: 'library-changed' });
      sendJson(res, 200, { ok: true, data: result });
      return;
    }

    if (sub === '/api/settings' && method === 'GET') {
      sendJson(res, 200, { ok: true, data: store.getSettings() });
      return;
    }

    if (sub === '/api/settings' && method === 'POST') {
      const body = await readJsonBody(req);
      if (body.presets !== undefined) store.updatePresets(body.presets);
      if (body.mirrorRoot !== undefined) store.updateSettings({ mirrorRoot: body.mirrorRoot });
      syncMirrorNow();
      startMirrorWatch();
      sendJson(res, 200, { ok: true, data: store.getSettings() });
      return;
    }

    if (sub === '/api/auth/status' && method === 'GET') {
      const status = await lark.authStatusSummary();
      sendJson(res, 200, { ok: true, data: status.data });
      return;
    }

    if (sub === '/api/auth/login/start' && method === 'POST') {
      const started = await lark.startAuthLogin({ domains: 'docs,drive,wiki,sheets' });
      if (!started.ok) throwLark(started.error);
      sendJson(res, 200, { ok: true, data: started.data });
      return;
    }

    if (sub === '/api/auth/login/complete' && method === 'POST') {
      const body = await readJsonBody(req);
      const done = await lark.completeAuthLogin({ deviceCode: String(body.deviceCode || '') });
      if (!done.ok) throwLark(done.error);
      sendJson(res, 200, { ok: true, data: done.data });
      return;
    }

    if (sub === '/api/feishu/search' && method === 'GET') {
      const query = url.searchParams.get('q') || '';
      const scopeRaw = url.searchParams.get('scope') || 'all';
      const scope = ['all', 'created', 'mine', 'recent'].includes(scopeRaw) ? scopeRaw : 'all';
      const pageToken = url.searchParams.get('pageToken') || '';
      const found = await lark.searchDocs({ query, scope, pageToken, identity });
      if (!found.ok) throwLark(found.error);
      sendJson(res, 200, { ok: true, data: { ...found.data, items: markInLibrary(found.data.items) } });
      return;
    }

    if (sub === '/api/feishu/browse' && method === 'GET') {
      const source = url.searchParams.get('source') || 'drive';
      const pageToken = url.searchParams.get('pageToken') || '';
      if (source === 'drive') {
        const listed = await lark.listDriveFiles({
          folderToken: url.searchParams.get('folderToken') || '',
          pageToken,
          identity,
        });
        if (!listed.ok) throwLark(listed.error);
        sendJson(res, 200, { ok: true, data: { ...listed.data, items: markInLibrary(listed.data.items) } });
        return;
      }
      if (source === 'spaces') {
        const spaces = await lark.listWikiSpaces({ identity, pageToken });
        if (!spaces.ok) throwLark(spaces.error);
        sendJson(res, 200, { ok: true, data: spaces.data });
        return;
      }
      if (source === 'wiki') {
        const nodes = await lark.listWikiNodes({
          spaceId: url.searchParams.get('spaceId') || '',
          parentToken: url.searchParams.get('parentToken') || '',
          pageToken,
          identity,
        });
        if (!nodes.ok) throwLark(nodes.error);
        sendJson(res, 200, { ok: true, data: { ...nodes.data, items: markInLibrary(nodes.data.items) } });
        return;
      }
      throw new CodedError('BAD_REQUEST', 'source 必须是 drive / spaces / wiki');
    }

    if (sub === '/api/feishu/import' && method === 'POST') {
      const body = await readJsonBody(req);
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) throw new CodedError('BAD_REQUEST', '请至少选择一篇飞书文档');
      if (items.length > 50) throw new CodedError('BAD_REQUEST', '一次最多加入 50 篇文档');
      const parentId = body.parentId || null;
      if (parentId) {
        const parent = store.getNode(parentId);
        if (!parent || parent.type !== 'folder') throw new CodedError('BAD_REQUEST', '目标目录不存在');
      }
      const results = [];
      let added = 0;
      let fetched = 0;
      let skipped = 0;
      let failed = 0;
      for (const rawItem of items) {
        const rawTitle = String(rawItem?.title || '').trim().slice(0, 200) || '未命名文档';
        const rawUrl = String(rawItem?.url || '').trim();
        try {
          if (!rawUrl) throw new CodedError('INVALID_URL', '缺少文档链接');
          let ref;
          try { ref = parseDocRef(rawUrl); } catch (error) { throw new CodedError(error?.code || 'INVALID_URL', String(error?.message || error)); }
          const existing = store.listNodes().find((n) => n.type === 'doc'
            && ((ref.token && n.token === ref.token) || n.url === rawUrl || n.url === ref.url));
          if (existing) {
            skipped += 1;
            results.push({ title: existing.title, nodeId: existing.id, url: existing.url, ok: true, skipped: true, reason: '已在目录' });
            continue;
          }
          const node = store.createNode({ type: 'doc', parentId, title: rawTitle, url: rawUrl });
          added += 1;
          try {
            const saved = await refreshDocNode(node);
            fetched += 1;
            const finalNode = store.getNode(node.id);
            results.push({ title: finalNode.title, nodeId: node.id, url: node.url, ok: true, fetched: true });
            broadcast({ type: 'doc-updated', docId: node.id, versionId: saved.doc.activeVersionId, source: 'remote' });
          } catch (error) {
            failed += 1;
            results.push({
              title: node.title, nodeId: node.id, url: node.url, ok: false, created: true, fetched: false,
              error: { code: error?.code || 'LARK_ERROR', message: String(error?.message || '拉取正文失败'), ...(error?.hint ? { hint: error.hint } : {}) },
            });
          }
        } catch (error) {
          failed += 1;
          results.push({
            title: rawTitle, url: rawUrl, ok: false, created: false,
            error: { code: error?.code || 'BAD_REQUEST', message: String(error?.message || error) },
          });
        }
      }
      syncMirrorNow();
      broadcast({ type: 'library-changed' });
      sendJson(res, 200, { ok: true, data: { results, added, fetched, skipped, failed } });
      return;
    }

    if (sub === '/api/doc' && method === 'GET') {
      syncMirrorNow();
      const id = url.searchParams.get('id') || '';
      const { node, doc } = requireDoc(id);
      sendJson(res, 200, { ok: true, data: { doc: docView(store, doc, node) } });
      return;
    }

    if (sub === '/api/doc/create' && method === 'POST') {
      const body = await readJsonBody(req);
      const title = String(body.title || '').trim() || '未命名文档';
      const parentId = body.parentId || null;
      if (parentId) {
        const parent = store.getNode(parentId);
        if (!parent || parent.type !== 'folder') throw new CodedError('BAD_REQUEST', '父目录不存在');
      }
      const created = await lark.createDocXml({
        title,
        content: typeof body.content === 'string' && body.content.trim() ? body.content : `<title>${escapeXmlText(title)}</title>`,
        parentPosition: body.parentPosition || '',
        identity,
      });
      if (!created.ok) throwLark(created.error);
      const node = store.createNode({ type: 'doc', parentId, title, url: created.data.url });
      store.ensureDoc(node);
      // adopt actual remote title/content
      const fetched = await lark.fetchDocXml({ docUrl: created.data.url, identity });
      if (fetched.ok) {
        store.applyRemote({ docId: node.id, content: fetched.data.content, revisionId: fetched.data.revisionId });
        adoptTitle(store.getNode(node.id), store.ensureDoc(store.getNode(node.id)));
      }
      syncMirrorNow();
      broadcast({ type: 'library-changed' });
      broadcast({ type: 'doc-updated', docId: node.id, source: 'remote' });
      sendJson(res, 200, { ok: true, data: {
        node: store.getNode(node.id),
        doc: docView(store, store.ensureDoc(store.getNode(node.id)), store.getNode(node.id)),
        created: { revisionId: created.data.revisionId, url: created.data.url, permissionGrant: created.data.permissionGrant, warnings: created.data.warnings, tips: created.data.tips },
      } });
      return;
    }

    if (sub === '/api/doc/refresh' && method === 'POST') {
      const body = await readJsonBody(req);
      const node = requireDocNode(String(body.id || ''));
      store.ensureDoc(node);
      const saved = await refreshDocNode(node);
      const finalNode = store.getNode(node.id);
      syncMirrorNow();
      broadcast({ type: 'doc-updated', docId: node.id, versionId: saved.doc.activeVersionId, source: 'remote' });
      sendJson(res, 200, { ok: true, data: { doc: docView(store, saved.doc, finalNode) } });
      return;
    }

    if (sub === '/api/doc/version' && method === 'POST') {
      const body = await readJsonBody(req);
      const { node, doc } = requireDoc(String(body.id || ''));
      const sourceRaw = String(body.source || 'manual');
      const source = ['manual', 'model', 'sync', 'remote', 'restore'].includes(sourceRaw) ? sourceRaw : 'manual';
      const fallbackLabel = source === 'restore' ? `恢复版本 · ${timeLabel()}` : `保存草稿 · ${timeLabel()}`;
      const result = store.appendVersion(doc.id, {
        content: body.content,
        label: body.label || fallbackLabel,
        source,
        note: body.note || '',
      });
      syncMirrorNow();
      if (result.created) broadcast({ type: 'doc-updated', docId: doc.id, versionId: result.version.id, source: 'manual' });
      sendJson(res, 200, {
        ok: true,
        data: {
          doc: docView(store, result.doc, node),
          created: result.created,
          version: { id: result.version.id, label: result.version.label, source: result.version.source, createdAt: result.version.createdAt },
        },
      });
      return;
    }

    if (sub === '/api/doc/activate' && method === 'POST') {
      const body = await readJsonBody(req);
      const { node } = requireDoc(String(body.id || ''));
      const result = store.activateVersion(node.id, String(body.versionId || ''));
      syncMirrorNow();
      broadcast({ type: 'doc-updated', docId: node.id, versionId: body.versionId, source: 'activate' });
      sendJson(res, 200, { ok: true, data: { doc: docView(store, result.doc, node) } });
      return;
    }

    if (sub === '/api/doc/version/delete' && method === 'POST') {
      const body = await readJsonBody(req);
      const { node } = requireDoc(String(body.id || ''));
      const result = store.deleteVersion(node.id, String(body.versionId || ''));
      syncMirrorNow();
      broadcast({ type: 'doc-updated', docId: node.id, versionId: result.doc.activeVersionId, source: 'delete-version' });
      sendJson(res, 200, { ok: true, data: { doc: docView(store, result.doc, node) } });
      return;
    }

    if (sub === '/api/doc/cleanup' && method === 'POST') {
      const body = await readJsonBody(req);
      const { node } = requireDoc(String(body.id || ''));
      const result = store.cleanupVersions(node.id);
      syncMirrorNow();
      broadcast({ type: 'doc-updated', docId: node.id, versionId: result.doc.activeVersionId, source: 'cleanup' });
      sendJson(res, 200, { ok: true, data: { doc: docView(store, result.doc, node), removedCount: result.removedCount } });
      return;
    }

    if (sub === '/api/doc/sync' && method === 'POST') {
      const body = await readJsonBody(req);
      const { node, doc: docBefore } = requireDoc(String(body.id || ''));
      if (node.kind === 'sheet' || docBefore.format === 'sheet') {
        const active = store.activeVersion(docBefore);
        const activeContent = active?.content || '';
        if (!activeContent) throw new CodedError('BAD_REQUEST', '表格内容为空，无法同步到飞书');
        const baseContent = typeof docBefore.remote?.baseContent === 'string' && docBefore.remote.baseContent.trim()
          ? docBefore.remote.baseContent
          : activeContent;
        let diff;
        try { diff = diffSheetSnapshots(baseContent, activeContent); } catch (error) {
          throw new CodedError(error?.code || 'BAD_REQUEST', String(error?.message || error));
        }
        const revRes = await lark.getSheetRevision({ docUrl: node.url, identity });
        if (!revRes.ok) throwLark(revRes.error);
        const remoteRev = revRes.data.revisionId;
        const baseRev = docBefore.remote?.revisionId ?? null;
        if (remoteRev !== null && baseRev !== null && String(remoteRev) !== String(baseRev)) {
          throw new CodedError(
            'REVISION_CONFLICT',
            `表格已在别处被修改（本地基于 rev ${baseRev}，远端已是 rev ${remoteRev}），已拒绝写入。请先点「从飞书加载」获取最新内容（本地草稿会保留在版本里）。`,
            { remoteRevisionId: remoteRev },
          );
        }
        if (!diff.changedCells) {
          const sameDoc = store.recordSync(node.id, { revisionId: remoteRev, baseContent: activeContent });
          sendJson(res, 200, { ok: true, data: { doc: docView(store, sameDoc, node), sync: { revisionId: remoteRev, changedCells: 0, sheets: [] } } });
          return;
        }
        const written = await lark.writeSheetCells({ docUrl: node.url, updates: diff.updates, identity });
        if (!written.ok) throwLark(written.error);
        let newRev = remoteRev;
        const revAfter = await lark.getSheetRevision({ docUrl: node.url, identity });
        if (revAfter.ok) newRev = revAfter.data.revisionId;
        const syncedDoc = store.recordSync(node.id, { revisionId: newRev, baseContent: activeContent, syncedAt: new Date().toISOString() });
        syncMirrorNow();
        broadcast({ type: 'doc-updated', docId: node.id, versionId: syncedDoc.activeVersionId, source: 'sync' });
        sendJson(res, 200, {
          ok: true,
          data: {
            doc: docView(store, syncedDoc, node),
            sync: { revisionId: newRev, changedCells: diff.changedCells, sheets: diff.changedSheets.map((s) => s.title) },
          },
        });
        return;
      }
      const content = typeof body.content === 'string' ? body.content : '';
      if (!content.trim()) throw new CodedError('BAD_REQUEST', '文档内容为空，无法同步到飞书');
      if (body.confirmOverwrite !== true) {
        throw new CodedError('CONFIRMATION_REQUIRED', '整篇覆盖会重置图片、评论等未以 DocxXML 展示的内容，请确认后再同步。');
      }
      // 1) Read the remote head first: optimistic concurrency guard.
      const remote = await lark.fetchDocXml({ docUrl: node.url, identity });
      if (!remote.ok) throwLark(remote.error);
      const remoteRev = remote.data.revisionId;
      const base = body.baseRevisionId === undefined || body.baseRevisionId === null || body.baseRevisionId === '' ? null : String(body.baseRevisionId);
      if (base !== null && String(remoteRev) !== base) {
        throw new CodedError(
          'REVISION_CONFLICT',
          `文档已在别处被修改（本地基于 rev ${base}，远端已是 rev ${remoteRev}），已拒绝写入。请先载入远端版本或确认后再同步。`,
          { remoteRevisionId: remoteRev, remoteContent: remote.data.content },
        );
      }
      // 2) Overwrite (full-document DocxXML) with revision guard passed to CLI.
      const updated = await lark.overwriteDocXml({ docUrl: node.url, content, revisionId: remoteRev, identity });
      if (!updated.ok) throwLark(updated.error);
      // 3) Resolve new head revision.
      let newRev = updated.data.revisionId;
      let checksumContent = null;
      if (newRev === null || newRev === undefined) {
        const chk = await lark.fetchDocXml({ docUrl: node.url, identity });
        if (chk.ok) { newRev = chk.data.revisionId; checksumContent = chk.data.content; }
        else { newRev = remoteRev; }
      }
      // 4) Persist: version snapshot (if content differs from active) + remote sync meta.
      const saved = store.appendVersion(node.id, {
        content,
        label: `同步到飞书 · ${timeLabel()}`,
        source: 'sync',
        note: `飞书 rev ${newRev ?? '?'}`,
      });
      const syncedDoc = store.recordSync(node.id, { revisionId: newRev, syncedAt: new Date().toISOString() });
      syncMirrorNow();
      broadcast({ type: 'doc-updated', docId: node.id, versionId: saved.version.id, source: 'sync' });
      sendJson(res, 200, {
        ok: true,
        data: {
          doc: docView(store, syncedDoc, node),
          sync: {
            revisionId: newRev,
            result: updated.data.result,
            warnings: updated.data.warnings,
            tips: updated.data.tips,
            remoteContent: checksumContent,
          },
        },
      });
      return;
    }

    sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `no route for ${method} ${sub}` } });
  }


  ctx.effect(() => {
    const route = {
      kind: 'prefix',
      path: ROUTE_PREFIX,
      auth: 'required',
      handler: async (req, res) => {
        const url = new URL(req.url ?? '/', `http://${req.headers?.host ?? '127.0.0.1'}`);
        try {
          await handleApi(req, res, url);
        } catch (error) {
          const code = error?.code || 'INTERNAL';
          const status = statusFor(error);
          if (status >= 500) ctx.logger?.warn?.('dsh-lark-doc-editor: %s %s failed: %s', req.method, url.pathname, String(error?.message ?? error));
          const payload = { ok: false, error: { code, message: String(error?.message ?? error), ...(error?.hint ? { hint: error.hint } : {}) } };
          if (error?.remoteRevisionId !== undefined) payload.error.remoteRevisionId = error.remoteRevisionId;
          if (error?.remoteContent !== undefined) payload.error.remoteContent = error.remoteContent;
          sendJson(res, status, payload);
        }
      },
    };
    const dispose = ctx.webServer.register(route);
    ctx.logger?.info?.('dsh-lark-doc-editor v%s: routes mounted on %s (data: %s)', APP_VERSION, ROUTE_PREFIX, store.dir);
    return () => {
      for (const res of [...clients]) { try { res.end(); } catch { /* ignore */ } }
      clients.clear();
      try { if (typeof dispose === 'function') dispose(); } catch { /* already cleaned */ }
    };
  }, 'dsh-lark-doc-editor: routes');

  // Initial mirror sync so the local DocxXML files match the library.
  syncMirrorNow();

  // Watch the mirror directory for external edits (cleanup on dispose).
  try {
    if (typeof ctx.effect === 'function') {
      ctx.effect(() => { startMirrorWatch(); return () => stopMirrorWatch(); }, 'dsh-lark-doc-editor: mirror watch');
    } else {
      startMirrorWatch();
    }
  } catch (error) {
    ctx.logger?.warn?.('dsh-lark-doc-editor: mirror watch setup failed: %s', String(error?.message ?? error));
  }

  // Register the lightweight model tool (read/write mirror DocxXML -> draft only).
  try {
    if (typeof ctx.inject === 'function') {
      ctx.inject(['tools'], (sctx) => {
        const tools = sctx?.get?.('tools') ?? sctx?.tools;
        if (!tools || typeof tools.register !== 'function') {
          ctx.logger?.warn?.('dsh-lark-doc-editor: tools.register unavailable, model tool %s disabled', DOC_TOOL_NAME);
          return;
        }
        const registerTool = () => {
          let dispose;
          try {
            dispose = tools.register(createDocToolDefinition({ store, syncMirrorNow, broadcast }));
          } catch (error) {
            ctx.logger?.warn?.('dsh-lark-doc-editor: model tool registration failed: %s', String(error?.message ?? error));
            return undefined;
          }
          return () => { try { if (typeof dispose === 'function') dispose(); } catch { /* ignore */ } };
        };
        if (typeof sctx?.effect === 'function') sctx.effect(registerTool, 'dsh-lark-doc-editor: model tool');
        else registerTool();
      });
    }
  } catch (error) {
    ctx.logger?.warn?.('dsh-lark-doc-editor: model tool setup failed: %s', String(error?.message ?? error));
  }
}
