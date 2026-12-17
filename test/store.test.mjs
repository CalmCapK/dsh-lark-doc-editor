import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store, parseDocRef, CodedError } from '../lib/store.js';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lde-store-'));
}

test('parseDocRef accepts docx/wiki urls, docx:// and bare tokens', () => {
  assert.deepEqual(parseDocRef('https://abc.feishu.cn/docx/AbCdEfGh123456'), {
    url: 'https://abc.feishu.cn/docx/AbCdEfGh123456', token: 'AbCdEfGh123456', kind: 'docx',
  });
  assert.equal(parseDocRef('https://abc.feishu.cn/wiki/WikiToken12345?from=x').kind, 'wiki');
  assert.equal(parseDocRef('docx://AbCdEfGh123456').token, 'AbCdEfGh123456');
  assert.equal(parseDocRef('AbCdEfGh123456').kind, 'docx');
  assert.throws(() => parseDocRef(''), (e) => e instanceof CodedError && e.code === 'INVALID_URL');
  assert.throws(() => parseDocRef('not a url at all'), (e) => e instanceof CodedError && e.code === 'INVALID_URL');
  assert.equal(parseDocRef('https://abc.feishu.cn/sheets/ShtToken123456').kind, 'sheet');
  assert.equal(parseDocRef('https://abc.feishu.cn/sheets/ShtToken123456').token, 'ShtToken123456');
  assert.throws(() => parseDocRef('https://abc.feishu.cn/base/BaseToken123456'), (e) => e.code === 'UNSUPPORTED_LINK');
});

test('library tree CRUD and cascade delete', () => {
  const store = new Store(tmpDir());
  const folder = store.createNode({ type: 'folder', title: '产品文档' });
  const child = store.createNode({ type: 'folder', title: '周报', parentId: folder.id });
  const docA = store.createNode({ type: 'doc', title: '需求草案', url: 'https://x.feishu.cn/docx/DocTokenAAAA11', parentId: child.id });
  const docB = store.createNode({ type: 'doc', title: '', url: 'docx://DocTokenBBBB22', parentId: folder.id });
  assert.equal(docB.title, '未命名文档');
  assert.equal(docB.token, 'DocTokenBBBB22');
  assert.equal(store.listNodes().length, 4);
  assert.ok(store.readDoc(docA.id));
  assert.deepEqual(store.readDoc(docA.id).versions, []);

  const renamed = store.updateNode(docA.id, { title: '需求草案 v2' });
  assert.equal(renamed.title, '需求草案 v2');

  // cannot move a folder into its own descendant
  assert.throws(() => store.updateNode(folder.id, { parentId: child.id }), (e) => e.code === 'BAD_REQUEST');
  // cannot put a doc under a doc
  assert.throws(() => store.createNode({ type: 'folder', title: 'x', parentId: docA.id }), (e) => e.code === 'BAD_REQUEST');

  const removed = store.deleteNode(folder.id);
  assert.equal(removed.removed.length, 4);
  assert.ok(removed.removedDocs.includes(docA.id));
  assert.equal(store.listNodes().length, 0);
  assert.equal(store.readDoc(docA.id), null);
});

test('versions: append dedupe, activate, delete, cleanup', () => {
  const store = new Store(tmpDir());
  const node = store.createNode({ type: 'doc', title: 'T', url: 'AbCdEfGh123456' });
  const r1 = store.appendVersion(node.id, { content: '<title>T</title>\n<p>v1</p>', label: '草稿 1', source: 'manual' });
  assert.equal(r1.created, true);
  const r1b = store.appendVersion(node.id, { content: '<title>T</title>\n<p>v1</p>', label: '重复', source: 'manual' });
  assert.equal(r1b.created, false);
  assert.equal(r1b.version.id, r1.version.id);
  const r2 = store.appendVersion(node.id, { content: '<title>T</title>\n<p>v2</p>', label: '草稿 2', source: 'model' });
  assert.equal(r2.created, true);
  assert.equal(store.readDoc(node.id).versions.length, 2);
  assert.equal(store.readDoc(node.id).activeVersionId, r2.version.id);

  const act = store.activateVersion(node.id, r1.version.id);
  assert.equal(act.doc.activeVersionId, r1.version.id);

  // delete active -> switches to remaining version
  const del = store.deleteVersion(node.id, r1.version.id);
  assert.equal(del.doc.versions.length, 1);
  assert.equal(del.doc.activeVersionId, r2.version.id);
  assert.throws(() => store.deleteVersion(node.id, r2.version.id), (e) => e.code === 'LAST_VERSION');

  store.appendVersion(node.id, { content: '<title>T</title>\n<p>v3</p>', label: '草稿 3', source: 'manual' });
  const cleaned = store.cleanupVersions(node.id);
  assert.equal(cleaned.removedCount, 1);
  assert.equal(cleaned.doc.versions.length, 1);
  assert.equal(cleaned.doc.versions[0].id, store.readDoc(node.id).activeVersionId);
});

test('applyRemote creates initial/remote versions only when content changes', () => {
  const store = new Store(tmpDir());
  const node = store.createNode({ type: 'doc', title: '未命名文档', url: 'AbCdEfGh123456' });
  const a = store.applyRemote({ docId: node.id, content: '<title>真实标题</title>\n<p>hello</p>', revisionId: 5 });
  assert.equal(a.created, true);
  assert.equal(a.version.source, 'initial');
  assert.equal(a.doc.remote.revisionId, 5);
  assert.equal(a.doc.title, '真实标题');

  const same = store.applyRemote({ docId: node.id, content: '<title>真实标题</title>\n<p>hello</p>', revisionId: 5 });
  assert.equal(same.created, false);
  assert.equal(same.doc.versions.length, 1);

  const changed = store.applyRemote({ docId: node.id, content: '<title>真实标题</title>\n<p>hello2</p>', revisionId: 6 });
  assert.equal(changed.created, true);
  assert.equal(changed.version.source, 'remote');
  assert.match(changed.version.label, /rev 6/);
  assert.equal(changed.doc.hero, undefined);
});

test('recordSync updates remote revision and sync timestamp', () => {
  const store = new Store(tmpDir());
  const node = store.createNode({ type: 'doc', title: 'T', url: 'AbCdEfGh123456' });
  store.recordSync(node.id, { revisionId: 9 });
  const doc = store.readDoc(node.id);
  assert.equal(doc.remote.revisionId, 9);
  assert.ok(doc.remote.lastSyncedAt);
});

test('settings presets validation and persistence', () => {
  const dir = tmpDir();
  const store = new Store(dir);
  const initial = store.getSettings().presets;
  assert.ok(initial.length >= 6);
  assert.equal(initial[0].label, '润色');
  const updated = store.updatePresets([
    { id: 'polish', label: '润色', prompt: '润色全文', builtin: true },
    { label: '   ', prompt: 'x' },
    { label: '口语化', prompt: '改成口语风格' },
  ]);
  assert.equal(updated.presets.length, 2);
  assert.equal(updated.presets[1].label, '口语化');
  assert.ok(updated.presets[1].id);
  // reload from disk
  const again = new Store(dir).getSettings();
  assert.deepEqual(again.presets.map((p) => p.label), ['润色', '口语化']);
});
