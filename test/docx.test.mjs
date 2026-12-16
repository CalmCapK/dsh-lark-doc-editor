import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDocx, serializeDocx, docToPlainText, countRawBlocks, emptyDocJson, FEI_TEXT_COLOR_NAMES, FEI_BG_COLOR_NAMES } from '../src/shared/docx.js';

const SAMPLE = `<title>季度总结</title>
<h1>一、概览</h1>
<p>本季度 <b>营收</b> 增长 <em>显著</em>，<u>重点</u> 见 <a href="https://example.com">链接</a>。</p>
<p><span text-color="red" background-color="light-yellow">高风险</span> 与 <span text-color="blue">机会</span>，行内 <code>const x = 1</code>，<del>作废</del>。</p>
<h2>1.1 列表</h2>
<ul><li>项目一</li><li>带 <b>格式</b> 的项目<ul><li>子项 A</li><li>子项 B</li></ul></li></ul>
<ol><li>第一</li><li>第二</li></ol>
<checkbox done="true">已完成事项</checkbox>
<checkbox done="false">未完成 <code>todo</code></checkbox>
<blockquote><p>引用一段话</p></blockquote>
<hr/>
<pre lang="python" caption="示例"><code>def f():
    return "a &amp; b"</code></pre>
<callout emoji="⚠️" background-color="light-red" border-color="red" text-color="red"><p>注意 <b>加粗</b> <span text-color="blue">蓝色</span></p><ul><li>项一</li></ul></callout>
<table><thead><tr><th><p>列A</p></th><th><p>列B</p></th></tr></thead><tbody><tr><td><p>1</p></td><td><p>2</p></td></tr><tr><td><p>3</p></td><td><p>4</p></td></tr></tbody></table>
`;

test('parse sample doc title and block types', () => {
  const { title, doc, warnings } = parseDocx(SAMPLE);
  assert.equal(title, '季度总结');
  assert.deepEqual(warnings, []);
  const types = doc.content.map((n) => n.type);
  assert.deepEqual(types, [
    'heading', 'paragraph', 'paragraph', 'heading', 'bulletList', 'orderedList',
    'feiCheckbox', 'feiCheckbox', 'blockquote', 'horizontalRule', 'codeBlock',
    'callout', 'table',
  ]);
});

test('inline marks parsed', () => {
  const { doc } = parseDocx(SAMPLE);
  const p1 = doc.content[1];
  const bold = p1.content.find((n) => n.marks?.some((m) => m.type === 'bold'));
  assert.equal(bold.text, '营收');
  const em = p1.content.find((n) => n.marks?.some((m) => m.type === 'italic'));
  assert.equal(em.text, '显著');
  const link = p1.content.find((n) => n.marks?.some((m) => m.type === 'link'));
  assert.equal(link.marks.find((m) => m.type === 'link').attrs.href, 'https://example.com');
  const p2 = doc.content[2];
  const colored = p2.content.find((n) => n.text === '高风险');
  assert.deepEqual(colored.marks.map((m) => m.type).sort(), ['feiBgColor', 'feiTextColor']);
  assert.equal(colored.marks.find((m) => m.type === 'feiTextColor').attrs.color, 'red');
  assert.equal(colored.marks.find((m) => m.type === 'feiBgColor').attrs.bg, 'light-yellow');
  const code = p2.content.find((n) => n.marks?.some((m) => m.type === 'code'));
  assert.equal(code.text, 'const x = 1');
});

test('round trip is stable (parse -> serialize -> parse)', () => {
  const first = parseDocx(SAMPLE);
  const xml = serializeDocx(first.title, first.doc);
  const second = parseDocx(xml);
  assert.equal(second.title, first.title);
  assert.deepEqual(second.doc, first.doc);
  // second serialization equals first serialization
  assert.equal(serializeDocx(second.title, second.doc), xml);
  // sample generated xml keeps key constructs
  assert.match(xml, /<title>季度总结<\/title>/);
  assert.match(xml, /<span text-color="red" background-color="light-yellow">高风险<\/span>/);
  assert.match(xml, /<checkbox done="true">已完成事项<\/checkbox>/);
  assert.match(xml, /<callout emoji="⚠️" background-color="light-red" border-color="red" text-color="red">/);
  assert.match(xml, /<pre lang="python" caption="示例"><code>/);
  assert.match(xml, /<table><thead><tr><th><p>列A<\/p><\/th>/);
});

test('nested list round trip', () => {
  const { doc } = parseDocx(SAMPLE);
  const ul = doc.content[4];
  assert.equal(ul.type, 'bulletList');
  assert.equal(ul.content.length, 2);
  const nested = ul.content[1].content.find((c) => c.type === 'bulletList');
  assert.ok(nested);
  assert.equal(nested.content.length, 2);
  const xml = serializeDocx('t', doc);
  assert.match(xml, /<li>带 <b>格式<\/b> 的项目<ul><li>子项 A<\/li><li>子项 B<\/li><\/ul><\/li>/);
});

