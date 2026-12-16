/**
 * Pure helpers for resizing a ProseMirror table node.
 *
 * TableKit (prosemirror-tables) exposes addRow/addColumn but not a
 * "set table size" command, and delete-row/column depends on where the caret
 * sits. Rebuilding the table JSON at a target size is deterministic and keeps
 * existing cell content. No DOM/TipTap dependency, so it is unit-testable.
 */

function emptyCell(type) {
  return { type, attrs: { colspan: 1, rowspan: 1, colwidth: null }, content: [{ type: 'paragraph' }] };
}

/** Return { rows, cols } for a table JSON node. */
export function tableSize(tableNode) {
  const rows = (tableNode?.content || []).filter((r) => r && r.type === 'tableRow');
  const cols = rows.length ? (rows[0].content || []).filter((c) => c && (c.type === 'tableCell' || c.type === 'tableHeader')).length : 0;
  return { rows: rows.length, cols };
}

/**
 * Resize a table JSON node to `targetRows` x `targetCols`, preserving cell
 * content that still fits. New cells are empty paragraphs. The first row keeps
 * its header role; added rows become body cells.
 */
export function resizeTableNode(tableNode, targetRows, targetCols) {
  const rows = Math.max(1, Math.min(50, Number(targetRows) || 1));
  const cols = Math.max(1, Math.min(30, Number(targetCols) || 1));
  const oldRows = (tableNode?.content || []).filter((r) => r && r.type === 'tableRow');
  const outRows = [];

  for (let r = 0; r < rows; r += 1) {
    const oldRow = oldRows[r];
    const isHeader = r === 0;
    const cellType = isHeader ? 'tableHeader' : 'tableCell';
    const oldCells = (oldRow?.content || []).filter((c) => c && (c.type === 'tableCell' || c.type === 'tableHeader'));
    const outCells = [];
    for (let c = 0; c < cols; c += 1) {
      const oldCell = oldCells[c];
      if (oldCell) {
        const clone = JSON.parse(JSON.stringify(oldCell));
        clone.type = cellType;
        clone.attrs = { ...(clone.attrs || {}), colspan: 1, rowspan: 1 };
        outCells.push(clone);
      } else {
        outCells.push(emptyCell(cellType));
      }
    }
    outRows.push({ type: 'tableRow', content: outCells });
  }

  const result = { type: 'table' };
  if (tableNode?.attrs) result.attrs = JSON.parse(JSON.stringify(tableNode.attrs));
  result.content = outRows;
  return result;
}

/** Create a fresh empty table node. */
export function createTableNode(rows, cols, withHeaderRow = true) {
  const r = Math.max(1, Math.min(50, Number(rows) || 3));
  const c = Math.max(1, Math.min(30, Number(cols) || 3));
  const outRows = [];
  for (let i = 0; i < r; i += 1) {
    const type = i === 0 && withHeaderRow ? 'tableHeader' : 'tableCell';
    outRows.push({ type: 'tableRow', content: Array.from({ length: c }, () => emptyCell(type)) });
  }
  return { type: 'table', content: outRows };
}

/* ------------------------------------------------------------------ */
/* Row / column insert & delete at the caret's cell                     */
/* ------------------------------------------------------------------ */

function rowsOf(tableNode) {
  return ((tableNode?.content || []).filter((r) => r && r.type === 'tableRow')).map((r) => JSON.parse(JSON.stringify(r)));
}

function wrapTable(tableNode, rows) {
  const result = { type: 'table' };
  if (tableNode?.attrs) result.attrs = JSON.parse(JSON.stringify(tableNode.attrs));
  result.content = rows;
  return result;
}

function cellsOf(row) {
  return (row?.content || []).filter((c) => c && (c.type === 'tableCell' || c.type === 'tableHeader'));
}

function isHeaderRow(row) {
  const cells = cellsOf(row);
  return cells.length > 0 && cells.every((c) => c.type === 'tableHeader');
}

