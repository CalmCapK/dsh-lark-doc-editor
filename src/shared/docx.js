/**
 * Feishu DocxXML <-> ProseMirror JSON engine (pure JS, no DOM/Node deps).
 *
 * Supported editable blocks: title, p, h1-h6, blockquote, hr, pre/code,
 * ul/ol/li, checkbox, callout, table.
 * Supported inline marks: b, em, u, del, code, a, span(text-color / background-color), br.
 * Anything else (img, grid, whiteboard, sheet, cite, latex, button, ...) is
 * preserved verbatim as a raw block / raw inline atom so overwrite sync never
 * drops unknown Feishu content.
 */

export const FEI_TEXT_COLORS = Object.freeze({
  red: '#f54a45',
  orange: '#ff8800',
  yellow: '#e0a800',
  green: '#2ea121',
  blue: '#3370ff',
  purple: '#7f3bf5',
  gray: '#8f959e',
});

export const FEI_BG_COLORS = Object.freeze({
  'light-red': '#fee4e3',
  'light-orange': '#ffeed9',
  'light-yellow': '#fff5cc',
  'light-green': '#e4f7e1',
  'light-blue': '#e1eaff',
  'light-purple': '#f0e6ff',
  'light-gray': '#f0f1f2',
  'medium-gray': '#dee0e3',
});

export const FEI_TEXT_COLOR_NAMES = Object.freeze(Object.keys(FEI_TEXT_COLORS));
export const FEI_BG_COLOR_NAMES = Object.freeze(Object.keys(FEI_BG_COLORS));

export function feiColorHex(name) {
  return FEI_TEXT_COLORS[name] || null;
}

export function feiBgHex(name) {
  if (!name) return 'transparent';
  if (FEI_BG_COLORS[name]) return FEI_BG_COLORS[name];
  if (FEI_TEXT_COLORS[name]) return FEI_TEXT_COLORS[name];
  if (name.startsWith('light-') || name.startsWith('medium-')) {
    const hue = name.replace(/^(light|medium)-/, '');
    if (FEI_TEXT_COLORS[hue]) {
      if (name.startsWith('medium-')) return FEI_TEXT_COLORS[hue];
      return FEI_BG_COLORS['light-' + hue] || '#eef3ff';
    }
  }
  return '#f0f1f2';
}

export function feiEmojiText(emoji) {
  return emoji || '💡';
}

/* ------------------------------------------------------------------ */
/* XML tokenizer / parser                                              */
/* ------------------------------------------------------------------ */

export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (m, e) => {
    if (e === 'amp') return '&';
    if (e === 'lt') return '<';
    if (e === 'gt') return '>';
    if (e === 'quot') return '"';
    if (e === 'apos') return "'";
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      try { return String.fromCodePoint(code); } catch { return m; }
    }
    return m;
  });
}

export function escapeText(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s) {
  return escapeText(s).replace(/"/g, '&quot;');
}

function parseAttrs(text) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(text))) {
    attrs[m[1]] = decodeEntities(m[2] !== undefined ? m[2] : m[3]);
  }
  return attrs;
}

