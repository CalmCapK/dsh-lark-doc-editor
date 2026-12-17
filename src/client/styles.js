export const LDE_CSS = `
.lde-app, .lde-app * { box-sizing: border-box; }
.lde-app {
  --lde-bg: var(--dsw-alias-bg, #ffffff);
  --lde-panel: var(--dsw-alias-bg-secondary, var(--dsw-alias-bg, #f7f8fa));
  --lde-text: var(--dsw-alias-text, #1f2329);
  --lde-muted: var(--dsw-alias-text-muted, #8f959e);
  --lde-border: var(--dsw-alias-border-strong, #d0d7e2);
  --lde-border-soft: var(--dsw-alias-border, #e5e6eb);
  --lde-accent: var(--dsw-alias-accent, #3370ff);
  --lde-danger: var(--dsw-alias-text-danger, #d83931);
  --lde-warning: var(--dsw-alias-text-warning, #b26a00);
  --lde-success: var(--dsw-alias-text-success, #2a7e43);
  --lde-hover: rgba(51, 112, 255, 0.08);
  --lde-code-bg: rgba(31, 35, 41, 0.06);
  --lde-raw-bg: rgba(143, 149, 158, 0.14);
  color: var(--lde-text);
  background: var(--lde-bg);
  font-family: var(--dsw-alias-font-family, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif);
  font-size: 13px;
  line-height: 1.55;
  height: 100%;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
[data-ds-dark-theme] .lde-app { --lde-code-bg: rgba(255, 255, 255, 0.1); }
.lde-root { height: 100%; min-height: 0; display: flex; flex-direction: row; }
.lde-body { flex: 1; min-height: 0; display: flex; }
.lde-btn {
  appearance: none; border: 1px solid var(--lde-border); background: var(--lde-bg); color: var(--lde-text);
  border-radius: 6px; padding: 4px 10px; font-size: 12.5px; cursor: pointer; line-height: 1.4;
  font-family: inherit; white-space: nowrap;
}
.lde-btn:hover:not(:disabled) { border-color: var(--lde-accent); color: var(--lde-accent); }
.lde-btn:disabled { opacity: 0.45; cursor: default; }
.lde-btn.primary { background: var(--lde-accent); border-color: var(--lde-accent); color: #fff; }
.lde-btn.primary:hover:not(:disabled) { filter: brightness(1.06); color: #fff; }
.lde-btn.danger { color: var(--lde-danger); border-color: var(--lde-danger); }
.lde-btn.ghost { border-color: transparent; background: transparent; padding: 3px 6px; }
.lde-btn.sm { padding: 2px 7px; font-size: 12px; }
.lde-btn.active { background: var(--lde-hover); border-color: var(--lde-accent); color: var(--lde-accent); }
.lde-ico {
  border: none; background: transparent; color: var(--lde-muted); cursor: pointer; border-radius: 4px;
  padding: 1px 5px; font-size: 13px; line-height: 1.3; font-family: inherit;
}
.lde-ico:hover { background: var(--lde-hover); color: var(--lde-accent); }

/* floating workbench stage + split handles (darker, 8px, visible grip) */
.lde-stage { font-family: var(--dsw-alias-font-family, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", "Segoe UI", sans-serif); }
.lde-stage-handle {
  width: 8px; flex: 0 0 8px; cursor: col-resize; position: relative;
  background: var(--dsw-alias-border-strong, #c2c8d1);
  border-radius: 0 4px 4px 0;
  transition: background .12s;
}
.lde-stage-handle::after, .lde-split-handle::after {
  content: ""; position: absolute; left: 50%; top: 50%; width: 4px; height: 30px;
  transform: translate(-50%, -50%); pointer-events: none;
  background-image: radial-gradient(circle, rgba(255, 255, 255, 0.9) 1.4px, transparent 1.6px);
  background-size: 4px 6px; background-repeat: repeat-y; background-position: center;
  opacity: 0.85;
}
.lde-stage-handle:hover, .lde-stage-handle:active { background: var(--dsw-alias-accent, #3370ff); }
.lde-split-handle {
  width: 8px; flex: 0 0 8px; cursor: col-resize; position: relative;
  background: var(--dsw-alias-border-strong, #c2c8d1);
  transition: background .12s;
}
.lde-split-handle:hover, .lde-split-handle:active { background: var(--lde-accent); }
/* Hovering/clicking the collapse pill must NOT light up the divider behind it. */
.lde-split-handle:not(.thin):has(.lde-collapse-handle:hover),
.lde-split-handle:not(.thin):has(.lde-collapse-handle:active) { background: var(--dsw-alias-border-strong, #c2c8d1); }
.lde-split-handle:has(.lde-collapse-handle)::after { content: none; }
.lde-split-handle.thin { width: 16px; flex: 0 0 16px; cursor: pointer; display: flex; align-items: center; justify-content: center; color: var(--lde-muted); font-size: 16px; border-right: 1px solid var(--lde-border-soft); background: var(--lde-panel); }
.lde-split-handle.thin:hover { background: var(--lde-panel); }
.lde-collapse-handle {
  position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%);
  width: 16px; height: 34px; padding: 0; border-radius: 8px;
  border: 1px solid var(--lde-border); background: var(--lde-bg); color: var(--lde-muted);
  display: flex; align-items: center; justify-content: center; cursor: pointer;
  font-size: 14px; line-height: 1; font-family: inherit; z-index: 2;
  transition: color .12s, border-color .12s, background .12s;
}
.lde-collapse-handle:hover, .lde-collapse-handle:active {
  color: var(--lde-accent); border-color: var(--lde-accent);
  /* Opaque hover fill: the pill sits on top of the divider, so a translucent
     fill would let the divider show through and look like it turned transparent. */
  background: var(--lde-bg);
  background: color-mix(in srgb, var(--lde-accent) 12%, var(--lde-bg));
}
.lde-split-handle.thin .lde-collapse-handle { position: absolute; }
.lde-split-handle.thin { position: relative; }
.lde-drawer-tabs { display: flex; border-bottom: 1px solid var(--lde-border-soft); flex: 0 0 auto; }
.lde-drawer-tabs button { flex: 1; border: none; background: transparent; padding: 8px 4px; font-size: 12.5px; color: var(--lde-muted); cursor: pointer; border-bottom: 2px solid transparent; font-family: inherit; }
.lde-drawer-tabs button.on { color: var(--lde-accent); border-bottom-color: var(--lde-accent); font-weight: 500; }
.lde-mirror-foot { display: flex; flex-direction: column; gap: 4px; }
.lde-mirror-path { word-break: break-all; font-family: var(--dsw-alias-font-mono, ui-monospace, Consolas, monospace); font-size: 11px; color: var(--lde-muted); }
.lde-settings-box { font-size: 12px; color: var(--lde-muted); line-height: 1.7; }

/* tree */
.lde-tree { width: 236px; flex: 0 0 236px; border-right: 1px solid var(--lde-border-soft); display: flex; flex-direction: column; min-height: 0; background: var(--lde-panel); }
.lde-tree-head { padding: 10px 10px 8px; border-bottom: 1px solid var(--lde-border-soft); display: flex; align-items: center; gap: 6px; }
.lde-tree-title { font-weight: 600; font-size: 13px; flex: 1; letter-spacing: 0.2px; }
.lde-tree-head-actions { display: flex; gap: 4px; padding: 8px 10px 4px; }
.lde-tree-list { flex: 1; min-height: 0; overflow-y: auto; padding: 4px 6px 12px; }
.lde-tree-row { display: flex; align-items: center; gap: 4px; padding: 5px 6px; border-radius: 6px; cursor: pointer; user-select: none; }
.lde-tree-row:hover { background: var(--lde-hover); }
.lde-tree-row.drop-target { background: rgba(51, 112, 255, 0.18); outline: 1px dashed var(--lde-accent); }
.lde-tree-list.drag-root { background: rgba(51, 112, 255, 0.06); }
.lde-tree-row.selected { background: var(--lde-hover); color: var(--lde-accent); font-weight: 500; }
.lde-tree-caret { width: 11px; flex: 0 0 11px; text-align: center; color: var(--lde-muted); display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
.lde-tree-spacer { cursor: default; }
.lde-tree-icon { width: 15px; flex: 0 0 15px; display: inline-flex; align-items: center; justify-content: center; color: var(--lde-accent); }
.lde-tree-row:has(.lde-tree-spacer) .lde-tree-icon { color: var(--lde-muted); }
.lde-tree-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lde-tree-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--lde-warning); flex: 0 0 6px; }
.lde-tree-actions { display: none; gap: 2px; }
.lde-tree-row:hover .lde-tree-actions { display: flex; }
.lde-tree-empty { color: var(--lde-muted); font-size: 12px; padding: 14px 10px; line-height: 1.7; }
.lde-tree-foot { padding: 8px 10px; border-top: 1px solid var(--lde-border-soft); font-size: 11.5px; color: var(--lde-muted); }

/* main */
.lde-main { flex: 1; min-width: 0; display: flex; flex-direction: column; min-height: 0; }
.lde-topbar { display: flex; align-items: center; gap: 10px; padding: 10px 14px 8px; border-bottom: 1px solid var(--lde-border-soft); }
.lde-title-input {
  flex: 1; min-width: 0; border: 1px solid transparent; background: transparent; color: var(--lde-text);
  font-size: 16px; font-weight: 600; padding: 4px 8px; border-radius: 6px; font-family: inherit; outline: none;
}
.lde-title-input:hover { border-color: var(--lde-border-soft); }
.lde-title-input:focus { border-color: var(--lde-accent); background: var(--lde-bg); }
.lde-seg { display: flex; border: 1px solid var(--lde-border); border-radius: 6px; overflow: hidden; flex: 0 0 auto; }
.lde-reload-btn { flex: 0 0 auto; white-space: nowrap; }
.lde-seg button { border: none; background: transparent; color: var(--lde-text); padding: 4px 10px; font-size: 12.5px; cursor: pointer; font-family: inherit; }
.lde-seg button.on { background: var(--lde-accent); color: #fff; }
.lde-workspace { flex: 1; min-height: 0; display: flex; }
.lde-editor-pane { min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--lde-bg); position: relative; }
.lde-quote-bubble { position: absolute; z-index: 20; background: var(--lde-accent); color: #fff; border: 0; border-radius: 6px; padding: 4px 9px; font-size: 12px; cursor: pointer; box-shadow: 0 2px 8px rgba(0,0,0,.18); }
.lde-preview-pane { min-width: 0; min-height: 0; overflow-y: auto; background: var(--lde-bg); }
.lde-preview-pane.bordered { border-left: 1px solid var(--lde-border-soft); }
.lde-preview-inner { padding: 20px 26px 60px; max-width: 820px; margin: 0 auto; }
.lde-preview-title { font-size: 26px; font-weight: 700; line-height: 1.35; margin: 4px 0 18px; padding-bottom: 10px; border-bottom: 1px solid var(--lde-border-soft); word-break: break-word; }
.lde-empty { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; color: var(--lde-muted); padding: 30px; text-align: center; }
.lde-empty h3 { margin: 0 0 4px; font-size: 15px; font-weight: 600; color: var(--lde-text); }
.lde-empty p { margin: 2px 0; font-size: 12.5px; }
.lde-banner { display: flex; align-items: center; gap: 8px; padding: 7px 14px; background: rgba(255, 176, 32, 0.14); border-bottom: 1px solid var(--lde-border-soft); font-size: 12.5px; }
.lde-banner span { flex: 1; }
.lde-actionbar { display: flex; align-items: center; gap: 8px; padding: 8px 14px; border-top: 1px solid var(--lde-border-soft); background: var(--lde-panel); flex-wrap: wrap; }
.lde-status { flex: 1; min-width: 140px; font-size: 12px; color: var(--lde-muted); word-break: break-word; line-height: 1.45; }
.lde-status.error { color: var(--lde-danger); }
.lde-status.warning { color: var(--lde-warning); }
.lde-status.success { color: var(--lde-success); }
.lde-dirty { font-size: 12px; color: var(--lde-muted); white-space: nowrap; }
.lde-dirty.on { color: var(--lde-warning); }

/* toolbar */
.lde-toolbar { display: flex; flex-direction: column; gap: 4px; padding: 6px 12px; border-bottom: 1px solid var(--lde-border-soft); background: var(--lde-panel); }
.lde-toolbar-row { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; }
.lde-tb-sep { width: 1px; height: 16px; background: var(--lde-border-soft); margin: 0 4px; }
.lde-tb {
  border: 1px solid transparent; background: transparent; color: var(--lde-text); cursor: pointer;
  border-radius: 5px; padding: 2px 7px; font-size: 12.5px; line-height: 1.5; font-family: inherit; white-space: nowrap;
}
.lde-tb:hover { background: var(--lde-hover); }
.lde-tb.on { background: var(--lde-hover); border-color: var(--lde-accent); color: var(--lde-accent); }
.lde-tb.b { font-weight: 700; } .lde-tb.i { font-style: italic; } .lde-tb.u { text-decoration: underline; } .lde-tb.s { text-decoration: line-through; }
.lde-palette { display: flex; flex-wrap: wrap; gap: 6px; padding: 6px 8px; border: 1px solid var(--lde-border-soft); border-radius: 8px; background: var(--lde-bg); align-items: center; }
.lde-swatch { width: 22px; height: 22px; border-radius: 5px; border: 1px solid var(--lde-border); cursor: pointer; padding: 0; position: relative; }
.lde-swatch.on { outline: 2px solid var(--lde-accent); outline-offset: 1px; }
.lde-swatch.none { background: linear-gradient(135deg, transparent 45%, var(--lde-danger) 46%, var(--lde-danger) 54%, transparent 55%); }
.lde-palette-label { font-size: 12px; color: var(--lde-muted); margin-right: 2px; }

/* editor + lark styles */
.lde-editor-host { flex: 1; min-height: 0; overflow-y: auto; background: var(--lde-bg); }
.lde-editor-host .lde-prosemirror { outline: none; min-height: 360px; padding: 22px 28px 70px; max-width: 860px; margin: 0 auto; }
.lde-editor-host .lde-prosemirror > *:first-child { margin-top: 0; }
.lde-lark { font-size: 14.5px; line-height: 1.78; color: var(--lde-text); word-break: break-word; }
.lde-lark h1 { font-size: 25px; font-weight: 700; margin: 20px 0 10px; line-height: 1.35; }
.lde-lark h2 { font-size: 20px; font-weight: 700; margin: 18px 0 8px; line-height: 1.35; }
.lde-lark h3 { font-size: 17px; font-weight: 700; margin: 15px 0 6px; line-height: 1.4; }
.lde-lark h4 { font-size: 15px; font-weight: 700; margin: 12px 0 5px; }
.lde-lark h5, .lde-lark h6 { font-size: 14px; font-weight: 700; margin: 10px 0 4px; }
.lde-lark p { margin: 0 0 8px; min-height: 1.2em; }
.lde-lark ul, .lde-lark ol { margin: 0 0 8px; padding-left: 26px; }
.lde-lark li { margin: 2px 0; }
.lde-lark li > p { margin: 0 0 4px; }
.lde-lark blockquote { border-left: 3px solid var(--lde-border); padding: 2px 0 2px 12px; margin: 0 0 10px; color: var(--lde-muted); }
.lde-lark blockquote p { margin: 0 0 4px; }
.lde-lark hr { border: none; border-top: 1px solid var(--lde-border-soft); margin: 16px 0; }
.lde-lark code { font-family: var(--dsw-alias-font-mono, ui-monospace, SFMono-Regular, Consolas, monospace); background: var(--lde-code-bg); padding: 1px 4px; border-radius: 3px; font-size: 0.9em; }
.lde-lark pre { background: var(--lde-code-bg); border-radius: 6px; padding: 10px 12px; overflow-x: auto; margin: 0 0 10px; }
.lde-lark pre code { background: none; padding: 0; font-size: 12.8px; line-height: 1.6; }
.lde-lark a { color: #3370ff; text-decoration: underline; cursor: pointer; }
.lde-lark table { border-collapse: collapse; width: 100%; margin: 0 0 12px; font-size: 13.5px; table-layout: fixed; }
.lde-lark th { background: rgba(143, 149, 158, 0.14); font-weight: 600; text-align: left; }
.lde-lark th, .lde-lark td { border: 1px solid var(--dsw-alias-border-strong, #b7bdc7); padding: 6px 9px; vertical-align: top; min-width: 36px; }
.lde-lark th p, .lde-lark td p { margin: 0 0 3px; }
.lde-lark .selectedCell:after { position: absolute; content: ""; left: 0; right: 0; top: 0; bottom: 0; background: rgba(51, 112, 255, 0.12); pointer-events: none; }
.lde-lark .column-resize-handle { display: none; }
.lde-lark .tableWrapper { overflow-x: auto; }
.lde-lark .lde-callout { display: flex; gap: 8px; align-items: flex-start; border-left: 4px solid #3370ff; border-radius: 8px; padding: 10px 12px; margin: 0 0 10px; }
.lde-lark .lde-callout-emoji { flex: 0 0 auto; line-height: 1.7; font-size: 15px; user-select: none; }
.lde-lark .lde-callout-body { flex: 1; min-width: 0; }
.lde-lark .lde-callout-body > *:last-child { margin-bottom: 0; }
.lde-lark .lde-checkbox { display: flex; align-items: flex-start; gap: 8px; margin: 3px 0 5px; }
.lde-lark .lde-checkbox-box {
  flex: 0 0 16px; width: 16px; height: 16px; margin-top: 3px; border: 1.5px solid var(--lde-border);
  border-radius: 3px; background: var(--lde-bg); cursor: pointer; padding: 0; position: relative;
}
.lde-lark .lde-checkbox.is-done .lde-checkbox-box { background: #3370ff; border-color: #3370ff; }
.lde-lark .lde-checkbox.is-done .lde-checkbox-box:after {
  content: ""; position: absolute; left: 4px; top: 1px; width: 5px; height: 9px;
  border: solid #fff; border-width: 0 2px 2px 0; transform: rotate(45deg);
}
.lde-lark .lde-checkbox.is-done .lde-checkbox-text { color: var(--lde-muted); text-decoration: line-through; }
.lde-lark .lde-checkbox-text { flex: 1; min-width: 0; }
.lde-lark .lde-raw-block {
  display: flex; align-items: center; gap: 8px; padding: 7px 10px; margin: 0 0 8px; border: 1px dashed var(--lde-border);
  border-radius: 6px; background: var(--lde-raw-bg); font-size: 12.5px; color: var(--lde-muted); user-select: none;
}
.lde-lark .lde-raw-tag { font-family: var(--dsw-alias-font-mono, monospace); color: var(--lde-text); background: var(--lde-code-bg); padding: 1px 5px; border-radius: 4px; font-size: 12px; }
.lde-lark .lde-raw-inline { font-size: 12px; color: var(--lde-muted); background: var(--lde-raw-bg); border-radius: 4px; padding: 0 4px; margin: 0 1px; }
.lde-prosemirror .ProseMirror-selectednode { outline: 2px solid var(--lde-accent); outline-offset: 1px; }

/* side panel */
.lde-side { width: 304px; flex: 0 0 304px; border-left: 1px solid var(--lde-border-soft); background: var(--lde-panel); display: flex; flex-direction: column; min-height: 0; }
.lde-side-tabs { display: flex; border-bottom: 1px solid var(--lde-border-soft); }
.lde-side-tabs button { flex: 1; border: none; background: transparent; padding: 9px 6px; font-size: 12.5px; color: var(--lde-muted); cursor: pointer; border-bottom: 2px solid transparent; font-family: inherit; }
.lde-side-tabs button.on { color: var(--lde-accent); border-bottom-color: var(--lde-accent); font-weight: 600; }
.lde-side-body { flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px 18px; display: flex; flex-direction: column; gap: 10px; }
.lde-meta { font-size: 12px; color: var(--lde-muted); line-height: 1.75; }
.lde-meta strong { color: var(--lde-text); font-weight: 500; }
.lde-side-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.lde-ver-list { display: flex; flex-direction: column; gap: 6px; }
.lde-ver {
  border: 1px solid var(--lde-border-soft); border-radius: 8px; padding: 7px 9px; background: var(--lde-bg); display: flex; flex-direction: column; gap: 4px;
}
.lde-ver.current { border-color: var(--lde-accent); box-shadow: inset 2px 0 0 var(--lde-accent); }
.lde-ver-top { display: flex; align-items: center; gap: 6px; }
.lde-ver-label { flex: 1; min-width: 0; font-size: 12.5px; font-weight: 500; overflow-wrap: anywhere; }
.lde-ver-sub { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--lde-muted); }
.lde-tag { display: inline-block; font-size: 11px; padding: 0 5px; border-radius: 4px; background: var(--lde-code-bg); color: var(--lde-muted); line-height: 1.6; white-space: nowrap; }
.lde-tag.current { background: rgba(51, 112, 255, 0.14); color: var(--lde-accent); }
.lde-tag.model { background: rgba(127, 59, 245, 0.12); color: #7f3bf5; }
.lde-ver-actions { display: flex; gap: 4px; }
.lde-preset-list { display: flex; flex-wrap: wrap; gap: 6px; }
.lde-preset {
  display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--lde-border); border-radius: 14px;
  padding: 3px 10px; background: var(--lde-bg); cursor: pointer; font-size: 12.5px; color: var(--lde-text); font-family: inherit;
}
.lde-preset:hover:not(:disabled) { border-color: var(--lde-accent); color: var(--lde-accent); }
.lde-preset:disabled { opacity: 0.5; cursor: default; }
.lde-preset-wrap { display: inline-flex; align-items: center; }
.lde-preset-x { border: none; background: transparent; color: var(--lde-muted); cursor: pointer; font-size: 12px; padding: 0 2px; }
.lde-preset-x:hover { color: var(--lde-danger); }
.lde-note { font-size: 12px; color: var(--lde-muted); line-height: 1.7; margin: 0; }
.lde-note b { color: var(--lde-text); font-weight: 500; }
.lde-textarea {
  width: 100%; min-height: 70px; resize: vertical; border: 1px solid var(--lde-border); border-radius: 6px;
  padding: 7px 8px; font-size: 12.5px; font-family: inherit; background: var(--lde-bg); color: var(--lde-text); outline: none;
}
.lde-textarea:focus { border-color: var(--lde-accent); }
.lde-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.lde-input {
  width: 100%; border: 1px solid var(--lde-border); border-radius: 6px; padding: 6px 8px; font-size: 12.5px;
  font-family: inherit; background: var(--lde-bg); color: var(--lde-text); outline: none;
}
.lde-input:focus { border-color: var(--lde-accent); }

/* dialog */
.lde-overlay { position: fixed; inset: 0; background: rgba(15, 23, 42, 0.42); display: flex; align-items: center; justify-content: center; z-index: 9999; padding: 20px; }
.lde-dialog { width: 440px; max-width: 100%; max-height: 86vh; overflow-y: auto; background: var(--lde-bg); color: var(--lde-text); border-radius: 12px; border: 1px solid var(--lde-border-soft); box-shadow: 0 12px 40px rgba(0, 0, 0, 0.22); padding: 16px 18px 14px; }
.lde-dialog h3 { margin: 0 0 8px; font-size: 15px; font-weight: 600; }
.lde-dialog-msg { font-size: 12.5px; color: var(--lde-muted); line-height: 1.7; white-space: pre-wrap; margin: 0 0 10px; }
.lde-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 10px; }
.lde-field label { font-size: 12px; color: var(--lde-muted); }
.lde-dialog-err { font-size: 12px; color: var(--lde-danger); margin: 0 0 8px; }
.lde-dialog-actions { display: flex; justify-content: flex-end; gap: 8px; margin-top: 12px; flex-wrap: wrap; }
.lde-dialog.wide { width: 700px; }
.lde-dialog-head { display: flex; align-items: center; justify-content: space-between; margin-bottom: 4px; }
.lde-dialog-head h3 { margin: 0; }
.lde-tabs { display: flex; gap: 18px; border-bottom: 1px solid var(--lde-border-soft); margin: 2px 0 12px; }
.lde-tab { appearance: none; border: none; border-bottom: 2px solid transparent; background: transparent; color: var(--lde-muted); font-family: inherit; font-size: 13px; padding: 7px 2px; cursor: pointer; margin-bottom: -1px; }
.lde-tab:hover { color: var(--lde-text); }
.lde-tab.on { color: var(--lde-text); border-bottom-color: var(--lde-accent); font-weight: 600; }
.lde-picker-mode { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
.lde-seg { display: inline-flex; background: var(--lde-code-bg); border-radius: 7px; padding: 2px; gap: 2px; }
.lde-seg button { appearance: none; border: 1px solid transparent; background: transparent; color: var(--lde-muted); font-family: inherit; font-size: 12px; padding: 3px 12px; border-radius: 5px; cursor: pointer; }
.lde-seg button.on { background: var(--lde-bg); border-color: var(--lde-border-soft); color: var(--lde-text); font-weight: 600; }
.lde-picker-tip { font-size: 12px; color: var(--lde-muted); }
.lde-picker-search-row { display: flex; gap: 6px; margin-bottom: 8px; }
.lde-picker-search-row .lde-input { flex: 1; }
.lde-picker-chips { display: flex; align-items: center; gap: 6px; margin-bottom: 8px; }
.lde-chip { appearance: none; border: 1px solid var(--lde-border-soft); background: var(--lde-bg); color: var(--lde-muted); font-family: inherit; font-size: 12px; padding: 3px 10px; border-radius: 999px; cursor: pointer; }
.lde-chip:hover { color: var(--lde-accent); border-color: var(--lde-accent); }
.lde-chip.on { background: var(--lde-hover); border-color: var(--lde-accent); color: var(--lde-accent); }
.lde-pick-list { max-height: 316px; overflow-y: auto; border: 1px solid var(--lde-border-soft); border-radius: 8px; padding: 4px; min-height: 150px; background: var(--lde-bg); }
.lde-pick-row { display: flex; align-items: center; gap: 9px; padding: 7px 9px; border-radius: 6px; cursor: pointer; outline: none; }
.lde-pick-row:hover, .lde-pick-row:focus-visible { background: var(--lde-hover); }
.lde-pick-row.on { background: var(--lde-hover); }
.lde-pick-row.disabled { cursor: default; opacity: 0.55; }
.lde-pick-row.disabled:hover { background: transparent; }
.lde-pick-check { width: 15px; height: 15px; flex: 0 0 15px; border-radius: 4px; border: 1px solid var(--lde-border); background: var(--lde-bg); display: flex; align-items: center; justify-content: center; color: #fff; }
.lde-pick-row.on .lde-pick-check { background: var(--lde-accent); border-color: var(--lde-accent); }
.lde-pick-main { flex: 1; min-width: 0; }
.lde-pick-title { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lde-pick-meta { font-size: 11px; color: var(--lde-muted); margin-top: 1px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.lde-pick-badge { flex: 0 0 auto; font-size: 11px; padding: 1px 6px; border-radius: 4px; background: var(--lde-code-bg); color: var(--lde-muted); max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lde-picker-msg { padding: 26px 12px; text-align: center; color: var(--lde-muted); font-size: 12.5px; line-height: 1.7; }
.lde-picker-err { margin: 6px 0; padding: 8px 10px; border: 1px solid var(--lde-danger); border-radius: 7px; color: var(--lde-danger); font-size: 12px; line-height: 1.7; word-break: break-word; }
.lde-picker-err code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; background: var(--lde-code-bg); color: var(--lde-text); padding: 1px 5px; border-radius: 4px; }
.lde-browse { display: flex; border: 1px solid var(--lde-border-soft); border-radius: 8px; height: 330px; overflow: hidden; margin-bottom: 0; }
.lde-browse-tree { width: 180px; flex: 0 0 180px; border-right: 1px solid var(--lde-border-soft); overflow-y: auto; overflow-x: hidden; padding: 6px 4px; background: var(--lde-panel); }
.lde-browse-tree-row { display: flex; align-items: center; gap: 4px; padding: 4px 6px; border-radius: 5px; cursor: pointer; font-size: 12.5px; color: var(--lde-text); }
.lde-browse-tree-row:hover { background: var(--lde-hover); }
.lde-browse-tree-row.on { background: var(--lde-hover); color: var(--lde-accent); font-weight: 600; }
.lde-browse-caret { width: 12px; flex: 0 0 12px; display: inline-flex; align-items: center; justify-content: center; color: var(--lde-muted); }
.lde-browse-tree-icon { display: inline-flex; align-items: center; color: var(--lde-muted); flex: 0 0 auto; }
.lde-browse-name { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lde-browse-tree-note { font-size: 11px; color: var(--lde-muted); padding: 3px 6px; }
.lde-browse-tree-note.err { color: var(--lde-danger); }
.lde-browse-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.lde-browse-head { display: flex; align-items: center; gap: 3px; flex-wrap: wrap; padding: 7px 10px; border-bottom: 1px solid var(--lde-border-soft); font-size: 12px; color: var(--lde-muted); flex: 0 0 auto; }
.lde-browse-crumb { appearance: none; border: none; background: transparent; color: var(--lde-muted); font-family: inherit; font-size: 12px; padding: 1px 4px; border-radius: 4px; cursor: pointer; max-width: 150px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.lde-browse-crumb:hover { background: var(--lde-hover); color: var(--lde-accent); }
.lde-browse-crumb.on { color: var(--lde-text); font-weight: 600; cursor: default; }
.lde-browse-crumb.on:hover { background: transparent; color: var(--lde-text); }
.lde-browse-sep { color: var(--lde-border); }
.lde-browse-list { flex: 1; min-height: 0; overflow-y: auto; padding: 5px; }
.lde-browse-enter { color: var(--lde-muted); font-size: 15px; padding: 0 3px; flex: 0 0 auto; }
.lde-picker-foot { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--lde-border-soft); }
.lde-picker-count { font-size: 12px; color: var(--lde-muted); white-space: nowrap; }
.lde-picker-count b { color: var(--lde-text); }
.lde-select-inline { width: auto; max-width: 200px; padding: 4px 8px; font-size: 12px; }
.lde-import-summary { display: flex; flex-direction: column; }
.lde-import-stats { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.lde-stat { font-size: 12px; padding: 2px 9px; border-radius: 999px; background: var(--lde-code-bg); color: var(--lde-muted); }
.lde-stat.ok { color: var(--lde-success); }
.lde-stat.skip { color: var(--lde-muted); }
.lde-stat.fail { color: var(--lde-danger); }
.lde-import-line { display: flex; align-items: center; gap: 8px; padding: 6px 8px; font-size: 13px; }
.lde-import-line .lde-pick-title { flex: 1; min-width: 0; }
.lde-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--lde-muted); flex: 0 0 7px; }
.lde-dot.ok { background: var(--lde-success); }
.lde-dot.skip { background: var(--lde-muted); }
.lde-dot.fail { background: var(--lde-danger); }
.lde-auth-dialog { width: 520px; }
.lde-auth-step { font-size: 12.5px; margin: 6px 0; }
.lde-auth-link-box { display: flex; align-items: flex-start; gap: 8px; border: 1px solid var(--lde-border-soft); border-radius: 7px; padding: 8px 10px; background: var(--lde-panel); margin: 6px 0; }
.lde-auth-link { flex: 1; min-width: 0; font-size: 12px; line-height: 1.6; color: var(--lde-accent); word-break: break-all; text-decoration: none; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
.lde-auth-link:hover { text-decoration: underline; }
.lde-auth-actions-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin: 6px 0; }
.lde-auth-actions-row a.lde-btn { display: inline-flex; align-items: center; text-decoration: none; cursor: pointer; }

/* spreadsheet read-only preview */
.lde-sheet { flex: 1; min-height: 0; min-width: 0; display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; position: relative; overflow: hidden; }
.lde-sheet-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.lde-sheet-tabs { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; }
.lde-sheet-tab { appearance: none; border: 1px solid var(--lde-border-soft); border-radius: 6px; background: var(--lde-bg); color: var(--lde-muted); padding: 4px 10px; font-size: 12px; cursor: pointer; font-family: inherit; }
.lde-sheet-tab.on { color: var(--lde-text); background: var(--lde-panel); border-color: var(--lde-border); font-weight: 500; }
.lde-sheet-note { font-size: 11.5px; color: var(--lde-muted); }
.lde-sheet-badge { font-size: 11.5px; padding: 3px 9px; border-radius: 999px; background: var(--lde-panel); color: var(--lde-muted); white-space: nowrap; }
.lde-sheet-gridwrap { flex: 1; min-height: 0; overflow: auto; border: 1px solid var(--lde-border-soft); border-radius: 8px; background: var(--lde-bg); }
.lde-sheet-grid { border-collapse: collapse; font-size: 12px; color: var(--lde-text); }
.lde-sheet-grid th, .lde-sheet-grid td { border: 1px solid var(--lde-border-soft); padding: 4px 8px; white-space: nowrap; max-width: 280px; overflow: hidden; text-overflow: ellipsis; }
.lde-sheet-grid thead th { background: var(--lde-panel); color: var(--lde-muted); font-weight: 500; text-align: center; position: sticky; top: 0; z-index: 1; }
.lde-sheet-grid .lde-sheet-corner { left: 0; z-index: 2; min-width: 34px; }
.lde-sheet-grid .lde-sheet-rowhead { background: var(--lde-panel); color: var(--lde-muted); font-weight: 500; text-align: center; min-width: 34px; position: sticky; left: 0; z-index: 1; }
.lde-sheet-grid td { cursor: cell; user-select: none; }
.lde-sheet-grid td:hover { background: var(--lde-hover); }
.lde-sheet-grid td.sel { background: rgba(51, 112, 255, 0.14); box-shadow: inset 0 0 0 1px var(--lde-accent); }
.lde-sheet-bubble { position: absolute; z-index: 5; border: 1px solid var(--lde-accent); background: var(--lde-bg); color: var(--lde-accent); border-radius: 6px; padding: 3px 9px; font-size: 12px; cursor: pointer; font-family: inherit; white-space: nowrap; box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12); }
.lde-sheet-bubble:hover { background: var(--lde-hover); }
.lde-sheet-empty { padding: 18px; text-align: center; color: var(--lde-muted); font-size: 12.5px; }
.lde-sheet-path { font-size: 11.5px; color: var(--lde-muted); line-height: 1.6; word-break: break-all; }

@media (max-width: 900px) {
  .lde-tree { width: 180px; flex-basis: 180px; }
  .lde-side { width: 240px; flex-basis: 240px; }
}
`;
