/**
 * Thin wrapper around the globally installed lark-cli binary.
 *
 * All Feishu reads/writes go through `lark-cli docs +fetch` / `docs +update`
 * running in the Host process (outside the agent sandbox), so the plugin can
 * access ~/.lark-cli credentials.
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { parseAnnotatedCsv, stringifySheetSnapshot } from '../src/shared/sheet.js';

const IS_WIN = process.platform === 'win32';

export function larkCandidates() {
  const list = [];
  if (process.env.DSH_LARK_CLI) list.push(process.env.DSH_LARK_CLI);
  const home = os.homedir();
  if (IS_WIN) {
    if (process.env.APPDATA) {
      list.push(path.join(process.env.APPDATA, 'npm', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe'));
      list.push(path.join(process.env.APPDATA, 'npm', 'lark-cli.cmd'));
    }
    list.push(path.join(home, 'AppData', 'Roaming', 'npm', 'node_modules', '@larksuite', 'cli', 'bin', 'lark-cli.exe'));
    list.push(path.join(home, 'AppData', 'Roaming', 'npm', 'lark-cli.cmd'));
  } else {
    // Desktop hosts (macOS/Linux) often launch with a minimal PATH that omits
    // the user's npm/pnpm/homebrew bin directories, so probe common spots too.
    for (const dir of [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      path.join(home, '.npm-global', 'bin'),
      path.join(home, '.local', 'bin'),
      path.join(home, 'Library', 'pnpm'),
      path.join(home, '.local', 'share', 'pnpm'),
      path.join(home, 'bin'),
    ]) {
      list.push(path.join(dir, 'lark-cli'));
    }
  }
  list.push('lark-cli');
  return list.filter(Boolean);
}

export function resolveCli() {
  const candidates = larkCandidates();
  for (const candidate of candidates) {
    try {
      if (candidate === 'lark-cli' || existsSync(candidate)) return candidate;
    } catch { /* try next */ }
  }
  return candidates[candidates.length - 1];
}

function parseEnvelope(stdout, stderr, code) {
  const text = String(stdout ?? '').trim();
  if (text) {
    try { return JSON.parse(text); } catch { /* try slice */ }
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(text.slice(start, end + 1)); } catch { /* fallthrough */ }
    }
  }
  return {
    ok: false,
    error: {
      type: 'cli',
      code: code === 0 ? 'BAD_OUTPUT' : 'CLI_EXIT',
      message: (String(stderr ?? '').trim() || text || `lark-cli exited with code ${code}`).slice(0, 2000),
    },
  };
}

/**
 * Run lark-cli with args. Resolves the parsed JSON envelope (never rejects for
 * API-level failures; rejects only for spawn/timeout failures are converted to
 * an error envelope as well).
 */
export function runLark(args, { input, timeoutMs = 120000, cli } = {}) {
  const bin = cli || process.env.DSH_LARK_CLI || resolveCli();
  const isScript = /\.(cmd|bat)$/i.test(bin);
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(bin, args, {
        windowsHide: true,
        shell: isScript,
        env: {
          ...process.env,
          LARKSUITE_CLI_NO_UPDATE_NOTIFIER: '1',
          LARKSUITE_CLI_NO_SKILLS_NOTIFIER: '1',
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      resolve({ ok: false, error: { type: 'cli', code: 'SPAWN_FAILED', message: String(error?.message ?? error) } });
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      try { child.kill('SIGKILL'); } catch { /* ignore */ }
    }, Math.max(1000, timeoutMs));
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('error', (error) => {
      const missing = error?.code === 'ENOENT';
      finish({
        ok: false,
        error: {
          type: 'cli',
          code: missing ? 'CLI_NOT_FOUND' : 'SPAWN_FAILED',
          message: missing ? `找不到 lark-cli（${bin}）。请确认已安装 @larksuite/cli 并登录。` : String(error?.message ?? error),
        },
      });
    });
    child.on('close', (code, signal) => {
      if (signal === 'SIGKILL') {
        finish({ ok: false, error: { type: 'cli', code: 'TIMEOUT', message: `lark-cli 执行超时（${timeoutMs}ms）` } });
        return;
      }
      finish(parseEnvelope(stdout, stderr, code));
    });
    try {
      if (input !== undefined) child.stdin.write(input);
      child.stdin.end();
    } catch { /* stdin may already be closed */ }
  });
}