/** Tolerant XML parser returning a tree with source spans (for raw slicing). */
export function parseXml(src) {
  const root = { type: 'element', tag: '#root', attrs: {}, children: [], raw: '' };
  const stack = [root];
  const n = src.length;
  let i = 0;
  const pushText = (text) => {
    if (!text) return;
    const parent = stack[stack.length - 1];
    const last = parent.children[parent.children.length - 1];
    if (last && last.type === 'text') last.text += text;
    else parent.children.push({ type: 'text', text });
  };
  while (i < n) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { pushText(decodeEntities(src.slice(i))); break; }
    if (lt > i) pushText(decodeEntities(src.slice(i, lt)));
    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      if (end < 0) break;
      i = end + 3;
      continue;
    }
    if (src.startsWith('<![CDATA[', lt)) {
      const end = src.indexOf(']]>', lt + 9);
      pushText(src.slice(lt + 9, end < 0 ? n : end));
      i = end < 0 ? n : end + 3;
      continue;
    }
    if (src[lt + 1] === '/' || src[lt + 1] === '!' || src[lt + 1] === '?') {
      const gt = src.indexOf('>', lt);
      if (gt < 0) { pushText('<'); i = lt + 1; continue; }
      if (src[lt + 1] === '/') {
        const name = src.slice(lt + 2, gt).trim().toLowerCase();
        let idx = stack.length - 1;
        while (idx > 0 && stack[idx].tag.toLowerCase() !== name) idx -= 1;
        if (idx > 0) {
          const node = stack[idx];
          node.rawEnd = gt + 1;
          node.raw = src.slice(node.rawStart, node.rawEnd);
          stack.length = idx;
        }
      }
      i = gt + 1;
      continue;
    }
    let j = lt + 1;
    let quote = null;
    while (j < n) {
      const c = src[j];
      if (quote) { if (c === quote) quote = null; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === '>') break;
      j += 1;
    }
    if (j >= n) { pushText('<'); i = lt + 1; continue; }
    const inner = src.slice(lt + 1, j);
    const selfClose = /\/\s*$/.test(inner);
    const body = selfClose ? inner.replace(/\/\s*$/, '') : inner;
    const m = /^([A-Za-z_][\w:.-]*)/.exec(body);
    if (!m) { pushText('<'); i = lt + 1; continue; }
    const tag = m[1];
    const node = { type: 'element', tag, attrs: parseAttrs(body.slice(tag.length)), children: [], rawStart: lt };
    stack[stack.length - 1].children.push(node);
    if (selfClose) {
      node.rawEnd = j + 1;
      node.raw = src.slice(lt, j + 1);
    } else {
      stack.push(node);
    }
    i = j + 1;
  }
  for (let k = stack.length - 1; k > 0; k -= 1) {
    const node = stack[k];
    if (node.raw === undefined) node.raw = src.slice(node.rawStart);
  }
  return root;
}

/* ------------------------------------------------------------------ */
/* Parse: DocxXML -> PM JSON                                           */
/* ------------------------------------------------------------------ */

const INLINE_TAGS = new Set([
  'b', 'strong', 'em', 'i', 'u', 's', 'del', 'strike', 'code', 'a', 'span', 'br',
  'latex', 'img', 'cite', 'time', 'bookmark', 'font', 'sup', 'sub', 'mark', 'small',
]);

// Tags that may appear in a top-level inline run when mixed with plain text.
// Anything else at block level (including img, cite, latex) maps via mapBlock so
// standalone media/resource elements stay top-level raw blocks.
const INLINE_RUN_TAGS = new Set(['b', 'strong', 'em', 'i', 'u', 's', 'del', 'strike', 'code', 'a', 'span', 'br']);

function textOf(node) {
  if (!node) return '';
  if (node.type === 'text') return node.text || '';
  return (node.children || []).map(textOf).join('');
}

