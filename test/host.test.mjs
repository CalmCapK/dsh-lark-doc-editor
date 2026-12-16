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