function setRowType(row, type) {
  for (const cell of cellsOf(row)) cell.type = type;
}

function emptyRow(cols, type) {
  return { type: 'tableRow', content: Array.from({ length: cols }, () => emptyCell(type)) };
}

/**
 * Insert `count` empty rows relative to `index` (0-based row containing the caret).
 * before=true inserts above that row, before=false below it.
 * The first row always stays the header row: inserting above row 0 makes the
 * new row the header and demotes the old header cells to body cells.
 */
export function insertTableRows(tableNode, { index = 0, before = false, count = 1 } = {}) {
  const rows = rowsOf(tableNode);
  const cols = rows.length ? cellsOf(rows[0]).length : 1;
  const n = Math.max(1, Math.min(50 - rows.length, Number(count) || 1));
  const rowIndex = Math.max(0, Math.min(rows.length - 1, Number(index) || 0));
  const insertAt = before ? rowIndex : rowIndex + 1;
  if (n <= 0) return wrapTable(tableNode, rows);
  const hasHeader = rows.length > 0 && isHeaderRow(rows[0]);
  const added = [];
  for (let i = 0; i < n; i += 1) {
    const type = insertAt + i === 0 ? 'tableHeader' : 'tableCell';
    added.push(emptyRow(Math.max(1, cols), type));
  }
  if (hasHeader && insertAt === 0) setRowType(rows[0], 'tableCell');
  rows.splice(insertAt, 0, ...added);
  return wrapTable(tableNode, rows);
}

/** Insert `count` empty columns relative to `index` (0-based column of caret). */
export function insertTableCols(tableNode, { index = 0, before = false, count = 1 } = {}) {
  const rows = rowsOf(tableNode);
  const cols = rows.length ? cellsOf(rows[0]).length : 0;
  if (!rows.length || cols === 0) return wrapTable(tableNode, rows);
  const n = Math.max(1, Math.min(30 - cols, Number(count) || 1));
  const colIndex = Math.max(0, Math.min(cols - 1, Number(index) || 0));
  const insertAt = before ? colIndex : colIndex + 1;
  if (n <= 0) return wrapTable(tableNode, rows);
  rows.forEach((row, r) => {
    const cells = cellsOf(row);
    const type = isHeaderRow(row) && r === 0 ? 'tableHeader' : 'tableCell';
    const added = Array.from({ length: n }, () => emptyCell(type));
    cells.splice(insertAt, 0, ...added);
    row.content = cells;
  });
  return wrapTable(tableNode, rows);
}

/**
 * Delete the row at `index` (0-based). Returns { table, removed: boolean }.
 * Refuses to delete the last remaining row. If the header row is deleted the
 * next row is promoted to header.
 */
export function deleteTableRow(tableNode, index) {
  const rows = rowsOf(tableNode);
  if (rows.length <= 1) return { table: wrapTable(tableNode, rows), removed: false };
  const rowIndex = Math.max(0, Math.min(rows.length - 1, Number(index) || 0));
  const deletedHeader = rowIndex === 0 && isHeaderRow(rows[0]);
  rows.splice(rowIndex, 1);
  if (deletedHeader && rows.length) setRowType(rows[0], 'tableHeader');
  return { table: wrapTable(tableNode, rows), removed: true };
}

/** Delete the column at `index` (0-based). Returns { table, removed }. */
export function deleteTableCol(tableNode, index) {
  const rows = rowsOf(tableNode);
  const cols = rows.length ? cellsOf(rows[0]).length : 0;
  if (rows.length === 0 || cols <= 1) return { table: wrapTable(tableNode, rows), removed: false };
  const colIndex = Math.max(0, Math.min(cols - 1, Number(index) || 0));
  for (const row of rows) {
    const cells = cellsOf(row);
    cells.splice(colIndex, 1);
    row.content = cells;
  }
  return { table: wrapTable(tableNode, rows), removed: true };
}