function rawOf(node) {
  if (node.raw !== undefined) return node.raw;
  const tag = node.tag || '';
  const attrs = Object.entries(node.attrs || {}).map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('');
  const inner = (node.children || []).map((c) => (c.type === 'text' ? escapeText(c.text) : rawOf(c))).join('');
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function upsertMark(marks, mark) {
  const index = marks.findIndex((m) => m.type === mark.type);
  if (index < 0) return marks.concat([mark]);
  const copy = marks.slice();
  copy[index] = mark;
  return copy;
}

function mergeTextNodes(nodes) {
  const out = [];
  for (const node of nodes) {
    if (!node) continue;
    if (node.type === 'text') {
      if (!node.text) continue;
      if (!node.marks || !node.marks.length) delete node.marks;
      const last = out[out.length - 1];
      if (last && last.type === 'text' && JSON.stringify(last.marks || []) === JSON.stringify(node.marks || [])) {
        last.text += node.text;
        continue;
      }
    }
    out.push(node);
  }
  return out;
}

function previewOf(node) {
  const t = textOf(node).replace(/\s+/g, ' ').trim();
  return t ? t.slice(0, 40) : '';
}

function parseInline(nodes, marks = []) {
  const out = [];
  for (const node of nodes || []) {
    if (node.type === 'text') {
      if (node.text) out.push({ type: 'text', text: node.text, ...(marks.length ? { marks: marks.slice() } : {}) });
      continue;
    }
    const tag = (node.tag || '').toLowerCase();
    const attrs = node.attrs || {};
    const withMark = (mark) => parseInline(node.children, upsertMark(marks, mark));
    switch (tag) {
      case 'b': case 'strong': out.push(...withMark({ type: 'bold' })); break;
      case 'em': case 'i': out.push(...withMark({ type: 'italic' })); break;
      case 'u': out.push(...withMark({ type: 'underline' })); break;
      case 'del': case 's': case 'strike': out.push(...withMark({ type: 'strike' })); break;
      case 'code': out.push(...withMark({ type: 'code' })); break;
      case 'br': out.push({ type: 'hardBreak' }); break;
      case 'a': out.push(...withMark({ type: 'link', attrs: { href: attrs.href || '', ...(attrs['url-type'] ? { urlType: attrs['url-type'] } : {}) } })); break;
      case 'span': {
        let next = marks;
        const color = attrs['text-color'];
        const bg = attrs['background-color'];
        if (color) next = upsertMark(next, { type: 'feiTextColor', attrs: { color } });
        if (bg) next = upsertMark(next, { type: 'feiBgColor', attrs: { bg } });
        out.push(...parseInline(node.children, next));
        break;
      }
      case 'sup': case 'sub': {
        // Preserve as raw inline so the exact tag survives a round trip.
        out.push({ type: 'rawInline', attrs: { xml: rawOf(node), tag: node.tag, preview: previewOf(node) } });
        break;
      }
      default: {
        out.push({ type: 'rawInline', attrs: { xml: rawOf(node), tag: node.tag, preview: previewOf(node) } });
      }
    }
  }
  return mergeTextNodes(out);
}

function rawBlockOf(node) {
  return { type: 'rawBlock', attrs: { xml: rawOf(node), tag: node.tag } };
}

function codeTextOf(children) {
  let text = '';
  for (const child of children || []) {
    if (child.type === 'text') text += child.text;
    else if ((child.tag || '').toLowerCase() === 'br') text += '\n';
    else text += codeTextOf(child.children);
  }
  return text;
}

function codeBlockOf(node) {
  const attrs = node.attrs || {};
  const text = codeTextOf(node.children);
  const language = attrs.lang || attrs.language || null;
  const caption = attrs.caption || null;
  return {
    type: 'codeBlock',
    attrs: { language, caption },
    ...(text ? { content: [{ type: 'text', text }] } : {}),
  };
}

function tableOf(node) {
  const rows = [];
  const addRow = (tr, forceHeader) => {
    const cells = [];
    for (const cell of tr.children || []) {
      if (cell.type !== 'element') continue;
      const tag = cell.tag.toLowerCase();
      if (tag !== 'th' && tag !== 'td') continue;
      let content = parseBlocks(cell.children);
      if (!content.length) content = [{ type: 'paragraph' }];
      const colspan = parseInt(cell.attrs?.colspan, 10);
      const rowspan = parseInt(cell.attrs?.rowspan, 10);
      cells.push({
        type: tag === 'th' || forceHeader ? 'tableHeader' : 'tableCell',
        attrs: {
          colspan: Number.isFinite(colspan) && colspan > 0 ? colspan : 1,
          rowspan: Number.isFinite(rowspan) && rowspan > 0 ? rowspan : 1,
          colwidth: null,
        },
        content,
      });
    }
    if (cells.length) rows.push({ type: 'tableRow', content: cells });
  };
  for (const section of node.children || []) {
    if (section.type !== 'element') continue;
    const tag = section.tag.toLowerCase();
    if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      for (const tr of section.children || []) {
        if (tr.type === 'element' && tr.tag.toLowerCase() === 'tr') addRow(tr, tag === 'thead');
      }
    } else if (tag === 'tr') {
      addRow(section, false);
    }
  }
  if (!rows.length) return null;
  return { type: 'table', content: rows };
}

function listItemOf(li) {
  const content = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const has = buf.some((n) => n.type !== 'text' || (n.text && n.text.trim() !== ''));
    if (has) {
      let a = 0;
      let b = buf.length;
      while (a < b && buf[a].type === 'text' && /^\s*$/.test(buf[a].text)) a += 1;
      while (b > a && buf[b - 1].type === 'text' && /^\s*$/.test(buf[b - 1].text)) b -= 1;
      const inline = parseInline(buf.slice(a, b), []);
      if (inline.length) content.push({ type: 'paragraph', content: inline });
    }
    buf = [];
  };
  for (const child of li.children || []) {
    if (child.type === 'text') { buf.push(child); continue; }
    const tag = (child.tag || '').toLowerCase();
    if (tag === 'ul' || tag === 'ol') {
      flush();
      content.push(...mapBlock(child));
    } else if (INLINE_RUN_TAGS.has(tag)) {
      buf.push(child);
    } else {
      flush();
      content.push(...mapBlock(child));
    }
  }
  flush();
  if (!content.length) content.push({ type: 'paragraph' });
  if (content[0].type !== 'paragraph') content.unshift({ type: 'paragraph' });
  return { type: 'listItem', content };
}

