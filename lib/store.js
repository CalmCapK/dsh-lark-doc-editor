/**
 * Local persistent store for the Feishu document workbench.
 *
 * Layout under the data dir (default ~/.dsh/data/dsh-lark-doc-editor):
 *   library.json          tree nodes (folders + doc links) and UI settings
 *   docs/<docId>.json     per-document drafts / version snapshots / remote meta
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export function defaultDataDir() {
  return process.env.DSH_LARK_DOC_EDITOR_DATA || path.join(os.homedir(), '.dsh', 'data', 'dsh-lark-doc-editor');
}

export class CodedError extends Error {
  constructor(code, message, extra) {
    super(message);
    this.code = code;
    if (extra && typeof extra === 'object') Object.assign(this, extra);
  }
}

export const DEFAULT_PRESETS = [
  { id: 'polish', label: '润色', prompt: '在保持原意、结构与格式的前提下润色全文语言，使其更通顺、专业、简洁。' },
  { id: 'proofread', label: '纠错', prompt: '检查并修正全文中的错别字、标点、语法与事实性笔误，只做必要修改，不改变原意与结构。' },
  { id: 'shorten', label: '精简', prompt: '精简全文，删去冗余与重复表达，保留关键信息与原有结构、格式。' },
  { id: 'expand', label: '扩写', prompt: '在不改变原意的前提下适度扩写全文，补充细节、论据与过渡，使内容更充实。' },
  { id: 'translate-en', label: '译成英文', prompt: '把全文翻译成自然、地道的英文，保留 DocxXML 结构与所有格式标签。' },
  { id: 'structure', label: '补小标题', prompt: '为全文梳理结构，在不丢失内容的前提下补充或优化各级小标题，使层次清晰。' },
];

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
}

function writeJsonAtomic(file, value) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback;
    return fallback;
  }
}

/**
 * Parse a Feishu link / token into { url, token, kind }.
 * Accepts full docx/wiki URLs, docx:// or /docx/ fragments and bare tokens.
 */
