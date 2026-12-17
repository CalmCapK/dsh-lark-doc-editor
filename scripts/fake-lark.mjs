/**
 * Fake lark-cli used by host.test.mjs. Mimics `docs +fetch` and
 * `docs +update --command overwrite --doc-format xml` envelopes.
 */
import fs from 'node:fs';

const stateFile = process.env.FAKE_LARK_STATE;
const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
const args = process.argv.slice(2);

function out(value) {
  process.stdout.write(JSON.stringify(value, null, 2));
}
function save() {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2), 'utf8');
}
function flag(name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  // cmd.exe drops empty-string arguments; treat a following "--flag" as an empty value
  if (value === undefined || /^--/.test(value)) return '';
  return value;
}
function fail(message, extra = {}) {
  out({ ok: false, identity: 'user', error: { type: 'api', subtype: 'fake', code: 9999, message, ...extra } });
}
function colToIndex(letters) {
  let n = 0;
  for (const ch of String(letters || '').toUpperCase()) {
    const code = ch.charCodeAt(0);
    if (code >= 65 && code <= 90) n = n * 26 + (code - 64);
  }
  return Math.max(0, n - 1);
}
function indexToCol(index) {
  let n = Number(index) || 0;
  let s = '';
  while (n >= 0) { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; }
  return s;
}
function parseA1Range(range) {
  const m = /^([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/.exec(String(range || '').toUpperCase());
  if (!m) return null;
  return { c0: colToIndex(m[1]), r0: Number(m[2]) - 1, c1: m[3] ? colToIndex(m[3]) : colToIndex(m[1]), r1: m[4] ? Number(m[4]) - 1 : Number(m[2]) - 1 };
}
function fakeCsvCell(v) {
  const s = String(v ?? '');
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function findSheetWorkbook() {
  const url = String(flag('--url') || '');
  const books = state.sheets && typeof state.sheets === 'object' ? state.sheets : {};
  return books[url] || null;
}

if (args[0] === 'docs' && args[1] === '+create') {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  if (state.authMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization', hint: 'run lark-cli auth login' } });
  } else {
    state.counter = (state.counter || 0) + 1;
    const token = `fake${String(state.counter).padStart(9, '0')}token`;
    const url = `https://fake.feishu.cn/docx/${token}`;
    state.docs[url] = { id: token, revision: 1, content };
    save();
    out({ ok: true, identity: 'user', data: { document: { document_id: token, revision_id: 1, url, new_blocks: [] }, result: 'success', warnings: [], tips: '' } });
  }
} else if (args[0] === 'docs' && args[1] === '+fetch') {
  if (state.authMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const sheetUrl = flag('--doc');
    if (state.sheets && state.sheets[sheetUrl]) {
      fail("Unsupported document type 'sheet'. Only docx is supported.");
    } else {
    const doc = state.docs[flag('--doc')];
    if (!doc) fail('Invalid document_id or document not found.');
    else out({ ok: true, identity: 'user', data: { document: { document_id: doc.id, revision_id: doc.revision, content: doc.content } } });
    }
  }
} else if (args[0] === 'docs' && args[1] === '+update') {
  const url = flag('--doc');
  const doc = state.docs[url];
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const content = Buffer.concat(chunks).toString('utf8');
  if (!doc) fail('Invalid document_id or document not found.');
  else if (flag('--command') !== 'overwrite' || flag('--doc-format') !== 'xml') fail('fake only supports overwrite + xml');
  else {
    const base = flag('--revision-id');
    if (base !== undefined && String(base) !== String(doc.revision)) {
      fail(`revision mismatch: base ${base} remote ${doc.revision}`);
    } else {
      doc.revision += 1;
      doc.content = content;
      save();
      out({
        ok: true,
        identity: 'user',
        data: { document: { revision_id: doc.revision, new_blocks: [] }, result: 'success', updated_blocks_count: 1, warnings: [], tips: '' },
      });
    }
  }
} else if (args[0] === 'sheets' && args[1] === '+workbook-info') {
  if (state.authMissing || state.sheetsAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const book = findSheetWorkbook();
    if (!book) fail('spreadsheet not found');
    else {
      out({
        ok: true,
        identity: 'user',
        data: {
          title: book.title || '',
          sheets: (book.sheets || []).map((s) => ({
            sheet_id: s.sheet_id,
            title: s.title,
            row_count: s.row_count,
            column_count: s.column_count,
            resource_type: s.resource_type || 'sheet',
            is_hidden: !!s.is_hidden,
          })),
        },
      });
    }
  }
} else if (args[0] === 'sheets' && args[1] === '+revision-get') {
  const book = findSheetWorkbook();
  if (!book) fail('spreadsheet not found');
  else out({ ok: true, identity: 'user', data: { revision: Number(book.revision || 1) } });
} else if (args[0] === 'sheets' && args[1] === '+csv-get') {
  if (state.authMissing || state.sheetsAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const book = findSheetWorkbook();
    const sheetId = String(flag('--sheet-id') || '');
    const sheet = book && (book.sheets || []).find((s) => s.sheet_id === sheetId);
    if (!sheet) fail('sheet not found');
    else {
      const rows = Array.isArray(sheet.rows) ? sheet.rows : [];
      const annotated = rows.map((row, r) => `[row=${r + 1}] ${(row || []).map(fakeCsvCell).join(',')}`).join('\n');
      out({ ok: true, identity: 'user', data: { annotated_csv: annotated, has_more: false, actual_range: `A1:${indexToCol(Math.max(0, ...rows.map((x) => (x || []).length)) - 1)}${rows.length}` } });
    }
  }
} else if (args[0] === 'sheets' && args[1] === '+cells-set') {
  if (state.authMissing || state.sheetsAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    let writes = [];
    try { writes = JSON.parse(Buffer.concat(chunks).toString('utf8') || '[]'); } catch { writes = []; }
    const book = findSheetWorkbook();
    if (!book) fail('spreadsheet not found');
    else {
      book.writes = Array.isArray(book.writes) ? book.writes : [];
      for (const item of writes) {
        const sheet = (book.sheets || []).find((s) => s.sheet_id === item.sheet_id);
        const rect = parseA1Range(item.range);
        if (!sheet || !rect) continue;
        sheet.rows = Array.isArray(sheet.rows) ? sheet.rows : [];
        (item.cells || []).forEach((row, ri) => {
          const r = rect.r0 + ri;
          while (sheet.rows.length <= r) sheet.rows.push([]);
          (row || []).forEach((cell, ci) => {
            const c = rect.c0 + ci;
            while (sheet.rows[r].length <= c) sheet.rows[r].push('');
            sheet.rows[r][c] = cell && cell.formula !== undefined ? String(cell.formula) : String(cell?.value ?? '');
          });
        });
        book.writes.push({ sheet_id: item.sheet_id, range: item.range, cells: item.cells });
      }
      book.revision = Number(book.revision || 1) + 1;
      save();
      out({ ok: true, identity: 'user', data: { result: 'success', revision: book.revision } });
    }
  }
} else if (args[0] === 'drive' && args[1] === '+search') {
  if (state.authMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run `lark-cli auth login --scope "search:docs:read"' } });
  } else if (state.searchAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run `lark-cli auth login --scope "search:docs:read"`' } });
  } else {
    const all = Array.isArray(state.searchResults) ? state.searchResults : [];
    const query = String(flag('--query') || '').trim().toLowerCase();
    const scope = flag('--mine') ? 'mine' : (flag('--created-by-me') ? 'created' : (flag('--edited-since') ? 'recent' : 'all'));
    const offset = Number(flag('--page-token') || 0) || 0;
    const size = Math.max(1, Math.min(20, Number(flag('--page-size')) || 15));
    const matches = all.filter((r) => {
      if (query && !String(r.title || '').toLowerCase().includes(query)) return false;
      if (scope === 'mine') return r.scopeMine !== false;
      if (scope === 'created') return r.scopeCreated !== false;
      if (scope === 'recent') return r.scopeRecent !== false;
      return true;
    });
    const slice = matches.slice(offset, offset + size);
    const next = offset + size < matches.length ? String(offset + size) : '';
    out({ ok: true, identity: 'user', data: { total: matches.length, has_more: !!next, page_token: next, results: slice } });
  }
} else if (args[0] === 'drive' && args[1] === 'files' && args[2] === 'list') {
  if (state.authMissing || state.driveAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const folder = String(flag('--folder-token') || '');
    const folders = state.driveFiles && typeof state.driveFiles === 'object' ? state.driveFiles : {};
    const files = Array.isArray(folders[folder]) ? folders[folder] : [];
    out({ ok: true, identity: 'user', data: { files, has_more: false, next_page_token: '' } });
  }
} else if (args[0] === 'wiki' && args[1] === '+space-list') {
  if (state.authMissing || state.wikiAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    out({ ok: true, identity: 'user', data: { spaces: Array.isArray(state.wikiSpaces) ? state.wikiSpaces : [], has_more: false, page_token: '' } });
  }
} else if (args[0] === 'wiki' && args[1] === '+node-list') {
  if (state.authMissing || state.wikiAuthMissing) {
    out({ ok: false, identity: 'user', error: { type: 'authentication', subtype: 'token_missing', message: 'need_user_authorization (user: ou_xx)', hint: 'run lark-cli auth login' } });
  } else {
    const spaceId = String(flag('--space-id') || '');
    const parent = String(flag('--parent-node-token') || '');
    const wikiNodes = state.wikiNodes && typeof state.wikiNodes === 'object' ? state.wikiNodes : {};
    const nodes = Array.isArray(wikiNodes[`${spaceId}:${parent}`]) ? wikiNodes[`${spaceId}:${parent}`] : [];
    out({ ok: true, identity: 'user', data: { nodes, has_more: false, page_token: '' } });
  }
} else if (args[0] === 'auth' && args[1] === 'status') {
  const userReady = !state.authMissing && state.userReady === true;
  out({
    appId: 'cli_fake',
    brand: 'feishu',
    identity: userReady ? 'user' : 'bot',
    identities: {
      bot: { status: 'ready', available: true, message: 'Bot identity: ready' },
      user: {
        status: userReady ? 'ready' : 'missing',
        available: userReady,
        userName: state.userName || '测试用户',
        message: userReady ? 'User identity: ready' : 'User identity: missing (no token)',
      },
    },
  });
} else if (args[0] === 'auth' && args[1] === 'login' && args.includes('--no-wait')) {
  if (state.authStartFail) {
    out({ ok: false, error: { type: 'api', message: 'device flow start failed' } });
  } else {
    out({
      device_code: 'fake_device_code_123',
      expires_in: 600,
      verification_url: 'https://accounts.feishu.cn/oauth/v1/device/verify?flow_id=fake&user_code=TEST-CODE',
    });
  }
} else if (args[0] === 'auth' && args[1] === 'login' && args.includes('--device-code')) {
  const code = flag('--device-code');
  if (code !== 'fake_device_code_123') {
    out({ ok: false, error: { type: 'authentication', subtype: 'invalid_device_code', message: 'invalid device_code' } });
  } else if (state.authCompleteFail) {
    out({ ok: false, error: { type: 'authentication', subtype: 'authorization_pending', message: 'authorization_pending' } });
  } else {
    state.authMissing = false;
    state.userReady = true;
    save();
    out({ ok: true, identity: 'user', data: { status: 'success' } });
  }
} else {
  fail(`fake lark-cli: unsupported args ${args.join(' ')}`);
}