/** Map a lark-cli failure envelope into a stable API error object. */
export function mapLarkFailure(payload, fallbackMessage = '飞书操作失败') {
  const err = payload?.error;
  if (!err) {
    return { code: 'LARK_ERROR', message: String(payload?.message || fallbackMessage) };
  }
  const type = String(err.type || '');
  const subtype = String(err.subtype || '');
  const message = String(err.message || '');
  if (
    type === 'authentication' || subtype === 'token_missing' || subtype === 'invalid_token' || subtype === 'token_expired'
    || /need_user_authorization|authorization|token_missing/i.test(message)
  ) {
    const hint = typeof err.hint === 'string' && err.hint
      ? '在终端运行 `lark-cli auth login` 完成用户授权后重试。'
      : '在终端运行 `lark-cli auth login` 完成用户授权后重试。';
    return { code: 'AUTH_REQUIRED', message: `飞书用户身份未登录或授权已失效（${message || subtype || 'token_missing'}）`, hint };
  }
  if (err.code === 'CLI_NOT_FOUND' || err.code === 'SPAWN_FAILED' || err.code === 'CLI_EXIT') {
    return { code: err.code, message: message || fallbackMessage, ...(err.hint ? { hint: err.hint } : {}) };
  }
  if (type === 'authorization' || subtype === 'app_scope_not_applied' || /access denied|scope/i.test(message)) {
    return {
      code: 'SCOPE_REQUIRED',
      message: `飞书应用或身份缺少所需权限（${message || subtype || 'scope missing'}）`,
      hint: typeof err.hint === 'string' && err.hint ? err.hint : '请确认应用已申请所需 scope，或在终端执行 `lark-cli auth login` 重新授权 user 身份。',
    };
  }
  return { code: type === 'api' ? 'LARK_API_ERROR' : 'LARK_ERROR', message: message || subtype || fallbackMessage, ...(err.hint ? { hint: err.hint } : {}) };
}

/**
 * Create a new Feishu docx from DocxXML content.
 * Resolves { ok: true, data: { documentId, revisionId, url, permissionGrant } } or { ok: false, error }.
 */
export async function createDocXml({ title = '', content = '', parentToken = '', parentPosition = '', identity = 'user', cli, timeoutMs = 180000 } = {}) {
  const clean = String(content ?? '').trim() || `<title>${String(title || '未命名文档').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</title>`;
  const args = ['docs', '+create', '--doc-format', 'xml', '--content', '-', '--as', identity];
  if (String(title || '').trim()) args.push('--title', String(title).trim());
  if (parentPosition) args.push('--parent-position', String(parentPosition));
  else if (parentToken) args.push('--parent-token', String(parentToken));
  const payload = await runLark(args, { input: clean, cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '创建飞书文档失败') };
  }
  const doc = payload?.data?.document || {};
  if (!doc.document_id || !doc.url) {
    return { ok: false, error: { code: 'BAD_RESPONSE', message: '飞书创建返回缺少 document_id / url' } };
  }
  return {
    ok: true,
    data: {
      documentId: doc.document_id,
      revisionId: doc.revision_id ?? null,
      url: doc.url,
      permissionGrant: payload?.data?.permission_grant || null,
      warnings: Array.isArray(payload?.data?.warnings) ? payload.data.warnings : [],
      tips: typeof payload?.data?.tips === 'string' ? payload.data.tips : '',
    },
  };
}

/**
 * Fetch a Feishu doc as DocxXML.
 * Resolves { ok: true, data: { documentId, revisionId, content } } or { ok: false, error }.
 */
export async function fetchDocXml({ docUrl, identity = 'user', cli, timeoutMs } = {}) {
  if (!docUrl) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少文档链接' } };
  const payload = await runLark(['docs', '+fetch', '--doc', docUrl, '--doc-format', 'xml', '--as', identity], { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '读取飞书文档失败') };
  }
  const doc = payload?.data?.document;
  if (!doc || typeof doc.content !== 'string') {
    return { ok: false, error: { code: 'BAD_RESPONSE', message: '飞书返回内容缺少 document.content' } };
  }
  return {
    ok: true,
    data: {
      documentId: doc.document_id ?? null,
      revisionId: doc.revision_id ?? null,
      content: doc.content,
      raw: payload.data,
    },
  };
}

