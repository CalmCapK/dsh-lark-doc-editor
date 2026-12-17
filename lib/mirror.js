/**
 * Local mirror of the document library as DocxXML files.
 *
 * Layout (under the configured mirror root, default <dataDir>/mirror):
 *   <folder title>/<folder title>/<doc title>-<nodeId>.xml
 *
 * Each doc file holds the active version's raw DocxXML — the exact same
 * string that is pushed to Feishu on sync, so an edit made by the model can
 * become a draft without any lossy conversion and keeps colors, callouts,
 * tables, raw blocks, etc. intact.
 *
 * The mirror is kept in sync on every library/doc mutation. Files that were
 * changed outside the plugin's own tool (for example the model writing the
 * file directly) are imported back as a model draft version before we
 * overwrite them.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { CodedError } from './store.js';
import { parseDocx } from '../src/shared/docx.js';
import { parseCsv, stringifyCsv, parseSheetSnapshot, snapshotWithSheetRows } from '../src/shared/sheet.js';

export const MIRROR_DOC_EXT = '.xml';
export const MIRROR_SHEET_DIR_EXT = '.sheets';
const MANIFEST_NAME = 'mirror-manifest.json';

function timeLabel(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function hashText(text) {
  return crypto.createHash('sha1').update(String(text ?? ''), 'utf8').digest('hex');
}

export function sanitizeName(name, fallback = '未命名') {
  let s = String(name ?? '')
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');
  if (!s) s = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = `_${s}`;
  if (s.length > 60) s = s.slice(0, 60).trim();
  return s || fallback;
}

/** Build the relative path (forward slashes) for a folder or doc node. */
export function relPathForNode(store, node) {
  const nodes = store.listNodes();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parts = [];
  const seen = new Set();
  // Always use the live node record so stale snapshots (old title/parent) still map correctly.
  let cur = byId.get(node?.id) || node;
  while (cur && !seen.has(cur.id)) {
    seen.add(cur.id);
    if (cur.type === 'folder') {
      const base = sanitizeName(cur.title, '未命名目录');
      const siblings = nodes.filter((n) => n.type === 'folder' && (n.parentId || null) === (cur.parentId || null) && sanitizeName(n.title, '未命名目录') === base);
      parts.unshift(siblings.length > 1 ? `${base}-${cur.id}` : base);
    } else {
      const isSheet = cur.kind === 'sheet' || store.readDoc?.(cur.id)?.format === 'sheet';
      parts.unshift(isSheet
        ? `${sanitizeName(cur.title, '未命名表格')}-${cur.id}${MIRROR_SHEET_DIR_EXT}`
        : `${sanitizeName(cur.title, '未命名文档')}-${cur.id}${MIRROR_DOC_EXT}`);
    }
    cur = cur.parentId ? byId.get(cur.parentId) : null;
  }
  return parts.join('/');
}

export function absPathForNode(store, node) {
  const rel = relPathForNode(store, node);
  const root = store.getMirrorRoot();
  return { rel, abs: path.join(root, ...rel.split('/')), root };
}

function samePath(a, b) {
  const na = path.resolve(a);
  const nb = path.resolve(b);
  if (process.platform === 'win32') return na.toLowerCase() === nb.toLowerCase();
  return na === nb;
}

/** Find the doc node whose mirror file is `filePath`, or null. */
export function findDocByMirrorPath(store, filePath) {
  const target = String(filePath ?? '').trim();
  if (!target) return null;
  let resolved = path.resolve(target);
  if (!path.isAbsolute(target)) resolved = path.resolve(store.getMirrorRoot(), target);
  for (const node of store.listNodes()) {
    if (node.type !== 'doc') continue;
    if (node.kind === 'sheet') continue;
    try { if (store.readDoc(node.id)?.format === 'sheet') continue; } catch { /* ignore */ }
    const info = absPathForNode(store, node);
    if (samePath(info.abs, resolved)) return { node, ...info };
  }
  return null;
}

function sheetCsvFileName(title, used) {
  const base = sanitizeName(title, 'Sheet');
  let name = `${base}.csv`;
  if (used.has(name.toLowerCase())) name = `${base}-${used.size + 1}.csv`;
  used.add(name.toLowerCase());
  return name;
}

function manifestFile(store) {
  return path.join(store.dir, MANIFEST_NAME);
}

