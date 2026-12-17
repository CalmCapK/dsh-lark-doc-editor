/**
 * dsh-lark-doc-editor — Client panel entry (source).
 *
 * esbuild entry (scripts/build.mjs) -> lib/client.js, registered through
 * window.__ModuleLoader__.load. React is external; TipTap / ProseMirror /
 * the DocxXML engine are bundled in.
 *
 * Layout (mirrors dsh-markdown-editor-typora):
 *   - sidebar.panellist icon -> main slot redirect opens a floating workbench
 *     and gives the main area back to the DSH AI conversation.
 *   - shell.overlay renders the workbench in a fixed stage on the left; a
 *     drag handle squeezes the conversation to the right (adjustable width).
 *   - workbench = document drawer (tree + versions, collapsible/resizable)
 *                | editor/render area.
 *   - @飞书文档 mention source + selection "+引用" bubble insert quoted text
 *     with the mirror file path into the DSH composer; the model edits the
 *     mirror DocxXML through the lightweight `lark_doc` tool (draft only,
 *     manual sync to Feishu).
 */
import React from 'react';
import { Editor, generateHTML } from '@tiptap/core';
import { api, openEvents } from './api.js';
import { LDE_CSS } from './styles.js';
import { buildExtensions, createEmptyCallout, tableContextAtSelection, selectWholeTable } from './tiptap.js';
import { parseDocx, serializeDocx, docToPlainText, countRawBlocks, FEI_TEXT_COLOR_NAMES, FEI_BG_COLOR_NAMES, feiColorHex, feiBgHex } from '../shared/docx.js';
import { docJsonToMarkdown, buildQuotePayload } from '../shared/markdown.js';
import { parseSheetSnapshot, usedBounds, sliceSheetRows, rangeA1, sheetRangeToMarkdown, sheetSnapshotToMarkdown, colToLetter } from '../shared/sheet.js';
import { resizeTableNode, createTableNode, tableSize, insertTableRows, insertTableCols, deleteTableRow, deleteTableCol } from '../shared/table.js';

const TAB_KEY = 'dsh-lark-doc-editor/doc';
const PANEL_ID = 'dsh-lark-doc-editor';
const MAIN_CONVERSATION_CONTENT = '[data-conversation-content][data-conversation-variant="main"]';

/* Shared across workbench instances, the zero-pixel input taps, and the @ source. */
let docsCtx = null;
let libraryDocs = [];
const inputFaces = new Map(); // sessionId -> inputActions

/* ---- floating workbench open state (tiny emitter) ---- */
let overlayOpen = false;
const overlayListeners = new Set();
function setOverlayOpen(v) {
  overlayOpen = !!v;
  overlayListeners.forEach((f) => { try { f(overlayOpen); } catch { /* ignore */ } });
}
function subscribeOverlay(fn) {
  overlayListeners.add(fn);
  return () => overlayListeners.delete(fn);
}

function currentSessionId() {
  try {
    const service = docsCtx?.get?.('uiWorkspace');
    const snap = service?.selection?.getSnapshot?.();
    if (snap?.sessionId) return snap.sessionId;
  } catch { /* old host */ }
  try {
    const ui = docsCtx?.get?.('uiSession');
    const cur = ui?.adapter?.current?.getSnapshot?.();
    if (cur?.key) return cur.key;
    if (cur?.sessionId) return cur.sessionId;
  } catch { /* old host */ }
  return '';
}

function actionsForSession(sessionId) {
  if (sessionId && inputFaces.has(sessionId)) return inputFaces.get(sessionId);
  if (inputFaces.size === 1) return [...inputFaces.values()][0];
  try {
    const ui = docsCtx?.get?.('uiSession');
    const sessions = docsCtx?.get?.('sessions');
    const binding = sessionId && sessions?.binding?.(sessionId);
    const source = ui?.adapter?.bindingSource?.({ sessionId, binding });
    const snap = source?.getSnapshot?.() || (source?.value);
    const actions = snap?.props?.inputActions || ui?.adapter?.current?.getSnapshot?.()?.props?.inputActions;
    if (actions) return actions;
  } catch { /* ignore */ }
  return null;
}

/**
 * Insert a read-only quote into the visible DSH composer. Prefer the host's
 * native `inputActions.insertQuote(text, summary)` so the whole selection is a
 * real quote node (uniform styling; later typing stays outside the quote).
 * Fall back to plain `> ...` text only when the host lacks insertQuote.
 */
async function insertQuoteIntoComposer(payload) {
  const sid = currentSessionId();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const actions = actionsForSession(sid);
    if (actions && typeof actions.insertQuote === 'function') {
      try {
        if (actions.insertQuote(payload.text, payload.summary) === true) return { ok: true, method: 'insertQuote' };
      } catch { /* retry once, then fall back */ }
    } else if (actions) {
      break; // host has no native quote; go straight to the text fallback
    }
  }
  const res = await insertIntoComposer(payload.fallback);
  return { ...res, method: res.ok && res.method === 'inputActions' ? 'text-fallback' : res.method };
}

/** Insert text into the visible DSH composer; falls back to clipboard. */
async function insertIntoComposer(text) {
  const content = String(text || '');
  if (!content) return { ok: false, reason: 'empty' };
  const sid = currentSessionId();
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const actions = actionsForSession(sid);
    if (actions && typeof actions.captureInsertion === 'function' && typeof actions.insertText === 'function') {
      try {
        let span = undefined;
        try { span = actions.captureInsertion(); } catch { span = undefined; }
        if (actions.insertText(content, span) === true) return { ok: true, method: 'inputActions' };
      } catch { /* retry once */ }
    }
  }
  try {
    if (navigator?.clipboard?.writeText) { await navigator.clipboard.writeText(content); return { ok: true, method: 'clipboard' }; }
  } catch { /* ignore */ }
  return { ok: false, reason: 'no-composer' };
}

function InputFaceTap(props) {
  const sid = props?.sessionId;
  const actions = props?.inputActions;
  React.useEffect(() => {
    if (!sid || !actions) return undefined;
    inputFaces.set(sid, actions);
    return () => { if (inputFaces.get(sid) === actions) inputFaces.delete(sid); };
  }, [sid, actions]);
  return null;
}

let cssInjected = false;
function ensureCss() {
  if (cssInjected || typeof document === 'undefined') return;
  cssInjected = true;
  const style = document.createElement('style');
  style.textContent = LDE_CSS;
  (document.head || document.documentElement).appendChild(style);
}

function FolderIcon({ open }) {
  return <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" style={{ flex: '0 0 14px' }}>
    <path d={open ? 'M1.5 5.5h13l-1.4 8H2.9z' : 'M1.5 4h5l1.2 1.5h6.8v8H1.5z'} fill="currentColor" opacity="0.85" />
  </svg>;
}
function DocIcon() {
  return <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" style={{ flex: '0 0 13px' }}>
    <path d="M3 1.5h6l4 4v9H3z" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M9 1.5v4h4M5 8h6M5 10.5h6" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </svg>;
}
function CaretIcon({ open }) {
  return <svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true" style={{ flex: '0 0 9px', transition: 'transform .12s', transform: open ? 'rotate(90deg)' : 'none' }}>
    <path d="M4 2l5 4-5 4z" fill="currentColor" />
  </svg>;
}

function fmtTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtRelative(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  if (diff < 0) return fmtTime(iso).slice(0, 10);
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 3600 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 3600 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  if (diff < 48 * 3600 * 1000) return '昨天';
  if (diff < 30 * 24 * 3600 * 1000) return `${Math.floor(diff / (24 * 3600 * 1000))} 天前`;
  return fmtTime(iso).slice(0, 10);
}

const DOC_KIND_LABELS = {
  docx: '文档',
  wiki: '知识库文档',
  sheet: '表格',
  bitable: '多维表格',
  mindnote: '思维笔记',
  slides: '幻灯片',
  file: '文件',
  folder: '文件夹',
  shortcut: '快捷方式',
  catalog: '目录',
  other: '其他',
};
function kindLabel(kind) {
  return DOC_KIND_LABELS[String(kind || '').toLowerCase()] || '其他';
}

function WikiIcon() {
  return <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" style={{ flex: '0 0 13px' }}>
    <path d="M3 2.5h7.5L13 5v8.5H3z" fill="none" stroke="currentColor" strokeWidth="1.2" />
    <path d="M5.3 7.8h5.4M5.3 10.2h3.6" fill="none" stroke="currentColor" strokeWidth="1.1" />
  </svg>;
}

/* ------------------------------------------------------------------ */
/* Stable editor + preview mounts (module level, memoized)              */
/* ------------------------------------------------------------------ */

// Mounts the TipTap view DOM into a stable container exactly once per editor.
// React.memo + stable editor reference => the DOM node is NEVER re-mounted on
// DocPanel re-renders, which keeps the caret, selection and scroll position.
const EditorMount = React.memo(function EditorMount({ editor }) {
  const hostRef = React.useRef(null);
  React.useEffect(() => {
    const host = hostRef.current;
    if (!host || !editor) return;
    if (host.firstChild !== editor.view.dom) host.appendChild(editor.view.dom);
  }, [editor]);
  return editor ? <div ref={hostRef} className="lde-prosemirror-host" /> : (
    <div className="lde-empty"><h3>未打开文档</h3><p>从左侧文档库选择一篇文档开始编辑</p></div>
  );
});

// Preview subscribes to editor 'update' itself and re-renders ONLY itself.
// This replaces the old editorTick that re-rendered the whole panel on every
// keystroke (which detached/reattached the ProseMirror DOM and lost the caret).
const PreviewPane = React.memo(function PreviewPane({ editor, title, bordered, rev }) {
  const [html, setHtml] = React.useState('');
  React.useEffect(() => {
    if (!editor) { setHtml(''); return undefined; }
    const render = () => {
      try { setHtml(generateHTML(editor.getJSON(), buildExtensions())); }
      catch (error) { setHtml(`<p>预览失败：${String(error?.message ?? error)}</p>`); }
    };
    render();
    editor.on('update', render);
    return () => { try { editor.off('update', render); } catch { /* ignore */ } };
  }, [editor, rev]);
  return (
    <div className={`lde-preview-pane${bordered ? ' bordered' : ''}`}>
      <div className="lde-preview-inner">
        <div className="lde-preview-title">{title || '未命名文档'}</div>
        <div className="lde-lark" dangerouslySetInnerHTML={{ __html: html }} />
      </div>
    </div>
  );
});

/* ------------------------------------------------------------------ */
/* Conversation geometry helpers (for the overlay stage)               */
/* ------------------------------------------------------------------ */

function findConvRoot(doc) {
  if (!doc || typeof doc.querySelector !== 'function') return null;
  try {
    const main = doc.querySelector(MAIN_CONVERSATION_SELECTOR);
    const root = main?.closest?.('[data-phase]');
    if (root) return root;
  } catch { /* fall through */ }
  try {
    const all = doc.querySelectorAll('[data-phase]');
    let best = null, bestRank = Infinity;
    for (let i = 0; i < all.length; i += 1) {
      const el = all[i];
      if (!el.children || el.children.length < 1) continue;
      if (/input/i.test(String(el.className || ''))) continue;
      const phase = el.dataset?.phase;
      const rank = phase === 'active' ? 0 : phase === 'hero' ? 1 : 2;
      if (rank < bestRank) { bestRank = rank; best = el; }
    }
    return best;
  } catch { return null; }
}
const MAIN_CONVERSATION_SELECTOR = '[data-conversation-content][data-conversation-variant="main"]';

function findConvBody(root) {
  if (!root) return null;
  try {
    if (typeof root.querySelector === 'function') {
      const main = root.querySelector(MAIN_CONVERSATION_SELECTOR);
      if (main) return main;
      if (root.querySelector(':scope > [data-slot-factory="conversation.content"]')) return null;
      const byAttr = root.querySelector(':scope > [data-conversation-content]');
      if (byAttr) return byAttr;
    }
  } catch { /* fall through to index */ }
  if (root.children && root.children.length >= 2) return root.children[1] || null;
  return null;
}

/* ------------------------------------------------------------------ */
/* DocPanel (workbench)                                                */
/* ------------------------------------------------------------------ */

/* Read-only spreadsheet preview (sheet nodes): sub-sheet tabs, drag cell
   range selection, floating "＋引用" bubble. Editing happens in the CSV
   mirror files; the host watches them and pushes new drafts via SSE. */