/**
 * Overwrite a Feishu doc with DocxXML.
 * Resolves { ok: true, data: { revisionId, result, warnings, tips } } or { ok: false, error }.
 */
export async function overwriteDocXml({ docUrl, content, revisionId, identity = 'user', cli, timeoutMs = 180000 } = {}) {
  if (!docUrl) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少文档链接' } };
  const args = ['docs', '+update', '--doc', docUrl, '--command', 'overwrite', '--doc-format', 'xml', '--content', '-', '--as', identity];
  if (revisionId !== undefined && revisionId !== null && /^\d+$/.test(String(revisionId))) {
    args.push('--revision-id', String(revisionId));
  }
  const payload = await runLark(args, { input: String(content ?? ''), cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '写入飞书文档失败') };
  }
  const data = payload?.data || {};
  if (data.result === 'failed') {
    return { ok: false, error: { code: 'WRITE_FAILED', message: '飞书返回写入失败（result=failed）', detail: data } };
  }
  return {
    ok: true,
    data: {
      revisionId: data?.document?.revision_id ?? null,
      result: data?.result || 'success',
      warnings: Array.isArray(data?.warnings) ? data.warnings : [],
      tips: typeof data?.tips === 'string' ? data.tips : '',
    },
  };
}

/** Last-resort check on auth status (not used on the hot path). */
export async function authStatus({ cli } = {}) {
  const payload = await runLark(['auth', 'status'], { cli, timeoutMs: 20000 });
  return payload;
}

/* ------------------------------------------------------------------ */
/* Auth: lark-cli device-flow helpers for the in-plugin login dialog   */
/* ------------------------------------------------------------------ */

/** Summarize `lark-cli auth status` (supports both plain and {ok,data} envelopes). */
export async function authStatusSummary({ cli } = {}) {
  const payload = await runLark(['auth', 'status'], { cli, timeoutMs: 20000 });
  const root = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const identities = root.identities && typeof root.identities === 'object' ? root.identities : {};
  const user = identities.user && typeof identities.user === 'object' ? identities.user : (root.user && typeof root.user === 'object' ? root.user : {});
  const bot = identities.bot && typeof identities.bot === 'object' ? identities.bot : {};
  const userReady = user.available === true || user.status === 'ready' || user.status === 'ok';
  const botReady = bot.available === true || bot.status === 'ready';
  return {
    ok: payload?.ok !== false,
    data: {
      userReady,
      userName: String(user.userName || user.name || ''),
      userMessage: String(user.message || ''),
      botReady,
      identity: String(root.identity || ''),
      brand: String(root.brand || ''),
    },
  };
}

/**
 * Begin a device-flow login: `lark-cli auth login --no-wait --json --domain ...`.
 * Returns { ok: true, data: { verificationUrl, deviceCode, expiresIn, userCode } }.
 * The plugin never stores tokens; lark-cli owns the credentials and completion.
 */
export async function startAuthLogin({ domains = 'docs,drive,wiki', cli, timeoutMs = 25000 } = {}) {
  const args = ['auth', 'login', '--no-wait', '--json'];
  if (domains) args.push('--domain', String(domains));
  const payload = await runLark(args, { cli, timeoutMs });
  const root = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const verificationUrl = String(root.verification_url || root.verification_uri_complete || root.verification_uri || root.url || '').trim();
  const deviceCode = String(root.device_code || '').trim();
  if (!verificationUrl || !deviceCode) {
    return { ok: false, error: mapLarkFailure(payload, '发起飞书授权失败') };
  }
  return {
    ok: true,
    data: {
      verificationUrl,
      deviceCode,
      expiresIn: Number(root.expires_in) || 600,
      userCode: String(root.user_code || ''),
    },
  };
}

/**
 * Complete a pending device-flow login with the device code from startAuthLogin.
 * Returns { ok: true, data: { status } } or { ok: false, error } (AUTH_PENDING when
 * the user has not confirmed in the browser yet).
 */
