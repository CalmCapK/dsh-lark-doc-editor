import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.js';
import { syncMirror, absPathForNode, findDocByMirrorPath, relPathForNode, sanitizeName } from '../lib/mirror.js';
import { createDocToolDefinition } from '../lib/tool.js';

const URL_A = 'https://x.feishu.cn/docx/DocTokenAAAA11';
const DOC_V1 = '<title>老标题</title>\n<p>第一版内容</p>';
const DOC_V2 = '<title>老标题</title>\n<p>第二版内容</p>';
const DOC_MODEL = '<title>老标题</title>\n<p>模型改后的内容</p>';

function tmpDir(prefix = 'lde-mirror-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function setupLibrary() {
  const dataDir = path.join(tmpDir(), 'data');
  const store = new Store(dataDir);
  const folder = store.createNode({ type: 'folder', title: '产品文档' });
  const sub = store.createNode({ type: 'folder', title: '需求', parentId: folder.id });
  const doc = store.createNode({ type: 'doc', title: '随心记策略', url: URL_A, parentId: sub.id });
  store.applyRemote({ docId: doc.id, content: DOC_V1, revisionId: '1' });
  return { store, dataDir, folder, sub, doc };
}

test('sanitizeName strips illegal windows chars and trailing dots', () => {
  assert.equal(sanitizeName('a:b/c*d?'), 'a_b_c_d_');
  assert.equal(sanitizeName('  标题... '), '标题');
  assert.equal(sanitizeName(''), '未命名');
  assert.equal(sanitizeName('CON'), '_CON');
});

test('syncMirror builds nested tree with 标题-id.xml files and default root', () => {
  const { store, doc, folder, sub } = setupLibrary();
  const result = syncMirror(store);
  assert.equal(result.root, path.join(store.dir, 'mirror'));
  const rel = relPathForNode(store, doc);
  assert.equal(rel, `产品文档/需求/随心记策略-${doc.id}.xml`);
  assert.ok(folder && sub);
  const abs = absPathForNode(store, doc).abs;
  assert.equal(fs.readFileSync(abs, 'utf8'), DOC_V1);
  assert.ok(fs.statSync(path.join(store.getMirrorRoot(), '产品文档', '需求')).isDirectory());
});

test('mirror follows rename, move and delete; content updates with new versions', () => {
  const { store, doc, folder, sub } = setupLibrary();
  syncMirror(store);
  const oldAbs = absPathForNode(store, doc).abs;
  assert.ok(fs.existsSync(oldAbs));

  // save draft -> mirror content updates
  store.appendVersion(doc.id, { content: DOC_V2, label: '保存草稿', source: 'manual' });
  syncMirror(store);
  assert.equal(fs.readFileSync(oldAbs, 'utf8'), DOC_V2);

  // rename doc -> old file removed, new file created
  store.updateNode(doc.id, { title: '新标题' });
  syncMirror(store);
  const renamedAbs = absPathForNode(store, doc).abs;
  assert.notEqual(renamedAbs, oldAbs);
  assert.equal(fs.existsSync(oldAbs), false);
  assert.equal(fs.readFileSync(renamedAbs, 'utf8'), DOC_V2);

  // move doc to root -> nested copy removed
  store.updateNode(doc.id, { parentId: null });
  syncMirror(store);
  assert.equal(fs.existsSync(renamedAbs), false);
  const rootAbs = absPathForNode(store, doc).abs;
  assert.equal(path.dirname(rootAbs), store.getMirrorRoot());
  assert.ok(fs.existsSync(rootAbs));

  // delete doc -> mirror file removed
  store.deleteNode(doc.id);
  syncMirror(store);
  assert.equal(fs.existsSync(rootAbs), false);
});

