/**
 * Minimal ProseMirror JSON -> Markdown serializer for read-only quotes.
 *
 * The editor stores DocxXML parsed into PM JSON. Plain-text extraction
 * (docToPlainText) flattens tables into glued-together words, which is why
 * table quotes arrived empty for the model. This serializer keeps the
 * structure visible: tables become `| ... |` rows, headings, lists, code
 * blocks and inline marks are preserved in a form the model can read.
 *
 * Pure JS, no dependency on TipTap/DOM, so it is unit-testable in Node.
 */

function inlineMd(nodes) {
  let out = '';
  for (const n of nodes || []) {
    if (!n) continue;
    if (n.type === 'text') {
      let t = String(n.text || '');
      const marks = n.marks || [];
      const has = (name) => marks.some((m) => m && m.type === name);
      if (has('code')) {
        t = `\`${t}\``;
      } else {
        if (has('bold')) t = `**${t}**`;
        if (has('italic')) t = `*${t}*`;
        if (has('strike')) t = `~~${t}~~`;
        if (has('underline')) t = `<u>${t}</u>`;
        const link = marks.find((m) => m.type === 'link');
        if (link && link.attrs && link.attrs.href) t = `[${t}](${link.attrs.href})`;
      }
      out += t;
    } else if (n.type === 'hardBreak') {
      out += '  \n';
    } else if (n.type === 'rawInline') {
      out += `[${n.attrs?.preview || n.attrs?.tag || '原始内联'}]`;
    } else if (n.type === 'image') {
      out += `![${n.attrs?.alt || ''}](${n.attrs?.src || n.attrs?.href || ''})`;
    } else if (n.content) {
      out += inlineMd(n.content);
    }
  }
  return out;
}

function cellText(cell) {
  const text = blockMd(cell?.content || []).join(' ').replace(/\s+/g, ' ').trim();
  return text.replace(/\|/g, '\\|');
}

function rowCells(row) {
  return (row?.content || []).filter((c) => c && (c.type === 'tableCell' || c.type === 'tableHeader')).map(cellText);
}

function blockMd(nodes, depth = 0) {
  const lines = [];
  const pad = '  '.repeat(depth);
  for (const n of nodes || []) {
    if (!n) continue;
    switch (n.type) {
      case 'paragraph':
        lines.push(`${pad}${inlineMd(n.content)}`);
        break;
      case 'heading': {
        const lv = Math.max(1, Math.min(6, Number(n.attrs?.level) || 1));
        lines.push(`${pad}${'#'.repeat(lv)} ${inlineMd(n.content)}`);
        break;
      }
      case 'bulletList':
      case 'orderedList': {
        const ordered = n.type === 'orderedList';
        let index = Number(n.attrs?.start) || 1;
        for (const li of n.content || []) {
          const marker = ordered ? `${index}. ` : '- ';
          if (ordered) index += 1;
          const parts = [];
          for (const c of li?.content || []) {
            if (c.type === 'paragraph' || c.type === 'heading') parts.push(inlineMd(c.content));
            else parts.push(blockMd([c], depth + 1).join('\n'));
          }
          lines.push(`${pad}${marker}${parts.join('\n' + pad + '  ')}`);
        }
        break;
      }
      case 'table': {
        const rows = (n.content || []).filter((r) => r && r.type === 'tableRow');
        if (!rows.length) break;
        const first = rowCells(rows[0]);
        lines.push(`${pad}| ${first.join(' | ')} |`);
        lines.push(`${pad}| ${first.map(() => '---').join(' | ')} |`);
        for (let i = 1; i < rows.length; i += 1) {
          lines.push(`${pad}| ${rowCells(rows[i]).join(' | ')} |`);
        }
        break;
      }
      case 'blockquote':
        for (const line of blockMd(n.content || [], depth)) lines.push(`${pad}> ${line.replace(/^ +/, '')}`);
        break;
      case 'codeBlock': {
        const lang = String(n.attrs?.language || '');
        lines.push(`${pad}\`\`\`${lang}`);
        const code = (n.content || []).map((c) => String(c?.text || '')).join('\n');
        for (const line of code.split('\n')) lines.push(line ? line : '');
        lines.push(`${pad}\`\`\``);
        break;
      }
      case 'horizontalRule':
        lines.push(`${pad}---`);
        break;
      case 'feiCheckbox':
        lines.push(`${pad}- [${n.attrs?.done ? 'x' : ' '}] ${inlineMd(n.content)}`);
        break;
      case 'callout': {
        const emoji = n.attrs?.emoji || '💡';
        const inner = blockMd(n.content || [], depth);
        lines.push(`${pad}> ${emoji} ${inner.join('\n' + pad + '> ')}`);
        break;
      }
      case 'rawBlock':
        lines.push(`${pad}[未支持块：${n.attrs?.tag || 'raw'}]`);
        break;
      default:
        if (n.content) lines.push(...blockMd(n.content, depth));
    }
  }
  return lines;
}