const SheetPreview = React.memo(function SheetPreview({ content, docKey, mirrorPath, rev, onQuoteSelection, onSelectionChange }) {
  const snap = React.useMemo(() => parseSheetSnapshot(content || ''), [content]);
  const sheets = snap.sheets;
  const [sheetIdx, setSheetIdx] = React.useState(0);
  const [sel, setSel] = React.useState(null);        // { r0, c0, r1, c1 } (0-based, inclusive)
  const [bubble, setBubble] = React.useState(null);  // { x, y } relative to wrapper
  const wrapRef = React.useRef(null);
  const dragRef = React.useRef(null);
  const activeIdx = Math.min(sheetIdx, Math.max(0, sheets.length - 1));
  const sheet = sheets[activeIdx] || null;

  React.useEffect(() => {
    setSheetIdx((i) => Math.min(i, Math.max(0, sheets.length - 1)));
  }, [sheets.length]);
  React.useEffect(() => {
    setSel(null);
    setBubble(null);
  }, [docKey, rev, activeIdx]);

  const bounds = sheet ? usedBounds(sheet.rows) : { maxR: -1, maxC: -1 };
  const rowCount = bounds.maxR + 1;
  const colCount = bounds.maxC + 1;

  const buildPayload = (rect) => {
    if (!sheet || !rect) return null;
    const range = rangeA1(rect.r0, rect.c0, rect.r1, rect.c1);
    const rows = sliceSheetRows(sheet.rows, rect.r0, rect.c0, rect.r1, rect.c1);
    return { sheetTitle: sheet.title, sheetId: sheet.sheetId, range, rows };
  };

  React.useEffect(() => {
    if (!sheet || !sel) { onSelectionChange?.(null); return; }
    const rect = { r0: Math.min(sel.r0, sel.r1), r1: Math.max(sel.r0, sel.r1), c0: Math.min(sel.c0, sel.c1), c1: Math.max(sel.c0, sel.c1) };
    onSelectionChange?.(buildPayload(rect));
  }, [sel, sheet, content]);

  React.useEffect(() => {
    const up = (event) => {
      if (!dragRef.current) return;
      dragRef.current = null;
      const wrap = wrapRef.current;
      if (!wrap || !event) return;
      const rect = wrap.getBoundingClientRect();
      setBubble({
        x: Math.max(8, Math.min(event.clientX - rect.left + 8, Math.max(8, rect.width - 150))),
        y: Math.max(4, event.clientY - rect.top - 34),
      });
    };
    window.addEventListener?.('mouseup', up);
    return () => window.removeEventListener?.('mouseup', up);
  }, []);

  const cellDown = (r, c) => (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragRef.current = { r, c };
    setSel({ r0: r, c0: c, r1: r, c1: c });
    setBubble(null);
  };
  const cellEnter = (r, c) => () => {
    if (!dragRef.current) return;
    const start = dragRef.current;
    setSel({ r0: start.r, c0: start.c, r1: r, c1: c });
  };
  const inSel = (r, c) => {
    if (!sel) return false;
    const r0 = Math.min(sel.r0, sel.r1); const r1 = Math.max(sel.r0, sel.r1);
    const c0 = Math.min(sel.c0, sel.c1); const c1 = Math.max(sel.c0, sel.c1);
    return r >= r0 && r <= r1 && c >= c0 && c <= c1;
  };
  const quoteNow = () => {
    if (!sel) return;
    const rect = { r0: Math.min(sel.r0, sel.r1), r1: Math.max(sel.r0, sel.r1), c0: Math.min(sel.c0, sel.c1), c1: Math.max(sel.c0, sel.c1) };
    const payload = buildPayload(rect);
    if (payload) onQuoteSelection?.(payload);
  };

  if (!sheet) {
    return <div className="lde-empty"><h3>电子表格为空</h3><p>没有可显示的子表，请点「从飞书加载」重新读取。</p></div>;
  }

  return (
    <div className="lde-sheet" ref={wrapRef}>
      <div className="lde-sheet-bar">
        <div className="lde-sheet-tabs">
          {sheets.map((s, i) => (
            <button key={s.sheetId || i} className={`lde-sheet-tab${i === activeIdx ? ' on' : ''}`} onClick={() => setSheetIdx(i)}>
              {s.title}{s.hidden ? '（隐藏）' : ''}
            </button>
          ))}
        </div>
        <span className="lde-sheet-note">只读预览 · 编辑镜像 CSV 后自动刷新</span>
      </div>
      {sel && bubble && (
        <button className="lde-sheet-bubble" style={{ left: bubble.x, top: bubble.y }} onMouseDown={(e) => e.preventDefault()} onClick={quoteNow}>
          ＋引用 {rangeA1(Math.min(sel.r0, sel.r1), Math.min(sel.c0, sel.c1), Math.max(sel.r0, sel.r1), Math.max(sel.c0, sel.c1))}
        </button>
      )}
      <div className="lde-sheet-gridwrap">
        {rowCount <= 0 || colCount <= 0 ? (
          <div className="lde-sheet-empty">该子表暂无内容（可在 CSV 镜像里补充后同步）。</div>
        ) : (
          <table className="lde-sheet-grid">
            <thead>
              <tr>
                <th className="lde-sheet-corner"></th>
                {Array.from({ length: colCount }, (_, c) => <th key={c}>{colToLetter(c)}</th>)}
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rowCount }, (_, r) => (
                <tr key={r}>
                  <th className="lde-sheet-rowhead">{r + 1}</th>
                  {Array.from({ length: colCount }, (_, c) => (
                    <td
                      key={c}
                      data-r={r}
                      data-c={c}
                      className={inSel(r, c) ? 'sel' : ''}
                      onMouseDown={cellDown(r, c)}
                      onMouseEnter={cellEnter(r, c)}
                    >
                      {String(sheet.rows?.[r]?.[c] ?? '')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
      <div className="lde-sheet-path">
        CSV 镜像：{mirrorPath || '（未生成）'}　拖选单元格可「＋引用」；改动 CSV 后自动刷新预览并生成草稿版本，不自动写飞书。
      </div>
    </div>
  );
});

function DocPanel({ overlay = false }) {
  const [nodes, setNodes] = React.useState([]);
  const [docId, setDocId] = React.useState(null);
  const [doc, setDoc] = React.useState(null);      // docView from host
  const [title, setTitle] = React.useState('');
  const [dirty, setDirty] = React.useState(false);
  const [status, setStatus] = React.useState({ type: '', text: '' });
  const [busy, setBusy] = React.useState(false);
  const [view, setView] = React.useState('split');  // edit | split | render
  const [confirmSync, setConfirmSync] = React.useState(false);
  const [drawerTab, setDrawerTab] = React.useState('tree'); // tree | versions
  const [drawerCollapsed, setDrawerCollapsed] = React.useState(false);
  const [drawerWidth, setDrawerWidth] = React.useState(236);
  const [dialog, setDialog] = React.useState(null);
  const [editorReady, setEditorReady] = React.useState(false);
  const [contentRev, setContentRev] = React.useState(0);   // bumps on adoptContent so preview re-renders on doc switch
  const [settings, setSettings] = React.useState({ mirrorRoot: '' });
  const [sheetSel, setSheetSel] = React.useState(null);     // current table cell range selection (for 引用所选)
  const handleSheetSelection = React.useCallback((payload) => setSheetSel(payload), []);

  const editorRef = React.useRef(null);
  const dirtyRef = React.useRef(false);
  const docIdRef = React.useRef(null);         // live current doc id for the SSE subscription
  const loadedXmlRef = React.useRef('');       // DocxXML currently loaded in the editor
  const localOpsRef = React.useRef(0);         // in-flight local mutations (their own doc-updated is a no-op)
  const refreshSeqRef = React.useRef(0);       // discards stale async refreshes
  const modelPendingRef = React.useRef(null);  // fetched model draft waiting for the dirty-choice dialog
  const promptedContentRef = React.useRef(''); // incoming XML already offered in the dirty-choice dialog
  const pollingRef = React.useRef(false);      // guards against overlapping poll requests
  const pendingRef = React.useRef(null);   // guarded navigation waiting for unsaved-confirmation
  const dragRef = React.useRef(null);
  const [dropTarget, setDropTarget] = React.useState(null);
  const [collapsed, setCollapsed] = React.useState({});
  const lastXmlRef = React.useRef('');
  const quoteRef = React.useRef(null);       // the floating "+引用" button DOM
  const quoteTextRef = React.useRef('');     // current quoted text (no React state)
  const quoteJsonRef = React.useRef(null);   // current selected PM JSON slice (structured quote)

  React.useEffect(() => { ensureCss(); }, []);

  // Keep dirtyRef in sync for beforeunload + guarded navigation (state closures are stale in listeners).
  React.useEffect(() => { dirtyRef.current = dirty; }, [dirty]);

  // beforeunload: warn when leaving with unsaved edits (Electron/embedded best-effort).
  React.useEffect(() => {
    const handler = (e) => {
      if (!dirtyRef.current) return undefined;
      e.preventDefault();
      e.returnValue = '';
      return '';
    };
    window.addEventListener?.('beforeunload', handler);
    return () => window.removeEventListener?.('beforeunload', handler);
  }, []);

  const show = (type, text) => setStatus({ type, text });

  const loadLibrary = async () => {
    try {
      const data = await api('/library');
      libraryDocs = (data.nodes || []).filter((n) => n.type === 'doc');
      setNodes(data.nodes || []);
      if (data.mirrorRoot) setSettings((s) => ({ ...s, mirrorRoot: data.mirrorRoot }));
    } catch (error) {
      show('error', `加载文档库失败: ${error.message}`);
    }
  };

  // Compare a freshly fetched docView with what the editor has loaded: skip
  // metadata-only updates, prompt when dirty, otherwise adopt the new DocxXML.
  const applyRemoteDoc = (dataDoc, source) => {
    const incoming = dataDoc.content || '';
    if (incoming === loadedXmlRef.current) {
      setDoc(dataDoc);
      return 'same';
    }
    if (dataDoc.format === 'sheet') {
      // CSV mirror changes become local drafts; refresh the read-only preview live.
      setDoc(dataDoc);
      setTitle(dataDoc.title || dataDoc.docTitle || '');
      adoptSheetContent(incoming);
      if (source === 'model') show('success', 'CSV 镜像已更新：预览已刷新并生成草稿版本（未同步飞书），确认后点「同步到飞书」');
      return 'updated';
    }
    if (dirtyRef.current) {
      // Do not re-prompt for the same incoming content (e.g. user chose "保留我的编辑" and polling keeps seeing it).
      if (promptedContentRef.current === incoming) return 'prompted';
      promptedContentRef.current = incoming;
      const modelMsg = source === 'model' ? '模型已写入新草稿（未同步飞书），确认后点「同步到飞书」' : '';
      modelPendingRef.current = { doc: dataDoc, content: incoming, source: source || '', message: modelMsg };
      setDialog({ kind: 'model-update' });
      setStatus({ type: 'warning', text: '文档已在外部更新，当前有未保存修改，请选择如何处理' });
      return 'prompt';
    }
    setDoc(dataDoc);
    setTitle(dataDoc.title || dataDoc.docTitle || '');
    adoptContent(incoming);
    if (source === 'model') show('success', '模型已写入新草稿（未同步飞书），确认后点「同步到飞书」');
    return 'updated';
  };

  // Fetch the fresh view of the current doc when the host says it changed
  // (model draft, remote refresh, version switch, ...).
  const handleRemoteDocUpdate = async (event, attempt = 0) => {
    const id = event.docId;
    if (!id || id !== docIdRef.current) return;
    if (localOpsRef.current > 0 && attempt < 6) {
      setTimeout(() => { handleRemoteDocUpdate(event, attempt + 1); }, 150);
      return;
    }
    const seq = ++refreshSeqRef.current;
    try {
      const data = await api(`/doc?id=${encodeURIComponent(id)}`);
      if (seq !== refreshSeqRef.current || docIdRef.current !== id) return;
      applyRemoteDoc(data.doc, event.source || '');
    } catch (error) {
      if (event.source === 'model') show('error', `载入模型草稿失败: ${error.message}`);
    }
  };

  // Polling safety net (2s while a doc is open and the page is visible):
  // the host /api/doc endpoint also runs mirror sync, so this catches external
  // mirror edits even if SSE delivery is delayed or unavailable.
  const pollCurrentDoc = async () => {
    const id = docIdRef.current;
    if (!id || localOpsRef.current > 0 || pollingRef.current || modelPendingRef.current) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    pollingRef.current = true;
    const seq = ++refreshSeqRef.current;
    try {
      const data = await api(`/doc?id=${encodeURIComponent(id)}`);
      if (seq !== refreshSeqRef.current || docIdRef.current !== id) return;
      applyRemoteDoc(data.doc, 'poll');
    } catch { /* transient poll failure; next tick retries */ }
    finally { pollingRef.current = false; }
  };

  React.useEffect(() => {
    loadLibrary();
    api('/settings').then((data) => { if (data) setSettings(data); }).catch(() => { /* ignore */ });
    const disposer = openEvents((event) => {
      if (event.type === 'library-changed') loadLibrary();
      if (event.type === 'doc-updated' && event.docId && event.docId === docIdRef.current) {
        handleRemoteDocUpdate(event);
      }
    });
    const pollTimer = setInterval(() => { if (docIdRef.current) pollCurrentDoc(); }, 2000);
    const onVisible = () => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'hidden' && docIdRef.current) pollCurrentDoc();
    };
    const onFocus = () => { if (docIdRef.current) pollCurrentDoc(); };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
    window.addEventListener?.('focus', onFocus);
    return () => {
      try { disposer && disposer(); } catch { /* ignore */ }
      clearInterval(pollTimer);
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener?.('focus', onFocus);
    };
  }, []);

  /* ---- editor instance lifecycle (created once) ---- */
  const createEditor = () => {
    if (editorRef.current) return editorRef.current;
    const editor = new Editor({
      extensions: buildExtensions(),
      content: { type: 'doc', content: [{ type: 'paragraph' }] },
      editorProps: { attributes: { class: 'lde-prosemirror' } },
    });
    // No setEditorTick here: keystrokes must not re-render the whole panel.
    editor.on('update', () => { setDirty(true); setConfirmSync(false); });
    // Quote bubble is positioned imperatively via rAF, not React state.
    const onSelection = () => {
      const bubble = quoteRef.current;
      if (!bubble) return;
      try {
        const { from, to, empty } = editor.state.selection;
        if (empty || to <= from) { bubble.style.display = 'none'; return; }
        const text = editor.state.doc.textBetween(from, to, '\n');
        if (!text.trim()) { bubble.style.display = 'none'; return; }
        const pane = bubble.parentElement?.getBoundingClientRect();
        if (!pane) { bubble.style.display = 'none'; return; }
        const coords = editor.view.coordsAtPos(from);
        quoteTextRef.current = text;
        // Capture the selected slice as PM JSON so tables/headings keep structure.
        try {
          const slice = editor.state.doc.slice(from, to, true);
          quoteJsonRef.current = { type: 'doc', content: slice.content.toJSON ? slice.content.toJSON() : [] };
        } catch { quoteJsonRef.current = null; }
        requestAnimationFrame(() => {
          if (!bubble.isConnected) return;
          bubble.style.display = 'block';
          bubble.style.left = `${Math.max(6, Math.min(coords.left - pane.left, pane.width - 92))}px`;
          bubble.style.top = `${Math.max(4, coords.top - pane.top - 34)}px`;
        });
      } catch { bubble.style.display = 'none'; }
    };
    editor.on('selectionUpdate', onSelection);
    editorRef.current = editor;
    setEditorReady(true);
    return editor;
  };

  const destroyEditor = () => {
    if (editorRef.current) {
      try { editorRef.current.destroy(); } catch { /* ignore */ }
      editorRef.current = null;
      setEditorReady(false);
    }
  };

  const adoptContent = (xml) => {
    const nextXml = xml || '';
    lastXmlRef.current = nextXml;
    loadedXmlRef.current = nextXml;
    promptedContentRef.current = '';
    if (xml && xml.trim()) {
      const { doc: docJson } = parseDocx(xml);
      const editor = createEditor();
      editor.commands.setContent(docJson, { emitUpdate: false });
    } else if (editorRef.current) {
      editorRef.current.commands.setContent({ type: 'doc', content: [{ type: 'paragraph' }] }, { emitUpdate: false });
    }
    setDirty(false);
    setConfirmSync(false);
    setContentRev((n) => n + 1);   // preview pane re-renders even though editor ref is unchanged
    quoteTextRef.current = '';
    if (quoteRef.current) quoteRef.current.style.display = 'none';
  };

  // Sheet docs hold a JSON snapshot (not DocxXML): never parse them as DocxXML
  // and drop the rich-text editor while a spreadsheet is open.
  const adoptSheetContent = (content) => {
    const next = content || '';
    lastXmlRef.current = next;
    loadedXmlRef.current = next;
    promptedContentRef.current = '';
    destroyEditor();
    setDirty(false);
    dirtyRef.current = false;
    setConfirmSync(false);
    setSheetSel(null);
    setContentRev((n) => n + 1);
    quoteTextRef.current = '';
    if (quoteRef.current) quoteRef.current.style.display = 'none';
  };

  /* ---- document ---- */
  const loadDoc = async (id, silent) => {
    try {
      const data = await api(`/doc?id=${encodeURIComponent(id)}`);
      docIdRef.current = id;
      setDoc(data.doc);
      setDocId(id);
      setTitle(data.doc.title || data.doc.docTitle || '');
      if (data.doc.format === 'sheet') {
        adoptSheetContent(data.doc.content || '');
        if (!silent) show('success', data.doc.needsRefresh ? '表格尚未载入远端内容，请点「从飞书加载」' : `已打开电子表格（${data.doc.versions.length} 个版本）`);
        return;
      }
      adoptContent(data.doc.content || '');
      if (!silent) show('success', data.doc.needsRefresh ? '文档尚未载入远端内容，请点「从飞书加载」' : `已打开文档（${data.doc.versions.length} 个版本）`);
    } catch (error) {
      show('error', `打开文档失败: ${error.message}`);
    }
  };

  // Guard a navigation/close action when there are unsaved edits.
  // force=true bypasses the prompt (used by SSE auto-reload of model versions).
  const guardNavigation = (action, { force = false, label = '离开' } = {}) => {
    if (!force && dirtyRef.current) {
      pendingRef.current = action;
      setDialog({ kind: 'unsaved', label });
      return false;
    }
    action();
    return true;
  };

  const openDoc = (id) => guardNavigation(() => loadDoc(id), { label: '切换文档' });

  const refreshDoc = async () => {
    if (!docId) return;
    setBusy(true);
    localOpsRef.current += 1;
    try {
      const data = await api('/doc/refresh', { method: 'POST', body: { id: docId } });
      const dv = data.doc;
      setDoc(dv);
      setTitle(dv.title || dv.docTitle || '');
      if (dv.format === 'sheet') {
        adoptSheetContent(dv.content || '');
        show('success', `已从飞书加载电子表格（rev ${dv.remote?.revisionId ?? '?'}）`);
      } else {
        adoptContent(dv.content || '');
        show('success', `已从飞书加载（rev ${dv.remote?.revisionId ?? '?'}）`);
      }
    } catch (error) {
      show('error', `从飞书加载失败: ${error.message}`);
    } finally { localOpsRef.current -= 1; setBusy(false); }
  };

  // Shared "从飞书加载" entry: docx asks before discarding unsaved edits;
  // sheet asks before overwriting an unsynced CSV-mirror draft.
  const loadFromFeishu = () => {
    if (!docId) { show('error', '请先打开一篇文档'); return; }
    if (doc?.format === 'sheet') {
      if (doc.sheetDirty) {
        pendingRef.current = () => refreshDoc();
        setDialog({ kind: 'sheet-refresh' });
        return;
      }
      refreshDoc();
      return;
    }
    guardNavigation(() => refreshDoc(), { label: '从飞书加载' });
  };

  // Manual reload from the workbench top bar (visible in edit/split/render):
  // pulls the latest draft from the host store (which also syncs the mirror
  // directory) without switching documents.
  const reloadCurrentDoc = async () => {
    if (!docId) { show('error', '请先打开一篇文档'); return; }
    localOpsRef.current += 1;
    setBusy(true);
    try {
      const data = await api(`/doc?id=${encodeURIComponent(docId)}`);
      const incoming = data.doc.content || '';
      const changed = incoming !== loadedXmlRef.current;
      setDoc(data.doc);
      setTitle(data.doc.title || data.doc.docTitle || '');
      if (changed) {
        adoptContent(incoming);
        show('success', '已重新载入当前文档的最新草稿');
      } else {
        setContentRev((n) => n + 1);
        show('success', '当前文档已是最新内容');
      }
    } catch (error) {
      show('error', `刷新当前文档失败: ${error.message}`);
    } finally { localOpsRef.current -= 1; setBusy(false); }
  };

  const currentXml = () => {
    const editor = editorRef.current;
    if (editor) {
      try { return serializeDocx(title, editor.getJSON()); } catch { /* fallthrough */ }
    }
    return lastXmlRef.current;
  };

  const saveDraft = async () => {
    if (!docId) { show('error', '请先打开一篇文档'); return false; }
    const xml = currentXml();
    if (!xml.trim()) { show('error', '文档内容为空，无法保存'); return false; }
    setBusy(true);
    localOpsRef.current += 1;
    try {
      const data = await api('/doc/version', { method: 'POST', body: { id: docId, content: xml, source: 'manual' } });
      setDoc(data.doc);
      loadedXmlRef.current = xml;
      show('success', data.created ? `已保存草稿（版本：${data.version.label}）` : '内容无变化，未新建版本');
      setDirty(false);
      dirtyRef.current = false;
      return true;
    } catch (error) { show('error', `保存草稿失败: ${error.message}`); return false; }
    finally { localOpsRef.current -= 1; setBusy(false); }
  };

  const syncToFeishu = async () => {
    if (!docId) { show('error', '请先打开一篇文档'); return; }
    if (doc?.format === 'sheet') {
      // Spreadsheet sync is a manual cell-level diff done on the server; no whole-doc overwrite prompt.
      setBusy(true);
      localOpsRef.current += 1;
      try {
        const data = await api('/doc/sync', { method: 'POST', body: { id: docId, confirmOverwrite: true } });
        setDoc(data.doc);
        const n = data.sync?.changedCells ?? 0;
        show('success', n > 0
          ? `已同步到飞书：写入 ${n} 个单元格（rev ${data.sync?.revisionId ?? '?'}）`
          : `表格内容与飞书一致，无需写入（rev ${data.sync?.revisionId ?? '?'}）`);
      } catch (error) {
        show('error', error.code === 'REVISION_CONFLICT' ? `同步冲突：${error.message}` : `同步失败: ${error.message}`);
      } finally { localOpsRef.current -= 1; setBusy(false); }
      return;
    }
    if (!confirmSync) {
      setConfirmSync(true);
      show('warning', '整篇覆盖会重置图片、评论等未以 DocxXML 展示的内容。再次点击「确认同步」继续。');
      return;
    }
    const xml = currentXml();
    const base = doc?.remote?.revisionId;
    setBusy(true);
    localOpsRef.current += 1;
    try {
      const data = await api('/doc/sync', {
        method: 'POST',
        body: { id: docId, content: xml, baseRevisionId: base, confirmOverwrite: true },
      });
      setDoc(data.doc);
      loadedXmlRef.current = xml;
      setDirty(false);
      dirtyRef.current = false;
      setConfirmSync(false);
      show('success', `已同步到飞书（rev ${data.sync?.revisionId ?? '?'}）`);
    } catch (error) {
      setConfirmSync(false);
      show('error', error.code === 'REVISION_CONFLICT' ? `同步冲突：${error.message}` : `同步失败: ${error.message}`);
    } finally { localOpsRef.current -= 1; setBusy(false); }
  };

  /* ---- library tree actions ---- */
  const createNode = async (type, t, url, parentId) => {
    try {
      const data = await api('/library/node', { method: 'POST', body: { type, title: t, url, parentId } });
      if (type === 'doc') { setDocId(data.node.id); await loadDoc(data.node.id, true); }
      show('success', type === 'folder' ? '已新建目录' : '已添加文档');
    } catch (error) { show('error', error.message); }
  };

  const deleteNode = async (id) => {
    try {
      const data = await api('/library/node/delete', { method: 'POST', body: { id } });
      if (id === docIdRef.current) {
        docIdRef.current = null;
        loadedXmlRef.current = '';
        modelPendingRef.current = null;
        setDocId(null); setDoc(null); destroyEditor();
      }
      show('success', `已删除 ${data.removed?.length ?? 1} 个节点`);
    } catch (error) { show('error', error.message); }
  };

  const renameNode = async (id, t) => {
    try { await api('/library/node/update', { method: 'POST', body: { id, title: t } }); }
    catch (error) { show('error', error.message); }
  };

  const updateNode = async (id, patch) => {
    try { await api('/library/node/update', { method: 'POST', body: { id, ...patch } }); }
    catch (error) { show('error', error.message); }
  };

  const createFeishuDoc = async (t, parentId) => {
    setBusy(true);
    try {
      const data = await api('/doc/create', { method: 'POST', body: { title: t || '未命名文档', parentId } });
      show('success', `已在飞书创建文档${data.created?.permissionGrant?.status === 'granted' ? '（已获授权）' : ''}`);
      setDocId(data.node.id);
      await loadDoc(data.node.id, true);
    } catch (error) { show('error', `创建飞书文档失败: ${error.message}`); }
    finally { setBusy(false); }
  };

  const defaultNewParentId = () => {
    const curId = docIdRef.current;
    if (!curId) return '';
    const cur = nodes.find((n) => n.id === curId);
    return cur?.parentId || '';
  };

  const importFeishuDocs = async ({ parentId, items }) => {
    const data = await api('/feishu/import', { method: 'POST', body: { parentId: parentId || null, items } });
    await loadLibrary();
    const results = data?.results || [];
    const okCount = results.filter((r) => r.ok && !r.skipped).length;
    const skipped = results.filter((r) => r.skipped).length;
    const failed = results.filter((r) => !r.ok).length;
    show(failed ? 'warning' : 'success', `已加入 ${okCount} 篇（已拉取正文）${skipped ? `，跳过 ${skipped} 篇（已在目录）` : ''}${failed ? `，失败 ${failed} 篇` : ''}`);
    return data;
  };

  const moveNode = async (id, parentId) => {
    try { await api('/library/node/update', { method: 'POST', body: { id, parentId } }); show('success', '已移动节点'); }
    catch (error) { show('error', `移动失败: ${error.message}`); }
  };

  /* ---- versions ---- */
  const activateVersion = async (versionId) => {
    if (!docId) return;
    localOpsRef.current += 1;
    try {
      const data = await api('/doc/activate', { method: 'POST', body: { id: docId, versionId } });
      setDoc(data.doc);
      adoptContent(data.doc.content || '');
      show('success', '已切换到该版本');
    } catch (error) { show('error', error.message); }
    finally { localOpsRef.current -= 1; }
  };

  const deleteVersion = async (versionId) => {
    if (!docId) return;
    localOpsRef.current += 1;
    try { const data = await api('/doc/version/delete', { method: 'POST', body: { id: docId, versionId } }); setDoc(data.doc); show('success', '版本已删除'); }
    catch (error) { show('error', error.message); }
    finally { localOpsRef.current -= 1; }
  };

  const cleanupVersions = async () => {
    if (!docId) return;
    localOpsRef.current += 1;
    try {
      const data = await api('/doc/cleanup', { method: 'POST', body: { id: docId } });
      setDoc(data.doc);
      show('success', `已清理 ${data.removedCount ?? 0} 个历史版本，仅保留当前`);
    } catch (error) { show('error', error.message); }
    finally { localOpsRef.current -= 1; }
  };

  /* ---- reference into DSH composer ---- */
  const quoteSelection = async () => {
    if (!doc) return;
    const editor = editorRef.current;
    const label = title || doc.title || '飞书文档';
    const sourceId = doc.token || doc.id || '';
    const { from, to } = editor?.state?.selection || {};
    const startBlock = editor && from ? (editor.state.doc.resolve(Math.min(from, editor.state.doc.content.size)).index(0) + 1) : 0;
    const endBlock = editor && to ? (editor.state.doc.resolve(Math.min(to, editor.state.doc.content.size)).index(0) + 1) : 0;
    // Prefer the structured slice (tables/headings preserved); fall back to plain text.
    let markdown = '';
    if (quoteJsonRef.current) markdown = docJsonToMarkdown(quoteJsonRef.current);
    if (!markdown.trim()) markdown = quoteTextRef.current || '';
    if (!markdown.trim()) return;
    const quoted = buildQuotePayload({ title: label, sourceId, markdown, startBlock, endBlock, mirrorPath: doc.mirrorPath || '' });
    const res = await insertQuoteIntoComposer(quoted);
    show(res.ok ? 'success' : 'error', res.ok
      ? (res.method === 'insertQuote' ? '已引用到 DSH 输入框（原生只读引用）'
        : res.method === 'clipboard' ? '已复制结构化引用到剪贴板，请在对话里粘贴'
          : '已引用到 DSH 输入框（兼容文本格式，保留表格/标题）')
      : '引用失败：未找到对话输入框，且剪贴板不可用');
    quoteTextRef.current = '';
    quoteJsonRef.current = null;
    if (quoteRef.current) quoteRef.current.style.display = 'none';
  };

  const insertQuoteWithFeedback = async (quoted, okLabel) => {
    const res = await insertQuoteIntoComposer(quoted);
    show(res.ok ? 'success' : 'error', res.ok
      ? (res.method === 'insertQuote' ? `已引用${okLabel}到 DSH 输入框（原生只读引用）`
        : res.method === 'clipboard' ? `已复制${okLabel}结构化引用到剪贴板`
          : `已引用${okLabel}到 DSH 输入框（兼容文本格式）`)
      : '引用失败：未找到对话输入框，且剪贴板不可用');
  };

  // Quote a selected cell range of a spreadsheet as a Markdown table.
  const quoteSheetSelection = async (payload) => {
    const p = payload || sheetSel;
    if (!p || !doc) return;
    const markdown = sheetRangeToMarkdown(p.sheetTitle, p.range, p.rows);
    if (!markdown.trim()) { show('error', '所选区域为空，无法引用'); return; }
    const baseTitle = title || doc.title || doc.docTitle || '飞书表格';
    const quoted = buildQuotePayload({
      title: `${baseTitle} · ${p.sheetTitle}!${p.range}`,
      sourceId: doc.token || docId || '',
      mirrorPath: doc.mirrorPath || '',
      markdown,
    });
    await insertQuoteWithFeedback(quoted, `所选区域（${p.sheetTitle}!${p.range}）`);
  };

  // Quote the whole document via the @ mention source (structured Markdown).
  const quoteWholeDoc = async (docId) => {
    try {
      const data = await api(`/doc?id=${encodeURIComponent(docId)}`);
      const dv = data.doc || {};
      if (dv.format === 'sheet') {
        const markdown = sheetSnapshotToMarkdown(dv.content || '');
        if (!markdown.trim()) { show('error', '该表格内容为空，无法引用'); return; }
        const quoted = buildQuotePayload({
          title: dv.title || dv.docTitle || '飞书表格',
          sourceId: dv.token || docId,
          mirrorPath: dv.mirrorPath || '',
          markdown,
        });
        await insertQuoteWithFeedback(quoted, '整张表格');
        return;
      }
      const parsed = parseDocx(dv.content || '');
      const markdown = docJsonToMarkdown(parsed.doc);
      if (!markdown.trim()) { show('error', '该文档内容为空，无法引用'); return; }
      const quoted = buildQuotePayload({
        title: dv.title || dv.docTitle || parsed.title || '飞书文档',
        sourceId: dv.token || docId,
        mirrorPath: dv.mirrorPath || '',
        markdown,
      });
      const res = await insertQuoteIntoComposer(quoted);
      show(res.ok ? 'success' : 'error', res.ok
        ? (res.method === 'insertQuote' ? '已引用整篇文档到 DSH 输入框（原生只读引用）'
          : res.method === 'clipboard' ? '已复制整篇结构化引用到剪贴板' : '已引用整篇文档到 DSH 输入框（兼容文本格式）')
        : '引用失败：未找到对话输入框');
    } catch (error) { show('error', `整篇引用失败: ${error.message}`); }
  };

  /* ---- table row/column helpers ---- */
  // Compute the doc position of the first paragraph inside table cell (row, col).
  const tableCaretPos = (tablePos, rowIdx, colIdx) => {
    const editor = editorRef.current;
    const table = editor?.state?.doc?.nodeAt(tablePos);
    if (!table || table.type.name !== 'table') return null;
    const rows = [];
    for (let r = 0; r < table.childCount; r += 1) rows.push(table.child(r));
    if (!rows.length) return null;
    const ri = Math.max(0, Math.min(rowIdx, rows.length - 1));
    let pos = tablePos + 1;
    for (let i = 0; i < ri; i += 1) pos += rows[i].nodeSize;
    pos += 1; // into row
    const row = rows[ri];
    const cells = [];
    for (let c = 0; c < row.childCount; c += 1) cells.push(row.child(c));
    if (!cells.length) return null;
    const ci = Math.max(0, Math.min(colIdx, cells.length - 1));
    for (let i = 0; i < ci; i += 1) pos += cells[i].nodeSize;
    pos += 2; // into cell + into first paragraph
    return pos;
  };

  const replaceTableAndFocus = (from, to, nextTable, focusRow, focusCol, okMsg) => {
    const editor = editorRef.current;
    if (!editor) return;
    try {
      editor.chain().focus().insertContentAt({ from, to }, nextTable).run();
      const pos = tableCaretPos(from, focusRow, focusCol);
      if (pos !== null) { try { editor.chain().focus().setTextSelection(pos).run(); } catch { /* keep default caret */ } }
      setDirty(true);
      if (okMsg) show('success', okMsg);
    } catch (error) { show('error', `表格操作失败: ${error.message}`); }
  };

  // op: before-row | after-row | before-col | after-col | delete-row | delete-col
  const applyTableOpToContext = (ctx, op, count = 1) => {
    if (!ctx || ctx.rowIndex < 0 || ctx.colIndex < 0) { show('warning', '请先把光标点进某个单元格（不是选中整表）再操作行列'); return; }
    const n = Math.max(1, Number(count) || 1);
    let next = null; let msg = ''; let focusRow = ctx.rowIndex; let focusCol = ctx.colIndex;
    switch (op) {
      case 'before-row':
        next = insertTableRows(ctx.json, { index: ctx.rowIndex, before: true, count: n });
        msg = `已在第 ${ctx.rowIndex + 1} 行上方插入 ${n} 行`; focusRow = ctx.rowIndex; break;
      case 'after-row':
        next = insertTableRows(ctx.json, { index: ctx.rowIndex, before: false, count: n });
        msg = `已在第 ${ctx.rowIndex + 1} 行下方插入 ${n} 行`; focusRow = ctx.rowIndex + n; break;
      case 'before-col':
        next = insertTableCols(ctx.json, { index: ctx.colIndex, before: true, count: n });
        msg = `已在第 ${ctx.colIndex + 1} 列左侧插入 ${n} 列`; focusCol = ctx.colIndex; break;
      case 'after-col':
        next = insertTableCols(ctx.json, { index: ctx.colIndex, before: false, count: n });
        msg = `已在第 ${ctx.colIndex + 1} 列右侧插入 ${n} 列`; focusCol = ctx.colIndex + n; break;
      case 'delete-row': {
        const res = deleteTableRow(ctx.json, ctx.rowIndex);
        if (!res.removed) { show('warning', '至少保留一行，无法再删'); return; }
        next = res.table; msg = `已删除第 ${ctx.rowIndex + 1} 行`;
        focusRow = Math.min(ctx.rowIndex, Math.max(0, tableSize(next).rows - 1)); break;
      }
      case 'delete-col': {
        const res = deleteTableCol(ctx.json, ctx.colIndex);
        if (!res.removed) { show('warning', '至少保留一列，无法再删'); return; }
        next = res.table; msg = `已删除第 ${ctx.colIndex + 1} 列`;
        focusCol = Math.min(ctx.colIndex, Math.max(0, tableSize(next).cols - 1)); break;
      }
      default: return;
    }
    replaceTableAndFocus(ctx.from, ctx.to, next, focusRow, focusCol, msg);
  };

  const applyTableOp = (op, count = 1) => {
    const editor = editorRef.current;
    if (!editor) return;
    const ctx = tableContextAtSelection(editor);
    if (!ctx) { show('warning', '请先把光标点进表格里，再操作行列'); return; }
    if (ctx.wholeTable || ctx.rowIndex < 0 || ctx.colIndex < 0) { show('warning', '请先把光标点进某个单元格（不是选中整表）再操作行列'); return; }
    applyTableOpToContext(ctx, op, count);
  };

  const saveSettings = async (mirrorRoot) => {
    try {
      const data = await api('/settings', { method: 'POST', body: { mirrorRoot } });
      if (data) setSettings(data);
      await loadLibrary();
      if (docId) {
        try {
          const fresh = await api(`/doc?id=${encodeURIComponent(docId)}`);
          if (fresh?.doc) setDoc((prev) => (prev ? { ...prev, mirrorPath: fresh.doc.mirrorPath, versions: fresh.doc.versions, remote: fresh.doc.remote, activeVersionId: fresh.doc.activeVersionId } : prev));
        } catch { /* ignore */ }
      }
      show('success', `镜像目录已更新：${data?.mirrorRoot || mirrorRoot}`);
    } catch (error) { show('error', `保存镜像设置失败: ${error.message}`); }
  };

  /* ---- render helpers ---- */
  const tree = (parentId, depth) => nodes
    .filter((n) => (n.parentId || null) === (parentId || null))
    .sort((a, b) => (a.type === 'folder' ? 0 : 1) - (b.type === 'folder' ? 0 : 1) || (a.title || '').localeCompare(b.title || ''))
    .map((n) => {
      const isFolder = n.type === 'folder';
      const isCollapsed = !!collapsed[n.id];
      const dropOn = dropTarget === n.id;
      return (
        <React.Fragment key={n.id}>
          <div
            className={`lde-tree-row${n.id === docId ? ' selected' : ''}${dropOn ? ' drop-target' : ''}`}
            style={{ paddingLeft: 6 + depth * 14 }}
            draggable
            onDragStart={(e) => { dragRef.current = n.id; e.dataTransfer.effectAllowed = 'move'; }}
            onDragOver={(e) => { if (dragRef.current && dragRef.current !== n.id) { e.preventDefault(); setDropTarget(n.id); } }}
            onDragLeave={() => { if (dropTarget === n.id) setDropTarget(null); }}
            onDrop={(e) => {
              e.preventDefault();
              const from = dragRef.current; dragRef.current = null; setDropTarget(null);
              if (!from || from === n.id) return;
              moveNode(from, isFolder ? n.id : (n.parentId || null));
            }}
            onDragEnd={() => { dragRef.current = null; setDropTarget(null); }}
          >
            {isFolder ? (
              <span className="lde-tree-caret" onClick={(e) => { e.stopPropagation(); setCollapsed((c) => ({ ...c, [n.id]: !c[n.id] })); }}>
                <CaretIcon open={!isCollapsed} />
              </span>
            ) : <span className="lde-tree-caret lde-tree-spacer" />}
            <span className="lde-tree-icon">{isFolder ? <FolderIcon open={!isCollapsed} /> : <DocIcon />}</span>
            <span className="lde-tree-name" onClick={() => { if (!isFolder) { if (n.id !== docId) openDoc(n.id); } else setCollapsed((c) => ({ ...c, [n.id]: !c[n.id] })); }}>{n.title}</span>
            {!isFolder && dirty && n.id === docId && <span className="lde-tree-dot" />}
            <span className="lde-tree-actions">
              <button className="lde-ico" onClick={() => setDialog({ kind: isFolder ? 'rename' : 'edit-doc', node: n })}>改</button>
              <button className="lde-ico" onClick={() => setDialog({ kind: 'delete', node: n })}>删</button>
              {!isFolder && <button className="lde-ico" onClick={() => loadDoc(n.id, true)} title="重载本地草稿（含模型 / 镜像改动）">↻</button>}
            </span>
          </div>
          {isFolder && !isCollapsed && tree(n.id, depth + 1)}
        </React.Fragment>
      );
    });

  const rawCount = doc && doc.format !== 'sheet' ? countRawBlocks(parseDocx(doc.content || '').doc) : 0;

  const versionsTab = (
    <div className="lde-ver-list">
      {doc && <div className="lde-meta" style={{ marginBottom: 6 }}>
        <div><strong>飞书 rev</strong> {doc.remote?.revisionId ?? '未同步'}</div>
        <div><strong>{doc.format === 'sheet' ? '表格状态' : '同步状态'}</strong> {doc.format === 'sheet'
          ? (doc.sheetDirty ? '有未同步的本地草稿（来自 CSV 镜像）' : (doc.remote?.lastSyncedAt ? `已同步 ${fmtTime(doc.remote.lastSyncedAt)}` : '未同步'))
          : (dirty ? '有未保存修改' : (doc.remote?.lastSyncedAt ? `已同步 ${fmtTime(doc.remote.lastSyncedAt)}` : '未同步'))}</div>
        {doc.format === 'sheet' && <div><strong>类型</strong> 电子表格（只读预览，编辑 CSV 镜像后自动刷新预览并生成草稿版本）</div>}
        {doc.mirrorPath && <div><strong>{doc.format === 'sheet' ? 'CSV 镜像目录' : '镜像文件'}</strong> <span style={{ wordBreak: 'break-all', fontFamily: 'var(--dsw-alias-font-mono, monospace)', fontSize: 11 }}>{doc.mirrorPath}</span></div>}
        {rawCount > 0 && <div><strong>保留原始块</strong> {rawCount} 个（同步时原样保留）</div>}
        <div className="lde-side-actions"><button className="lde-btn sm" onClick={loadFromFeishu} disabled={busy}>从飞书加载</button></div>
      </div>}
      {(doc?.versions || []).slice().reverse().map((v) => (
        <div key={v.id} className={`lde-ver${v.id === doc.activeVersionId ? ' current' : ''}`}>
          <div className="lde-ver-top">
            <span className="lde-ver-label">{v.label}</span>
            <span className={`lde-tag${v.id === doc.activeVersionId ? ' current' : ''}${v.source === 'model' ? ' model' : ''}`}>
              {v.source === 'model' ? '模型' : v.source === 'sync' ? '已同步' : v.source === 'initial' ? '初始' : '草稿'}
            </span>
          </div>
          <div className="lde-ver-sub"><span>{fmtTime(v.createdAt)}</span>{v.note && <span>· {v.note}</span>}<span>· {v.bytes} 字</span></div>
          <div className="lde-ver-actions">
            <button className="lde-btn sm" onClick={() => activateVersion(v.id)} disabled={v.id === doc.activeVersionId}>切换到此版</button>
            <button className="lde-btn sm danger" onClick={() => deleteVersion(v.id)} disabled={(doc?.versions || []).length <= 1}>删除</button>
          </div>
        </div>
      ))}
      {(doc?.versions || []).length > 1 && <button className="lde-btn sm" onClick={cleanupVersions}>清理历史版本（仅保留当前）</button>}
      {!doc && <div className="lde-tree-empty">打开文档后可在这里查看 / 切换版本。</div>}
    </div>
  );

  const drawer = drawerCollapsed ? null : (
    <div className="lde-tree lde-drawer" style={{ flex: `0 0 ${drawerWidth}px`, width: drawerWidth }}>
      <div className="lde-drawer-tabs">
        <button className={drawerTab === 'tree' ? 'on' : ''} onClick={() => setDrawerTab('tree')}>目录</button>
        <button className={drawerTab === 'versions' ? 'on' : ''} onClick={() => setDrawerTab('versions')}>版本</button>
      </div>
      {drawerTab === 'tree' ? (
        <>
          <div className="lde-tree-head">
            <button className="lde-btn sm" onClick={() => setDialog({ kind: 'new-folder' })}>＋目录</button>
            <button className="lde-btn sm" onClick={() => setDialog({ kind: 'new-doc', parentId: defaultNewParentId() })}>＋文档</button>
          </div>
          <div
            className="lde-tree-list"
            onDragOver={(e) => { if (dragRef.current && e.target === e.currentTarget) { e.preventDefault(); setDropTarget('__root__'); } }}
            onDragLeave={(e) => { if (e.target === e.currentTarget && dropTarget === '__root__') setDropTarget(null); }}
            onDrop={(e) => {
              if (e.target !== e.currentTarget) return;
              e.preventDefault();
              const from = dragRef.current; dragRef.current = null; setDropTarget(null);
              if (from) moveNode(from, null);
            }}
          >
            {nodes.length === 0 ? (
              <div className="lde-tree-empty">还没有文档。点「＋目录」建目录；点「＋文档」可从飞书选择已有文档、粘贴链接或新建飞书文档。</div>
            ) : tree(null, 0)}
          </div>
          <div className="lde-tree-foot lde-mirror-foot">
            <div>镜像：<span className="lde-mirror-path">{settings.mirrorRoot || doc?.mirrorPath || '未设置'}</span></div>
            <div><button className="lde-btn sm" onClick={() => setDialog({ kind: 'settings', mirrorRoot: settings.mirrorRoot || '' })}>镜像设置</button></div>
          </div>
        </>
      ) : (
        <div className="lde-side-body">{versionsTab}</div>
      )}
    </div>
  );

  const drawerHandle = drawerCollapsed ? (
    <div className="lde-split-handle thin has-pill" title="展开文档管理抽屉">
      <button
        type="button"
        className="lde-collapse-handle"
        title="展开目录抽屉"
        aria-label="展开目录抽屉"
        onClick={() => setDrawerCollapsed(false)}
      >›</button>
    </div>
  ) : (
    <div
      className="lde-split-handle has-pill"
      title="拖动调整文档管理宽度"
      onPointerDown={(e) => {
        e.preventDefault();
        const startX = e.clientX, startW = drawerWidth;
        const move = (ev) => setDrawerWidth(Math.max(160, Math.min(startW + (ev.clientX - startX), 420)));
        const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
      }}
      onDoubleClick={() => setDrawerCollapsed(true)}
    >
      <button
        type="button"
        className="lde-collapse-handle"
        title="折叠目录抽屉"
        aria-label="折叠目录抽屉"
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => { e.stopPropagation(); setDrawerCollapsed(true); }}
      >‹</button>
    </div>
  );

  const toolbar = editorReady ? (
    <div className="lde-toolbar">
      <div className="lde-toolbar-row">
        <button className="lde-tb b" onClick={() => editorRef.current.chain().focus().toggleBold().run()}>B</button>
        <button className="lde-tb i" onClick={() => editorRef.current.chain().focus().toggleItalic().run()}>I</button>
        <button className="lde-tb u" onClick={() => editorRef.current.chain().focus().toggleUnderline().run()}>U</button>
        <button className="lde-tb s" onClick={() => editorRef.current.chain().focus().toggleStrike().run()}>S</button>
        <span className="lde-tb-sep" />
        {[1, 2, 3].map((lv) => (
          <button key={lv} className="lde-tb" onClick={() => editorRef.current.chain().focus().toggleHeading({ level: lv }).run()}>H{lv}</button>
        ))}
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().setParagraph().run()}>正文</button>
        <span className="lde-tb-sep" />
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().toggleBulletList().run()}>• 列表</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().toggleOrderedList().run()}>1. 列表</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().toggleBlockquote().run()}>引用</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().toggleCodeBlock().run()}>代码</button>
        <span className="lde-tb-sep" />
        <button className="lde-tb" onClick={() => setDialog({ kind: 'table', action: 'insert', rows: 3, cols: 3 })}>＋表格</button>
        <button className="lde-tb" onClick={() => {
          const ctx = tableContextAtSelection(editorRef.current);
          if (!ctx) { show('warning', '请先把光标点进表格里，再调整行列'); return; }
          setDialog({
            kind: 'table', action: 'operate',
            from: ctx.from, to: ctx.to, json: ctx.json,
            rowIndex: ctx.rowIndex, colIndex: ctx.colIndex,
            rows: ctx.rows, cols: ctx.cols, wholeTable: ctx.wholeTable,
          });
        }}>表格设置</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().setHorizontalRule().run()}>分割线</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().insertContent(createEmptyCallout()).run()}>高亮块</button>
        <button className="lde-tb" onClick={() => editorRef.current.chain().focus().insertContent({ type: 'feiCheckbox', attrs: { done: false }, content: [{ type: 'text', text: '待办事项' }] }).run()}>待办</button>
      </div>
      <div className="lde-toolbar-row">
        <span className="lde-palette-label">表格行列</span>
        <button className="lde-tb" onClick={() => applyTableOp('before-row')} title="在光标所在行上方插入 1 行">上插行</button>
        <button className="lde-tb" onClick={() => applyTableOp('after-row')} title="在光标所在行下方插入 1 行">下插行</button>
        <button className="lde-tb" onClick={() => applyTableOp('before-col')} title="在光标所在列左侧插入 1 列">左插列</button>
        <button className="lde-tb" onClick={() => applyTableOp('after-col')} title="在光标所在列右侧插入 1 列">右插列</button>
        <button className="lde-tb" onClick={() => applyTableOp('delete-row')} title="删除光标所在行">删行</button>
        <button className="lde-tb" onClick={() => applyTableOp('delete-col')} title="删除光标所在列">删列</button>
        <span className="lde-tb-sep" />
        <button className="lde-tb" onClick={() => { if (!selectWholeTable(editorRef.current)) show('warning', '请先把光标点进表格里，再选中整表'); }} title="选中整个表格（用于引用整表）">选中整表</button>
      </div>
      <div className="lde-toolbar-row">
        <span className="lde-palette-label">文字颜色</span>
        <span className="lde-palette">
          <button className="lde-swatch none" onClick={() => editorRef.current.chain().focus().unsetFeiTextColor().run()} title="清除" />
          {FEI_TEXT_COLOR_NAMES.map((c) => (
            <button key={c} className="lde-swatch" style={{ background: feiColorHex(c) }} onClick={() => editorRef.current.chain().focus().setFeiTextColor({ color: c }).run()} title={c} />
          ))}
        </span>
        <span className="lde-tb-sep" />
        <span className="lde-palette-label">背景</span>
        <span className="lde-palette">
          <button className="lde-swatch none" onClick={() => editorRef.current.chain().focus().unsetFeiBgColor().run()} title="清除" />
          {FEI_BG_COLOR_NAMES.map((c) => (
            <button key={c} className="lde-swatch" style={{ background: feiBgHex(c) }} onClick={() => editorRef.current.chain().focus().setFeiBgColor({ bg: c }).run()} title={c} />
          ))}
        </span>
      </div>
    </div>
  ) : null;

  const editorPane = (
    <div className="lde-editor-pane">
      {toolbar}
      <div className="lde-editor-host lde-lark">
        <EditorMount editor={editorRef.current} />
      </div>
      <button ref={quoteRef} className="lde-quote-bubble" style={{ display: 'none' }} onMouseDown={(e) => e.preventDefault()} onClick={quoteSelection}>＋引用</button>
    </div>
  );

  const isSheet = !!(doc && doc.format === 'sheet');
  const workspace = doc ? (
    isSheet ? (
      <div className="lde-workspace">
        <SheetPreview
          content={doc.content || ''}
          docKey={doc.id}
          mirrorPath={doc.mirrorPath || ''}
          rev={contentRev}
          onQuoteSelection={quoteSheetSelection}
          onSelectionChange={handleSheetSelection}
        />
      </div>
    ) : view === 'edit' ? <div className="lde-workspace">{editorPane}</div>
      : view === 'split' ? <div className="lde-workspace">{editorPane}<PreviewPane editor={editorRef.current} title={title} rev={contentRev} bordered /></div>
        : <div className="lde-workspace"><PreviewPane editor={editorRef.current} title={title} rev={contentRev} /></div>
  ) : (
    <div className="lde-empty">
      <h3>飞书云文档工作台</h3>
      <p>左侧新建目录 / 添加飞书文档链接，选择文档开始编辑</p>
      <p>所见即所得 · 文字颜色/背景 · 草稿与版本 · 一键同步飞书</p>
    </div>
  );

  const actionBar = doc ? (
    <div className="lde-actionbar">
      <button className="lde-btn" onClick={() => quoteWholeDoc(docId)} disabled={busy} title={isSheet ? '把整张表格以 Markdown 表格引用到 DSH 对话' : '把整篇文档以结构化 Markdown 引用到 DSH 对话'}>引用整篇</button>
      {isSheet ? (
        <>
          <button className="lde-btn" onClick={() => quoteSheetSelection(sheetSel)} disabled={busy || !sheetSel} title="把选中的单元格区域以 Markdown 表格引用到 DSH 对话">
            {sheetSel ? `引用所选 ${sheetSel.rows.length}×${(sheetSel.rows[0] || []).length}` : '引用所选'}
          </button>
          <button className="lde-btn" onClick={loadFromFeishu} disabled={busy} title="从飞书拉取表格最新内容到本地（覆盖本地草稿前会确认，旧草稿保留在版本里）">从飞书加载</button>
          <button className="lde-btn" onClick={syncToFeishu} disabled={busy} title="只把本地草稿相对上次加载/同步改动的单元格写回飞书">同步到飞书</button>
          <span className="lde-status" style={{ color: status.type === 'error' ? 'var(--lde-danger)' : status.type === 'warning' ? 'var(--lde-warning)' : status.type === 'success' ? 'var(--lde-success)' : undefined }}>
            {status.text || (doc.sheetDirty ? '● 有未同步的本地草稿' : '已同步')}
          </span>
        </>
      ) : (
        <>
          <button className="lde-btn primary" onClick={saveDraft} disabled={busy}>保存草稿</button>
          <button className="lde-btn" onClick={loadFromFeishu} disabled={busy} title="从飞书拉取最新正文到本地（有未保存修改时会先确认，旧草稿保留在版本里）">从飞书加载</button>
          <button className={`lde-btn${confirmSync ? ' danger' : ''}`} onClick={syncToFeishu} disabled={busy}>{confirmSync ? '确认同步到飞书' : '同步到飞书'}</button>
          <span className="lde-status" style={{ color: status.type === 'error' ? 'var(--lde-danger)' : status.type === 'warning' ? 'var(--lde-warning)' : status.type === 'success' ? 'var(--lde-success)' : undefined }}>
            {status.text || (dirty ? '● 有未保存修改' : '已同步')}
          </span>
          {dirty && <span className="lde-dirty on">未保存</span>}
        </>
      )}
    </div>
  ) : null;

  return (
    <div className="lde-app" style={{ height: '100%' }}>
      <div className="lde-root">
        {drawer}
        {drawerHandle}
        <div className="lde-main">
          <div className="lde-topbar">
            {drawerCollapsed && <button className="lde-btn sm ghost" onClick={() => setDrawerCollapsed(false)} title="展开文档管理">☰</button>}
            <input className="lde-title-input" value={title} placeholder="文档标题" onChange={(e) => { setTitle(e.target.value); if (!isSheet) setDirty(true); }} disabled={!doc || isSheet} />
            {doc && <button
              className="lde-btn sm ghost lde-reload-btn"
              onClick={() => guardNavigation(() => { reloadCurrentDoc(); }, { label: '刷新当前文档' })}
              disabled={busy || !docId}
              title="重新载入当前文档的最新草稿（含模型/镜像改动）"
            >↻ 刷新</button>}
            {doc && !isSheet && <div className="lde-seg">
              <button className={view === 'edit' ? 'on' : ''} onClick={() => setView('edit')}>编辑</button>
              <button className={view === 'split' ? 'on' : ''} onClick={() => setView('split')}>分屏</button>
              <button className={view === 'render' ? 'on' : ''} onClick={() => setView('render')}>渲染</button>
            </div>}
            {doc && isSheet && <span className="lde-sheet-badge">只读预览</span>}
            {overlay && <button className="lde-btn sm ghost" onClick={() => guardNavigation(() => setOverlayOpen(false), { label: '关闭工作台' })} title="关闭工作台，返回对话">✕ 关闭</button>}
          </div>
          {workspace}
          {actionBar}
        </div>
      </div>
      {dialog && <Dialog
        dialog={dialog} nodes={nodes}
        onClose={() => {
          setDialog(null);
          if (dialog.kind !== 'unsaved') pendingRef.current = null;
          if (dialog.kind === 'model-update') modelPendingRef.current = null;
        }}
        onCreate={createNode} onDelete={deleteNode} onRename={renameNode}
        onUpdate={updateNode} onCreateFeishu={createFeishuDoc}
        onImport={importFeishuDocs}
        onSaveSettings={saveSettings}
        onModelLoad={() => {
          const pending = modelPendingRef.current;
          modelPendingRef.current = null;
          setDialog(null);
          if (!pending) return;
          setDoc(pending.doc);
          setTitle(pending.doc.title || pending.doc.docTitle || '');
          adoptContent(pending.content);
          show('success', pending.message || '已载入最新文档内容');
        }}
        onModelKeep={() => {
          const pending = modelPendingRef.current;
          modelPendingRef.current = null;
          setDialog(null);
          if (pending?.doc) setDoc(pending.doc);   // keep editor content; still show the new draft in 版本
          show('warning', '已保留当前编辑；新草稿已存入「版本」页（未载入）');
        }}
        onTableSubmit={(payload) => {
          const editor = editorRef.current;
          if (!editor) return;
          if (payload.kind === 'insert') {
            const table = createTableNode(payload.rows, payload.cols, true);
            try {
              const sel = editor.state.selection;
              editor.chain().focus().insertContentAt({ from: sel.from, to: sel.to }, table).run();
              setDirty(true);
              show('success', `已插入 ${payload.rows} 行 × ${payload.cols} 列表格`);
            } catch (error) { show('error', `插入表格失败: ${error.message}`); }
            return;
          }
          if (payload.kind === 'resize') {
            try {
              const resized = resizeTableNode(dialog.json, payload.rows, payload.cols);
              replaceTableAndFocus(dialog.from, dialog.to, resized, 0, 0, `表格已调整为 ${payload.rows} 行 × ${payload.cols} 列`);
            } catch (error) { show('error', `调整表格失败: ${error.message}`); }
            return;
          }
          if (payload.kind === 'op') {
            applyTableOpToContext({
              from: dialog.from, to: dialog.to, json: dialog.json,
              rowIndex: dialog.rowIndex, colIndex: dialog.colIndex,
            }, payload.op, payload.count);
          }
        }}
        onUnsavedSave={async () => {
          const ok = await saveDraft();
          if (ok) { const action = pendingRef.current; pendingRef.current = null; setDialog(null); if (action) action(); }
        }}
        onUnsavedDiscard={() => {
          const action = pendingRef.current; pendingRef.current = null; setDialog(null);
          setDirty(false); dirtyRef.current = false;
          if (action) action();
        }}
        onSheetRefreshConfirm={() => {
          const action = pendingRef.current; pendingRef.current = null; setDialog(null);
          if (action) action();
        }}
      />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Feishu doc picker: pick existing docs from search / drive / wiki    */
/* ------------------------------------------------------------------ */

function selKey(item) {
  return item?.token || item?.url || item?.key || '';
}

function PickerError({ error, onAuth }) {
  if (!error) return null;
  const code = error?.code || '';
  const isAuth = code === 'AUTH_REQUIRED' || code === 'SCOPE_REQUIRED';
  return (
    <div className="lde-picker-err">
      {isAuth ? (
        <>
          <div style={{ fontWeight: 500 }}>{code === 'AUTH_REQUIRED' ? '需要先登录飞书用户身份' : '飞书应用缺少所需权限'}</div>
          <div style={{ marginTop: 4 }}>{error.message}</div>
          <div style={{ marginTop: 4 }}>可点下方「登录 / 授权飞书」在本机发起授权（scope 需包含 <code>search:docs:read</code>、<code>drive:drive:readonly</code>、<code>space:document:retrieve</code>、<code>wiki:space:retrieve</code>、<code>wiki:node:retrieve</code>）；也可在终端执行 <code>lark-cli auth login --domain docs,drive,wiki</code>。</div>
          {error.hint ? <div style={{ marginTop: 4 }}>提示：{error.hint}</div> : null}
          {onAuth && <div style={{ marginTop: 8 }}><button className="lde-btn primary" onClick={onAuth}>登录 / 授权飞书</button></div>}
        </>
      ) : <div>{error?.message || String(error)}</div>}
    </div>
  );
}

function PickRow({ item, inLibrary, selected, onToggle, onEnter, enterLabel }) {
  const disabled = !!inLibrary || !item.selectable;
  const toggle = () => { if (!disabled) onToggle(item); };
  return (
    <div
      className={`lde-pick-row${selected ? ' on' : ''}${disabled ? ' disabled' : ''}`}
      role="checkbox"
      aria-checked={!!selected}
      aria-disabled={disabled}
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); toggle(); } }}
    >
      <span className="lde-pick-check" aria-hidden="true">
        {selected && <svg width="9" height="9" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2"><path d="M2 6.5L5 9L10 3.5" /></svg>}
      </span>
      <div className="lde-pick-main">
        <div className="lde-pick-title" title={item.title}>{item.title}</div>
        <div className="lde-pick-meta">
          {[kindLabel(item.kind), item.owner, item.updatedAt ? `编辑于 ${fmtRelative(item.updatedAt)}` : ''].filter(Boolean).join(' · ')}
        </div>
      </div>
      {onEnter && item.expandable && !disabled && (
        <button className="lde-btn sm" onClick={(e) => { e.stopPropagation(); onEnter(item); }}>{enterLabel || '子文档 ›'}</button>
      )}
      {inLibrary
        ? <span className="lde-pick-badge">已在目录</span>
        : (!item.selectable ? <span className="lde-pick-badge">{item.reason || '暂不支持编辑'}</span> : null)}
    </div>
  );
}