test('mirror root is configurable and old root is left alone', () => {
  const { store, doc } = setupLibrary();
  const customRoot = path.join(tmpDir(), 'my-mirror');
  store.updateSettings({ mirrorRoot: customRoot });
  assert.equal(store.getSettings().mirrorRoot, path.resolve(customRoot));
  syncMirror(store);
  assert.equal(fs.readFileSync(absPathForNode(store, doc).abs, 'utf8'), DOC_V1);
  assert.ok(fs.existsSync(path.join(customRoot, '产品文档')));
  store.updateSettings({ mirrorRoot: '' });
  assert.equal(store.getSettings().mirrorRoot, path.join(store.dir, 'mirror'));
});

test('external edits to the mirror file are imported as model draft versions', () => {
  const { store, doc } = setupLibrary();
  syncMirror(store);
  const abs = absPathForNode(store, doc).abs;
  fs.writeFileSync(abs, DOC_MODEL, 'utf8');
  const imported = [];
  syncMirror(store, { onDocUpdated: (id) => imported.push(id) });
  assert.deepEqual(imported, [doc.id]);
  const fresh = store.readDoc(doc.id);
  const active = fresh.versions.find((v) => v.id === fresh.activeVersionId);
  assert.equal(active.content, DOC_MODEL);
  assert.equal(active.source, 'model');
  // second sync does not duplicate a version
  const before = fresh.versions.length;
  syncMirror(store);
  assert.equal(store.readDoc(doc.id).versions.length, before);
});

test('lark_doc tool read/write/edit generates model drafts only', async () => {
  const { store, doc } = setupLibrary();
  syncMirror(store);
  const docUpdated = [];
  const tool = createDocToolDefinition({ store, syncMirrorNow: () => syncMirror(store), broadcast: (e) => docUpdated.push(e) });
  const found = findDocByMirrorPath(store, absPathForNode(store, doc).abs);
  assert.equal(found.node.id, doc.id);

  // read
  let r = await tool.execute({ action: 'read', path: found.abs });
  assert.equal(r.ok, true);
  assert.equal(r.content, DOC_V1);

  // edit (unique oldString)
  r = await tool.execute({ action: 'edit', path: found.abs, oldString: '<p>第一版内容</p>', newString: '<p>编辑后</p>' });
  assert.equal(r.ok, true, r.error);
  let fresh = store.readDoc(doc.id);
  let active = fresh.versions.find((v) => v.id === fresh.activeVersionId);
  assert.equal(active.content, '<title>老标题</title>\n<p>编辑后</p>');
  assert.equal(active.source, 'model');
  assert.equal(fs.readFileSync(found.abs, 'utf8'), active.content);
  assert.equal(fresh.remote.revisionId, '1'); // remote untouched — no sync to Feishu
  assert.equal(docUpdated.at(-1).source, 'model');

  // write full DocxXML
  r = await tool.execute({ action: 'write', path: found.abs, content: DOC_MODEL });
  assert.equal(r.ok, true, r.error);
  fresh = store.readDoc(doc.id);
  active = fresh.versions.find((v) => v.id === fresh.activeVersionId);
  assert.equal(active.content, DOC_MODEL);
  assert.equal(fresh.remote.lastSyncedAt, null);

  // edit errors: missing / ambiguous oldString
  r = await tool.execute({ action: 'edit', path: found.abs, oldString: '<p>不存在</p>', newString: 'x' });
  assert.equal(r.ok, false);
  r = await tool.execute({ action: 'edit', path: found.abs, oldString: '<title>老标题</title>', newString: '<title>x</title>' });
  assert.equal(r.ok, true); // unique
  // unknown path
  r = await tool.execute({ action: 'read', path: path.join(store.getMirrorRoot(), 'nope.xml') });
  assert.equal(r.ok, false);
  // ambiguous oldString
  fs.writeFileSync(found.abs, '<title>t</title><p>aa</p><p>aa</p>', 'utf8');
  r = await tool.execute({ action: 'edit', path: found.abs, oldString: 'aa', newString: 'bb' });
  assert.equal(r.ok, false);
});