export function parseDocRef(input) {
  const raw = String(input ?? '').trim();
  if (!raw) throw new CodedError('INVALID_URL', '请填写飞书云文档链接');
  if (/\s/.test(raw)) throw new CodedError('INVALID_URL', '链接中不能包含空白字符');
  if (/^docx:\/\//i.test(raw)) {
    const token = raw.replace(/^docx:\/\//i, '').split(/[?#/]/)[0];
    if (!/^[A-Za-z0-9_-]{10,}$/.test(token)) throw new CodedError('INVALID_URL', '无法从链接中识别文档 token');
    return { url: raw, token, kind: 'docx' };
  }
  if (/^https?:\/\//i.test(raw)) {
    let parsed;
    try { parsed = new URL(raw); } catch { throw new CodedError('INVALID_URL', '链接格式不正确'); }
    const m = /\/(docx|wiki|docs|sheets|base|slides)\/([A-Za-z0-9_-]{10,})/.exec(parsed.pathname);
    if (!m) throw new CodedError('INVALID_URL', '未识别的飞书文档链接（需包含 /docx/ 或 /wiki/）');
    const kind = m[1] === 'docs' ? 'docx' : m[1] === 'sheets' ? 'sheet' : m[1];
    if (kind !== 'docx' && kind !== 'wiki' && kind !== 'sheet') throw new CodedError('UNSUPPORTED_LINK', '目前只支持飞书云文档（docx / wiki 文档）和电子表格（sheet）链接');
    return { url: raw, token: m[2], kind };
  }
  if (/^[A-Za-z0-9_-]{10,}$/.test(raw)) {
    return { url: raw, token: raw, kind: 'docx' };
  }
  throw new CodedError('INVALID_URL', '无法识别的飞书云文档链接');
}

export class Store {
  constructor(dataDir = defaultDataDir()) {
    this.dir = dataDir;
    this.docsDir = path.join(dataDir, 'docs');
    this.libraryFile = path.join(dataDir, 'library.json');
    fs.mkdirSync(this.docsDir, { recursive: true });
    this.state = this.#loadLibrary();
  }

  #loadLibrary() {
    const fallback = { version: 1, nodes: [], settings: { presets: DEFAULT_PRESETS.map((p) => ({ ...p, builtin: true })) } };
    const state = readJson(this.libraryFile, fallback);
    if (!Array.isArray(state.nodes)) state.nodes = [];
    if (!state.settings || typeof state.settings !== 'object') state.settings = {};
    if (!Array.isArray(state.settings.presets) || !state.settings.presets.length) {
      state.settings.presets = DEFAULT_PRESETS.map((p) => ({ ...p, builtin: true }));
    }
    state.version = 1;
    return state;
  }

  #saveLibrary() {
    writeJsonAtomic(this.libraryFile, this.state);
  }

  /* ---------------- library tree ---------------- */

  listNodes() {
    return this.state.nodes.map((n) => ({ ...n }));
  }

  getNode(id) {
    const node = this.state.nodes.find((n) => n.id === id);
    return node ? { ...node } : null;
  }

  #requireNode(id) {
    const node = this.state.nodes.find((n) => n.id === id);
    if (!node) throw new CodedError('NODE_NOT_FOUND', '文档或目录不存在（可能已被删除）');
    return node;
  }

  createNode({ type, parentId = null, title = '', url = '' } = {}) {
    if (type !== 'folder' && type !== 'doc') throw new CodedError('BAD_REQUEST', 'type 必须是 folder 或 doc');
    let parent = null;
    if (parentId) {
      parent = this.#requireNode(parentId);
      if (parent.type !== 'folder') throw new CodedError('BAD_REQUEST', '父节点不是目录');
    }
    let node;
    if (type === 'folder') {
      const clean = String(title ?? '').trim();
      if (!clean) throw new CodedError('BAD_REQUEST', '请填写目录名称');
      node = { id: newId('n'), type: 'folder', parentId: parent ? parent.id : null, title: clean, createdAt: nowIso(), updatedAt: nowIso() };
    } else {
      const ref = parseDocRef(url);
      const cleanTitle = String(title ?? '').trim() || '未命名文档';
      node = {
        id: newId('n'),
        type: 'doc',
        parentId: parent ? parent.id : null,
        title: cleanTitle,
        url: ref.url,
        token: ref.token,
        kind: ref.kind,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      };
    }
    this.state.nodes.push(node);
    this.#saveLibrary();
    if (type === 'doc') this.ensureDoc(node);
    return { ...node };
  }

  updateNode(id, patch = {}) {
    const node = this.#requireNode(id);
    if (typeof patch.title === 'string') {
      const clean = patch.title.trim();
      if (!clean) throw new CodedError('BAD_REQUEST', '标题不能为空');
      node.title = clean;
    }
    if (patch.url !== undefined && String(patch.url).trim() !== '') {
      if (node.type !== 'doc') throw new CodedError('BAD_REQUEST', '目录没有链接');
      const ref = parseDocRef(patch.url);
      node.url = ref.url;
      node.token = ref.token;
      node.kind = ref.kind;
    }
    if (patch.parentId !== undefined) {
      const target = patch.parentId || null;
      if (target === id) throw new CodedError('BAD_REQUEST', '不能移动到自身');
      if (target) {
        const parent = this.#requireNode(target);
        if (parent.type !== 'folder') throw new CodedError('BAD_REQUEST', '目标不是目录');
        // prevent moving a folder into its own descendant
        let cursor = parent;
        while (cursor) {
          if (cursor.id === id) throw new CodedError('BAD_REQUEST', '不能把目录移动到自己的子目录');
          cursor = cursor.parentId ? this.state.nodes.find((n) => n.id === cursor.parentId) : null;
        }
      }
      node.parentId = target;
    }
    node.updatedAt = nowIso();
    this.#saveLibrary();
    return { ...node };
  }

  deleteNode(id) {
    const root = this.#requireNode(id);
    const toRemove = new Set([root.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const node of this.state.nodes) {
        if (node.parentId && toRemove.has(node.parentId) && !toRemove.has(node.id)) {
          toRemove.add(node.id);
          grew = true;
        }
      }
    }
    const removedDocs = [];
    this.state.nodes = this.state.nodes.filter((node) => {
      if (!toRemove.has(node.id)) return true;
      if (node.type === 'doc') {
        removedDocs.push(node.id);
        try { fs.rmSync(this.#docFile(node.id), { force: true }); } catch { /* ignore */ }
      }
      return false;
    });
    this.#saveLibrary();
    return { removed: [...toRemove], removedDocs };
  }

  /* ---------------- settings ---------------- */

  getMirrorRoot() {
    const raw = this.state.settings?.mirrorRoot;
    if (typeof raw === 'string' && raw.trim()) return path.resolve(raw.trim());
    return path.join(this.dir, 'mirror');
  }

  getSettings() {
    return {
      presets: this.state.settings.presets.map((p) => ({ ...p })),
      mirrorRoot: this.getMirrorRoot(),
    };
  }

  updateSettings(patch = {}) {
    if (patch.mirrorRoot !== undefined) {
      if (typeof patch.mirrorRoot !== 'string') throw new CodedError('BAD_REQUEST', '镜像目录必须是字符串路径');
      const clean = patch.mirrorRoot.trim();
      if (!clean) delete this.state.settings.mirrorRoot;
      else {
        if (clean.length > 500) throw new CodedError('BAD_REQUEST', '镜像目录路径过长');
        this.state.settings.mirrorRoot = clean;
      }
      this.#saveLibrary();
    }
    return this.getSettings();
  }

  updatePresets(presets) {
    if (!Array.isArray(presets)) throw new CodedError('BAD_REQUEST', 'presets 必须是数组');
    const clean = [];
    const seen = new Set();
    for (const item of presets) {
      if (!item || typeof item !== 'object') continue;
      const label = String(item.label ?? '').trim().slice(0, 30);
      const prompt = String(item.prompt ?? '').trim().slice(0, 2000);
      if (!label || !prompt) continue;
      let id = String(item.id ?? '').trim() || newId('p');
      if (seen.has(id)) id = newId('p');
      seen.add(id);
      clean.push({ id, label, prompt, ...(item.builtin ? { builtin: true } : {}) });
    }
    if (clean.length > 40) throw new CodedError('BAD_REQUEST', '指令模板最多 40 条');
    this.state.settings.presets = clean;
    this.#saveLibrary();
    return this.getSettings();
  }

  /* ---------------- documents ---------------- */

  #docFile(docId) {
    if (!/^[A-Za-z0-9_-]+$/.test(String(docId))) throw new CodedError('BAD_REQUEST', '非法文档 ID');
    return path.join(this.docsDir, `${docId}.json`);
  }

  readDoc(docId) {
    try {
      const raw = fs.readFileSync(this.#docFile(docId), 'utf8');
      const doc = JSON.parse(raw);
      if (!doc || typeof doc !== 'object') return null;
      if (!Array.isArray(doc.versions)) doc.versions = [];
      if (!doc.remote) doc.remote = { revisionId: null, title: null, fetchedAt: null, lastSyncedAt: null };
      return doc;
    } catch {
      return null;
    }
  }

  writeDoc(doc) {
    doc.updatedAt = nowIso();
    writeJsonAtomic(this.#docFile(doc.id), doc);
    return doc;
  }

  ensureDoc(node) {
    let doc = this.readDoc(node.id);
    if (doc) return doc;
    doc = {
      id: node.id,
      title: '',
      format: 'xml',
      remote: { revisionId: null, title: null, fetchedAt: null, lastSyncedAt: null },
      activeVersionId: null,
      versions: [],
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    return this.writeDoc(doc);
  }

  getDocForNode(node) {
    return this.readDoc(node.id);
  }

  activeVersion(doc) {
    if (!doc || !doc.activeVersionId) return null;
    return doc.versions.find((v) => v.id === doc.activeVersionId) || null;
  }

  /**
   * Append a new version snapshot if content differs from the active one.
   * Returns { doc, version, created }.
   */
  appendVersion(docId, { content, label, source = 'manual', note = '' } = {}) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    const text = String(content ?? '');
    if (!text.trim()) throw new CodedError('BAD_REQUEST', '文档内容为空，无法保存');
    const active = this.activeVersion(doc);
    if (active && active.content === text) {
      return { doc, version: active, created: false };
    }
    const version = {
      id: newId('v'),
      label: String(label || '草稿').trim().slice(0, 80),
      source,
      note: String(note || '').trim().slice(0, 300),
      createdAt: nowIso(),
      content: text,
    };
    doc.versions.push(version);
    if (doc.versions.length > 200) doc.versions = doc.versions.slice(-200);
    doc.activeVersionId = version.id;
    if (typeof doc.title !== 'string') doc.title = '';
    this.writeDoc(doc);
    return { doc, version, created: true };
  }

  activateVersion(docId, versionId) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    const version = doc.versions.find((v) => v.id === versionId);
    if (!version) throw new CodedError('VERSION_NOT_FOUND', '指定的版本不存在');
    doc.activeVersionId = versionId;
    this.writeDoc(doc);
    return { doc, version };
  }

  deleteVersion(docId, versionId) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    const index = doc.versions.findIndex((v) => v.id === versionId);
    if (index < 0) throw new CodedError('VERSION_NOT_FOUND', '指定的版本不存在');
    if (doc.versions.length <= 1) throw new CodedError('LAST_VERSION', '至少保留一个版本');
    const [removed] = doc.versions.splice(index, 1);
    if (doc.activeVersionId === versionId) {
      const next = doc.versions[Math.min(index, doc.versions.length - 1)];
      doc.activeVersionId = next.id;
    }
    this.writeDoc(doc);
    return { doc, removed };
  }

  /** Keep only the active version; returns { doc, removedCount } */
  cleanupVersions(docId) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    const active = this.activeVersion(doc);
    if (!active) return { doc, removedCount: 0 };
    const removedCount = doc.versions.length - 1;
    doc.versions = [active];
    this.writeDoc(doc);
    return { doc, removedCount };
  }

  /**
   * Apply content fetched from Feishu. Creates a new version when content
   * differs from the active version.
   */
  applyRemote({ docId, content, revisionId, fetchedAt = nowIso(), label, format, baseContent, title = '' }) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    const text = String(content ?? '');
    const active = this.activeVersion(doc);
    const same = !!active && active.content === text;
    let version = active;
    let created = false;
    if (!same) {
      const first = doc.versions.length === 0;
      version = {
        id: newId('v'),
        label: label || (first ? `初始版本（飞书 rev ${revisionId ?? '?'}）` : `飞书远端 rev ${revisionId ?? '?'}`),
        source: first ? 'initial' : 'remote',
        note: '',
        createdAt: fetchedAt,
        content: text,
      };
      doc.versions.push(version);
      doc.activeVersionId = version.id;
      created = true;
    }
    if (format === 'sheet' || format === 'xml') doc.format = format;
    doc.remote = {
      ...doc.remote,
      revisionId: revisionId === undefined || revisionId === null ? doc.remote?.revisionId ?? null : revisionId,
      fetchedAt,
      ...(baseContent !== undefined ? { baseContent: String(baseContent) } : {}),
    };
    if (typeof title === 'string' && title.trim()) doc.title = title.trim();
    else if (doc.format !== 'sheet') {
      const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(text);
      if (titleMatch) doc.title = titleMatch[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').trim();
    }
    this.writeDoc(doc);
    return { doc, version, created };
  }

  /** Mark a successful sync to Feishu. */
  recordSync(docId, { revisionId, syncedAt = nowIso(), title, baseContent } = {}) {
    const doc = this.readDoc(docId);
    if (!doc) throw new CodedError('DOC_NOT_FOUND', '文档记录不存在');
    doc.remote = {
      ...doc.remote,
      revisionId: revisionId === undefined || revisionId === null ? doc.remote?.revisionId ?? null : revisionId,
      lastSyncedAt: syncedAt,
      fetchedAt: syncedAt,
      ...(baseContent !== undefined ? { baseContent: String(baseContent) } : {}),
    };
    if (typeof title === 'string') doc.title = title;
    this.writeDoc(doc);
    return doc;
  }
}