test('unknown blocks and inline atoms are preserved verbatim', () => {
  const xml = `<title>混合文档</title>
<p>前文 <cite type="user" user-id="ou_1"/> 后文 <latex>E = mc^2</latex></p>
<img src="img_token_1" width="500"/>
<whiteboard type="mermaid">graph TD; A--&gt;B;</whiteboard>
<grid><column width-ratio="0.5"><p>左栏</p></column><column width-ratio="0.5"><p>右栏</p></column></grid>
<p>结尾</p>`;
  const parsed = parseDocx(xml);
  assert.equal(parsed.title, '混合文档');
  assert.equal(countRawBlocks(parsed.doc), 5);
  const types = parsed.doc.content.map((n) => n.type);
  assert.deepEqual(types, ['paragraph', 'rawBlock', 'rawBlock', 'rawBlock', 'paragraph']);
  const out = serializeDocx(parsed.title, parsed.doc);
  assert.match(out, /<img src="img_token_1" width="500"\/>/);
  assert.match(out, /<whiteboard type="mermaid">graph TD; A--&gt;B;<\/whiteboard>/);
  assert.match(out, /<grid><column width-ratio="0.5"><p>左栏<\/p><\/column><column width-ratio="0.5"><p>右栏<\/p><\/column><\/grid>/);
  assert.match(out, /<cite type="user" user-id="ou_1"\/>/);
  assert.match(out, /<latex>E = mc\^2<\/latex>/);
  // reparse gives identical doc
  assert.deepEqual(parseDocx(out).doc, parsed.doc);
});

test('entities and escaping in text and attrs', () => {
  const xml = '<title>A &amp; B &lt;2026&gt;</title>\n<p>1 &lt; 2 &amp; 3 &gt; 2 &quot;q&quot;</p>';
  const parsed = parseDocx(xml);
  assert.equal(parsed.title, 'A & B <2026>');
  assert.equal(parsed.doc.content[0].content[0].text, '1 < 2 & 3 > 2 "q"');
  const out = serializeDocx(parsed.title, parsed.doc);
  assert.match(out, /<title>A &amp; B &lt;2026&gt;<\/title>/);
  assert.match(out, /<p>1 &lt; 2 &amp; 3 &gt; 2 "q"<\/p>/);
});

test('empty and minimal inputs', () => {
  const empty = parseDocx('');
  assert.equal(empty.title, '');
  assert.deepEqual(empty.doc, emptyDocJson());
  const paragraphOnly = parseDocx('<p></p>');
  assert.deepEqual(paragraphOnly.doc.content, [{ type: 'paragraph' }]);
  assert.equal(serializeDocx('', { type: 'doc', content: [] }), '<title></title>');
  const heading7 = parseDocx('<h7>深层</h7>');
  assert.equal(heading7.doc.content[0].attrs.level, 6);
});

test('hard breaks and multiline code', () => {
  const parsed = parseDocx('<title>t</title><p>a<br/>b</p><pre><code>line1\nline2</code></pre>');
  assert.equal(parsed.doc.content[0].content[1].type, 'hardBreak');
  assert.equal(parsed.doc.content[1].content[0].text, 'line1\nline2');
  const out = serializeDocx('t', parsed.doc);
  assert.match(out, /<p>a<br\/>b<\/p>/);
  assert.match(out, /<pre><code>line1\nline2<\/code><\/pre>/);
});

test('plain text projection and color palettes', () => {
  const { doc } = parseDocx(SAMPLE);
  const text = docToPlainText(doc);
  assert.match(text, /营收/);
  assert.match(text, /列A/);
  assert.equal(FEI_TEXT_COLOR_NAMES.length, 7);
  assert.ok(FEI_BG_COLOR_NAMES.includes('light-yellow'));
  assert.ok(FEI_BG_COLOR_NAMES.includes('medium-gray'));
});

test('pm json -> xml for custom nodes (inserted from editor)', () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: '小标题' }] },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: '红底', marks: [{ type: 'feiBgColor', attrs: { bg: 'light-red' } }, { type: 'feiTextColor', attrs: { color: 'red' } }, { type: 'bold' }] },
          { type: 'hardBreak' },
          { type: 'rawInline', attrs: { xml: '<cite type="doc" doc-id="doccn123"/>', tag: 'cite', preview: '' } },
          { type: 'text', text: '尾' },
        ],
      },
      { type: 'callout', attrs: { emoji: '💡', backgroundColor: 'light-blue', borderColor: 'blue', textColor: null }, content: [{ type: 'paragraph', content: [{ type: 'text', text: '提示' }] }] },
      { type: 'feiCheckbox', attrs: { done: true }, content: [{ type: 'text', text: '完成' }] },
      { type: 'table', content: [
        { type: 'tableRow', content: [{ type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H1' }] }] }, { type: 'tableHeader', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'H2' }] }] }] },
        { type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c1' }] }] }, { type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'c2' }] }] }] },
      ] },
      { type: 'rawBlock', attrs: { xml: '<img src="tok"/>', tag: 'img' } },
    ],
  };
  const out = serializeDocx('生成', doc);
  assert.match(out, /<h2>小标题<\/h2>/);
  assert.match(out, /<b><span text-color="red" background-color="light-red">红底<\/span><\/b><br\/><cite type="doc" doc-id="doccn123"\/>尾/);
  assert.match(out, /<callout emoji="💡" background-color="light-blue" border-color="blue"><p>提示<\/p><\/callout>/);
  assert.match(out, /<checkbox done="true">完成<\/checkbox>/);
  assert.match(out, /<table><thead><tr><th><p>H1<\/p><\/th><th><p>H2<\/p><\/th><\/tr><\/thead><tbody><tr><td><p>c1<\/p><\/td><td><p>c2<\/p><\/td><\/tr><\/tbody><\/table>/);
  assert.match(out, /<img src="tok"\/>/);
  // stable after reparse
  const reparsed = parseDocx(out);
  assert.equal(serializeDocx(reparsed.title, reparsed.doc), out);
});