function SearchPane({ isInLibrary, selected, onToggle, onAuth }) {
  const [q, setQ] = React.useState('');
  const [scope, setScope] = React.useState('all');
  const [items, setItems] = React.useState([]);
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState(null);
  const [hasMore, setHasMore] = React.useState(false);
  const [pageToken, setPageToken] = React.useState('');
  const [searched, setSearched] = React.useState(false);
  const [notice, setNotice] = React.useState('');
  const seqRef = React.useRef(0);
  const itemsRef = React.useRef([]);
  const lastQueryRef = React.useRef({ q: '', scope: 'all' });
  itemsRef.current = items;

  const run = async (append = false, scopeOverride = '', tokenOverride = '') => {
    const activeScope = append ? lastQueryRef.current.scope : (scopeOverride || scope);
    const activeQ = append ? lastQueryRef.current.q : q.trim();
    if (!append) lastQueryRef.current = { q: activeQ, scope: activeScope };
    const seq = ++seqRef.current;
    setBusy(true);
    setErr(null);
    if (!append) { setItems([]); setHasMore(false); setPageToken(''); }
    try {
      const params = new URLSearchParams({ q: activeQ, scope: activeScope });
      const token = append ? (tokenOverride || pageToken) : '';
      if (token) params.set('pageToken', token);
      const data = await api(`/feishu/search?${params.toString()}`);
      if (seq !== seqRef.current) return;
      setItems(append ? [...itemsRef.current, ...(data.items || [])] : (data.items || []));
      setHasMore(!!data.hasMore);
      setPageToken(data.pageToken || '');
    } catch (error) {
      if (seq !== seqRef.current) return;
      if (!append) { setItems([]); setHasMore(false); setPageToken(''); }
      setErr(error);
    } finally {
      if (seq === seqRef.current) { setBusy(false); setSearched(true); }
    }
  };

  const startSearch = (append = false, scopeOverride = '') => {
    const activeScope = scopeOverride || scope;
    if (!append && activeScope === 'all' && !q.trim()) {
      seqRef.current += 1;
      setBusy(false);
      setErr(null);
      setItems([]);
      setHasMore(false);
      setPageToken('');
      setSearched(true);
      setNotice('请输入标题关键词再搜索；也可以直接点「我创建的」或「最近编辑」列出文档。');
      return;
    }
    setNotice('');
    run(append, scopeOverride);
  };

  const pickScope = (value) => {
    setScope(value);
    startSearch(false, value);
  };

  const scopes = [['all', '全部'], ['created', '我创建的'], ['recent', '最近编辑']];

  return (
    <div>
      <div className="lde-picker-search-row">
        <input
          className="lde-input"
          value={q}
          maxLength={30}
          placeholder="输入标题关键词，如「产品需求」（最多 30 字）"
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); startSearch(); } }}
        />
        <button className="lde-btn primary" onClick={() => startSearch()} disabled={busy}>{busy ? '搜索中…' : '搜索'}</button>
      </div>
      <div className="lde-picker-chips">
        {scopes.map(([value, label]) => (
          <button key={value} className={`lde-chip${scope === value ? ' on' : ''}`} onClick={() => pickScope(value)}>{label}</button>
        ))}
        {searched && !busy && !err && !notice && <span className="lde-picker-tip" style={{ marginLeft: 'auto' }}>找到 {items.length}{hasMore ? '+' : ''} 篇</span>}
      </div>
      {err && <PickerError error={err} onAuth={onAuth} />}
      <div className="lde-pick-list">
        {busy && !items.length ? (
          <div className="lde-picker-msg">正在搜索飞书文档…</div>
        ) : notice ? (
          <div className="lde-picker-msg">{notice}</div>
        ) : !searched ? (
          <div className="lde-picker-msg">输入关键词后按回车搜索；也可以直接点「最近编辑」或「我创建的」列出文档。</div>
        ) : (!items.length && !err ? (
          <div className="lde-picker-msg">没有找到匹配的文档，换个关键词或筛选条件试试。</div>
        ) : items.map((item) => (
          <PickRow
            key={item.key}
            item={item}
            inLibrary={isInLibrary(item)}
            selected={!!selected[selKey(item)]}
            onToggle={onToggle}
          />
        )))}
        {hasMore && !busy && items.length > 0 && (
          <div style={{ textAlign: 'center', padding: '6px 0' }}>
            <button className="lde-btn sm" onClick={() => startSearch(true)}>加载更多</button>
          </div>
        )}
      </div>
    </div>
  );
}