export async function completeAuthLogin({ deviceCode, cli, timeoutMs = 120000 } = {}) {
  if (!deviceCode) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少授权 device_code，请重新生成授权链接' } };
  const payload = await runLark(['auth', 'login', '--device-code', String(deviceCode), '--json'], { cli, timeoutMs });
  const err = payload?.error;
  if (payload?.ok === false || (err && typeof err === 'object')) {
    const text = `${err?.subtype || ''} ${err?.message || ''} ${payload?.message || ''}`.toLowerCase();
    if (/authorization_pending|slow_down|pending|not yet|未确认/.test(text)) {
      return {
        ok: false,
        error: { code: 'AUTH_PENDING', message: '浏览器里还没有确认授权，请在飞书授权页面点确认后再试一次。' },
      };
    }
    if (/expired|invalid.*device|device.*invalid/.test(text)) {
      return {
        ok: false,
        error: { code: 'AUTH_EXPIRED', message: '授权链接已失效（或 device_code 无效），请点「重新生成链接」。' },
      };
    }
    return { ok: false, error: mapLarkFailure(payload, '完成飞书授权失败') };
  }
  const status = await authStatusSummary({ cli });
  if (!status.data.userReady) {
    return {
      ok: false,
      error: {
        code: 'AUTH_PENDING',
        message: '授权尚未完成：lark-cli 用户身份仍未就绪，请完成浏览器授权后再点「我已完成授权」。',
        ...(status.data.userMessage ? { hint: status.data.userMessage } : {}),
      },
    };
  }
  return { ok: true, data: { status: status.data } };
}

/* ------------------------------------------------------------------ */
/* Feishu document picker: search + drive/wiki browsing                 */
/* ------------------------------------------------------------------ */

function stripHighlight(value) {
  return String(value ?? '').replace(/<[^>]+>/g, '');
}

function toIsoTime(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' || /^\d+(\.\d+)?$/.test(String(value))) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return null;
    const ms = n < 1e12 ? n * 1000 : n;
    try { return new Date(ms).toISOString(); } catch { return null; }
  }
  const d = new Date(String(value));
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function kindFromType(raw) {
  const s = String(Array.isArray(raw) ? raw[0] ?? '' : raw ?? '').trim().toLowerCase();
  if (!s) return 'other';
  if (s === 'doc' || s === 'docx' || s === 'document') return 'docx';
  if (s === 'wiki' || s === 'wiki_doc' || s === 'wikidoc') return 'wiki';
  if (s === 'sheet' || s === 'sheets' || s === 'spreadsheet') return 'sheet';
  if (s === 'bitable' || s === 'base') return 'bitable';
  if (s === 'mindnote' || s === 'mindnotes') return 'mindnote';
  if (s === 'slides' || s === 'slide') return 'slides';
  if (s === 'file' || s === 'attachment') return 'file';
  if (s === 'folder') return 'folder';
  if (s === 'shortcut') return 'shortcut';
  if (s === 'catalog') return 'catalog';
  return 'other';
}

/** Wiki node obj_type may be numeric (1 Doc, 2 Sheet, 3 Bitable, 4 Mindnote, 5 File, 8 Docx, 9 Folder, 10 Catalog, 11 Slides). */
function kindFromWikiObjType(raw) {
  const n = Number(raw);
  if (Number.isFinite(n) && String(raw).trim() !== '' && !/[a-zA-Z]/.test(String(raw))) {
    switch (n) {
      case 1: case 8: case 22: return 'docx';
      case 2: return 'sheet';
      case 3: return 'bitable';
      case 4: return 'mindnote';
      case 5: return 'file';
      case 6: case 11: return 'slides';
      case 9: return 'folder';
      case 10: return 'catalog';
      case 16: return 'wiki';
      default: return 'other';
    }
  }
  return kindFromType(raw);
}

function tokenFromUrl(url) {
  const m = /\/(?:docx|wiki|docs|sheets|base|slides|folder)\/([A-Za-z0-9_-]{8,})/.exec(String(url || ''));
  return m ? m[1] : '';
}

function buildDocUrl(kind, token) {
  if (!token) return '';
  if (kind === 'wiki') return `https://feishu.cn/wiki/${token}`;
  if (kind === 'docx') return `https://feishu.cn/docx/${token}`;
  if (kind === 'sheet') return `https://feishu.cn/sheets/${token}`;
  return '';
}

