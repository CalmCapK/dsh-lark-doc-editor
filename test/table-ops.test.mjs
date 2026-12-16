import test from 'node:test';
import assert from 'node:assert/strict';
import { createTableNode, tableSize, insertTableRows, insertTableCols, deleteTableRow, deleteTableCol } from '../src/shared/table.js';
import { docJsonToMarkdown, buildQuote } from '../src/shared/markdown.js';

function cellText(cell) {
  return cell.content?.[0]?.content?.[0]?.text || '';
}
function setCellText(cell, text) {
  cell.content[0].content = text ? [{ type: 'text', text }] : [];
}
function seedTable(rows, cols) {
  const t = createTableNode(rows, cols, true);
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) setCellText(t.content[r].content[c], `r${r}c${c}`);
  return t;
}

test('insertTableRows inserts N rows before/after and keeps content', () => {
  const t = seedTable(3, 2);
  const below = insertTableRows(t, { index: 1, before: false, count: 2 });
  assert.deepEqual(tableSize(below), { rows: 5, cols: 2 });
  assert.equal(cellText(below.content[1].content[0]), 'r1c0');
  assert.equal(cellText(below.content[2].content[0]), ''); // new row
  assert.equal(cellText(below.content[4].content[1]), 'r2c1'); // shifted down
  const above = insertTableRows(t, { index: 1, before: true, count: 1 });
  assert.deepEqual(tableSize(above), { rows: 4, cols: 2 });
  assert.equal(cellText(above.content[0].content[0]), 'r0c0');
  assert.equal(cellText(above.content[1].content[0]), '');
  assert.equal(cellText(above.content[2].content[0]), 'r1c0');
});

test('insertTableRows above row 0 creates a new header row and demotes old header', () => {
  const t = seedTable(2, 2);
  const next = insertTableRows(t, { index: 0, before: true, count: 1 });
  assert.deepEqual(tableSize(next), { rows: 3, cols: 2 });
  assert.equal(next.content[0].content[0].type, 'tableHeader');
  assert.equal(next.content[0].content[1].type, 'tableHeader');
  assert.equal(cellText(next.content[0].content[0]), '');
  assert.equal(cellText(next.content[1].content[0]), 'r0c0');
  assert.equal(next.content[1].content[0].type, 'tableCell');
});

test('insertTableCols inserts N columns before/after for all rows', () => {
  const t = seedTable(2, 2);
  const right = insertTableCols(t, { index: 0, before: false, count: 2 });
  assert.deepEqual(tableSize(right), { rows: 2, cols: 4 });
  assert.equal(cellText(right.content[0].content[0]), 'r0c0');
  assert.equal(cellText(right.content[0].content[1]), '');
  assert.equal(cellText(right.content[0].content[3]), 'r0c1');
  assert.equal(right.content[0].content[1].type, 'tableHeader');
  assert.equal(right.content[1].content[1].type, 'tableCell');
  const left = insertTableCols(t, { index: 1, before: true, count: 1 });
  assert.deepEqual(tableSize(left), { rows: 2, cols: 3 });
  assert.equal(cellText(left.content[0].content[0]), 'r0c0');
  assert.equal(cellText(left.content[0].content[1]), '');
  assert.equal(cellText(left.content[0].content[2]), 'r0c1');
});

test('deleteTableRow deletes caret row, promotes header, refuses last row', () => {
  const t = seedTable(3, 2);
  const delBody = deleteTableRow(t, 1);
  assert.equal(delBody.removed, true);
  assert.deepEqual(tableSize(delBody.table), { rows: 2, cols: 2 });
  assert.equal(cellText(delBody.table.content[0].content[0]), 'r0c0');
  assert.equal(cellText(delBody.table.content[1].content[0]), 'r2c0');
  const delHeader = deleteTableRow(t, 0);
  assert.equal(delHeader.removed, true);
  assert.equal(cellText(delHeader.table.content[0].content[0]), 'r1c0');
  assert.equal(delHeader.table.content[0].content[0].type, 'tableHeader');
  const one = createTableNode(1, 2, true);
  const refuse = deleteTableRow(one, 0);
  assert.equal(refuse.removed, false);
  assert.deepEqual(tableSize(refuse.table), { rows: 1, cols: 2 });
});

test('deleteTableCol deletes caret column, refuses last column', () => {
  const t = seedTable(2, 3);
  const del = deleteTableCol(t, 1);
  assert.equal(del.removed, true);
  assert.deepEqual(tableSize(del.table), { rows: 2, cols: 2 });
  assert.equal(cellText(del.table.content[0].content[0]), 'r0c0');
  assert.equal(cellText(del.table.content[0].content[1]), 'r0c2');
  const one = createTableNode(2, 1, true);
  const refuse = deleteTableCol(one, 0);
  assert.equal(refuse.removed, false);
  assert.deepEqual(tableSize(refuse.table), { rows: 2, cols: 1 });
});

test('edited table still serializes to Markdown table for quotes', () => {
  let t = seedTable(2, 2);
  t = insertTableRows(t, { index: 1, before: false, count: 1 });
  t = insertTableCols(t, { index: 0, before: false, count: 1 });
  const md = docJsonToMarkdown({ type: 'doc', content: [t] });
  assert.match(md, /\| r0c0 \|  \| r0c1 \|/);
  assert.match(md, /\| --- \| --- \| --- \|/);
});

test('buildQuote uses mirror path as the reference target when provided', () => {
  const q = buildQuote({
    title: '随心记策略', sourceId: 'docToken123',
    markdown: '正文',
    startBlock: 3, endBlock: 4,
    mirrorPath: 'D:\\mirror\\产品文档\\随心记策略-n_abc.xml',
  });
  assert.match(q, /^只读引用：D:\\mirror\\产品文档\\随心记策略-n_abc\.xml · 第 3–4 段 【飞书引用 docToken123】/);
  assert.match(q, /> 正文/);
});