const DRIVE_ROOT_NODE = { id: 'drive:root', type: 'drive-root', label: '云空间', parentId: null };
const WIKI_ROOT_NODE = { id: 'wiki:root', type: 'wiki-root', label: '知识库', parentId: null };

function makeSpacesTarget() {
  const t = { source: 'spaces', title: '知识库' };
  t.trail = [{ label: '知识库', target: t }];
  return t;
}
function makeDriveTarget(folderToken, title, parentTrail) {
  const t = { source: 'drive', folderToken: folderToken || '', title };
  t.trail = [...(parentTrail || []), { label: title, target: t }];
  return t;
}
function makeWikiTarget(spaceId, parentToken, title, parentTrail) {
  const t = { source: 'wiki', spaceId, parentToken: parentToken || '', title };
  t.trail = [...(parentTrail || []), { label: title, target: t }];
  return t;
}
function browseTargetKey(t) {
  if (!t) return '';
  if (t.source === 'spaces') return 'spaces';
  if (t.source === 'drive') return `drive:${t.folderToken || ''}`;
  if (t.source === 'wiki') return `wiki:${t.spaceId}:${t.parentToken || ''}`;
  return '';
}

async function fetchBrowsePage(target, pageToken) {
  const params = new URLSearchParams({ source: target.source });
  if (target.source === 'drive' && target.folderToken) params.set('folderToken', target.folderToken);
  if (target.source === 'wiki') {
    params.set('spaceId', target.spaceId);
    if (target.parentToken) params.set('parentToken', target.parentToken);
  }
  if (pageToken) params.set('pageToken', pageToken);
  return api(`/feishu/browse?${params.toString()}`);
}