function readManifest(store) {
  try {
    const raw = fs.readFileSync(manifestFile(store), 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.entries || typeof parsed.entries !== 'object') return { root: null, entries: {} };
    return parsed;
  } catch {
    return { root: null, entries: {} };
  }
}

function writeManifest(store, root, entries) {
  try {
    fs.writeFileSync(manifestFile(store), JSON.stringify({ version: 1, root, updatedAt: new Date().toISOString(), entries }, null, 2), 'utf8');
  } catch { /* manifest is an optimization; never fail the operation */ }
}

/**
 * Bring the mirror directory in line with the library.
 * Returns { root, imported: string[], written: number }.
 *
 * hooks.onDocUpdated(docId) is called for docs whose mirror file was edited
 * externally and imported as a new model draft version.
 */
export function syncMirror(store, hooks = {}) {
  const root = store.getMirrorRoot();
  const prevRaw = readManifest(store);
  const prev = prevRaw.root && samePath(prevRaw.root, root) ? prevRaw.entries : {};
  const nodes = store.listNodes();
  const docs = nodes.filter((n) => n.type === 'doc');
  const folders = nodes.filter((n) => n.type === 'folder');
  const imported = [];

  // 1) Import external changes from previously mirrored files as model drafts.
  for (const node of docs) {
    const prevEntry = prev[node.id];
    if (!prevEntry || prevEntry.type !== 'doc' || typeof prevEntry.rel !== 'string') continue;
    const abs = path.join(root, ...prevEntry.rel.split('/'));
    let text;
    try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
    if (!text.trim()) continue;
    const doc = store.ensureDoc(node);
    const active = store.activeVersion(doc);
    if (active && active.content === text) continue;
    if (prevEntry.hash && hashText(text) === prevEntry.hash) continue; // not modified since we wrote it
    try { parseDocx(text); } catch { continue; } // ignore non-DocxXML junk
    const saved = store.appendVersion(node.id, {
      content: text,
      label: `模型草稿 · ${timeLabel()}`,
      source: 'model',
      note: '来自本地镜像文件',
    });
    if (saved.created) {
      imported.push(node.id);
      try { hooks.onDocUpdated?.(node.id, saved); } catch { /* ignore */ }
    }
  }

  // 1b) Import external CSV edits for sheet mirrors as model drafts.
  for (const node of docs) {
    const prevEntry = prev[node.id];
    if (!prevEntry || prevEntry.type !== 'sheets' || !Array.isArray(prevEntry.files)) continue;
    const doc = store.ensureDoc(node);
    const active = store.activeVersion(doc);
    if (!active || !active.content) continue;
    let nextContent = active.content;
    let changed = false;
    for (const fileEntry of prevEntry.files) {
      if (!fileEntry || typeof fileEntry.file !== 'string' || !fileEntry.sheetId) continue;
      const abs = path.join(root, ...(typeof prevEntry.rel === 'string' ? prevEntry.rel.split('/') : []), fileEntry.file);
      let text;
      try { text = fs.readFileSync(abs, 'utf8'); } catch { continue; }
      if (fileEntry.hash && hashText(text) === fileEntry.hash) continue;
      let rows;
      try { rows = parseCsv(text); } catch { continue; }
      const updated = snapshotWithSheetRows(nextContent, fileEntry.sheetId, rows);
      if (updated) { nextContent = updated; changed = true; }
    }
    if (!changed) continue;
    const saved = store.appendVersion(node.id, {
      content: nextContent,
      label: `CSV 镜像草稿 · ${timeLabel()}`,
      source: 'model',
      note: '来自本地 CSV 镜像',
    });
    if (saved.created) {
      imported.push(node.id);
      try { hooks.onDocUpdated?.(node.id, saved); } catch { /* ignore */ }
    }
  }

  // 2) Ensure directories and current DocxXML files.
  const entries = {};
  try { fs.mkdirSync(root, { recursive: true }); } catch (error) {
    throw new CodedError('MIRROR_WRITE_FAILED', `无法创建镜像目录：${error?.message ?? error}`);
  }
  const sortedFolders = folders.slice().sort((a, b) => relPathForNode(store, a).split('/').length - relPathForNode(store, b).split('/').length);
  for (const folder of sortedFolders) {
    const rel = relPathForNode(store, folder);
    const abs = path.join(root, ...rel.split('/'));
    try { fs.mkdirSync(abs, { recursive: true }); } catch { /* keep going */ }
    entries[folder.id] = { type: 'folder', rel };
  }
  let written = 0;
  for (const node of docs) {
    if (node.kind === 'sheet') continue;
    const doc = store.ensureDoc(node);
    if (doc.format === 'sheet') continue;
    const active = store.activeVersion(doc);
    if (!active || !active.content) continue;
    const rel = relPathForNode(store, node);
    const abs = path.join(root, ...rel.split('/'));
    try {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      let cur = null;
      try { cur = fs.readFileSync(abs, 'utf8'); } catch { /* missing */ }
      if (cur !== active.content) { fs.writeFileSync(abs, active.content, 'utf8'); written += 1; }
      entries[node.id] = { type: 'doc', rel, hash: hashText(active.content) };
    } catch { /* keep going; other docs still mirror */ }
  }

  // 2b) Ensure sheet CSV mirrors (one CSV per sub-sheet).
  for (const node of docs) {
    const doc = store.ensureDoc(node);
    if (node.kind !== 'sheet' && doc.format !== 'sheet') continue;
    const active = store.activeVersion(doc);
    if (!active || !active.content) continue;
    const snap = parseSheetSnapshot(active.content);
    const rel = relPathForNode(store, node);
    const dirAbs = path.join(root, ...rel.split('/'));
    try {
      fs.mkdirSync(dirAbs, { recursive: true });
      const used = new Set();
      const files = [];
      for (const sheet of snap.sheets) {
        const file = sheetCsvFileName(sheet.title, used);
        const abs = path.join(dirAbs, file);
        const csv = stringifyCsv(sheet.rows || []);
        let cur = null;
        try { cur = fs.readFileSync(abs, 'utf8'); } catch { /* missing */ }
        if (cur !== csv) { fs.writeFileSync(abs, csv, 'utf8'); written += 1; }
        files.push({ sheetId: sheet.sheetId, title: sheet.title, file, hash: hashText(csv) });
      }
      entries[node.id] = { type: 'sheets', rel, files };
    } catch { /* keep going; other docs still mirror */ }
  }

  // 3) Remove files / empty folders that disappeared from the library.
  const staleFiles = [];
  const staleDirs = [];
  for (const [id, oldEntry] of Object.entries(prev)) {
    if (!oldEntry || typeof oldEntry.rel !== 'string') continue;
    const now = entries[id];
    if (now && now.rel === oldEntry.rel && now.type === oldEntry.type) continue;
    const abs = path.join(root, ...oldEntry.rel.split('/'));
    if (oldEntry.type === 'doc') staleFiles.push(abs);
    else if (oldEntry.type === 'sheets') staleDirs.push(abs);
    else if (oldEntry.type === 'folder') staleDirs.push(abs);
  }
  for (const abs of staleFiles) { try { fs.rmSync(abs, { force: true }); } catch { /* ignore */ } }
  staleDirs.sort((a, b) => b.length - a.length);
  for (const abs of staleDirs) {
    try {
      if (!fs.existsSync(abs)) continue;
      // sheet mirror directories are owned by the plugin: remove recursively
      if (abs.endsWith(MIRROR_SHEET_DIR_EXT)) fs.rmSync(abs, { recursive: true, force: true });
      else if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
    } catch { /* ignore */ }
  }

  writeManifest(store, root, entries);
  return { root, imported, written };
}

/** Write a doc's active DocxXML to its mirror file right away (used by the model tool). */
export function writeMirrorFile(store, node, content) {
  const { abs, rel } = absPathForNode(store, node);
  try {
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  } catch (error) {
    throw new CodedError('MIRROR_WRITE_FAILED', `写入镜像文件失败：${error?.message ?? error}`);
  }
  const entries = readManifest(store).entries || {};
  entries[node.id] = { type: 'doc', rel, hash: hashText(content) };
  writeManifest(store, store.getMirrorRoot(), entries);
  return { abs, rel };
}

/** Read a doc's mirror file (falls back to active version content). */
export function readMirrorFile(store, node) {
  const { abs, rel } = absPathForNode(store, node);
  try { return { abs, rel, content: fs.readFileSync(abs, 'utf8'), source: 'file' }; } catch { /* fall through */ }
  const doc = store.ensureDoc(node);
  const active = store.activeVersion(doc);
  return { abs, rel, content: active?.content ?? '', source: 'store' };
}
