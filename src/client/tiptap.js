/**
 * TipTap (ProseMirror) schema for the Feishu-like WYSIWYG editor.
 * PM JSON produced here is 1:1 with src/shared/docx.js parse/serialize.
 */
import { Node, Mark, mergeAttributes, generateHTML, Extension } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import CodeBlock from '@tiptap/extension-code-block';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { feiColorHex, feiBgHex } from '../shared/docx.js';

export const FeiTextColor = Mark.create({
  name: 'feiTextColor',
  addAttributes() {
    return {
      color: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-fei-text-color'),
        renderHTML: (attrs) => (attrs.color ? { 'data-fei-text-color': attrs.color, style: `color:${feiColorHex(attrs.color) || attrs.color}` } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-fei-text-color]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0];
  },
  addCommands() {
    return {
      setFeiTextColor: (attributes) => ({ commands }) => commands.setMark(this.name, attributes),
      toggleFeiTextColor: (attributes) => ({ commands }) => commands.toggleMark(this.name, attributes),
      unsetFeiTextColor: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

export const FeiBgColor = Mark.create({
  name: 'feiBgColor',
  addAttributes() {
    return {
      bg: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-fei-bg-color'),
        renderHTML: (attrs) => (attrs.bg ? { 'data-fei-bg-color': attrs.bg, style: `background-color:${feiBgHex(attrs.bg)};padding:0 2px;border-radius:2px;` } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-fei-bg-color]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', HTMLAttributes, 0];
  },
  addCommands() {
    return {
      setFeiBgColor: (attributes) => ({ commands }) => commands.setMark(this.name, attributes),
      toggleFeiBgColor: (attributes) => ({ commands }) => commands.toggleMark(this.name, attributes),
      unsetFeiBgColor: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

export const FeiLink = Mark.create({
  name: 'link',
  inclusive: false,
  addAttributes() {
    return {
      href: {
        default: null,
        parseHTML: (el) => el.getAttribute('href'),
        renderHTML: (attrs) => (attrs.href ? { href: attrs.href } : {}),
      },
      urlType: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-url-type'),
        renderHTML: (attrs) => (attrs.urlType ? { 'data-url-type': attrs.urlType } : {}),
      },
    };
  },
  parseHTML() {
    return [{
      tag: 'a[href]',
      getAttrs: (el) => ({
        href: el.getAttribute('href'),
        ...(el.getAttribute('data-url-type') ? { urlType: el.getAttribute('data-url-type') } : {}),
      }),
    }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['a', mergeAttributes(HTMLAttributes, { target: '_blank', rel: 'noreferrer noopener' }), 0];
  },
  addCommands() {
    return {
      setLink: (attributes) => ({ commands }) => commands.setMark(this.name, attributes),
      toggleLink: (attributes) => ({ commands }) => commands.toggleMark(this.name, attributes),
      unsetLink: () => ({ commands }) => commands.unsetMark(this.name),
    };
  },
});

export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes() {
    const dataAttr = (name) => ({
      default: null,
      parseHTML: (el) => el.getAttribute(`data-${name}`),
      renderHTML: (attrs) => (attrs[name] != null ? { [`data-${name}`]: attrs[name] } : {}),
    });
    return {
      emoji: { ...dataAttr('emoji'), default: '💡' },
      backgroundColor: { ...dataAttr('bg'), default: 'light-blue' },
      borderColor: { ...dataAttr('border'), default: 'blue' },
      textColor: { ...dataAttr('text-color'), default: null },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-fei-callout]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs || {};
    const style = [
      `background-color:${feiBgHex(a.backgroundColor)}`,
      `border-left-color:${feiColorHex(a.borderColor) || feiColorHex('blue')}`,
      `color:${a.textColor ? (feiColorHex(a.textColor) || a.textColor) : '#1f2329'}`,
    ].join(';');
    return ['div', mergeAttributes(HTMLAttributes, { 'data-fei-callout': 'true', class: 'lde-callout', style }), ['span', { class: 'lde-callout-emoji', contenteditable: 'false' }, a.emoji || '💡'], ['div', { class: 'lde-callout-body' }, 0]];
  },
});

export const FeiCheckbox = Node.create({
  name: 'feiCheckbox',
  group: 'block',
  content: 'inline*',
  defining: true,
  addAttributes() {
    return {
      done: {
        default: false,
        parseHTML: (el) => el.getAttribute('data-done') === 'true',
        renderHTML: (attrs) => ({ 'data-done': String(attrs.done === true) }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-fei-checkbox]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const done = node.attrs?.done === true;
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-fei-checkbox': 'true', class: `lde-checkbox${done ? ' is-done' : ''}` }),
      ['span', { class: 'lde-checkbox-box', 'data-checkbox-box': 'true', contenteditable: 'false' }],
      ['div', { class: 'lde-checkbox-text' }, 0],
    ];
  },
  addNodeView() {
    return ({ node, getPos, editor }) => {
      const dom = document.createElement('div');
      const paint = (n) => {
        dom.className = `lde-checkbox${n.attrs?.done === true ? ' is-done' : ''}`;
        dom.setAttribute('data-fei-checkbox', 'true');
        dom.setAttribute('data-done', String(n.attrs?.done === true));
      };
      paint(node);
      const box = document.createElement('button');
      box.type = 'button';
      box.className = 'lde-checkbox-box';
      box.setAttribute('data-checkbox-box', 'true');
      box.setAttribute('contenteditable', 'false');
      box.setAttribute('aria-label', '切换待办状态');
      box.tabIndex = -1;
      const text = document.createElement('div');
      text.className = 'lde-checkbox-text';
      dom.append(box, text);
      let currentNode = node;
      box.addEventListener('mousedown', (event) => {
        event.preventDefault();
        event.stopPropagation();
        try {
          const pos = typeof getPos === 'function' ? getPos() : null;
          if (pos === null || pos === undefined) return;
          const tr = editor.state.tr.setNodeMarkup(pos, undefined, { ...currentNode.attrs, done: !(currentNode.attrs?.done === true) });
          editor.view.dispatch(tr);
        } catch { /* ignore */ }
      });
      return {
        dom,
        contentDOM: text,
        update: (updated) => {
          if (updated.type.name !== 'feiCheckbox') return false;
          currentNode = updated;
          paint(updated);
          return true;
        },
      };
    };
  },
});

export const RawBlock = Node.create({
  name: 'rawBlock',
  group: 'block',
  atom: true,
  selectable: false,
  draggable: false,
  isolating: true,
  addAttributes() {
    return {
      xml: {
        default: '',
        parseHTML: () => '',
        renderHTML: () => ({}),
      },
      tag: {
        default: 'raw',
        parseHTML: (el) => el.getAttribute('data-tag') || el.getAttribute('data-fei-raw') || 'raw',
        renderHTML: (attrs) => ({ 'data-tag': attrs.tag || 'raw' }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-fei-raw]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const tag = node.attrs?.tag || 'raw';
    return [
      'div',
      mergeAttributes(HTMLAttributes, { 'data-fei-raw': 'true', class: 'lde-raw-block', contenteditable: 'false' }),
      ['span', { class: 'lde-raw-tag' }, `<${tag}>`],
      '未支持块 · 原样保留（同步时不改动）',
    ];
  },
});

export const RawInline = Node.create({
  name: 'rawInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: false,
  draggable: false,
  addAttributes() {
    return {
      xml: { default: '', parseHTML: () => '', renderHTML: () => ({}) },
      tag: { default: 'inline', parseHTML: (el) => el.getAttribute('data-tag') || 'inline', renderHTML: (attrs) => ({ 'data-tag': attrs.tag || 'inline' }) },
      preview: { default: '', parseHTML: (el) => el.getAttribute('data-preview') || '', renderHTML: (attrs) => (attrs.preview ? { 'data-preview': attrs.preview } : {}) },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-fei-raw-inline]' }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const tag = node.attrs?.tag || 'inline';
    const preview = node.attrs?.preview || '';
    const label = tag === 'latex' ? `公式：${preview || '…'}` : `<${tag}>${preview ? ` ${preview}` : ''}`;
    return ['span', mergeAttributes(HTMLAttributes, { 'data-fei-raw-inline': 'true', class: 'lde-raw-inline', contenteditable: 'false', title: '飞书原生元素，原样保留' }), label];
  },
});

export const FeiCodeBlock = CodeBlock.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      caption: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-caption') || el.getAttribute('caption'),
        renderHTML: (attrs) => (attrs.caption ? { 'data-caption': attrs.caption } : {}),
      },
    };
  },
});

/**
 * Table without prosemirror-tables' `tableEditing` plugin.
 *
 * That plugin's mousedown handler converts every click/drag inside a cell into
 * a CellSelection, so selecting text in a table selected whole cells (and
 * dragging selected the whole table). We do our own table JSON mutations
 * (rows/cols insert-delete/resize), so the schema + TableView node view are all
 * we need; normal text selection then works inside and across cells.
 */
export const LdeTable = Table.extend({
  addProseMirrorPlugins() {
    return [];
  },
});

/** Ctrl/Cmd+A inside a table selects the whole table node first; again selects all. */
const TableSelectShortcut = Extension.create({
  name: 'ldeTableSelectShortcut',
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Mod-a': () => {
        const editor = this.editor;
        const ctx = tableContextAtSelection(editor);
        if (!ctx || ctx.wholeTable) return false;
        try {
          editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, ctx.from)));
          return true;
        } catch { return false; }
      },
    };
  },
});