/** Normalize the `drive +search --format json` envelope into picker items. */
export function normalizeSearchPayload(payload) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const list = Array.isArray(data.results) ? data.results
    : Array.isArray(data.res_units) ? data.res_units
      : Array.isArray(data.items) ? data.items : [];
  const items = list.map((row, index) => {
    const r = row && typeof row === 'object' ? row : {};
    const meta = r.result_meta && typeof r.result_meta === 'object' ? r.result_meta : {};
    const kind = kindFromType(
      r.doc_type ?? r.doc_types ?? meta.doc_types ?? meta.doc_type ?? r.entity_type ?? r.obj_type,
    );
    let url = String(r.url || meta.url || r.doc_url || meta.doc_url || '').trim();
    let token = String(r.doc_token || r.token || meta.doc_token || meta.token || meta.obj_token || '').trim();
    if (!token && url) token = tokenFromUrl(url);
    if (!url && token && (kind === 'docx' || kind === 'sheet')) url = buildDocUrl(kind, token);
    const title = String(stripHighlight(r.title || r.title_highlighted || r.name) || '').trim() || '未命名文档';
    const editableKind = kind === 'docx' || kind === 'wiki' || kind === 'sheet';
    const selectable = editableKind && !!url;
    return {
      key: token || url || `search_${index}`,
      title,
      url,
      token,
      kind,
      selectable,
      reason: selectable ? '' : (editableKind ? '缺少文档链接' : '仅支持云文档与电子表格'),
      summary: stripHighlight(r.summary || r.summary_highlighted || meta.summary || '').slice(0, 200),
      owner: String(r.owner_name || meta.owner_name || r.owner_id || meta.owner_id || '').trim(),
      updatedAt: toIsoTime(r.update_time ?? r.edit_time ?? meta.update_time ?? r.modified_time ?? r.last_open_time),
    };
  });
  const hasMore = !!(data.has_more ?? data.hasMore);
  const pageToken = String(data.page_token || data.pageToken || data.next_page_token || '');
  const total = typeof data.total === 'number' ? data.total : null;
  return { items, hasMore, pageToken, total };
}

/** Normalize `drive files list --format json` into picker items. */
export function normalizeDriveListPayload(payload, parentToken = '') {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const list = Array.isArray(data.files) ? data.files : Array.isArray(data.items) ? data.items : [];
  const items = list.map((row, index) => {
    const f = row && typeof row === 'object' ? row : {};
    const rawType = String(f.type || f.file_type || '').trim().toLowerCase();
    const kind = rawType === 'folder' ? 'folder' : kindFromType(rawType);
    const token = String(f.token || f.file_token || '').trim();
    let url = String(f.url || '').trim();
    if (!url && token && (kind === 'docx' || kind === 'sheet')) url = buildDocUrl(kind, token);
    const expandable = kind === 'folder';
    const selectable = (kind === 'docx' || kind === 'wiki' || kind === 'sheet') && !!url;
    return {
      key: `drive:${token || index}`,
      source: 'drive',
      kind,
      title: String(f.name || f.title || '未命名').trim() || '未命名',
      token,
      url,
      parentToken: String(f.parent_token || parentToken || ''),
      expandable,
      selectable,
      reason: selectable || expandable ? '' : '暂不支持编辑',
      updatedAt: toIsoTime(f.modified_time ?? f.update_time ?? f.created_time),
      owner: String(f.owner_id || '').trim(),
    };
  });
  const hasMore = !!(data.has_more ?? data.hasMore);
  const pageToken = String(data.next_page_token || data.page_token || '');
  return { items, hasMore, pageToken };
}

/** Normalize `wiki +space-list --format json` (plus the per-user personal library alias). */
export function normalizeWikiSpacesPayload(payload, { identity = 'user' } = {}) {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const list = Array.isArray(data.spaces) ? data.spaces : Array.isArray(data.items) ? data.items : [];
  const items = [];
  if (identity === 'user') {
    items.push({ key: 'space:my_library', spaceId: 'my_library', title: '我的文档库', description: '个人知识库', personal: true });
  }
  for (const row of list) {
    const s = row && typeof row === 'object' ? row : {};
    const spaceId = String(s.space_id || s.spaceId || '').trim();
    if (!spaceId) continue;
    items.push({
      key: `space:${spaceId}`,
      spaceId,
      title: String(s.name || s.title || '未命名知识库').trim() || '未命名知识库',
      description: String(s.description || '').slice(0, 120),
      personal: false,
    });
  }
  const seen = new Set();
  const unique = items.filter((it) => (seen.has(it.spaceId) ? false : (seen.add(it.spaceId), true)));
  return {
    items: unique,
    hasMore: !!(data.has_more ?? data.hasMore),
    pageToken: String(data.page_token || data.pageToken || ''),
  };
}

