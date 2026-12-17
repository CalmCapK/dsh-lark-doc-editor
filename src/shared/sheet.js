/**
 * Pure helpers for Feishu spreadsheets (电子表格 / sheet).
 *
 * Shared by the host (lark-cli bridge, CSV mirror, diff-sync) and the client
 * (read-only preview, selection quote). No Node / DOM APIs here.
 */

export const SHEET_FORMAT = 'sheet-v1';

/* ------------------------------------------------------------------ */
/* CSV                                                                 */
/* ------------------------------------------------------------------ */

/** Parse RFC-4180 CSV text into a 2D array of strings. */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (inQuotes) {
      if (ch === '"') {
        if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i += 1; continue;
      }
      field += ch; i += 1; continue;
    }
    if (ch === '"' && field === '') { inQuotes = true; i += 1; continue; }
    if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && s[i + 1] === '\n') i += 1;
      i += 1;
      row.push(field); field = '';
      rows.push(row); row = [];
      continue;
    }
    field += ch; i += 1;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/**
 * Parse `sheets +csv-get` annotated CSV (`[row=N] ...` prefix per logical
 * row, RFC-4180 quoting, cells may contain newlines).
 * Returns rows aligned so index 0 is sheet row 1.
 */
export function parseAnnotatedCsv(text) {
  const s = String(text ?? '').replace(/^\uFEFF/, '');
  const rows = [];
  let firstRow = 0;
  let i = 0;
  while (i < s.length) {
    if (s[i] === '\n' || s[i] === '\r') { i += 1; continue; }
    let rowNum = null;
    const m = /^\[row=(\d+)\] /.exec(s.slice(i, i + 24));
    if (m) {
      rowNum = Number(m[1]);
      if (!firstRow) firstRow = rowNum;
      i += m[0].length;
    } else if (!firstRow) {
      firstRow = 1;
    }
    const row = [];
    let field = '';
    let inQuotes = false;
    while (i < s.length) {
      const ch = s[i];
      if (inQuotes) {
        if (ch === '"') {
          if (s[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i += 1; continue;
        }
        field += ch; i += 1; continue;
      }
      if (ch === '"' && field === '') { inQuotes = true; i += 1; continue; }
      if (ch === ',') { row.push(field); field = ''; i += 1; continue; }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && s[i + 1] === '\n') i += 1;
        i += 1;
        break;
      }
      field += ch; i += 1;
    }
    row.push(field);
    if (rowNum !== null) {
      while (rows.length < rowNum - firstRow) rows.push([]);
    }
    rows.push(row);
  }
  if (firstRow > 1) {
    const pad = [];
    for (let n = 0; n < firstRow - 1; n += 1) pad.push([]);
    return pad.concat(rows);
  }
  return rows;
}

