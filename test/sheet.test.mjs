import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv,
  parseAnnotatedCsv,
  stringifyCsv,
  colToLetter,
  letterToCol,
  rangeA1,
  stringifySheetSnapshot,
  parseSheetSnapshot,
  snapshotWithSheetRows,
  usedBounds,
  diffSheetSnapshots,
  sheetRangeToMarkdown,
  sheetSnapshotToMarkdown,
  sliceSheetRows,
} from '../src/shared/sheet.js';

test('CSV parse/stringify handles quotes, commas, newlines and CRLF', () => {
  const text = 'name,note\r\n"张,三","line1\nline2"\r\n"say ""hi""",plain\r\n';
  const rows = parseCsv(text);
  assert.deepEqual(rows, [['name', 'note'], ['张,三', 'line1\nline2'], ['say "hi"', 'plain']]);
  assert.equal(stringifyCsv(rows), 'name,note\n"张,三","line1\nline2"\n"say ""hi""",plain\n');
  assert.deepEqual(parseCsv(stringifyCsv(rows)), rows);
  assert.deepEqual(parseCsv(''), []);
});

test('parseAnnotatedCsv reads [row=N] prefixes and aligns gaps', () => {
  const annotated = '[row=1] a,b\n[row=2] "x,y","l1\nl2"\n[row=4] z\n';
  const rows = parseAnnotatedCsv(annotated);
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['x,y', 'l1\nl2'],
    [],
    ['z'],
  ]);
  // start row > 1 is padded so index 0 is row 1
  const later = parseAnnotatedCsv('[row=3] c,d\n');
  assert.deepEqual(later, [[], [], ['c', 'd']]);
});

test('A1 helpers convert columns and ranges', () => {
  assert.equal(colToLetter(0), 'A');
  assert.equal(colToLetter(25), 'Z');
  assert.equal(colToLetter(26), 'AA');
  assert.equal(letterToCol('AA'), 26);
  assert.equal(rangeA1(1, 1, 2, 2), 'B2:C3');
  assert.equal(rangeA1(0, 0), 'A1');
});

test('snapshots round-trip and snapshotWithSheetRows detects real changes', () => {
  const content = stringifySheetSnapshot({
    sheets: [{ sheetId: 's1', title: 'Sheet1', rowCount: 20, colCount: 10, rows: [['a', 'b'], ['1', '2']] }],
  });
  const snap = parseSheetSnapshot(content);
  assert.equal(snap.format, 'sheet-v1');
  assert.equal(snap.sheets[0].title, 'Sheet1');
  assert.equal(snap.sheets[0].rowCount, 20);
  assert.equal(snapshotWithSheetRows(content, 's1', [['a', 'b'], ['1', '2']]), null);
  const changed = snapshotWithSheetRows(content, 's1', [['a', 'b'], ['1', '3']]);
  assert.ok(changed);
  assert.equal(parseSheetSnapshot(changed).sheets[0].rows[1][1], '3');
  assert.equal(snapshotWithSheetRows(content, 'missing', [['x']]), null);
});

test('usedBounds/sliceSheetRows extract rectangular selection', () => {
  const rows = [['h1', 'h2', ''], ['a', 'b', ''], ['', '', ''], ['c', 'd', 'e']];
  const bound = usedBounds(rows);
  assert.deepEqual(bound, { maxR: 3, maxC: 2 });
  assert.deepEqual(usedBounds([[], ['']]), { maxR: -1, maxC: -1 });
  assert.deepEqual(sliceSheetRows(rows, 2, 1, 1, 0), [['a', 'b'], ['', '']]);
  assert.deepEqual(sliceSheetRows(rows, 1, 0, 3, 1), [['a', 'b'], ['', ''], ['c', 'd']]);
});

test('diffSheetSnapshots produces cell-level updates with formulas and guards grid range', () => {
  const base = stringifySheetSnapshot({
    sheets: [{ sheetId: 's1', title: 'S1', rowCount: 3, colCount: 3, rows: [['h1', 'h2', ''], ['a', '1', ''], ['b', '2', '']] }],
  });
  const next = stringifySheetSnapshot({
    sheets: [{ sheetId: 's1', title: 'S1', rowCount: 3, colCount: 3, rows: [['h1', 'h2', ''], ['a2', '10', '=B2+1'], ['b', '2', '']] }],
  });
  const diff = diffSheetSnapshots(base, next);
  assert.equal(diff.changedCells, 3);
  assert.deepEqual(diff.updates, [
    { sheet_id: 's1', range: 'A2:C2', cells: [[{ value: 'a2' }, { value: '10' }, { formula: '=B2+1' }]] },
  ]);
  assert.deepEqual(diff.changedSheets, [{ sheetId: 's1', title: 'S1' }]);
  assert.equal(diffSheetSnapshots(base, base).changedCells, 0);

  const outside = stringifySheetSnapshot({
    sheets: [{ sheetId: 's1', title: 'S1', rowCount: 3, colCount: 3, rows: [['h1', 'h2', ''], ['a', '1', ''], ['b', '2', ''], ['new', '', '']] }],
  });
  assert.throws(() => diffSheetSnapshots(base, outside), (error) => error.code === 'SHEET_OUT_OF_RANGE');
});

test('selection and whole-workbook Markdown quotes', () => {
  const content = stringifySheetSnapshot({
    sheets: [
      { sheetId: 's1', title: '工时', rowCount: 10, colCount: 5, rows: [['姓名', '部门', '工时'], ['张三', '科研', '40'], ['李四', '产品', '36']] },
      { sheetId: 's2', title: '空表', rowCount: 5, colCount: 5, rows: [] },
    ],
  });
  const selected = sheetRangeToMarkdown('工时', 'B2:C3', [['部门', '工时'], ['科研', '40'], ['产品', '36']]);
  assert.match(selected, /^\*\*工时!B2:C3\*\*/);
  assert.match(selected, /\| 部门 \| 工时 \|/);
  assert.match(selected, /\| 科研 \| 40 \|/);

  const whole = sheetSnapshotToMarkdown(content);
  assert.match(whole, /### 工时 · A1:C3/);
  assert.match(whole, /\| 姓名 \| 部门 \| 工时 \|/);
  assert.match(whole, /### 空表/);
  assert.match(whole, /（空表）/);
});