function listItems(children) {
  const items = [];
  for (const child of children || []) {
    if (child.type !== 'element') continue;
    if (child.tag.toLowerCase() === 'li') items.push(listItemOf(child));
  }
  if (!items.length) items.push({ type: 'listItem', content: [{ type: 'paragraph' }] });
  return items;
}

function mapBlock(node) {
  const tag = (node.tag || '').toLowerCase();
  const attrs = node.attrs || {};
  switch (tag) {
    case 'p': {
      const inline = parseInline(node.children, []);
      return [{ type: 'paragraph', ...(inline.length ? { content: inline } : {}) }];
    }
    case 'h1': case 'h2': case 'h3': case 'h4': case 'h5': case 'h6': {
      const level = Number(tag[1]);
      const inline = parseInline(node.children, []);
      return [{ type: 'heading', attrs: { level }, ...(inline.length ? { content: inline } : {}) }];
    }
    case 'h7': case 'h8': case 'h9': {
      const inline = parseInline(node.children, []);
      return [{ type: 'heading', attrs: { level: 6 }, ...(inline.length ? { content: inline } : {}) }];
    }
    case 'blockquote': {
      let content = parseBlocks(node.children);
      if (!content.length) content = [{ type: 'paragraph' }];
      return [{ type: 'blockquote', content }];
    }
    case 'hr':
      return [{ type: 'horizontalRule' }];
    case 'ul':
      return [{ type: 'bulletList', content: listItems(node.children) }];
    case 'ol': {
      const start = Number(attrs.seq ?? attrs.start ?? 1);
      return [{ type: 'orderedList', attrs: { start: Number.isFinite(start) && start > 0 ? start : 1 }, content: listItems(node.children) }];
    }
    case 'checkbox': {
      const inline = parseInline(node.children, []);
      return [{ type: 'feiCheckbox', attrs: { done: String(attrs.done).toLowerCase() === 'true' }, ...(inline.length ? { content: inline } : {}) }];
    }
    case 'pre':
      return [codeBlockOf(node)];
    case 'callout': {
      let content = parseBlocks(node.children);
      if (!content.length) content = [{ type: 'paragraph' }];
      return [{
        type: 'callout',
        attrs: {
          emoji: attrs.emoji || '💡',
          backgroundColor: attrs['background-color'] || 'light-blue',
          borderColor: attrs['border-color'] || 'blue',
          textColor: attrs['text-color'] || null,
        },
        content,
      }];
    }
    case 'table': {
      const table = tableOf(node);
      return [table || rawBlockOf(node)];
    }
    default:
      return [rawBlockOf(node)];
  }
}

function parseBlocks(children) {
  const out = [];
  let buf = [];
  const flush = () => {
    if (!buf.length) return;
    const has = buf.some((n) => n.type !== 'text' || (n.text && n.text.trim() !== ''));
    if (has) {
      let a = 0;
      let b = buf.length;
      while (a < b && buf[a].type === 'text' && /^\s*$/.test(buf[a].text)) a += 1;
      while (b > a && buf[b - 1].type === 'text' && /^\s*$/.test(buf[b - 1].text)) b -= 1;
      const inline = parseInline(buf.slice(a, b), []);
      if (inline.length) out.push({ type: 'paragraph', content: inline });
    }
    buf = [];
  };
  for (const node of children || []) {
    if (node.type === 'text') { buf.push(node); continue; }
    const tag = (node.tag || '').toLowerCase();
    if (INLINE_RUN_TAGS.has(tag)) { buf.push(node); continue; }
    flush();
    out.push(...mapBlock(node));
  }
  flush();
  return out;
}

/**
 * Parse a DocxXML string into { title, doc (PM JSON), warnings }.
 */