/** Serialize a 2D array to RFC-4180 CSV (LF, minimal quoting). */
export function stringifyCsv(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const cell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [];
  for (const row of list) {
    const arr = Array.isArray(row) ? row : [row];
    lines.push(arr.map(cell).join(','));
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/* ------------------------------------------------------------------ */
/* A1 coordinates                                                      */
/* ------------------------------------------------------------------ */

export function colToLetter(index) {
  let n = Number(index);
  if (!Number.isFinite(n) || n < 0) return 'A';
  let out = '';
  n = Math.floor(n);
  while (n >= 0) {
    out = String.fromCharCode(65 + (n % 26)) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

export function letterToCol(letters) {
  let n = 0;
  for (const ch of String(letters || '').toUpperCase()) {
    const code = ch.charCodeAt(0);
    if (code < 65 || code > 90) continue;
    n = n * 26 + (code - 64);
  }
  return n > 0 ? n - 1 : 0;
}

export function cellA1(r, c) {
  return `${colToLetter(c)}${Number(r) + 1}`;
}

/** Range A1 notation for 0-based inclusive coordinates. */
export function rangeA1(r0, c0, r1 = r0, c1 = c0) {
  const a = cellA1(Math.min(r0, r1), Math.min(c0, c1));
  const b = cellA1(Math.max(r0, r1), Math.max(c0, c1));
  return a === b ? a : `${a}:${b}`;
}

/* ------------------------------------------------------------------ */
/* Snapshot model                                                      */
/* ------------------------------------------------------------------ */

export function normalizeSheetRows(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map((r) => (Array.isArray(r) ? r.map((v) => (v === null || v === undefined ? '' : String(v))) : [String(r ?? '')]));
}

/**
 * Snapshot JSON stored in the doc content field for sheet nodes:
 * { format: 'sheet-v1', sheets: [{ sheetId, title, rowCount, colCount, hidden, rows }] }
 */
export function stringifySheetSnapshot(snapshot) {
  const sheets = (snapshot?.sheets || []).map((s) => ({
    sheetId: String(s.sheetId || s.sheet_id || ''),
    title: String(s.title || s.name || 'Sheet'),
    rowCount: Number.isFinite(Number(s.rowCount ?? s.row_count)) ? Number(s.rowCount ?? s.row_count) : null,
    colCount: Number.isFinite(Number(s.colCount ?? s.column_count ?? s.col_count)) ? Number(s.colCount ?? s.column_count ?? s.col_count) : null,
    hidden: !!(s.hidden ?? s.is_hidden),
    rows: normalizeSheetRows(s.rows),
  }));
  return JSON.stringify({ format: SHEET_FORMAT, sheets });
}

export function parseSheetSnapshot(content) {
  let obj = content;
  if (typeof content === 'string') {
    try { obj = JSON.parse(content); } catch { obj = null; }
  }
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.sheets)) return { format: SHEET_FORMAT, sheets: [] };
  return {
    format: SHEET_FORMAT,
    sheets: obj.sheets.map((s) => ({
      sheetId: String(s.sheetId || ''),
      title: String(s.title || 'Sheet'),
      rowCount: s.rowCount === null || s.rowCount === undefined || !Number.isFinite(Number(s.rowCount)) ? null : Number(s.rowCount),
      colCount: s.colCount === null || s.colCount === undefined || !Number.isFinite(Number(s.colCount)) ? null : Number(s.colCount),
      hidden: !!s.hidden,
      rows: normalizeSheetRows(s.rows),
    })),
  };
}

/** Return a copy of snapshot JSON with one sub-sheet's rows replaced (or null when unchanged). */
export function snapshotWithSheetRows(content, sheetId, rows) {
  const snap = parseSheetSnapshot(content);
  const idx = snap.sheets.findIndex((s) => s.sheetId === sheetId);
  if (idx < 0) return null;
  const nextRows = normalizeSheetRows(rows);
  const prevRows = snap.sheets[idx].rows;
  if (stringifyCsv(prevRows) === stringifyCsv(nextRows)) return null;
  snap.sheets[idx] = { ...snap.sheets[idx], rows: nextRows };
  return JSON.stringify(snap);
}

/** Used bounding box (0-based, inclusive) of a sheet's rows (trailing empty rows/cols trimmed). */
export function usedBounds(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let maxR = -1;
  let maxC = -1;
  for (let r = 0; r < list.length; r += 1) {
    const row = Array.isArray(list[r]) ? list[r] : [];
    for (let c = 0; c < row.length; c += 1) {
      if (String(row[c] ?? '') !== '') {
        if (r > maxR) maxR = r;
        if (c > maxC) maxC = c;
      }
    }
  }
  return { maxR, maxC };
}

/* ------------------------------------------------------------------ */
/* Diff + sync payload                                                 */
/* ------------------------------------------------------------------ */

/**
 * Diff two snapshots (base = last loaded/synced remote, next = local draft).
 * Returns { changedCells, updates, changedSheets } where updates is the
 * `sheets +cells-set --writes` payload (one item per contiguous row run).
 * Throws an Error with code SHEET_OUT_OF_RANGE when a changed cell falls
 * outside the physical grid reported for that sheet.
 */
export function diffSheetSnapshots(baseContent, nextContent) {
  const base = parseSheetSnapshot(baseContent);
  const next = parseSheetSnapshot(nextContent);
  const updates = [];
  const changedSheets = [];
  let changedCells = 0;
  for (const sheet of next.sheets) {
    const baseSheet = base.sheets.find((s) => s.sheetId === sheet.sheetId);
    if (!baseSheet) continue;
    const baseRows = baseSheet.rows || [];
    const nextRows = sheet.rows || [];
    const limitR = Number.isFinite(baseSheet.rowCount) && baseSheet.rowCount > 0 ? baseSheet.rowCount : Infinity;
    const limitC = Number.isFinite(baseSheet.colCount) && baseSheet.colCount > 0 ? baseSheet.colCount : Infinity;
    const rowTotal = Math.max(baseRows.length, nextRows.length);
    let maxC = 0;
    for (const row of baseRows) maxC = Math.max(maxC, Array.isArray(row) ? row.length : 0);
    for (const row of nextRows) maxC = Math.max(maxC, Array.isArray(row) ? row.length : 0);
    let sheetChanged = false;
    for (let r = 0; r < rowTotal; r += 1) {
      const bRow = Array.isArray(baseRows[r]) ? baseRows[r] : [];
      const nRow = Array.isArray(nextRows[r]) ? nextRows[r] : [];
      let c = 0;
      while (c < maxC) {
        const b = String(bRow[c] ?? '');
        const n = String(nRow[c] ?? '');
        if (b === n) { c += 1; continue; }
        if (r >= limitR || c >= limitC) {
          const err = new Error(`第 ${r + 1} 行、第 ${colToLetter(c)} 列超出飞书表格网格范围（${baseSheet.rowCount ?? '?'} 行 × ${baseSheet.colCount ?? '?'} 列），暂不支持自动扩容`);
          err.code = 'SHEET_OUT_OF_RANGE';
          throw err;
        }
        const start = c;
        const cells = [];
        while (c < maxC && String(bRow[c] ?? '') !== String(nRow[c] ?? '')) {
          if (c >= limitC) {
            const err = new Error(`第 ${colToLetter(c)} 列超出飞书表格网格范围（${baseSheet.colCount ?? '?'} 列），暂不支持自动扩容`);
            err.code = 'SHEET_OUT_OF_RANGE';
            throw err;
          }
          const val = String(nRow[c] ?? '');
          cells.push(/^=/.test(val) ? { formula: val } : { value: val });
          c += 1;
        }
        const range = rangeA1(r, start, r, c - 1);
        updates.push({ sheet_id: sheet.sheetId, range, cells: [cells] });
        changedCells += cells.length;
        sheetChanged = true;
      }
    }
    if (sheetChanged) changedSheets.push({ sheetId: sheet.sheetId, title: sheet.title });
  }
  return { changedCells, updates, changedSheets };
}

/* ------------------------------------------------------------------ */
/* Markdown quotes                                                     */
/* ------------------------------------------------------------------ */

function mdCell(v) {
  return String(v ?? '').replace(/\r?\n/g, '<br>').replace(/\|/g, '\\|').trim();
}

function markdownTable(rows) {
  const width = Math.max(1, ...rows.map((r) => r.length));
  const norm = rows.map((r) => {
    const arr = r.slice();
    while (arr.length < width) arr.push('');
    return arr;
  });
  const head = norm[0];
  const lines = [
    `| ${head.map(mdCell).join(' | ')} |`,
    `| ${head.map(() => '---').join(' | ')} |`,
  ];
  for (const row of norm.slice(1)) lines.push(`| ${row.map(mdCell).join(' | ')} |`);
  return lines;
}

/** Render a rectangular selection as a Markdown table with a sheet!range caption. */
export function sheetRangeToMarkdown(sheetTitle, range, rows) {
  const list = Array.isArray(rows) ? rows : [];
  if (!list.length) return '';
  const lines = [`**${String(sheetTitle || 'Sheet')}!${range}**`, '', ...markdownTable(list)];
  return lines.join('\n');
}

/** Render the whole workbook snapshot as Markdown (one section per sub-sheet). */
export function sheetSnapshotToMarkdown(content) {
  const snap = parseSheetSnapshot(content);
  const parts = [];
  for (const sheet of snap.sheets) {
    const bound = usedBounds(sheet.rows);
    if (bound.maxR < 0 || bound.maxC < 0) {
      parts.push(`### ${sheet.title}\n\n（空表）`);
      continue;
    }
    const rows = [];
    for (let r = 0; r <= bound.maxR; r += 1) {
      const src = Array.isArray(sheet.rows[r]) ? sheet.rows[r] : [];
      const row = [];
      for (let c = 0; c <= bound.maxC; c += 1) row.push(String(src[c] ?? ''));
      rows.push(row);
    }
    const range = rangeA1(0, 0, bound.maxR, bound.maxC);
    parts.push(`### ${sheet.title} · ${range}\n\n${markdownTable(rows).join('\n')}`);
  }
  return parts.join('\n\n');
}

/** Extract a rectangular selection (inclusive 0-based bounds) from a sheet's rows. */
export function sliceSheetRows(rows, r0, c0, r1, c1) {
  const list = Array.isArray(rows) ? rows : [];
  const ra = Math.max(0, Math.min(r0, r1));
  const rb = Math.max(r0, r1);
  const ca = Math.max(0, Math.min(c0, c1));
  const cb = Math.max(c0, c1);
  const out = [];
  for (let r = ra; r <= rb; r += 1) {
    const src = Array.isArray(list[r]) ? list[r] : [];
    const row = [];
    for (let c = ca; c <= cb; c += 1) row.push(String(src[c] ?? ''));
    out.push(row);
  }
  return out;
}