/** Normalize `wiki +node-list --format json` into picker items. */
export function normalizeWikiNodesPayload(payload, spaceId = '') {
  const data = payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
  const list = Array.isArray(data.nodes) ? data.nodes : Array.isArray(data.items) ? data.items : [];
  const items = list.map((row, index) => {
    const n = row && typeof row === 'object' ? row : {};
    const nodeToken = String(n.node_token || n.nodeToken || n.token || '').trim();
    const objToken = String(n.obj_token || n.objToken || '').trim();
    const kind = kindFromWikiObjType(n.obj_type ?? n.objType ?? n.node_type);
    const hasChild = !!(n.has_child ?? n.hasChild);
    const url = nodeToken ? buildDocUrl('wiki', nodeToken) : '';
    const selectable = (kind === 'docx' || kind === 'wiki' || kind === 'sheet') && !!nodeToken;
    const expandable = hasChild;
    return {
      key: `wiki:${spaceId}:${nodeToken || index}`,
      source: 'wiki',
      kind,
      title: String(n.title || n.name || '未命名文档').trim() || '未命名文档',
      token: nodeToken,
      objToken,
      objType: n.obj_type ?? n.objType ?? '',
      spaceId: String(n.space_id || n.spaceId || spaceId || ''),
      url,
      expandable,
      selectable,
      hasChild,
      reason: selectable || expandable ? '' : '暂不支持编辑',
      updatedAt: toIsoTime(n.update_time ?? n.updated_at ?? n.modified_time),
    };
  });
  return {
    items,
    hasMore: !!(data.has_more ?? data.hasMore),
    pageToken: String(data.page_token || data.pageToken || ''),
  };
}

/**
 * Search Feishu docs/wiki/sheets through `drive +search`.
 * scope: all | created (我创建的) | mine (我负责的) | recent (近 30 天我编辑过)
 */
export async function searchDocs({ query = '', scope = 'all', pageToken = '', pageSize = 20, identity = 'user', cli, timeoutMs = 45000 } = {}) {
  const q = Array.from(String(query ?? '').trim()).slice(0, 30).join('');
  const size = Math.max(1, Math.min(20, Number(pageSize) || 20));
  const args = ['drive', '+search', '--as', identity, '--format', 'json', '--query', q, '--page-size', String(size)];
  if (scope === 'created') args.push('--created-by-me');
  else if (scope === 'mine') args.push('--mine');
  else if (scope === 'recent') args.push('--edited-since', '30d', '--sort', 'edit_time');
  if (pageToken) args.push('--page-token', String(pageToken));
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '搜索飞书文档失败') };
  }
  return { ok: true, data: normalizeSearchPayload(payload) };
}

/** List direct children of a Drive folder ('' = the caller's cloud space root). */
export async function listDriveFiles({ folderToken = '', pageToken = '', pageSize = 200, identity = 'user', cli, timeoutMs = 45000 } = {}) {
  // Typed flags (instead of --params JSON) keep Windows .cmd wrappers from mangling quotes.
  const args = ['drive', 'files', 'list', '--as', identity, '--format', 'json', '--page-size', String(Math.max(1, Math.min(200, Number(pageSize) || 200)))];
  if (folderToken) args.push('--folder-token', String(folderToken));
  if (pageToken) args.push('--page-token', String(pageToken));
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '读取飞书云空间失败') };
  }
  return { ok: true, data: normalizeDriveListPayload(payload, String(folderToken || '')) };
}

/** List wiki spaces the caller can access (user identity adds "我的文档库"). */
export async function listWikiSpaces({ identity = 'user', pageToken = '', cli, timeoutMs = 30000 } = {}) {
  const args = ['wiki', '+space-list', '--as', identity, '--format', 'json', '--page-size', '50'];
  if (pageToken) args.push('--page-token', String(pageToken));
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '读取飞书知识库列表失败') };
  }
  return { ok: true, data: normalizeWikiSpacesPayload(payload, { identity }) };
}

