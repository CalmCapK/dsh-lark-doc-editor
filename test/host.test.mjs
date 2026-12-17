import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_DIR = path.resolve(__dirname, '..');
const FAKE_SCRIPT = path.join(__dirname, '..', 'scripts', 'fake-lark.mjs');

function setupEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lde-host-'));
  const dataDir = path.join(dir, 'data');
  const stateFile = path.join(dir, 'lark-state.json');
  const docUrl = 'https://x.feishu.cn/docx/DocTokenAAAA11';
  fs.writeFileSync(stateFile, JSON.stringify({
    docs: { [docUrl]: { id: 'DocTokenAAAA11', revision: 1, content: '<title>测试文档</title>\n<p>第一版</p>' } },
  }), 'utf8');
  let cliPath = FAKE_SCRIPT;
  if (process.platform === 'win32') {
    cliPath = path.join(dir, 'fake-lark.cmd');
    fs.writeFileSync(cliPath, `@"${process.execPath}" "${FAKE_SCRIPT}" %*\r\n`, 'utf8');
  } else {
    cliPath = path.join(dir, 'fake-lark.sh');
    fs.writeFileSync(cliPath, `#!/bin/sh\nexec "${process.execPath}" "${FAKE_SCRIPT}" "$@"\n`, { encoding: 'utf8', mode: 0o755 });
  }
  process.env.FAKE_LARK_STATE = stateFile;
  process.env.DSH_LARK_CLI = cliPath;
  return { dir, dataDir, stateFile, docUrl, cliPath };
}

function createMockCtx() {
  const ctx = {
    routes: [],
    tools: null,
    logger: { info() {}, warn() {}, error() {} },
    effect(fn) { const dispose = fn(); if (typeof dispose === 'function') ctx._disposers.push(dispose); },
    _disposers: [],
    inject(deps, cb) {
      if (deps.includes('tools')) {
        const tools = { list: [], register(tool) { this.list.push(tool); return () => {}; } };
        ctx.tools = tools;
        cb({ get: (n) => (n === 'tools' ? tools : null), effect: (fn) => fn(), logger: ctx.logger });
      }
    },
    webServer: { register(route) { ctx.routes.push(route); return () => {}; } },
  };
  return ctx;
}

async function call(ctx, method, apiPath, body) {
  const route = ctx.routes[0];
  const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  const req = Readable.from(payload ? [payload] : []);
  req.method = method;
  req.url = `/dsh-lark-doc-editor${apiPath}`;
  req.headers = { host: '127.0.0.1' };
  const res = {
    status: 0, headers: {}, body: '', writableEnded: false,
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(text) { this.body = text || ''; this.writableEnded = true; },
    write() {},
    on() {},
  };
  await route.handler(req, res);
  let json = null;
  try { json = JSON.parse(res.body); } catch { /* sse etc */ }
  return { status: res.status, json, raw: res.body };
}