export function parseDocx(xml) {
  const warnings = [];
  const src = String(xml ?? '').replace(/^\uFEFF/, '');
  const root = parseXml(src);
  let title = '';
  let titleSeen = false;
  const body = [];
  for (const child of root.children) {
    if (child.type === 'text') {
      if (child.text.trim() !== '') body.push(child);
      continue;
    }
    const tag = (child.tag || '').toLowerCase();
    if (tag === 'title') {
      if (!titleSeen) { title = textOf(child).trim(); titleSeen = true; }
      else warnings.push('duplicate <title> ignored');
      continue;
    }
    body.push(child);
  }
  let doc = parseBlocks(body);
  if (!doc.length) doc = [{ type: 'paragraph' }];
  return { title, doc: { type: 'doc', content: doc }, warnings };
}

/* ------------------------------------------------------------------ */
/* Serialize: PM JSON -> DocxXML                                       */
/* ------------------------------------------------------------------ */

function markOf(marks, type) {
  if (!Array.isArray(marks)) return null;
  return marks.find((m) => m && m.type === type) || null;
}

function serializeInline(nodes) {
  let out = '';
  for (const node of nodes || []) {
    if (!node) continue;
    if (node.type === 'text') {
      let text = escapeText(node.text ?? '').replace(/\n/g, '<br/>');
      const marks = node.marks;
      const wrappers = [];
      if (markOf(marks, 'bold')) wrappers.push(['<b>', '</b>']);
      if (markOf(marks, 'italic')) wrappers.push(['<em>', '</em>']);
      if (markOf(marks, 'underline')) wrappers.push(['<u>', '</u>']);
      if (markOf(marks, 'strike')) wrappers.push(['<del>', '</del>']);
      const tc = markOf(marks, 'feiTextColor');
      const bg = markOf(marks, 'feiBgColor');
      const spanAttrs = [];
      if (tc?.attrs?.color) spanAttrs.push(`text-color="${escapeAttr(tc.attrs.color)}"`);
      if (bg?.attrs?.bg) spanAttrs.push(`background-color="${escapeAttr(bg.attrs.bg)}"`);
      if (spanAttrs.length) wrappers.push([`<span ${spanAttrs.join(' ')}>`, '</span>']);
      if (markOf(marks, 'code')) wrappers.push(['<code>', '</code>']);
      const link = markOf(marks, 'link');
      if (link?.attrs?.href) {
        const urlType = link.attrs.urlType ? ` url-type="${escapeAttr(link.attrs.urlType)}"` : '';
        wrappers.push([`<a href="${escapeAttr(link.attrs.href)}"${urlType}>`, '</a>']);
      }
      text = wrappers.map((w) => w[0]).join('') + text + wrappers.slice().reverse().map((w) => w[1]).join('');
      out += text;
    } else if (node.type === 'hardBreak') {
      out += '<br/>';
    } else if (node.type === 'rawInline') {
      out += node.attrs?.xml ?? '';
    } else if (typeof node.text === 'string') {
      out += escapeText(node.text);
    }
  }
  return out;
}

function serializeListItem(item) {
  const parts = [];
  const children = item.content || [];
  children.forEach((child, index) => {
    if (child.type === 'paragraph' && index === 0) parts.push(serializeInline(child.content));
    else if (child.type === 'paragraph') parts.push(`<p>${serializeInline(child.content)}</p>`);
    else parts.push(serializeBlock(child));
  });
  return `<li>${parts.join('')}</li>`;
}