/** Serialize PM JSON (whole doc or a selection slice) into readable Markdown. */
export function docJsonToMarkdown(docJson) {
  return blockMd(docJson?.content || []).join('\n').trim();
}

/**
 * Read-only quote text, mimicking the typora plugin's quote header.
 * When a local mirror path is known it becomes the reference target
 * (`只读引用：<绝对路径> · 第 N 段 【飞书引用 token】`), so the model knows
 * exactly which file to edit.
 */
export function buildQuote({ title, sourceId, markdown, startBlock, endBlock, mirrorPath }) {
  const label = String(title || '飞书文档').replace(/\s+/g, ' ').trim();
  const ref = sourceId ? ` 【飞书引用 ${String(sourceId).slice(0, 32)}】` : '';
  const where = startBlock && endBlock
    ? ` · 第 ${startBlock}${endBlock !== startBlock ? `–${endBlock}` : ''} 段`
    : '';
  const target = mirrorPath ? String(mirrorPath) : `飞书文档《${label}》`;
  const header = `只读引用：${target}${where}${ref}`;
  const body = String(markdown || '').trim();
  if (!body) return header;
  const quoted = body.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
  return `${header}\n\n${quoted}`;
}

/**
 * Native composer quote payload (DSH `inputActions.insertQuote(text, summary)`).
 * The host renders the whole `text` as a real read-only quote node (uniform
 * quote styling, no `>` markdown emulation, typed follow-ups stay outside the
 * quote). `fallback` is the legacy `> ...` text for hosts without insertQuote.
 */
export function buildQuotePayload({ title, sourceId, markdown, startBlock, endBlock, mirrorPath }) {
  const label = String(title || '飞书文档').replace(/\s+/g, ' ').trim();
  const ref = sourceId ? ` 【飞书引用 ${String(sourceId).slice(0, 32)}】` : '';
  const where = startBlock && endBlock
    ? ` · 第 ${startBlock}${endBlock !== startBlock ? `–${endBlock}` : ''} 段`
    : '';
  const target = mirrorPath ? String(mirrorPath) : `飞书文档《${label}》`;
  const header = `只读引用：${target}${where}${ref}`;
  const body = String(markdown || '').trim();
  const text = body ? `${header}\n\n${body}` : header;
  const segs = mirrorPath ? String(mirrorPath).split(/[\\/]/).filter(Boolean) : [];
  const base = segs.length ? segs[segs.length - 1] : label;
  const parent = segs.length > 1 ? segs[segs.length - 2] : '';
  const firstLine = body.split(/\r?\n/).find((line) => line.trim() !== '') || label;
  const range = startBlock && endBlock
    ? ` · 第 ${startBlock}${endBlock !== startBlock ? `–${endBlock}` : ''} 段`
    : '';
  const summary = {
    label: `${parent ? `${parent}/` : ''}${base}${range}`,
    title: firstLine.length > 120 ? `${firstLine.slice(0, 117)}…` : firstLine,
    detail: `${body.length} 字符${mirrorPath ? ` · ${mirrorPath}` : ''}`,
  };
  return {
    text,
    summary,
    fallback: buildQuote({ title, sourceId, markdown, startBlock, endBlock, mirrorPath }),
  };
}