/** List wiki nodes in a space (parentToken '' = space root). */
export async function listWikiNodes({ spaceId = '', parentToken = '', pageToken = '', pageSize = 50, identity = 'user', cli, timeoutMs = 45000 } = {}) {
  if (!spaceId) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少知识库 spaceId' } };
  const size = Math.max(1, Math.min(50, Number(pageSize) || 50));
  const args = ['wiki', '+node-list', '--as', identity, '--format', 'json', '--space-id', String(spaceId), '--page-size', String(size)];
  if (parentToken) args.push('--parent-node-token', String(parentToken));
  if (pageToken) args.push('--page-token', String(pageToken));
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '读取飞书知识库节点失败') };
  }
  return { ok: true, data: normalizeWikiNodesPayload(payload, String(spaceId)) };
}

/* ------------------------------------------------------------------ */
/* Feishu spreadsheets (电子表格 / sheet)                              */
/* ------------------------------------------------------------------ */

function unwrapData(payload) {
  return payload?.data && typeof payload.data === 'object' ? payload.data : (payload && typeof payload === 'object' ? payload : {});
}

/** Normalize `sheets +workbook-info --format json`. */
export function normalizeWorkbookInfoPayload(payload) {
  const data = unwrapData(payload);
  const list = Array.isArray(data.sheets) ? data.sheets : Array.isArray(data.sheet_list) ? data.sheet_list : Array.isArray(data.items) ? data.items : [];
  const sheets = list.map((row, index) => {
    const s = row && typeof row === 'object' ? row : {};
    return {
      sheetId: String(s.sheet_id || s.sheetId || s.id || `sheet_${index}`).trim(),
      title: String(s.title || s.sheet_name || s.name || `Sheet${index + 1}`).trim() || `Sheet${index + 1}`,
      rowCount: Number.isFinite(Number(s.row_count ?? s.rowCount)) ? Number(s.row_count ?? s.rowCount) : null,
      colCount: Number.isFinite(Number(s.column_count ?? s.colCount ?? s.col_count)) ? Number(s.column_count ?? s.colCount ?? s.col_count) : null,
      resourceType: String(s.resource_type || s.resourceType || 'sheet').trim().toLowerCase() || 'sheet',
      hidden: !!(s.is_hidden ?? s.hidden),
    };
  });
  return { sheets, title: String(data.title || data.name || '').trim() };
}

/** Normalize `sheets +revision-get --format json`. */
export function normalizeRevisionPayload(payload) {
  const data = unwrapData(payload);
  const raw = data.revision ?? data.revisionId ?? data.revision_id ?? data.document_revision_id ?? data.document?.revision_id ?? data.document?.revisionId;
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : String(raw);
}

/** Normalize `sheets +csv-get --format json` into rows + flags. */
export function normalizeCsvPayload(payload) {
  const data = unwrapData(payload);
  const text = String(data.annotated_csv ?? data.annotatedCsv ?? data.csv ?? '');
  const rows = parseAnnotatedCsv(text);
  return {
    rows,
    hasMore: !!(data.has_more ?? data.hasMore ?? data.truncated),
    range: String(data.actual_range || data.range || ''),
  };
}

/** Read the current spreadsheet revision. */
export async function getSheetRevision({ docUrl, identity = 'user', cli, timeoutMs = 30000 } = {}) {
  if (!docUrl) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少电子表格链接' } };
  const args = ['sheets', '+revision-get', '--as', identity, '--format', 'json', '--url', docUrl];
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(payload, '读取飞书电子表格版本号失败') };
  }
  return { ok: true, data: { revisionId: normalizeRevisionPayload(payload) } };
}

/**
 * Read a spreadsheet (workbook structure + all grid sub-sheets) into a
 * local snapshot JSON string. `--url` accepts /sheets/ and /wiki/ URLs.
 */