function BrowsePane({ isInLibrary, selected, onToggle, onAuth }) {
  const [pane, setPane] = React.useState({ current: null, trail: [], items: [], loading: false, err: null, hasMore: false, pageToken: '' });
  const [expanded, setExpanded] = React.useState({ 'drive:root': true, 'wiki:root': true });
  const [treeChildren, setTreeChildren] = React.useState({});
  const [treeLoading, setTreeLoading] = React.useState({});
  const [treeErr, setTreeErr] = React.useState({});
  const paneSeqRef = React.useRef(0);
  const nodeIndexRef = React.useRef(null);
  if (!nodeIndexRef.current) {
    nodeIndexRef.current = { 'drive:root': DRIVE_ROOT_NODE, 'wiki:root': WIKI_ROOT_NODE };
  }

  const loadTarget = async (target, { append = false, pageToken = '' } = {}) => {
    if (!target) return;
    const seq = ++paneSeqRef.current;
    setPane((prev) => (append && prev.current && browseTargetKey(prev.current) === browseTargetKey(target)
      ? { ...prev, loading: true, err: null }
      : { current: target, trail: target.trail || [], items: [], loading: true, err: null, hasMore: false, pageToken: '' }));
    try {
      const data = await fetchBrowsePage(target, append ? pageToken : '');
      if (seq !== paneSeqRef.current) return;
      setPane((prev) => ({
        current: target,
        trail: target.trail || [],
        items: append ? [...prev.items, ...(data.items || [])] : (data.items || []),
        loading: false,
        err: null,
        hasMore: !!data.hasMore,
        pageToken: data.pageToken || '',
      }));
    } catch (error) {
      if (seq !== paneSeqRef.current) return;
      setPane((prev) => ({ ...prev, loading: false, err: error }));
    }
  };

  const loadTreeChildren = async (node) => {
    if (!node) return;
    setTreeLoading((s) => ({ ...s, [node.id]: true }));
    setTreeErr((s) => {
      if (!s[node.id]) return s;
      const next = { ...s };
      delete next[node.id];
      return next;
    });
    try {
      let children = [];
      if (node.type === 'drive-root' || node.type === 'drive-folder') {
        const data = await fetchBrowsePage({ source: 'drive', folderToken: node.type === 'drive-folder' ? node.token : '' }, '');
        children = (data.items || [])
          .filter((it) => it.kind === 'folder' && it.expandable && it.token)
          .map((it) => {
            const child = { id: `drive:${it.token}`, type: 'drive-folder', label: it.title, token: it.token, parentId: node.id };
            nodeIndexRef.current[child.id] = child;
            return child;
          });
      } else if (node.type === 'wiki-root') {
        const data = await fetchBrowsePage({ source: 'spaces' }, '');
        children = (data.items || [])
          .filter((sp) => sp.spaceId)
          .map((sp) => {
            const child = { id: `wiki-space:${sp.spaceId}`, type: 'wiki-space', label: sp.title, spaceId: sp.spaceId, parentId: node.id };
            nodeIndexRef.current[child.id] = child;
            return child;
          });
      } else if (node.type === 'wiki-space' || node.type === 'wiki-node') {
        const spaceId = node.spaceId;
        const parentToken = node.type === 'wiki-node' ? node.token : '';
        const data = await fetchBrowsePage({ source: 'wiki', spaceId, parentToken }, '');
        children = (data.items || [])
          .filter((it) => it.expandable && it.token)
          .map((it) => {
            const child = { id: `wiki:${spaceId}:${it.token}`, type: 'wiki-node', label: it.title, token: it.token, spaceId, parentId: node.id };
            nodeIndexRef.current[child.id] = child;
            return child;
          });
      }
      setTreeChildren((s) => ({ ...s, [node.id]: children }));
    } catch (error) {
      setTreeErr((s) => ({ ...s, [node.id]: error }));
    } finally {
      setTreeLoading((s) => ({ ...s, [node.id]: false }));
    }
  };

  const targetForTreeNode = (node) => {
    if (!node) return null;
    if (node.type === 'drive-root') return makeDriveTarget('', '云空间', []);
    if (node.type === 'wiki-root') return makeSpacesTarget();
    if (node.type === 'drive-folder') {
      const parent = nodeIndexRef.current[node.parentId];
      const parentTarget = parent ? targetForTreeNode(parent) : makeDriveTarget('', '云空间', []);
      return makeDriveTarget(node.token, node.label, parentTarget?.trail || []);
    }
    if (node.type === 'wiki-space') {
      return makeWikiTarget(node.spaceId, '', node.label, makeSpacesTarget().trail);
    }
    if (node.type === 'wiki-node') {
      const parent = nodeIndexRef.current[node.parentId];
      let parentTrail;
      if (parent?.type === 'wiki-space') parentTrail = makeWikiTarget(parent.spaceId, '', parent.label, makeSpacesTarget().trail).trail;
      else if (parent?.type === 'wiki-node') parentTrail = targetForTreeNode(parent).trail;
      else parentTrail = makeWikiTarget(node.spaceId, '', '知识库', makeSpacesTarget().trail).trail;
      return makeWikiTarget(node.spaceId, node.token, node.label, parentTrail);
    }
    return null;
  };

  const selectTreeNode = (node) => {
    const target = targetForTreeNode(node);
    if (target) loadTarget(target);
    if (!expanded[node.id]) {
      setExpanded((e) => ({ ...e, [node.id]: true }));
      if (!treeChildren[node.id] && !treeLoading[node.id]) loadTreeChildren(node);
    }
  };

  const toggleTreeNode = (node) => {
    const nextOpen = !expanded[node.id];
    setExpanded((e) => ({ ...e, [node.id]: nextOpen }));
    if (nextOpen && !treeChildren[node.id] && !treeLoading[node.id]) loadTreeChildren(node);
  };

  React.useEffect(() => {
    loadTreeChildren(DRIVE_ROOT_NODE);
    loadTreeChildren(WIKI_ROOT_NODE);
    loadTarget(makeDriveTarget('', '云空间', []));
  }, []);

  const openSpace = (sp) => {
    const baseTrail = pane.trail && pane.trail.length ? pane.trail : makeSpacesTarget().trail;
    loadTarget(makeWikiTarget(sp.spaceId, '', sp.title, baseTrail));
  };
  const enterDriveFolder = (item) => {
    loadTarget(makeDriveTarget(item.token, item.title, pane.trail || []));
  };
  const enterWikiChildren = (item) => {
    const spaceId = item.spaceId || pane.current?.spaceId || '';
    if (!spaceId) return;
    loadTarget(makeWikiTarget(spaceId, item.token, item.title, pane.trail || []));
  };

  const renderTree = (node, depth) => {
    const isOpen = !!expanded[node.id];
    const kids = treeChildren[node.id];
    const loading = !!treeLoading[node.id];
    const err = treeErr[node.id];
    const active = !!pane.current && browseTargetKey(pane.current) === browseTargetKey(targetForTreeNode(node));
    return (
      <React.Fragment key={node.id}>
        <div className={`lde-browse-tree-row${active ? ' on' : ''}`} style={{ paddingLeft: 4 + depth * 12 }} onClick={() => selectTreeNode(node)} title={node.label}>
          <span className="lde-browse-caret" onClick={(e) => { e.stopPropagation(); toggleTreeNode(node); }}>
            <CaretIcon open={isOpen} />
          </span>
          <span className="lde-browse-tree-icon">
            {node.type === 'wiki-root' || node.type === 'wiki-space' || node.type === 'wiki-node' ? <WikiIcon /> : <FolderIcon open={isOpen} />}
          </span>
          <span className="lde-browse-name">{node.label}</span>
        </div>
        {isOpen && (
          loading ? <div className="lde-browse-tree-note" style={{ paddingLeft: 24 + depth * 12 }}>加载中…</div>
            : err ? <div className="lde-browse-tree-note err" style={{ paddingLeft: 24 + depth * 12 }} title={String(err?.message || err)}>加载失败</div>
              : (kids && kids.length
                ? kids.map((child) => renderTree(child, depth + 1))
                : <div className="lde-browse-tree-note" style={{ paddingLeft: 24 + depth * 12 }}>（空）</div>)
        )}
      </React.Fragment>
    );
  };

  const isSpacesPane = pane.current?.source === 'spaces';

  return (
    <div className="lde-browse">
      <div className="lde-browse-tree">
        {renderTree(DRIVE_ROOT_NODE, 0)}
        {renderTree(WIKI_ROOT_NODE, 0)}
      </div>
      <div className="lde-browse-main">
        <div className="lde-browse-head">
          {(pane.trail || []).length === 0 && <span className="lde-browse-crumb on">浏览</span>}
          {(pane.trail || []).map((crumb, index) => (
            <React.Fragment key={`${crumb.label}-${index}`}>
              {index > 0 && <span className="lde-browse-sep">›</span>}
              <button
                className={`lde-browse-crumb${index === pane.trail.length - 1 ? ' on' : ''}`}
                onClick={() => { if (index !== pane.trail.length - 1 && crumb.target) loadTarget(crumb.target); }}
                title={crumb.label}
              >{crumb.label}</button>
            </React.Fragment>
          ))}
        </div>
        <div className="lde-browse-list">
          {pane.loading && !pane.items.length ? (
            <div className="lde-picker-msg">正在加载…</div>
          ) : pane.err ? (
            <PickerError error={pane.err} onAuth={onAuth} />
          ) : !pane.items.length ? (
            <div className="lde-picker-msg">{isSpacesPane ? '没有可访问的知识库空间。' : '这里还没有内容。'}</div>
          ) : isSpacesPane ? (
            pane.items.map((sp) => (
              <div
                key={sp.key}
                className="lde-pick-row"
                role="button"
                tabIndex={0}
                onClick={() => openSpace(sp)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSpace(sp); } }}
              >
                <span className="lde-browse-tree-icon"><FolderIcon open={false} /></span>
                <div className="lde-pick-main">
                  <div className="lde-pick-title">{sp.title}</div>
                  <div className="lde-pick-meta">{sp.personal ? '个人知识库' : (sp.description || '知识库空间')}</div>
                </div>
                <span className="lde-browse-enter">›</span>
              </div>
            ))
          ) : (
            pane.items.map((item) => {
              if (item.kind === 'folder') {
                const enter = () => (item.source === 'wiki' ? enterWikiChildren(item) : enterDriveFolder(item));
                return (
                  <div
                    key={item.key}
                    className="lde-pick-row"
                    role="button"
                    tabIndex={0}
                    onClick={enter}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); enter(); } }}
                  >
                    <span className="lde-browse-tree-icon"><FolderIcon open={false} /></span>
                    <div className="lde-pick-main">
                      <div className="lde-pick-title" title={item.title}>{item.title}</div>
                      <div className="lde-pick-meta">{[kindLabel(item.kind), item.updatedAt ? `更新于 ${fmtRelative(item.updatedAt)}` : ''].filter(Boolean).join(' · ')}</div>
                    </div>
                    <span className="lde-browse-enter">›</span>
                  </div>
                );
              }
              const canEnter = item.source === 'wiki' && item.expandable;
              return (
                <PickRow
                  key={item.key}
                  item={item}
                  inLibrary={isInLibrary(item)}
                  selected={!!selected[selKey(item)]}
                  onToggle={onToggle}
                  onEnter={canEnter ? enterWikiChildren : null}
                  enterLabel="子文档 ›"
                />
              );
            })
          )}
          {pane.loading && pane.items.length > 0 && <div className="lde-picker-msg" style={{ padding: '6px 0' }}>加载中…</div>}
          {pane.hasMore && !pane.loading && pane.current && (
            <div style={{ textAlign: 'center', padding: '6px 0' }}>
              <button className="lde-btn sm" onClick={() => loadTarget(pane.current, { append: true, pageToken: pane.pageToken })}>加载更多</button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FeishuPicker({ isInLibrary, selected, onToggle, onAuth }) {
  const [mode, setMode] = React.useState('search');
  const [browseUsed, setBrowseUsed] = React.useState(false);
  const switchMode = (next) => {
    if (next === 'browse') setBrowseUsed(true);
    setMode(next);
  };
  return (
    <div>
      <div className="lde-picker-mode">
        <div className="lde-seg">
          <button className={mode === 'search' ? 'on' : ''} onClick={() => switchMode('search')}>搜索</button>
          <button className={mode === 'browse' ? 'on' : ''} onClick={() => switchMode('browse')}>浏览</button>
        </div>
        <span className="lde-picker-tip">{mode === 'search' ? '按关键词搜文档 / 知识库 / 表格' : '浏览我的云空间与知识库'}</span>
      </div>
      <div style={{ display: mode === 'search' ? 'block' : 'none' }}>
        <SearchPane isInLibrary={isInLibrary} selected={selected} onToggle={onToggle} onAuth={onAuth} />
      </div>
      {browseUsed && (
        <div style={{ display: mode === 'browse' ? 'block' : 'none' }}>
          <BrowsePane isInLibrary={isInLibrary} selected={selected} onToggle={onToggle} onAuth={onAuth} />
        </div>
      )}
    </div>
  );
}

function AuthDialog({ onClose, onAuthorized }) {
  const [phase, setPhase] = React.useState('loading'); // loading | ready | completing | error
  const [info, setInfo] = React.useState(null);
  const [err, setErr] = React.useState(null);
  const [copied, setCopied] = React.useState(false);
  const seqRef = React.useRef(0);

  const begin = async () => {
    const seq = ++seqRef.current;
    setPhase('loading');
    setErr(null);
    setInfo(null);
    setCopied(false);
    try {
      const data = await api('/auth/login/start', { method: 'POST', body: { domains: 'docs,drive,wiki,sheets' } });
      if (seq !== seqRef.current) return;
      setInfo(data);
      setPhase('ready');
    } catch (error) {
      if (seq !== seqRef.current) return;
      setErr(error);
      setPhase('error');
    }
  };

  React.useEffect(() => {
    begin();
    return () => { seqRef.current += 1; };
  }, []);

  const copyUrl = async () => {
    if (!info?.verificationUrl) return;
    try {
      await navigator.clipboard.writeText(info.verificationUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch { /* clipboard may be unavailable */ }
  };

  const complete = async () => {
    if (!info || phase === 'completing') return;
    setPhase('completing');
    setErr(null);
    try {
      const data = await api('/auth/login/complete', { method: 'POST', body: { deviceCode: info.deviceCode } });
      onAuthorized(data);
    } catch (error) {
      setErr(error);
      setPhase('ready');
    }
  };

  const closeOnBackdrop = (e) => {
    if (e.target === e.currentTarget && phase !== 'completing') onClose();
  };

  return (
    <div className="lde-overlay" onMouseDown={closeOnBackdrop}>
      <div className="lde-dialog lde-auth-dialog" role="dialog" aria-label="飞书登录授权">
        <div className="lde-dialog-head">
          <h3>飞书登录 / 授权</h3>
          <button className="lde-ico" onClick={onClose} disabled={phase === 'completing'} aria-label="关闭">×</button>
        </div>
        <div className="lde-note" style={{ marginBottom: 8 }}>
          由本机 <b>lark-cli</b> 通过飞书官方 OAuth 设备授权完成登录，插件不保存 token。本次申请的权限范围：docs、drive、wiki、sheets（读写云文档与电子表格、搜索云文档、浏览云空间与知识库）。
        </div>
        {phase === 'loading' && <div className="lde-picker-msg">正在通过 lark-cli 生成飞书授权链接…</div>}
        {phase === 'error' && (
          <>
            <PickerError error={err} onAuth={null} />
            <div className="lde-dialog-actions">
              <button className="lde-btn" onClick={onClose}>关闭</button>
              <button className="lde-btn primary" onClick={begin}>重试</button>
            </div>
          </>
        )}
        {info && phase !== 'error' && (
          <>
            <div className="lde-auth-step">1. 在浏览器打开下方飞书授权链接，并确认授权：</div>
            <div className="lde-auth-link-box">
              <a className="lde-auth-link" href={info.verificationUrl} target="_blank" rel="noreferrer">{info.verificationUrl}</a>
              <button className="lde-btn sm" onClick={copyUrl}>{copied ? '已复制' : '复制链接'}</button>
            </div>
            <div className="lde-auth-actions-row">
              <a className="lde-btn primary" href={info.verificationUrl} target="_blank" rel="noreferrer">浏览器打开授权页</a>
              <button className="lde-btn" onClick={begin} disabled={phase === 'completing'}>重新生成链接</button>
              <span className="lde-picker-tip">链接约 {Math.max(1, Math.round((Number(info.expiresIn) || 600) / 60))} 分钟内有效</span>
            </div>
            <div className="lde-auth-step" style={{ marginTop: 12 }}>2. 确认授权后回到这里，点下方按钮完成登录：</div>
            {err && <PickerError error={err} onAuth={null} />}
            <div className="lde-dialog-actions">
              <button className="lde-btn" onClick={onClose} disabled={phase === 'completing'}>取消</button>
              <button className="lde-btn primary" onClick={complete} disabled={phase === 'completing'}>
                {phase === 'completing' ? '正在确认授权…' : '我已完成授权'}
              </button>
            </div>
            <div className="lde-note" style={{ marginTop: 6 }}>登录成功后会自动重试当前的选择操作。若提示未确认，请在浏览器确认后再点一次；链接过期请点「重新生成链接」。</div>
          </>
        )}
      </div>
    </div>
  );
}

function ImportSummary({ result, onClose }) {
  const results = result?.results || [];
  const added = results.filter((r) => r.ok && !r.skipped);
  const skipped = results.filter((r) => r.skipped);
  const failed = results.filter((r) => !r.ok);
  const keptNodes = failed.filter((r) => r.created).length;
  return (
    <div className="lde-import-summary">
      <div className="lde-import-stats">
        <span className="lde-stat ok">成功加入 {added.length} 篇</span>
        {added.length > 0 && <span className="lde-stat">已拉取正文 {results.filter((r) => r.ok && r.fetched).length} 篇</span>}
        {skipped.length > 0 && <span className="lde-stat skip">跳过 {skipped.length} 篇</span>}
        {failed.length > 0 && <span className="lde-stat fail">失败 {failed.length} 篇</span>}
      </div>
      <div className="lde-pick-list" style={{ maxHeight: 220 }}>
        {results.map((r, index) => (
          <div key={`${r.nodeId || r.url || 'item'}-${index}`} className="lde-import-line">
            <span className={`lde-dot${r.ok && !r.skipped ? ' ok' : r.skipped ? ' skip' : ' fail'}`} />
            <span className="lde-pick-title" title={r.title}>{r.title || '未命名文档'}</span>
            <span className="lde-pick-badge">
              {r.skipped ? '已在目录' : r.ok ? (r.fetched ? '已加入并拉取正文' : '已加入') : `失败：${r.error?.message || r.error?.code || '未知错误'}`}
            </span>
          </div>
        ))}
      </div>
      {keptNodes > 0 && <div className="lde-note" style={{ marginTop: 8 }}>失败的条目中已登记链接的文档保留在目录里，稍后打开该文档点底部「从飞书加载」即可拉取正文。</div>}
      <div className="lde-dialog-actions">
        <button className="lde-btn primary" onClick={onClose}>完成</button>
      </div>
    </div>
  );
}

function AddDocDialog({ initialTab = 'select', defaultParentId = '', nodes = [], onClose, onCreate, onCreateFeishu, onImport }) {
  const folderList = (nodes || [])
    .filter((n) => n.type === 'folder')
    .slice()
    .sort((a, b) => String(a.title || '').localeCompare(String(b.title || '')));
  const [tab, setTab] = React.useState(initialTab === 'create' || initialTab === 'link' ? initialTab : 'select');
  const [parentId, setParentId] = React.useState(defaultParentId || '');
  const [title, setTitle] = React.useState('');
  const [url, setUrl] = React.useState('');
  const [selected, setSelected] = React.useState({});
  const [importing, setImporting] = React.useState(false);
  const [importErr, setImportErr] = React.useState(null);
  const [importResult, setImportResult] = React.useState(null);
  const [authOpen, setAuthOpen] = React.useState(false);
  const [pickerKey, setPickerKey] = React.useState(0);

  const existingTokens = React.useMemo(() => {
    const tokens = new Set();
    for (const n of nodes || []) {
      if (n.type !== 'doc') continue;
      if (n.token) tokens.add(n.token);
      if (n.url) tokens.add(n.url);
    }
    return tokens;
  }, [nodes]);

  const isInLibrary = (item) => !!item.inLibrary
    || (!!item.token && existingTokens.has(item.token))
    || (!!item.url && existingTokens.has(item.url));

  const toggleItem = (item) => {
    const key = selKey(item);
    if (!key) return;
    setSelected((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = { key, title: item.title, url: item.url, token: item.token, kind: item.kind };
      return next;
    });
  };

  const selectedList = Object.values(selected);
  const selectedCount = selectedList.length;

  const changeTab = (next) => {
    setTab(next);
    setImportResult(null);
    setImportErr(null);
  };

  const submitImport = async () => {
    if (!selectedCount || importing) return;
    setImporting(true);
    setImportErr(null);
    try {
      const data = await onImport({
        parentId: parentId || null,
        items: selectedList.map((it) => ({ title: it.title, url: it.url, token: it.token, kind: it.kind })),
      });
      setImportResult(data || { results: [] });
    } catch (error) {
      setImportErr(error);
    } finally {
      setImporting(false);
    }
  };

  const linkValid = !!url.trim();

  const folderSelect = (
    <div className="lde-field">
      <label>所属目录</label>
      <select className="lde-input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
        <option value="">（根目录）</option>
        {folderList.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
      </select>
    </div>
  );

  return (
    <div className="lde-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={`lde-dialog${tab === 'select' && !importResult ? ' wide' : ''}`} role="dialog" aria-label="添加飞书文档">
        <div className="lde-dialog-head">
          <h3>添加飞书文档</h3>
          <button className="lde-ico" onClick={onClose} aria-label="关闭">×</button>
        </div>
        <div className="lde-tabs" role="tablist">
          <button role="tab" aria-selected={tab === 'select'} className={`lde-tab${tab === 'select' ? ' on' : ''}`} onClick={() => changeTab('select')}>从飞书选择</button>
          <button role="tab" aria-selected={tab === 'link'} className={`lde-tab${tab === 'link' ? ' on' : ''}`} onClick={() => changeTab('link')}>粘贴链接</button>
          <button role="tab" aria-selected={tab === 'create'} className={`lde-tab${tab === 'create' ? ' on' : ''}`} onClick={() => changeTab('create')}>新建飞书文档</button>
        </div>

        {tab === 'select' && (importResult ? (
          <ImportSummary result={importResult} onClose={onClose} />
        ) : (
          <>
            <FeishuPicker key={pickerKey} isInLibrary={isInLibrary} selected={selected} onToggle={toggleItem} onAuth={() => setAuthOpen(true)} />
            {importErr && <PickerError error={importErr} onAuth={() => setAuthOpen(true)} />}
            <div className="lde-picker-foot">
              <span className="lde-picker-count">已选 <b>{selectedCount}</b> 篇 · 加入目录</span>
              <select
                className="lde-input lde-select-inline"
                value={parentId}
                onChange={(e) => setParentId(e.target.value)}
                aria-label="目标目录"
              >
                <option value="">（根目录）</option>
                {folderList.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
              </select>
              <span style={{ flex: 1 }} />
              <button className="lde-btn" onClick={onClose}>取消</button>
              <button className="lde-btn primary" onClick={submitImport} disabled={!selectedCount || importing}>
                {importing ? '正在加入并拉取正文…' : `加入并拉取正文${selectedCount ? `（${selectedCount}）` : ''}`}
              </button>
            </div>
          </>
        ))}

        {tab === 'link' && (
          <>
            <div className="lde-field">
              <label>文档标题（可选）</label>
              <input className="lde-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="默认取飞书标题" />
            </div>
            <div className="lde-field">
              <label>飞书文档链接（docx://… 或 https://…/docx/… 或 https://…/wiki/…）</label>
              <input className="lde-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://my.feishu.cn/docx/…" />
            </div>
            {folderSelect}
            <div className="lde-dialog-actions">
              <button className="lde-btn" onClick={onClose}>取消</button>
              <button
                className="lde-btn primary"
                disabled={!linkValid}
                onClick={() => { onCreate('doc', title || '未命名文档', url, parentId || null); onClose(); }}
              >确定</button>
            </div>
          </>
        )}

        {tab === 'create' && (
          <>
            <div className="lde-field">
              <label>文档标题（可选）</label>
              <input className="lde-input" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="未命名文档" />
            </div>
            {folderSelect}
            <div className="lde-note">将通过 lark-cli 在飞书创建一个空白云文档，并把链接加入本地目录。需当前身份有创建权限。</div>
            <div className="lde-dialog-actions">
              <button className="lde-btn" onClick={onClose}>取消</button>
              <button
                className="lde-btn primary"
                onClick={() => { onCreateFeishu(title || '未命名文档', parentId || null); onClose(); }}
              >创建</button>
            </div>
          </>
        )}
      </div>
      {authOpen && (
        <AuthDialog
          onClose={() => setAuthOpen(false)}
          onAuthorized={() => {
            setAuthOpen(false);
            setImportErr(null);
            setSelected({});
            setImportResult(null);
            setPickerKey((k) => k + 1);
          }}
        />
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

function Dialog({ dialog, nodes, onClose, onCreate, onDelete, onRename, onUpdate, onCreateFeishu, onImport, onSaveSettings, onTableSubmit, onUnsavedSave, onUnsavedDiscard, onSheetRefreshConfirm, onModelLoad, onModelKeep }) {
  const initial = dialog.node || {};
  const [title, setTitle] = React.useState(initial.title || '');
  const [url, setUrl] = React.useState(initial.url || '');
  const [parentId, setParentId] = React.useState(initial.parentId || '');
  const [rows, setRows] = React.useState(dialog.rows || 3);
  const [cols, setCols] = React.useState(dialog.cols || 3);
  const [tableOp, setTableOp] = React.useState('before-row');
  const [count, setCount] = React.useState(1);
  const [mirrorRoot, setMirrorRoot] = React.useState(dialog.mirrorRoot || '');
  const folders = (nodes || []).filter((n) => n.type === 'folder');

  if (dialog.kind === 'new-doc' || dialog.kind === 'new-feishu-doc') {
    return (
      <AddDocDialog
        initialTab={dialog.kind === 'new-feishu-doc' ? 'create' : (dialog.tab || 'select')}
        defaultParentId={dialog.parentId || ''}
        nodes={nodes}
        onClose={onClose}
        onCreate={onCreate}
        onCreateFeishu={onCreateFeishu}
        onImport={onImport}
      />
    );
  }

  if (dialog.kind === 'unsaved') {
    return (
      <div className="lde-overlay">
        <div className="lde-dialog">
          <h3>有未保存的修改</h3>
          <div className="lde-dialog-msg">当前文档的修改还没有保存为草稿。{dialog.label ? `继续将${dialog.label}，` : '继续将'}未保存的内容会被丢弃。</div>
          <div className="lde-dialog-actions">
            <button className="lde-btn" onClick={onClose}>取消</button>
            <button className="lde-btn" onClick={onUnsavedDiscard}>放弃修改并继续</button>
            <button className="lde-btn primary" onClick={onUnsavedSave}>保存草稿并继续</button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === 'sheet-refresh') {
    return (
      <div className="lde-overlay">
        <div className="lde-dialog">
          <h3>本地有未同步的表格改动</h3>
          <div className="lde-dialog-msg">CSV 镜像改动已生成本地草稿，但还没有同步到飞书。从飞书加载会覆盖当前本地草稿（旧草稿仍保留在「版本」页，可随时切回）。</div>
          <div className="lde-dialog-actions">
            <button className="lde-btn" onClick={onClose}>取消</button>
            <button className="lde-btn primary" onClick={onSheetRefreshConfirm}>放弃本地草稿并从飞书加载</button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === 'model-update') {
    return (
      <div className="lde-overlay">
        <div className="lde-dialog">
          <h3>模型已写入新草稿</h3>
          <div className="lde-dialog-msg">文档已在外部更新并生成新草稿版本（未同步飞书）。当前编辑器里有未保存的修改：载入新草稿会丢弃这些修改；保留则继续编辑当前内容，新草稿会留在「版本」页。</div>
          <div className="lde-dialog-actions">
            <button className="lde-btn" onClick={onModelKeep}>保留我的编辑</button>
            <button className="lde-btn primary" onClick={onModelLoad}>载入模型草稿</button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === 'settings') {
    return (
      <div className="lde-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="lde-dialog">
          <h3>镜像目录设置</h3>
          <div className="lde-settings-box">
            文档库会按目录树在这个根目录下生成每篇文档的本地镜像文件（<b>DocxXML，.xml</b>，文件名「标题-id.xml」）。
            目录增删、移动、重命名和保存草稿都会实时同步；模型通过引用里的路径读写该文件，改完只生成草稿，不会自动同步飞书。
          </div>
          <div className="lde-field" style={{ marginTop: 8 }}>
            <label>本地镜像根目录（留空则用默认：插件数据目录/mirror）</label>
            <input className="lde-input" value={mirrorRoot} onChange={(e) => setMirrorRoot(e.target.value)} placeholder="例如 D:\我的文档\飞书镜像" />
          </div>
          <div className="lde-note">修改根目录后会在新目录重建镜像文件；旧目录中的文件不会被自动删除。</div>
          <div className="lde-dialog-actions">
            <button className="lde-btn" onClick={onClose}>取消</button>
            <button className="lde-btn primary" onClick={() => { onSaveSettings(mirrorRoot); onClose(); }}>保存</button>
          </div>
        </div>
      </div>
    );
  }

  if (dialog.kind === 'table') {
    const isResize = dialog.action !== 'insert' && tableOp === 'resize';
    const isInsert = dialog.action === 'insert';
    const insertOps = new Set(['before-row', 'after-row', 'before-col', 'after-col']);
    const needsCount = !isInsert && insertOps.has(tableOp);
    const submitTable = () => {
      if (isInsert) {
        const r = Math.max(1, Math.min(50, Number(rows) || 1));
        const c = Math.max(1, Math.min(30, Number(cols) || 1));
        onTableSubmit({ kind: 'insert', rows: r, cols: c });
        onClose();
        return;
      }
      if (isResize) {
        const r = Math.max(1, Math.min(50, Number(rows) || 1));
        const c = Math.max(1, Math.min(30, Number(cols) || 1));
        onTableSubmit({ kind: 'resize', rows: r, cols: c });
        onClose();
        return;
      }
      const n = Math.max(1, Math.min(50, Number(count) || 1));
      onTableSubmit({ kind: 'op', op: tableOp, count: n });
      onClose();
    };
    const opDisabled = !isInsert && dialog.wholeTable;
    return (
      <div className="lde-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className="lde-dialog">
          <h3>{isInsert ? '插入表格' : '表格行列操作'}</h3>
          {isInsert ? (
            <>
              <div className="lde-field">
                <label>行数（1–50）</label>
                <input className="lde-input" type="number" min="1" max="50" value={rows} onChange={(e) => setRows(e.target.value)} />
              </div>
              <div className="lde-field">
                <label>列数（1–30）</label>
                <input className="lde-input" type="number" min="1" max="30" value={cols} onChange={(e) => setCols(e.target.value)} />
              </div>
              <div className="lde-note">将插入一个带表头行的空表格。</div>
            </>
          ) : (
            <>
              <div className="lde-dialog-msg" style={{ marginBottom: 8 }}>
                {dialog.wholeTable || dialog.rowIndex < 0
                  ? `当前选中整表（共 ${dialog.rows} 行 × ${dialog.cols} 列）。要增删行/列，请先把光标点进某个单元格。`
                  : `光标位于第 ${dialog.rowIndex + 1} 行、第 ${dialog.colIndex + 1} 列（表格共 ${dialog.rows} 行 × ${dialog.cols} 列）。`}
              </div>
              <div className="lde-field">
                <label>操作</label>
                <select className="lde-input" value={tableOp} onChange={(e) => setTableOp(e.target.value)}>
                  <option value="before-row">在光标所在行上方插入 N 行</option>
                  <option value="after-row">在光标所在行下方插入 N 行</option>
                  <option value="before-col">在光标所在列左侧插入 N 列</option>
                  <option value="after-col">在光标所在列右侧插入 N 列</option>
                  <option value="delete-row">删除光标所在行</option>
                  <option value="delete-col">删除光标所在列</option>
                  <option value="resize">整体调整为 R 行 × C 列</option>
                </select>
              </div>
              {needsCount && (
                <div className="lde-field">
                  <label>数量 N（1–50）</label>
                  <input className="lde-input" type="number" min="1" max="50" value={count} onChange={(e) => setCount(e.target.value)} />
                </div>
              )}
              {isResize && (
                <>
                  <div className="lde-field">
                    <label>行数（1–50）</label>
                    <input className="lde-input" type="number" min="1" max="50" value={rows} onChange={(e) => setRows(e.target.value)} />
                  </div>
                  <div className="lde-field">
                    <label>列数（1–30）</label>
                    <input className="lde-input" type="number" min="1" max="30" value={cols} onChange={(e) => setCols(e.target.value)} />
                  </div>
                  <div className="lde-note">整体调整会在保留现有单元格内容的前提下增删行列。</div>
                </>
              )}
              {opDisabled && <div className="lde-note">提示：选中整表状态不能增删行列；如需操作，请先点击表格中的某个单元格。</div>}
            </>
          )}
          <div className="lde-dialog-actions">
            <button className="lde-btn" onClick={onClose}>取消</button>
            <button className="lde-btn primary" onClick={submitTable} disabled={opDisabled && !isInsert}>{isInsert ? '插入' : '应用'}</button>
          </div>
        </div>
      </div>
    );
  }

  const submit = () => {
    if (dialog.kind === 'new-folder') { onCreate('folder', title, '', parentId || null); onClose(); }
    else if (dialog.kind === 'new-doc') { onCreate('doc', title || '未命名文档', url, parentId || null); onClose(); }
    else if (dialog.kind === 'new-feishu-doc') { onCreateFeishu(title || '未命名文档', parentId || null); onClose(); }
    else if (dialog.kind === 'rename') { onRename(dialog.node.id, title); onClose(); }
    else if (dialog.kind === 'edit-doc') { onUpdate(dialog.node.id, { title, url, parentId: parentId || null }); onClose(); }
    else if (dialog.kind === 'delete') { onDelete(dialog.node.id); onClose(); }
  };

  const heading = dialog.kind === 'new-folder' ? '新建目录'
    : dialog.kind === 'new-doc' ? '添加飞书文档（粘贴链接）'
      : dialog.kind === 'new-feishu-doc' ? '新建飞书文档（在飞书创建）'
        : dialog.kind === 'rename' ? '重命名'
          : dialog.kind === 'edit-doc' ? '编辑文档' : '删除确认';

  return (
    <div className="lde-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="lde-dialog">
        <h3>{heading}</h3>
        {dialog.kind === 'delete' ? (
          <div className="lde-dialog-msg">确定删除「{dialog.node.title}」？其下所有子节点与本地草稿/版本将一并删除（飞书云端文档不受影响）。</div>
        ) : (
          <>
            <div className="lde-field">
              <label>{dialog.kind === 'new-doc' || dialog.kind === 'new-feishu-doc' ? '文档标题（可选）' : '名称'}</label>
              <input className="lde-input" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            {(dialog.kind === 'new-doc' || dialog.kind === 'edit-doc') && (
              <div className="lde-field">
                <label>飞书文档链接（docx://… 或 https://…/docx/… 或 https://…/wiki/…）</label>
                <input className="lde-input" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://my.feishu.cn/docx/…" />
              </div>
            )}
            {dialog.kind !== 'rename' && (
              <div className="lde-field">
                <label>所属目录</label>
                <select className="lde-input" value={parentId} onChange={(e) => setParentId(e.target.value)}>
                  <option value="">（根目录）</option>
                  {folders.map((f) => <option key={f.id} value={f.id}>{f.title}</option>)}
                </select>
              </div>
            )}
            {dialog.kind === 'new-feishu-doc' && (
              <div className="lde-note">将通过 lark-cli 在飞书创建一个空白云文档，并把链接加入本地目录。需当前身份有创建权限。</div>
            )}
          </>
        )}
        <div className="lde-dialog-actions">
          <button className="lde-btn" onClick={onClose}>取消</button>
          <button className="lde-btn primary" onClick={submit}>{dialog.kind === 'delete' ? '删除' : dialog.kind === 'new-feishu-doc' ? '创建' : '确定'}</button>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Main redirect + overlay stage                                       */
/* ------------------------------------------------------------------ */

// The left-nav icon navigates to the "main" page. We open the floating
// workbench there and immediately give the main area back to the DSH
// conversation, so the AI chat window is never replaced.
function MainRedirect() {
  React.useEffect(() => {
    setOverlayOpen(true);
    try {
      const lay = docsCtx?.get?.('layout');
      if (lay && typeof lay.selectPanel === 'function') lay.selectPanel(null);
    } catch { /* old host */ }
  }, []);
  return null;
}

// Fixed floating stage on the left; a right-edge drag handle squeezes the
// conversation body to the right so the AI chat stays visible and adjustable.
function OverlayStage() {
  const [open, setOpen] = React.useState(overlayOpen);
  const [geom, setGeom] = React.useState(null);
  const bodyRef = React.useRef(null);
  const savedRef = React.useRef(null);       // { el, marginLeft, paddingLeft }
  const workWRef = React.useRef(0);          // current workbench width (px)
  const [, force] = React.useState(0);

  React.useEffect(() => subscribeOverlay(setOpen), []);

  const restoreBody = () => {
    const saved = savedRef.current;
    if (saved?.el) {
      try { saved.el.style.marginLeft = saved.marginLeft; saved.el.style.paddingLeft = saved.paddingLeft; } catch { /* ignore */ }
    }
    savedRef.current = null;
  };

  const measure = React.useCallback(() => {
    if (typeof document === 'undefined') return;
    const root = findConvRoot(document);
    const body = findConvBody(root);
    if (!root || !body) { setGeom(null); return; }
    const r = root.getBoundingClientRect();
    if (!r || r.width <= 0) { setGeom(null); return; }
    bodyRef.current = body;
    const vw = window.innerWidth || document.documentElement.clientWidth || 0;
    if (!workWRef.current) workWRef.current = Math.max(380, Math.min(Math.round(r.width * 0.52), r.width - 260));
    setGeom({ left: r.left, top: r.top, width: r.width, height: r.height, vw });
  }, []);

  React.useEffect(() => {
    if (!open) { restoreBody(); setGeom(null); return undefined; }
    ensureCss();
    measure();
    const raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(measure) : 0;
    window.addEventListener?.('resize', measure);
    return () => {
      if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf);
      window.removeEventListener?.('resize', measure);
      restoreBody();
    };
  }, [open, measure]);

  // Apply the squeeze every time geometry or width changes.
  React.useEffect(() => {
    if (!open || !geom) return;
    const body = bodyRef.current;
    if (!body) return;
    if (!savedRef.current || savedRef.current.el !== body) {
      savedRef.current = { el: body, marginLeft: body.style.marginLeft || '', paddingLeft: body.style.paddingLeft || '' };
    }
    const narrow = geom.vw > 0 && geom.vw < 1024;
    const maxW = Math.max(240, geom.width - 240);
    const w = narrow ? Math.min(workWRef.current, Math.round(geom.width * 0.8)) : Math.min(workWRef.current, maxW);
    workWRef.current = w;
    // typora writes margin-left on the conversation body to make room on the left.
    try { body.style.marginLeft = `${Math.max(0, w)}px`; body.style.paddingLeft = ''; } catch { /* ignore */ }
    force((n) => n + 1);
  }, [open, geom]);

  const onHandleDown = (e) => {
    e.preventDefault();
    if (!geom) return;
    const startX = e.clientX, startW = workWRef.current;
    const maxW = Math.max(240, geom.width - 240);
    const move = (ev) => {
      const nw = Math.max(320, Math.min(startW + (ev.clientX - startX), maxW));
      workWRef.current = nw;
      const body = bodyRef.current;
      if (body) { try { body.style.marginLeft = `${nw}px`; } catch { /* ignore */ } }
      force((n) => n + 1);
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      measure();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  if (!open || !geom) return null;
  const stageW = workWRef.current;
  return (
    <div className="lde-stage" style={{ position: 'fixed', left: geom.left, top: geom.top, width: stageW, height: geom.height, zIndex: 19, display: 'flex' }}>
      <div className="lde-stage-body" style={{ flex: 1, minWidth: 0, display: 'flex', background: 'var(--lde-bg)', border: '1px solid var(--lde-border-soft)', borderRadius: 8, overflow: 'hidden' }}>
        <DocPanel overlay />
      </div>
      <div className="lde-stage-handle" onPointerDown={onHandleDown} title="拖动调整与 AI 对话的宽度" />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Slot registration                                                   */
/* ------------------------------------------------------------------ */

function registerSlots(ctx, h) {
  const runEffect = (fn, label) => {
    try {
      if (typeof ctx.effect === 'function') ctx.effect(fn, label);
      else fn();
    } catch (error) {
      ctx.logger?.warn?.(`${label} failed: %s`, String(error?.message ?? error));
    }
  };

  if (!ctx.slots || typeof ctx.slots.inject !== 'function') {
    ctx.logger?.warn?.('dsh-lark-doc-editor: slots service unavailable, panel not registered');
    return;
  }

  runEffect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
    name: 'sidebar.panellist', id: PANEL_ID, order: 41, label: '飞书文档管理器',
  }, () => h('svg', {
    viewBox: '0 0 64 64', width: 20, height: 20, 'aria-hidden': true, style: { display: 'block' },
  }, h('path', { d: 'M14 10h24l12 12v32H14z', fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinejoin: 'round' }, null),
    h('path', { d: 'M38 10v12h12', fill: 'none', stroke: 'currentColor', strokeWidth: 3, strokeLinejoin: 'round' }, null),
    h('path', { d: 'M22 34h20M22 42h20', stroke: 'currentColor', strokeWidth: 3, strokeLinecap: 'round' }, null)))), 'dsh-lark-doc-editor: sidebar entry');

  // main -> redirect (opens overlay, gives main back to the AI conversation).
  runEffect(() => ctx.slots.inject('main', () => ctx.slots.register({
    name: 'main', key: PANEL_ID,
  }, MainRedirect)), 'dsh-lark-doc-editor: main redirect');

  // Floating workbench stage.
  runEffect(() => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay', id: 'dsh-lark-doc-editor-stage', order: 90,
  }, OverlayStage)), 'dsh-lark-doc-editor: overlay stage');

  // Optional right-sidebar tab as a second entry point.
  runEffect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register({
    name: 'sidebar.right.pane.tab', key: TAB_KEY, label: '飞书文档管理器', title: '飞书文档管理器',
  }, () => <DocPanel />)), 'dsh-lark-doc-editor: tab body');

  // Zero-pixel taps: collect each session's composer inputActions.
  runEffect(() => ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
    name: 'conversation.composer.dock', id: 'dsh-lark-doc-editor-input-face',
  }, InputFaceTap)), 'dsh-lark-doc-editor: input face dock');
  runEffect(() => ctx.slots.inject('conversation.input.left', () => ctx.slots.register({
    name: 'conversation.input.left', id: 'dsh-lark-doc-editor-input-face-hero',
  }, InputFaceTap)), 'dsh-lark-doc-editor: input face hero');

  // @ mention source: list Feishu docs from this plugin's library.
  runEffect(() => {
    if (typeof ctx.inject !== 'function') return undefined;
    return ctx.inject(['inputTriggers'], (scope) => {
      const triggers = scope?.inputTriggers || scope?.get?.('inputTriggers');
      if (!triggers || typeof triggers.registerSource !== 'function') return undefined;
      const source = {
        trigger: '@', name: '飞书文档',
        candidates: async (_session, context) => {
          const query = String(context?.query || '').trim().toLowerCase();
          return libraryDocs
            .filter((d) => !query || String(d.title || '').toLowerCase().includes(query) || String(d.token || '').toLowerCase().includes(query))
            .slice(0, 50)
            .map((d) => ({ name: '飞书文档', label: d.title || d.token || '未命名文档', description: d.url || '', value: d.id }));
        },
        onPick: ({ candidate }) => {
          const id = candidate?.value;
          const doc = libraryDocs.find((n) => n.id === id);
          if (!doc) return undefined;
          // Quote header carries the real mirror file path, like typora's local path,
          // so the model can target `lark_doc` (read/write/edit) on that file.
          const target = doc.mirrorPath || `飞书文档《${doc.title || doc.token || '未命名文档'}》`;
          const ref = doc.token || doc.id ? ` 【飞书引用 ${String(doc.token || doc.id).slice(0, 32)}】` : '';
          return { text: `只读引用：${target}${ref}\n\n` };
        },
      };
      if (typeof scope?.effect === 'function') scope.effect(() => triggers.registerSource(source), 'dsh-lark-doc-editor: @ source');
      else triggers.registerSource(source);
      return undefined;
    });
  }, 'dsh-lark-doc-editor: @ source setup');
}

/* ------------------------------------------------------------------ */
/* Client module entry                                                  */
/* ------------------------------------------------------------------ */

export default {
  inject: ['slots', 'inputTriggers'],
  apply(ctx) {
    docsCtx = ctx;
    registerSlots(ctx, React.createElement);
  },
};