export function buildExtensions() {
  return [
    TableSelectShortcut,
    LdeTable.configure({ resizable: false }),
    TableRow,
    TableCell,
    TableHeader,
    StarterKit.configure({
      codeBlock: false,
      link: false,
      trailingNode: false,
      heading: { levels: [1, 2, 3, 4, 5, 6] },
      underline: {},
      undoRedo: {},
    }),
    FeiCodeBlock,
    FeiLink,
    FeiTextColor,
    FeiBgColor,
    Callout,
    FeiCheckbox,
    RawBlock,
    RawInline,
  ];
}

let previewExtensions = null;
export function renderPreviewHtml(docJson) {
  try {
    if (!previewExtensions) previewExtensions = buildExtensions();
    return generateHTML(docJson, buildExtensions());
  } catch (error) {
    return `<p>预览渲染失败：${String(error?.message ?? error)}</p>`;
  }
}

/**
 * Locate the table under the current selection. Returns
 * { from, to, json, rowIndex, colIndex, rows, cols, wholeTable } where
 * from/to are doc positions for replacement and rowIndex/colIndex are the
 * 0-based cell the caret sits in (-1 when the whole table is node-selected).
 */
export function tableContextAtSelection(editor) {
  if (!editor || !editor.state) return null;
  try {
    const sel = editor.state.selection;
    if (sel instanceof NodeSelection && sel.node && sel.node.type && sel.node.type.name === 'table') {
      const table = sel.node;
      const firstRow = table.firstChild;
      return {
        from: sel.from, to: sel.to, json: table.toJSON(),
        rowIndex: -1, colIndex: -1,
        rows: table.childCount, cols: firstRow ? firstRow.childCount : 0,
        wholeTable: true,
      };
    }
    const $from = sel.$from;
    let tableDepth = -1;
    for (let d = $from.depth; d > 0; d -= 1) {
      const node = $from.node(d);
      if (node && node.type && node.type.name === 'table') { tableDepth = d; break; }
    }
    if (tableDepth < 0) return null;
    const table = $from.node(tableDepth);
    const from = $from.before(tableDepth);
    const firstRow = table.firstChild;
    const rowIndex = $from.depth > tableDepth ? $from.index(tableDepth) : -1;
    const colIndex = $from.depth > tableDepth + 1 ? $from.index(tableDepth + 1) : -1;
    return {
      from, to: from + table.nodeSize, json: table.toJSON(),
      rowIndex, colIndex,
      rows: table.childCount, cols: firstRow ? firstRow.childCount : 0,
      wholeTable: false,
    };
  } catch { /* ignore */ }
  return null;
}

/** Back-compat wrapper: { from, to, json } or null. */
export function tableAtSelection(editor) {
  const ctx = tableContextAtSelection(editor);
  if (!ctx || ctx.wholeTable) return null;
  return { from: ctx.from, to: ctx.to, json: ctx.json };
}

/** Select the whole table node at the caret (for quoting). Returns boolean. */
export function selectWholeTable(editor) {
  const ctx = tableContextAtSelection(editor);
  if (!editor || !ctx) return false;
  if (ctx.wholeTable) return true;
  try {
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, ctx.from)));
    return true;
  } catch { return false; }
}

export function createEmptyTable(rows = 3, cols = 3) {
  const cell = (type) => ({ type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [{ type: 'paragraph' }] });
  const content = [];
  for (let r = 0; r < rows; r += 1) {
    content.push({ type: 'tableRow', content: Array.from({ length: cols }, () => cell(r === 0 ? 'tableHeader' : 'tableCell')) });
  }
  return { type: 'table', content };
}

export function createEmptyCallout() {
  return {
    type: 'callout',
    attrs: { emoji: '💡', backgroundColor: 'light-blue', borderColor: 'blue', textColor: null },
    content: [{ type: 'paragraph' }],
  };
}
