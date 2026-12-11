import { test } from 'node:test';
import assert from 'node:assert/strict';
import XLSX from 'xlsx';
import { classifyBankRow, extractExcelDates, formatAmountTotal, isRecognizedSummary, isSummaryLabel, normalizeDepositDate, normalizeAmount, validateExcelAmounts } from './bank-dates.js';

test('normalizes bank formats and year boundaries; rejects invalid dates', () => {
  const examples = {
    '9/3/26': '2026-09-03', '09/03/2026': '2026-09-03', '260903': '2026-09-03',
    '20260903': '2026-09-03', '2026-9-3': '2026-09-03', '12/31/99': '1999-12-31',
    '1/1/00': '2000-01-01', '2/29/24': '2024-02-29', '02-29-2024': '2024-02-29',
  };
  for (const [input, expected] of Object.entries(examples)) assert.equal(normalizeDepositDate(input), expected, input);
  for (const input of ['', '2/29/23', '13/01/26', '03/00/26', '46268', '03/04/2026 99:99:99']) {
    assert.equal(normalizeDepositDate(input), null, input);
  }
});

test('reads the actual Excel date independent of its displayed cell format', () => {
  for (const format of ['m/d/yy', 'mm/dd/yyyy', 'yyyy-mm-dd']) {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([['Bank', 'Date'], ['Bank', 46268]]);
    sheet.B2.z = format;
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
    const bytes = XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' });
    const read = XLSX.read(bytes, { type: 'buffer', cellDates: false, cellNF: true });
    const rows = XLSX.utils.sheet_to_json(read.Sheets.Sheet1, { header: 1, defval: '', raw: false });
    extractExcelDates(read, XLSX, rows);
    assert.equal(normalizeDepositDate(rows[1][1]), '2026-09-03', format);
  }
});

test('distinguishes the demonstrated amount-only footer from potential deposits', () => {
  const footer = Array(16).fill('');
  footer[6] = '100.00';
  assert.equal(isRecognizedSummary(footer), true);
  const partialDeposit = [...footer];
  partialDeposit[7] = 'synthetic-id';
  assert.equal(isRecognizedSummary(partialDeposit), false);
  partialDeposit[7] = '';
  partialDeposit[0] = 'bank';
  partialDeposit[1] = '2026-09-03';
  assert.equal(isRecognizedSummary(partialDeposit), false);
  assert.equal(isSummaryLabel(' Grand Total: '), true);
  assert.equal(isSummaryLabel('Total Bank'), false);
});

test('retains deposit rows with blank fields not consumed by the loader', () => {
  const row = Array(16).fill('');
  row[1] = '2026-09-03';
  row[4] = 'Example';
  row[6] = '100.00';
  row[7] = '000000001ABC';
  assert.equal(classifyBankRow(row), 'deposit');
  for (const required of [1, 4, 6, 7]) {
    const incomplete = [...row];
    incomplete[required] = '';
    assert.equal(classifyBankRow(incomplete), 'incomplete', `required index ${required}`);
  }
  const ambiguous = Array(16).fill('');
  ambiguous[6] = '100.00';
  assert.equal(classifyBankRow(ambiguous), 'review');
  assert.equal(classifyBankRow(Array(16).fill('')), 'blank');
});

test('retains strictly numeric amounts while rejecting formula-like and malformed values', () => {
  assert.equal(normalizeAmount('-5.00'), '-5.00');
  assert.equal(normalizeAmount('-$1,234.50'), '-1234.50');
  assert.equal(normalizeAmount('$1,234.50'), '1234.50');
  assert.equal(normalizeAmount('0'), '0');
  for (const value of ['-1+2', '-cmd|test', '=SUM(1,2)', '-1,23', 'abc', '1234567890123456']) assert.equal(normalizeAmount(value), null);
});

test('totals normalized amounts exactly, including negatives and four decimal places', () => {
  assert.equal(formatAmountTotal(['0.10', '0.20', '-0.30']), '0.00');
  assert.equal(formatAmountTotal(['100.00', '-5.00']), '95.00');
  assert.equal(formatAmountTotal(['0.0001', '-0.0002']), '-0.0001');
  assert.equal(formatAmountTotal(['999999999999999.9999', '0.0001']), '1000000000000000.00');
  assert.throws(() => formatAmountTotal(['=1+2']), /invalid amount/);
});

test('rejects an Excel amount if display formatting changes the stored value', () => {
  function parsedWorkbook(amount, format) {
    const workbook = XLSX.utils.book_new();
    const header = Array.from({ length: 16 }, (_, i) => `Column ${i + 1}`);
    const row = Array(16).fill('example');
    row[6] = amount;
    const sheet = XLSX.utils.aoa_to_sheet([header, row]);
    sheet.G2.z = format;
    XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
    const read = XLSX.read(XLSX.write(workbook, { bookType: 'xlsx', type: 'buffer' }),
      { type: 'buffer', cellDates: false, cellNF: true });
    return [read, XLSX.utils.sheet_to_json(read.Sheets.Sheet1, { header: 1, defval: '', raw: false })];
  }
  for (const value of [0, 5.13, -5, 1234.5]) {
    const [workbook, rows] = parsedWorkbook(value, '$#,##0.00');
    assert.doesNotThrow(() => validateExcelAmounts(workbook, XLSX, rows), String(value));
  }
  for (const value of [5.126, 0.00001, 0.30000000000000004]) {
    const [workbook, rows] = parsedWorkbook(value, '$#,##0.00');
    assert.throws(() => validateExcelAmounts(workbook, XLSX, rows), /rounded deposit amount/, String(value));
  }
  const [workbook, rows] = parsedWorkbook(100.126, '$#,##0.00');
  rows[1] = Array(16).fill('');
  rows[1][6] = '$100.13';
  assert.doesNotThrow(() => validateExcelAmounts(workbook, XLSX, rows)); // Known footer is removed.
});
