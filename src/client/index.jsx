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

  /* ---- document ---- */
  const loadDoc = async (id, silent) => {
    try {
      const data = await api(`/doc?id=${encodeURIComponent(id)}`);
      docIdRef.current = id;
      setDoc(data.doc);
      setDocId(id);
      setTitle(data.doc.title || data.doc.docTitle || '');
      adoptContent(data.doc.content || '');
      if (!silent) show('success', data.doc.needsRefresh ? '文档尚未载入远端内容，请点「从飞书刷新」' : `已打开文档（${data.doc.versions.length} 个版本）`);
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
      setDoc(data.doc);
      setTitle(data.doc.title || data.doc.docTitle || '');
      adoptContent(data.doc.content || '');
      show('success', `已从飞书刷新（rev ${data.doc.remote?.revisionId ?? '?'}）`);
    } catch (error) {
      show('error', `刷新失败: ${error.message}`);
    } finally { localOpsRef.current -= 1; setBusy(false); }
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

  // Quote the whole document via the @ mention source (structured Markdown).
  const quoteWholeDoc = async (docId) => {
    try {
      const data = await api(`/doc?id=${encodeURIComponent(docId)}`);
      const dv = data.doc || {};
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
              {!isFolder && <button className="lde-ico" onClick={() => loadDoc(n.id, true)} title="从飞书刷新">↻</button>}
            </span>
          </div>
          {isFolder && !isCollapsed && tree(n.id, depth + 1)}
        </React.Fragment>
      );
    });

  const rawCount = doc ? countRawBlocks(parseDocx(doc.content || '').doc) : 0;

  const versionsTab = (
    <div className="lde-ver-list">
      {doc && <div className="lde-meta" style={{ marginBottom: 6 }}>
        <div><strong>飞书 rev</strong> {doc.remote?.revisionId ?? '未同步'}</div>
        <div><strong>同步状态</strong> {dirty ? '有未保存修改' : (doc.remote?.lastSyncedAt ? `已同步 ${fmtTime(doc.remote.lastSyncedAt)}` : '未同步')}</div>
        {doc.mirrorPath && <div><strong>镜像文件</strong> <span style={{ wordBreak: 'break-all', fontFamily: 'var(--dsw-alias-font-mono, monospace)', fontSize: 11 }}>{doc.mirrorPath}</span></div>}
        {rawCount > 0 && <div><strong>保留原始块</strong> {rawCount} 个（同步时原样保留）</div>}
        <div className="lde-side-actions"><button className="lde-btn sm" onClick={refreshDoc} disabled={busy}>从飞书刷新</button></div>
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
            <button className="lde-btn sm" onClick={() => setDialog({ kind: 'new-doc' })}>＋文档</button>
            <button className="lde-btn sm" onClick={() => setDialog({ kind: 'new-feishu-doc' })}>＋飞书文档</button>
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
              <div className="lde-tree-empty">还没有文档。点「＋目录」建目录，「＋文档」粘贴链接，或「＋飞书文档」直接创建。</div>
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

  const workspace = doc ? (
    view === 'edit' ? <div className="lde-workspace">{editorPane}</div>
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
      <button className="lde-btn" onClick={() => quoteWholeDoc(docId)} disabled={busy} title="把整篇文档以结构化 Markdown 引用到 DSH 对话">引用整篇</button>
      <button className="lde-btn primary" onClick={saveDraft} disabled={busy}>保存草稿</button>
      <button className={`lde-btn${confirmSync ? ' danger' : ''}`} onClick={syncToFeishu} disabled={busy}>{confirmSync ? '确认同步到飞书' : '同步到飞书'}</button>
      <span className="lde-status" style={{ color: status.type === 'error' ? 'var(--lde-danger)' : status.type === 'warning' ? 'var(--lde-warning)' : status.type === 'success' ? 'var(--lde-success)' : undefined }}>
        {status.text || (dirty ? '● 有未保存修改' : '已同步')}
      </span>
      {dirty && <span className="lde-dirty on">未保存</span>}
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
            <input className="lde-title-input" value={title} placeholder="文档标题" onChange={(e) => { setTitle(e.target.value); setDirty(true); }} disabled={!doc} />
            {doc && <button
              className="lde-btn sm ghost lde-reload-btn"
              onClick={() => guardNavigation(() => { reloadCurrentDoc(); }, { label: '刷新当前文档' })}
              disabled={busy || !docId}
              title="重新载入当前文档的最新草稿（含模型/镜像改动）"
            >↻ 刷新</button>}
            {doc && <div className="lde-seg">
              <button className={view === 'edit' ? 'on' : ''} onClick={() => setView('edit')}>编辑</button>
              <button className={view === 'split' ? 'on' : ''} onClick={() => setView('split')}>分屏</button>
              <button className={view === 'render' ? 'on' : ''} onClick={() => setView('render')}>渲染</button>
            </div>}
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
      />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Dialog                                                              */
/* ------------------------------------------------------------------ */

function Dialog({ dialog, nodes, onClose, onCreate, onDelete, onRename, onUpdate, onCreateFeishu, onSaveSettings, onTableSubmit, onUnsavedSave, onUnsavedDiscard, onModelLoad, onModelKeep }) {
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
