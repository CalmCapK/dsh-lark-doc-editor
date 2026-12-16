import test from 'node:test';
import assert from 'node:assert/strict';
import { docJsonToMarkdown, buildQuote, buildQuotePayload } from '../src/shared/markdown.js';
import { resizeTableNode, createTableNode, tableSize } from '../src/shared/table.js';

test('docJsonToMarkdown preserves a table', () => {
  const doc = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: '场景说明' }] },
    { type: 'table', content: [
      { type: 'tableRow', content: [
        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '场景' }] }] },
        { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: '动作' }] }] },
      ] },
      { type: 'tableRow', content: [
        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '唤醒' }] }] },
        { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: '写入记忆' }] }] },
      ] },
    ] },
  ] };
  const md = docJsonToMarkdown(doc);
  assert.match(md, /场景说明/);
  assert.match(md, /\| 场景 \| 动作 \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| 唤醒 \| 写入记忆 \|/);
});

test('docJsonToMarkdown preserves headings, lists and inline marks', () => {
  const doc = { type: 'doc', content: [
    { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '标题' }] },
    { type: 'bulletList', content: [{ type: 'listItem', content: [
      { type: 'paragraph', content: [
        { type: 'text', text: '粗' , marks: [{ type: 'bold' }] },
        { type: 'text', text: '和' },
        { type: 'text', text: '链', marks: [{ type: 'link', attrs: { href: 'https://x.test' } }] },
      ] },
    ] }] },
    { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'const a = 1' }] },
  ] };
  const md = docJsonToMarkdown(doc);
  assert.match(md, /^## 标题/m);
  assert.match(md, /- \*\*粗\*\*和\[链\]\(https:\/\/x\.test\)/);
  assert.match(md, /```js\nconst a = 1\n```/);
});

test('buildQuote produces typora-like header with quoted table lines', () => {
  const q = buildQuote({ title: '随心记策略', sourceId: 'docToken123', markdown: '| 场景 | 动作 |\n| --- | --- |\n| 唤醒 | 写入 |', startBlock: 30, endBlock: 36 });
  assert.match(q, /只读引用：飞书文档《随心记策略》 · 第 30–36 段/);
  assert.match(q, /【飞书引用 docToken123】/);
  assert.match(q, /> \| 场景 \| 动作 \|/);
});

test('buildQuotePayload gives raw native-quote text + summary and keeps > fallback', () => {
  const payload = buildQuotePayload({
    title: '山东省地方',
    sourceId: 'Jij9djcProPWEax3nzdc323gnk8',
    mirrorPath: 'D:\\mirror\\山东省地方-abc.xml',
    startBlock: 5,
    endBlock: 7,
    markdown: '# 山东省地方\n山东省位于中国东部沿海。\n\n### 是',
  });
  // Native quote text must NOT be markdown `>` lines, otherwise `#` breaks the quote styling.
  assert.ok(payload.text.startsWith('只读引用：D:\\mirror\\山东省地方-abc.xml · 第 5–7 段 【飞书引用 Jij9djcProPWEax3nzdc323gnk8】\n\n# 山东省地方'));
  assert.ok(!payload.text.includes('\n>'));
  assert.equal(payload.summary.label, 'mirror/山东省地方-abc.xml · 第 5–7 段');
  assert.equal(payload.summary.title, '# 山东省地方');
  assert.match(payload.summary.detail, /字符/);
  // Legacy fallback still uses `>` lines for hosts without insertQuote.
  assert.match(payload.fallback, /\n> # 山东省地方/);
});

test('createTableNode and resizeTableNode change dimensions and keep content', () => {
  const t = createTableNode(2, 2, true);
  assert.deepEqual(tableSize(t), { rows: 2, cols: 2 });
  // put a value into first cell
  t.content[1].content[0].content[0].content = [{ type: 'text', text: '保留' }];
  const bigger = resizeTableNode(t, 3, 3);
  assert.deepEqual(tableSize(bigger), { rows: 3, cols: 3 });
  assert.equal(bigger.content[1].content[0].content[0].content[0].text, '保留');
  const smaller = resizeTableNode(t, 1, 1);
  assert.deepEqual(tableSize(smaller), { rows: 1, cols: 1 });
});
