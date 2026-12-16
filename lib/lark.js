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
  return { code: 'LARK_API_ERROR', message: message || subtype || fallbackMessage };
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