test('host API end-to-end with fake lark-cli', async () => {
  const env = setupEnv();
  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  apply(ctx, { dataDir: env.dataDir });
  assert.equal(ctx.routes.length, 1);
  assert.equal(ctx.routes[0].path, '/dsh-lark-doc-editor');

  // health
  let r = await call(ctx, 'GET', '/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.data.version, '2.0.0');

  // invalid link rejected
  r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: 'x', url: 'not a url' });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'INVALID_URL');

  // create folder + doc
  r = await call(ctx, 'POST', '/api/library/node', { type: 'folder', title: '产品文档' });
  assert.equal(r.status, 200);
  const folder = r.json.data.node;
  r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '未命名文档', url: env.docUrl, parentId: folder.id });
  assert.equal(r.status, 200);
  const docNode = r.json.data.node;
  assert.equal(docNode.kind, 'docx');
  assert.equal(docNode.token, 'DocTokenAAAA11');

  // list
  r = await call(ctx, 'GET', '/api/library');
  assert.equal(r.json.data.nodes.length, 2);

  // empty doc needs refresh
  r = await call(ctx, 'GET', `/api/doc?id=${docNode.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.data.doc.needsRefresh, true);
  assert.equal(r.json.data.doc.content, '');

  // refresh from fake Feishu -> initial version + title adoption
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: docNode.id });
  assert.equal(r.status, 200, r.raw);
  let doc = r.json.data.doc;
  assert.equal(doc.content, '<title>测试文档</title>\n<p>第一版</p>');
  assert.equal(doc.versions.length, 1);
  assert.equal(doc.versions[0].source, 'initial');
  assert.equal(doc.remote.revisionId, 1);
  assert.equal(doc.title, '测试文档');
  const v1Id = doc.activeVersionId;

  // refresh again with no remote change -> no new version
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: docNode.id });
  assert.equal(r.json.data.doc.versions.length, 1);

  // manual draft save -> new version
  const v2Content = '<title>测试文档</title>\n<p>第一版 手工修改</p>';
  r = await call(ctx, 'POST', '/api/doc/version', { id: docNode.id, content: v2Content });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.created, true);
  assert.equal(r.json.data.doc.versions.length, 2);
  assert.equal(r.json.data.doc.content, v2Content);
  const v2Id = r.json.data.version.id;

  // duplicate save -> not created
  r = await call(ctx, 'POST', '/api/doc/version', { id: docNode.id, content: v2Content });
  assert.equal(r.json.data.created, false);
  assert.equal(r.json.data.doc.versions.length, 2);

  // manual draft version with fenced XML stripped by client normally; host stores as-is
  const modelXml = '<title>测试文档</title>\n<p>模型润色后的正文</p>';
  r = await call(ctx, 'POST', '/api/doc/version', { id: docNode.id, content: modelXml });
  assert.equal(r.json.data.created, true);
  assert.equal((await call(ctx, 'GET', `/api/doc?id=${docNode.id}`)).json.data.doc.content, modelXml);

  // sync without confirmOverwrite -> 428
  r = await call(ctx, 'POST', '/api/doc/sync', { id: docNode.id, content: modelXml, baseRevisionId: '1' });
  assert.equal(r.status, 428);
  assert.equal(r.json.error.code, 'CONFIRMATION_REQUIRED');

  // sync with stale base -> 409 conflict and remote payload
  const staleContent = '<title>测试文档</title>\n<p>旧基线同步</p>';
  r = await call(ctx, 'POST', '/api/doc/sync', { id: docNode.id, content: staleContent, baseRevisionId: '0', confirmOverwrite: true });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.code, 'REVISION_CONFLICT');
  assert.equal(r.json.error.remoteRevisionId, 1);
  assert.equal(r.json.error.remoteContent, '<title>测试文档</title>\n<p>第一版</p>');

  // sync with correct base -> success (rev 2)
  r = await call(ctx, 'POST', '/api/doc/sync', { id: docNode.id, content: modelXml, baseRevisionId: '1', confirmOverwrite: true });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.sync.revisionId, 2);
  assert.equal(r.json.data.doc.remote.revisionId, 2);
  assert.ok(r.json.data.doc.remote.lastSyncedAt);
  const stateAfter = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  assert.equal(stateAfter.docs[env.docUrl].revision, 2);
  assert.equal(stateAfter.docs[env.docUrl].content, modelXml);

  // after remote changed, syncing with old base 1 must conflict
  r = await call(ctx, 'POST', '/api/doc/sync', { id: docNode.id, content: v2Content, baseRevisionId: '1', confirmOverwrite: true });
  assert.equal(r.status, 409);
  assert.equal(r.json.error.remoteRevisionId, 2);

  // activate old version then cleanup keeps only active
  r = await call(ctx, 'POST', '/api/doc/activate', { id: docNode.id, versionId: v1Id });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.doc.content, '<title>测试文档</title>\n<p>第一版</p>');
  assert.equal(r.json.data.doc.activeVersionId, v1Id);
  r = await call(ctx, 'POST', '/api/doc/cleanup', { id: docNode.id });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.doc.versions.length, 1);
  assert.equal(r.json.data.doc.activeVersionId, v1Id);
  assert.ok(r.json.data.removedCount >= 1);
  assert.ok(v2Id);

  // presets settings
  r = await call(ctx, 'GET', '/api/settings');
  assert.ok(r.json.data.presets.length >= 6);
  r = await call(ctx, 'POST', '/api/settings', { presets: [{ id: 'polish', label: '润色', prompt: '润色全文' }, { label: '口语化', prompt: '改成口语' }] });
  assert.equal(r.json.data.presets.length, 2);

  // auth missing -> 401 with hint
  const state2 = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  state2.authMissing = true;
  fs.writeFileSync(env.stateFile, JSON.stringify(state2), 'utf8');
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: docNode.id });
  assert.equal(r.status, 401);
  assert.equal(r.json.error.code, 'AUTH_REQUIRED');
  assert.match(r.json.error.hint, /lark-cli auth login/);

  // delete folder cascades; doc GET -> 404
  r = await call(ctx, 'POST', '/api/library/node/delete', { id: folder.id });
  assert.equal(r.status, 200);
  assert.equal(r.json.data.removed.length, 2);
  r = await call(ctx, 'GET', `/api/doc?id=${docNode.id}`);
  assert.equal(r.status, 404);

  for (const dispose of ctx._disposers) dispose();
});

test('create Feishu doc + edit node url/parent', async () => {
  const env = setupEnv();
  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  apply(ctx, { dataDir: env.dataDir });

  // create folder to host new doc
  let r = await call(ctx, 'POST', '/api/library/node', { type: 'folder', title: '新建目录' });
  const folder = r.json.data.node;

  // create a real Feishu doc via fake CLI
  r = await call(ctx, 'POST', '/api/doc/create', { title: '飞书新文档', parentId: folder.id });
  assert.equal(r.status, 200, r.raw);
  const node = r.json.data.node;
  assert.equal(node.type, 'doc');
  assert.equal(node.title, '飞书新文档');
  assert.equal(node.parentId, folder.id);
  assert.match(node.url, /\/docx\//);
  assert.ok(r.json.data.created.url);
  // remote content adopted as initial version
  assert.equal(r.json.data.doc.versions.length, 1);
  assert.equal(r.json.data.doc.versions[0].source, 'initial');

  // edit title + url + move to root
  const newUrl = 'https://x.feishu.cn/docx/OtherTokenBB22';
  r = await call(ctx, 'POST', '/api/library/node/update', {
    id: node.id, title: '改名后的文档', url: newUrl, parentId: null,
  });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.node.title, '改名后的文档');
  assert.equal(r.json.data.node.url, newUrl);
  assert.equal(r.json.data.node.parentId, null);
  assert.equal(r.json.data.node.token, 'OtherTokenBB22');

  r = await call(ctx, 'GET', `/api/doc?id=${node.id}`);
  assert.equal(r.status, 200);
  assert.equal(r.json.data.doc.title, '改名后的文档');
  assert.equal(r.json.data.doc.url, newUrl);

  for (const dispose of ctx._disposers) dispose();
});

test('host: picker search, browse and multi-import from Feishu', async (t) => {
  const env = setupEnv();
  const state = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  const searchUrl = 'https://x.feishu.cn/docx/SearchDocAAA11';
  const wikiUrl = 'https://x.feishu.cn/wiki/WikiNodeBBB22';
  state.docs[searchUrl] = { id: 'SearchDocAAA11', revision: 3, content: '<title>搜索文档</title>\n<p>正文一</p>' };
  state.docs[wikiUrl] = { id: 'WikiNodeBBB22', revision: 4, content: '<title>知识库文档</title>\n<p>正文二</p>' };
  state.searchResults = [
    { title: '搜索文档', title_highlighted: '<h>搜索</h>文档', url: searchUrl, doc_type: 'DOCX', doc_token: 'SearchDocAAA11', owner_name: '柯', update_time: 1766000000 },
    { title: '知识库文档', doc_type: 'WIKI', doc_token: 'WikiNodeBBB22', result_meta: { url: wikiUrl, doc_types: 'WIKI', update_time: 1766000000 } },
    { title: '数据表', url: 'https://x.feishu.cn/sheets/SheetTokenCC33', doc_type: 'SHEET', doc_token: 'SheetTokenCC33' },
    { title: '已存在文档', url: env.docUrl, doc_type: 'DOCX', doc_token: 'DocTokenAAAA11' },
  ];
  state.driveFiles = {
    '': [
      { type: 'folder', token: 'fldRoot001', name: '产品', url: 'https://x.feishu.cn/drive/folder/fldRoot001' },
      { type: 'docx', token: 'DriveDocDD44', name: '云空间文档', url: 'https://x.feishu.cn/docx/DriveDocDD44' },
      { type: 'sheet', token: 'DriveSheetEE55', name: '表格', url: 'https://x.feishu.cn/sheets/DriveSheetEE55' },
    ],
    fldRoot001: [
      { type: 'docx', token: 'NestedDocFF66', name: '子目录文档', url: 'https://x.feishu.cn/docx/NestedDocFF66' },
    ],
  };
  state.wikiSpaces = [{ space_id: '7001', name: '产品空间', description: '产品知识库' }];
  state.wikiNodes = {
    '7001:': [{ node_token: 'wikRootAAA', obj_token: 'obj1', obj_type: 'docx', title: 'Wiki 首页', has_child: false }],
    'my_library:': [{ node_token: 'wikMineBBB', obj_token: 'obj2', obj_type: 8, title: '我的文档', has_child: true }],
    'my_library:wikMineBBB': [{ node_token: 'wikChildCCC', obj_token: 'obj3', obj_type: 8, title: '子文档', has_child: false }],
  };
  fs.writeFileSync(env.stateFile, JSON.stringify(state), 'utf8');

  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  t.after(() => { for (const dispose of ctx._disposers) { try { dispose(); } catch { /* ignore */ } } });
  apply(ctx, { dataDir: env.dataDir });

  // an existing library doc so search dedupe can be verified
  let r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '已存在', url: env.docUrl });
  assert.equal(r.status, 200, r.raw);

  // search: highlight stripped, selectable flags, result_meta.url fallback, inLibrary
  r = await call(ctx, 'GET', '/api/feishu/search?q=&scope=all');
  assert.equal(r.status, 200, r.raw);
  let items = r.json.data.items;
  assert.equal(items.length, 4);
  assert.equal(items[0].title, '搜索文档');
  assert.equal(items[0].kind, 'docx');
  assert.equal(items[0].selectable, true);
  assert.equal(items[0].owner, '柯');
  assert.equal(items[0].inLibrary, false);
  assert.equal(items[1].url, wikiUrl);
  assert.equal(items[1].kind, 'wiki');
  assert.equal(items[1].selectable, true);
  assert.equal(items[2].kind, 'sheet');
  assert.equal(items[2].selectable, true);
  assert.equal(items[2].url, 'https://x.feishu.cn/sheets/SheetTokenCC33');
  assert.equal(items[3].inLibrary, true);

  // scope parameter passes through (`recent` adds time filter); long query is clipped
  r = await call(ctx, 'GET', `/api/feishu/search?q=${encodeURIComponent('很长'.repeat(40))}&scope=recent`);
  assert.equal(r.status, 200, r.raw);

  // browse: drive root -> folder -> nested
  r = await call(ctx, 'GET', '/api/feishu/browse?source=drive');
  assert.equal(r.status, 200, r.raw);
  items = r.json.data.items;
  assert.equal(items.length, 3);
  assert.equal(items[0].kind, 'folder');
  assert.equal(items[0].expandable, true);
  assert.equal(items[0].selectable, false);
  assert.equal(items[1].selectable, true);
  assert.equal(items[1].token, 'DriveDocDD44');
  assert.equal(items[2].kind, 'sheet');
  assert.equal(items[2].selectable, true);
  r = await call(ctx, 'GET', '/api/feishu/browse?source=drive&folderToken=fldRoot001');
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.items[0].title, '子目录文档');
  assert.equal(r.json.data.items[0].url, 'https://x.feishu.cn/docx/NestedDocFF66');

  // browse: wiki spaces (personal library first) and nodes
  r = await call(ctx, 'GET', '/api/feishu/browse?source=spaces');
  assert.equal(r.status, 200, r.raw);
  items = r.json.data.items;
  assert.equal(items[0].spaceId, 'my_library');
  assert.equal(items[0].personal, true);
  assert.equal(items[1].spaceId, '7001');
  assert.equal(items[1].title, '产品空间');

  r = await call(ctx, 'GET', '/api/feishu/browse?source=wiki&spaceId=7001');
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.items[0].kind, 'docx');
  assert.equal(r.json.data.items[0].selectable, true);
  assert.equal(r.json.data.items[0].url, 'https://feishu.cn/wiki/wikRootAAA');
  assert.equal(r.json.data.items[0].expandable, false);

  r = await call(ctx, 'GET', '/api/feishu/browse?source=wiki&spaceId=my_library');
  assert.equal(r.json.data.items[0].expandable, true);
  r = await call(ctx, 'GET', '/api/feishu/browse?source=wiki&spaceId=my_library&parentToken=wikMineBBB');
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.items[0].title, '子文档');
  assert.equal(r.json.data.items[0].token, 'wikChildCCC');

  // invalid source
  r = await call(ctx, 'GET', '/api/feishu/browse?source=nope');
  assert.equal(r.status, 400);

  // import: create target folder, import two new docs + one duplicate + one bad link
  r = await call(ctx, 'POST', '/api/library/node', { type: 'folder', title: '导入目录' });
  const folder = r.json.data.node;
  r = await call(ctx, 'POST', '/api/feishu/import', {
    parentId: folder.id,
    items: [
      { title: '搜索文档', url: searchUrl, token: 'SearchDocAAA11' },
      { title: '知识库文档', url: wikiUrl, token: 'WikiNodeBBB22' },
      { title: '已存在', url: env.docUrl },
      { title: '坏链接', url: 'not a url' },
    ],
  });
  assert.equal(r.status, 200, r.raw);
  const summary = r.json.data;
  assert.equal(summary.added, 2);
  assert.equal(summary.fetched, 2);
  assert.equal(summary.skipped, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.results.length, 4);
  assert.equal(summary.results[0].ok, true);
  assert.equal(summary.results[0].fetched, true);
  assert.equal(summary.results[1].ok, true);
  assert.equal(summary.results[2].skipped, true);
  assert.equal(summary.results[2].reason, '已在目录');
  assert.equal(summary.results[3].ok, false);
  assert.equal(summary.results[3].error.code, 'INVALID_URL');

  // created docs live under target folder, have initial version + mirror file
  r = await call(ctx, 'GET', '/api/library');
  const addedNodes = r.json.data.nodes.filter((n) => n.type === 'doc' && n.parentId === folder.id);
  assert.equal(addedNodes.length, 2);
  const searchNode = addedNodes.find((n) => n.title === '搜索文档');
  assert.ok(searchNode, 'search doc imported with title');
  assert.ok(searchNode.mirrorPath && searchNode.mirrorPath.endsWith('.xml'));
  assert.equal(fs.existsSync(searchNode.mirrorPath), true);
  r = await call(ctx, 'GET', `/api/doc?id=${searchNode.id}`);
  assert.equal(r.json.data.doc.content, '<title>搜索文档</title>\n<p>正文一</p>');
  assert.equal(r.json.data.doc.versions.length, 1);
  assert.equal(r.json.data.doc.versions[0].source, 'initial');
  assert.equal(r.json.data.doc.remote.revisionId, 3);

  // importing the same doc again is skipped
  r = await call(ctx, 'POST', '/api/feishu/import', { parentId: folder.id, items: [{ title: 'x', url: searchUrl }] });
  assert.equal(r.json.data.added, 0);
  assert.equal(r.json.data.skipped, 1);

  // empty selection rejected
  r = await call(ctx, 'POST', '/api/feishu/import', { items: [] });
  assert.equal(r.status, 400);

  // fetch failure during import keeps the node and reports the error
  const noContentUrl = 'https://x.feishu.cn/docx/MissingDocZZ77';
  r = await call(ctx, 'POST', '/api/feishu/import', { items: [{ title: '没正文', url: noContentUrl }] });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.results[0].ok, false);
  assert.equal(r.json.data.results[0].created, true);
  assert.ok(r.json.data.results[0].nodeId);

  // auth missing on picker endpoints -> 401 AUTH_REQUIRED
  const state2 = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  state2.authMissing = true;
  fs.writeFileSync(env.stateFile, JSON.stringify(state2), 'utf8');
  r = await call(ctx, 'GET', '/api/feishu/search?q=abc&scope=all');
  assert.equal(r.status, 401, r.raw);
  assert.equal(r.json.error.code, 'AUTH_REQUIRED');
  assert.match(r.json.error.hint, /lark-cli auth login/);
  r = await call(ctx, 'GET', '/api/feishu/browse?source=drive');
  assert.equal(r.status, 401, r.raw);
});

test('host: auth status + in-plugin device-flow login routes', async (t) => {
  const env = setupEnv();
  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  t.after(() => { for (const dispose of ctx._disposers) { try { dispose(); } catch { /* ignore */ } } });
  apply(ctx, { dataDir: env.dataDir });

  // initial status: user identity missing, bot ready
  let r = await call(ctx, 'GET', '/api/auth/status');
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.userReady, false);
  assert.equal(r.json.data.botReady, true);

  // start device flow -> verification URL + device code, nothing stored in plugin data yet
  r = await call(ctx, 'POST', '/api/auth/login/start', {});
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.deviceCode, 'fake_device_code_123');
  assert.match(r.json.data.verificationUrl, /accounts\.feishu\.cn\/oauth\/v1\/device\/verify/);
  assert.equal(r.json.data.expiresIn, 600);
  const stateFile = env.stateFile;
  let state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  assert.equal(state.userReady, undefined);

  // completing before browser confirmation -> 428 AUTH_PENDING, modal stays usable
  state.authCompleteFail = true;
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  r = await call(ctx, 'POST', '/api/auth/login/complete', { deviceCode: 'fake_device_code_123' });
  assert.equal(r.status, 428, r.raw);
  assert.equal(r.json.error.code, 'AUTH_PENDING');

  // invalid device code -> AUTH_EXPIRED (link/code invalid)
  r = await call(ctx, 'POST', '/api/auth/login/complete', { deviceCode: 'wrong-code' });
  assert.equal(r.status, 401, r.raw);
  assert.equal(r.json.error.code, 'AUTH_EXPIRED');

  // completing after confirmation succeeds and flips auth status to ready
  state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  delete state.authCompleteFail;
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  r = await call(ctx, 'POST', '/api/auth/login/complete', { deviceCode: 'fake_device_code_123' });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.status.userReady, true);

  r = await call(ctx, 'GET', '/api/auth/status');
  assert.equal(r.status, 200);
  assert.equal(r.json.data.userReady, true);

  // start failure maps to an API error with message
  state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  state.authStartFail = true;
  fs.writeFileSync(stateFile, JSON.stringify(state), 'utf8');
  r = await call(ctx, 'POST', '/api/auth/login/start', {});
  assert.ok(r.status >= 400, `expected error status, got ${r.status}`);
  assert.equal(r.json.ok, false);
  assert.match(r.json.error.message, /device flow start failed|发起飞书授权失败/);

  // missing deviceCode -> 400
  r = await call(ctx, 'POST', '/api/auth/login/complete', {});
  assert.equal(r.status, 400);
});

test('host: mirror paths, mirrorRoot setting and lark_doc draft-only tool', async () => {
  const env = setupEnv();
  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  apply(ctx, { dataDir: env.dataDir });

  let r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '镜像文档', url: env.docUrl });
  assert.equal(r.status, 200, r.raw);
  const node = r.json.data.node;
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: node.id });
  assert.equal(r.status, 200, r.raw);
  const mirrorPath = r.json.data.doc.mirrorPath;
  assert.ok(mirrorPath.endsWith('.xml'), mirrorPath);
  assert.equal(fs.readFileSync(mirrorPath, 'utf8'), '<title>测试文档</title>\n<p>第一版</p>');

  // settings GET includes default mirrorRoot; POST switches root and rebuilds mirror
  r = await call(ctx, 'GET', '/api/settings');
  assert.equal(r.status, 200);
  assert.ok(r.json.data.mirrorRoot.endsWith(path.join('mirror')));
  const newRoot = path.join(env.dir, 'custom-mirror');
  r = await call(ctx, 'POST', '/api/settings', { mirrorRoot: newRoot });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.mirrorRoot, path.resolve(newRoot));

  r = await call(ctx, 'GET', '/api/library');
  assert.equal(r.status, 200);
  assert.equal(r.json.data.mirrorRoot, path.resolve(newRoot));
  const listed = r.json.data.nodes.find((n) => n.id === node.id);
  assert.ok(listed.mirrorPath.startsWith(newRoot), listed.mirrorPath);
  assert.equal(fs.existsSync(listed.mirrorPath), true);

  // model tool is registered
  assert.ok(ctx.tools, 'tools service injected');
  const tool = ctx.tools.list.find((t) => t.name === 'lark_doc');
  assert.ok(tool, 'lark_doc tool registered');
  assert.equal(tool.parameters.type, 'object');
  assert.deepEqual(tool.parameters.required, ['action', 'path']);
  assert.ok(tool.parameters.properties.action.enum.includes('edit'));
  assert.equal(tool.output.schema.type, 'object');

  // tool write -> new model draft version, NOT synced to Feishu
  const res = await tool.execute({ action: 'write', path: listed.mirrorPath, content: '<title>测试文档</title>\n<p>模型改</p>' });
  assert.equal(res.ok, true, res.error || res.message);
  r = await call(ctx, 'GET', `/api/doc?id=${node.id}`);
  assert.equal(r.status, 200);
  const doc = r.json.data.doc;
  assert.equal(doc.content, '<title>测试文档</title>\n<p>模型改</p>');
  assert.equal(doc.versions.length, 2);
  const active = doc.versions.find((v) => v.id === doc.activeVersionId);
  assert.equal(active.source, 'model');
  assert.equal(doc.remote.revisionId, 1);
  assert.equal(doc.remote.lastSyncedAt, null);
  assert.equal(fs.readFileSync(listed.mirrorPath, 'utf8'), '<title>测试文档</title>\n<p>模型改</p>');

  // external edit of mirror file is picked up as another model draft
  fs.writeFileSync(listed.mirrorPath, '<title>测试文档</title>\n<p>直接改文件</p>', 'utf8');
  r = await call(ctx, 'GET', `/api/library`);
  assert.equal(r.status, 200);
  r = await call(ctx, 'GET', `/api/doc?id=${node.id}`);
  assert.equal(r.json.data.doc.content, '<title>测试文档</title>\n<p>直接改文件</p>');
  assert.equal(r.json.data.doc.versions.length, 3);

  for (const dispose of ctx._disposers) dispose();
});

test('host: external mirror edit is imported by the mirror watcher without any API call', async () => {
  const env = setupEnv();
  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  apply(ctx, { dataDir: env.dataDir });

  let r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '监听测试', url: env.docUrl });
  assert.equal(r.status, 200, r.raw);
  const node = r.json.data.node;
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: node.id });
  assert.equal(r.status, 200, r.raw);
  const mirrorPath = r.json.data.doc.mirrorPath;
  const docFile = path.join(env.dataDir, 'docs', `${node.id}.json`);
  const before = JSON.parse(fs.readFileSync(docFile, 'utf8')).versions.length;

  // Simulate the model editing the mirror .xml directly with a file tool.
  fs.writeFileSync(mirrorPath, '<title>监听测试</title>\n<p>外部监听导入</p>', 'utf8');

  let doc = null;
  const deadline = Date.now() + 4000;
  while (Date.now() < deadline) {
    await new Promise((res) => setTimeout(res, 100));
    try { doc = JSON.parse(fs.readFileSync(docFile, 'utf8')); } catch { continue; }
    if (doc.versions.length > before) break;
  }
  assert.ok(doc && doc.versions.length > before, 'watcher did not import the external edit in time');
  const active = doc.versions.find((v) => v.id === doc.activeVersionId);
  assert.equal(active.source, 'model');
  assert.equal(active.content, '<title>监听测试</title>\n<p>外部监听导入</p>');

  for (const dispose of ctx._disposers) dispose();
});

test('host: sheet link load, CSV mirror realtime draft, diff sync and conflict guard', async (t) => {
  const env = setupEnv();
  const sheetUrl = 'https://x.feishu.cn/sheets/SheetTokenAAAA11';
  const wikiSheetUrl = 'https://x.feishu.cn/wiki/WikiSheetBBBB22';
  const state = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  state.sheets = {
    [sheetUrl]: {
      revision: 5, title: '工时表',
      sheets: [
        { sheet_id: 's1', title: 'Sheet1', row_count: 20, column_count: 10, rows: [['姓名', '工时'], ['张三', '40'], ['李四', '36']] },
        { sheet_id: 's2', title: '说明', row_count: 10, column_count: 5, rows: [['备注'], ['测试表']] },
      ],
    },
    [wikiSheetUrl]: {
      revision: 2, title: '知识库表格',
      sheets: [{ sheet_id: 'ws1', title: '数据', row_count: 10, column_count: 5, rows: [['k', 'v'], ['a', '1']] }],
    },
  };
  fs.writeFileSync(env.stateFile, JSON.stringify(state), 'utf8');

  const { apply } = await import('../lib/index.js');
  const ctx = createMockCtx();
  t.after(() => { for (const dispose of ctx._disposers) { try { dispose(); } catch { /* ignore */ } } });
  apply(ctx, { dataDir: env.dataDir });

  // 1) Direct /sheets/ link: refresh pulls snapshot + writes CSV mirror files.
  let r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '工时表', url: sheetUrl });
  assert.equal(r.status, 200, r.raw);
  const node = r.json.data.node;
  assert.equal(node.kind, 'sheet');
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: node.id });
  assert.equal(r.status, 200, r.raw);
  let dv = r.json.data.doc;
  assert.equal(dv.format, 'sheet');
  assert.equal(dv.remote.revisionId, 5);
  assert.equal(dv.sheetDirty, false);
  const snap = JSON.parse(dv.content);
  assert.equal(snap.sheets.length, 2);
  assert.deepEqual(snap.sheets[0].rows[1], ['张三', '40']);
  const sheetDir = dv.mirrorPath;
  assert.ok(/\.sheets$/.test(sheetDir));
  const csv1 = path.join(sheetDir, 'Sheet1.csv');
  const csv2 = path.join(sheetDir, '说明.csv');
  assert.equal(fs.readFileSync(csv1, 'utf8'), '姓名,工时\n张三,40\n李四,36\n');
  assert.equal(fs.readFileSync(csv2, 'utf8'), '备注\n测试表\n');

  // 2) External CSV edit -> mirror sync imports a model draft (old version kept), preview content updates.
  fs.writeFileSync(csv1, '姓名,工时\n张三,44\n李四,36\n王五,20\n', 'utf8');
  r = await call(ctx, 'GET', `/api/doc?id=${node.id}`);
  assert.equal(r.status, 200, r.raw);
  dv = r.json.data.doc;
  assert.equal(dv.format, 'sheet');
  assert.equal(dv.sheetDirty, true);
  assert.equal(dv.versions.length, 2);
  const modelVer = dv.versions[1];
  assert.equal(modelVer.source, 'model');
  assert.match(modelVer.label, /CSV 镜像草稿/);
  assert.deepEqual(JSON.parse(dv.content).sheets[0].rows, [['姓名', '工时'], ['张三', '44'], ['李四', '36'], ['王五', '20']]);

  // 3) Manual sync writes only changed cells (no whole-sheet overwrite), bumps revision + baseline.
  r = await call(ctx, 'POST', '/api/doc/sync', { id: node.id });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.sync.changedCells, 3);
  assert.equal(r.json.data.sync.revisionId, 6);
  assert.equal(r.json.data.doc.sheetDirty, false);
  const afterSync = JSON.parse(fs.readFileSync(env.stateFile, 'utf8')).sheets[sheetUrl];
  assert.equal(afterSync.revision, 6);
  assert.deepEqual(afterSync.writes.map((w) => w.range), ['B2', 'A4:B4']);
  assert.deepEqual(afterSync.sheets[0].rows, [['姓名', '工时'], ['张三', '44'], ['李四', '36'], ['王五', '20']]);
  assert.equal(afterSync.sheets[1].rows[0][0], '备注');

  // 4) Nothing changed -> no write, revision stays.
  r = await call(ctx, 'POST', '/api/doc/sync', { id: node.id });
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.sync.changedCells, 0);
  assert.equal(r.json.data.sync.revisionId, 6);

  // 5) Remote edited elsewhere -> 409 conflict, no write applied.
  const st = JSON.parse(fs.readFileSync(env.stateFile, 'utf8'));
  st.sheets[sheetUrl].revision = 9;
  fs.writeFileSync(env.stateFile, JSON.stringify(st), 'utf8');
  fs.writeFileSync(csv1, '姓名,工时\n张三,50\n李四,36\n王五,20\n', 'utf8');
  await call(ctx, 'GET', `/api/doc?id=${node.id}`);   // import CSV -> local draft
  r = await call(ctx, 'POST', '/api/doc/sync', { id: node.id });
  assert.equal(r.status, 409, r.raw);
  assert.equal(r.json.error.code, 'REVISION_CONFLICT');
  assert.equal(JSON.parse(fs.readFileSync(env.stateFile, 'utf8')).sheets[sheetUrl].sheets[0].rows[1][1], '44');

  // 6) Wiki link whose underlying object is a sheet: docs +fetch fails, falls back to sheets.
  r = await call(ctx, 'POST', '/api/library/node', { type: 'doc', title: '知识库表格', url: wikiSheetUrl });
  assert.equal(r.status, 200, r.raw);
  const wikiNode = r.json.data.node;
  assert.equal(wikiNode.kind, 'wiki');
  r = await call(ctx, 'POST', '/api/doc/refresh', { id: wikiNode.id });
  assert.equal(r.status, 200, r.raw);
  dv = r.json.data.doc;
  assert.equal(dv.format, 'sheet');
  assert.equal(dv.remote.revisionId, 2);
  assert.deepEqual(JSON.parse(dv.content).sheets[0].rows[1], ['a', '1']);

  // 7) Import API accepts a sheet item and fetches it.
  r = await call(ctx, 'POST', '/api/feishu/import', { items: [{ title: '导入表格', url: 'https://x.feishu.cn/sheets/ImportSheetCC33' }] });
  // not present in fake state -> created but fetch failed, node kept
  assert.equal(r.status, 200, r.raw);
  assert.equal(r.json.data.results[0].created, true);
  assert.equal(r.json.data.results[0].fetched, false);
});