export async function fetchSheetSnapshot({ docUrl, identity = 'user', cli, timeoutMs = 120000 } = {}) {
  if (!docUrl) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少电子表格链接' } };
  const infoPayload = await runLark(['sheets', '+workbook-info', '--as', identity, '--format', 'json', '--url', docUrl], { cli, timeoutMs });
  if (infoPayload?.ok !== true) {
    return { ok: false, error: mapLarkFailure(infoPayload, '读取飞书电子表格结构失败') };
  }
  const info = normalizeWorkbookInfoPayload(infoPayload);
  const gridSheets = info.sheets.filter((s) => s.resourceType === 'sheet' || s.resourceType === '');
  if (!gridSheets.length) {
    return { ok: false, error: { code: 'BAD_RESPONSE', message: '该电子表格中没有可读取的网格子表' } };
  }
  const sheets = [];
  const skipped = [];
  for (const meta of info.sheets) {
    if (!(meta.resourceType === 'sheet' || meta.resourceType === '')) { skipped.push(meta.title); continue; }
    const csvPayload = await runLark(
      ['sheets', '+csv-get', '--as', identity, '--format', 'json', '--url', docUrl, '--sheet-id', meta.sheetId],
      { cli, timeoutMs },
    );
    if (csvPayload?.ok !== true) {
      return { ok: false, error: mapLarkFailure(csvPayload, `读取子表「${meta.title}」失败`) };
    }
    const csv = normalizeCsvPayload(csvPayload);
    if (csv.hasMore) {
      return { ok: false, error: { code: 'TOO_LARGE', message: `子表「${meta.title}」数据过大（读取被截断），暂不支持整表载入` } };
    }
    sheets.push({ ...meta, rows: csv.rows });
  }
  let revisionId = null;
  const rev = await getSheetRevision({ docUrl, identity, cli, timeoutMs });
  if (rev.ok) revisionId = rev.data.revisionId;
  const content = stringifySheetSnapshot({ sheets });
  return {
    ok: true,
    data: {
      content,
      revisionId,
      created: '',
      sheets: sheets.map((s) => ({ sheetId: s.sheetId, title: s.title, rowCount: s.rowCount, colCount: s.colCount, hidden: s.hidden })),
      skipped,
    },
  };
}

/**
 * Write changed cells with `sheets +cells-set --writes -` (payload via stdin,
 * so JSON never goes through a Windows .cmd quoting layer).
 * updates: [{ sheet_id, range, cells }] (max 100 per call; larger lists chunked).
 */
export async function writeSheetCells({ docUrl, updates, identity = 'user', cli, timeoutMs = 120000 } = {}) {
  if (!docUrl) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少电子表格链接' } };
  const list = Array.isArray(updates) ? updates : [];
  if (!list.length) return { ok: true, data: { applied: 0, chunks: 0 } };
  let applied = 0;
  let chunks = 0;
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    const args = ['sheets', '+cells-set', '--as', identity, '--format', 'json', '--url', docUrl, '--writes', '-'];
    const payload = await runLark(args, { input: JSON.stringify(part), cli, timeoutMs });
    if (payload?.ok !== true) {
      return { ok: false, error: mapLarkFailure(payload, '写入飞书电子表格失败') };
    }
    const data = payload?.data && typeof payload.data === 'object' ? payload.data : {};
    if (String(data.result || '').toLowerCase() === 'failed' || data.ok === false) {
      return { ok: false, error: { code: 'WRITE_FAILED', message: '飞书返回表格写入失败', detail: data } };
    }
    applied += part.reduce((n, u) => n + (Array.isArray(u.cells) ? u.cells.reduce((m, row) => m + (Array.isArray(row) ? row.length : 0), 0) : 0), 0);
    chunks += 1;
  }
  return { ok: true, data: { applied, chunks } };
}

/** Coarse check for the docs +fetch error when a wiki/URL actually points at a sheet. */
export function isUnsupportedSheetError(error) {
  const msg = String(error?.message || '');
  return /Unsupported document type\s*['"]?sheet|Only docx is supported/i.test(msg);
}

/** Resolve a wiki node (token or URL) to its underlying object type/token. */
export async function resolveWikiNode({ nodeToken, identity = 'user', cli, timeoutMs = 30000 } = {}) {
  if (!nodeToken) return { ok: false, error: { code: 'BAD_REQUEST', message: '缺少 wiki 节点 token' } };
  const args = ['wiki', '+node-get', '--as', identity, '--format', 'json', '--node-token', String(nodeToken)];
  const payload = await runLark(args, { cli, timeoutMs });
  if (payload?.ok !== true) return { ok: false, error: mapLarkFailure(payload, '解析飞书知识库节点失败') };
  const data = unwrapData(payload);
  return { ok: true, data: {
    nodeToken: String(data.node_token || data.nodeToken || ''),
    objToken: String(data.obj_token || data.objToken || ''),
    objType: String(data.obj_type || data.objType || ''),
    title: String(data.title || ''),
  } };
}