function serializeTable(node) {
  const rows = node.content || [];
  const rowHtml = (row) => `<tr>${(row.content || []).map((cell) => {
    const tag = cell.type === 'tableHeader' ? 'th' : 'td';
    const attrs = [];
    if (cell.attrs?.colspan && cell.attrs.colspan > 1) attrs.push(`colspan="${cell.attrs.colspan}"`);
    if (cell.attrs?.rowspan && cell.attrs.rowspan > 1) attrs.push(`rowspan="${cell.attrs.rowspan}"`);
    const inner = serializeBlocks(cell.content).replace(/\n/g, '');
    return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${inner}</${tag}>`;
  }).join('')}</tr>`;
  let i = 0;
  const headRows = [];
  while (i < rows.length) {
    const cells = rows[i].content || [];
    if (cells.length && cells.every((c) => c.type === 'tableHeader')) { headRows.push(rows[i]); i += 1; }
    else break;
  }
  const bodyRows = rows.slice(i);
  const head = headRows.length ? `<thead>${headRows.map(rowHtml).join('')}</thead>` : '';
  const body = bodyRows.length ? `<tbody>${bodyRows.map(rowHtml).join('')}</tbody>` : '';
  return `<table>${head}${body}</table>`;
}

function serializeBlock(node) {
  if (!node) return '';
  switch (node.type) {
    case 'paragraph':
      return `<p>${serializeInline(node.content)}</p>`;
    case 'heading': {
      const level = Math.min(9, Math.max(1, Number(node.attrs?.level) || 1));
      return `<h${level}>${serializeInline(node.content)}</h${level}>`;
    }
    case 'blockquote':
      return `<blockquote>${serializeBlocks(node.content)}</blockquote>`;
    case 'horizontalRule':
      return '<hr/>';
    case 'bulletList':
      return `<ul>${(node.content || []).map(serializeListItem).join('')}</ul>`;
    case 'orderedList': {
      const start = Number(node.attrs?.start);
      return `<ol${Number.isFinite(start) && start > 1 ? ` seq="${start}"` : ''}>${(node.content || []).map(serializeListItem).join('')}</ol>`;
    }
    case 'feiCheckbox':
      return `<checkbox done="${node.attrs?.done === true}">${serializeInline(node.content)}</checkbox>`;
    case 'codeBlock': {
      const text = (node.content || []).map((c) => c.text || '').join('');
      const attrs = [];
      if (node.attrs?.language) attrs.push(`lang="${escapeAttr(node.attrs.language)}"`);
      if (node.attrs?.caption) attrs.push(`caption="${escapeAttr(node.attrs.caption)}"`);
      return `<pre${attrs.length ? ' ' + attrs.join(' ') : ''}><code>${escapeText(text)}</code></pre>`;
    }
    case 'callout': {
      const a = node.attrs || {};
      const attrs = [`emoji="${escapeAttr(a.emoji || '💡')}"`, `background-color="${escapeAttr(a.backgroundColor || 'light-blue')}"`, `border-color="${escapeAttr(a.borderColor || 'blue')}"`];
      if (a.textColor) attrs.push(`text-color="${escapeAttr(a.textColor)}"`);
      return `<callout ${attrs.join(' ')}>${serializeBlocks(node.content)}</callout>`;
    }
    case 'table':
      return serializeTable(node);
    case 'rawBlock':
      return node.attrs?.xml ?? '';
    default:
      return '';
  }
}

export function serializeBlocks(nodes) {
  return (nodes || []).map(serializeBlock).filter((s) => s !== '').join('\n');
}

export function serializeDocx(title, docJson) {
  const body = serializeBlocks(docJson?.content || []);
  const titleXml = `<title>${escapeText(title ?? '')}</title>`;
  return body ? `${titleXml}\n${body}` : titleXml;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

export function emptyDocJson() {
  return { type: 'doc', content: [{ type: 'paragraph' }] };
}

/** Plain-text projection (for summaries / labels). */
export function docToPlainText(docJson) {
  const parts = [];
  const walkInline = (nodes) => (nodes || []).map((n) => (n.type === 'text' ? n.text : n.type === 'hardBreak' ? '\n' : '')).join('');
  const walkBlock = (node) => {
    if (!node) return '';
    if (node.type === 'paragraph' || node.type === 'heading' || node.type === 'feiCheckbox') return walkInline(node.content);
    if (node.type === 'codeBlock') return (node.content || []).map((c) => c.text || '').join('');
    if (node.type === 'table') return (node.content || []).map((r) => (r.content || []).map((c) => (c.content || []).map(walkBlock).join(' ')).join(' | ')).join('\n');
    if (node.type === 'rawBlock' || node.type === 'rawInline') return '';
    return (node.content || []).map((child) => walkBlock(child)).filter((s) => s && s.trim()).join('\n');
  };
  for (const node of docJson?.content || []) {
    const text = walkBlock(node);
    if (text && text.trim()) parts.push(text.trim());
  }
  return parts.join('\n');
}

/** Rough count of uneditable raw blocks / inlines kept verbatim. */
export function countRawBlocks(docJson) {
  let count = 0;
  const visit = (node) => {
    if (!node) return;
    if (node.type === 'rawBlock' || node.type === 'rawInline') count += 1;
    for (const child of node.content || []) visit(child);
  };
  visit(docJson);
  return count;
}

/** Normalize a DocxXML string for equality comparison. */
export function normalizeDocx(xml) {
  try {
    const parsed = parseDocx(xml);
    return serializeDocx(parsed.title, parsed.doc);
  } catch {
    return String(xml ?? '').trim();
  }
}
