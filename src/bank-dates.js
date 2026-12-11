// The existing loader interprets slash and dash dates as US month/day/year.
// Return a single, unambiguous format it accepts, or stop for review.
export function normalizeDepositDate(value) {
  const text = String(value ?? '').trim();
  const compact = /^(\d{4}|\d{2})(\d{2})(\d{2})$/.exec(text);
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})(?: (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.exec(text);
  const us = /^(\d{1,2})([/-])(\d{1,2})\2(\d{4}|\d{2})(?: (?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)?$/.exec(text);
  let year;
  let month;
  let day;
  if (compact || iso) {
    const match = compact || iso;
    year = Number(match[1]);
    if (match[1].length === 2) year += year < 70 ? 2000 : 1900;
    month = Number(match[2]);
    day = Number(match[3]);
  } else if (us) {
    year = Number(us[4]);
    if (us[4].length === 2) year += year < 70 ? 2000 : 1900;
    month = Number(us[1]);
    day = Number(us[3]);
  } else return null;
  if (year < 1000 || month < 1 || month > 12 || day < 1 ||
      day > new Date(Date.UTC(year, month, 0)).getUTCDate()) return null;
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// The documented report shows a footer with only the amount populated in its
// visible columns. Other partially populated rows require human review.
export function isSummaryLabel(value) {
  return /^(?:(?:grand|batch|file|deposit)\s+)?totals?\s*:?$/i.test(String(value ?? '').trim());
}

export function isRecognizedSummary(row) {
  const cells = row.map(value => String(value ?? '').trim());
  const label = cells[0] || '';
  return Boolean(cells[6]) && (!label || isSummaryLabel(label)) &&
    cells.every((value, index) => !value || index === 0 || index === 6);
}

// The production loader uses date, receiver, amount and ID to populate the
// archive. Other WSFS columns are preserved even when blank. Incomplete rows
// that are not the known summary shape must be reviewed before continuing.
export function classifyBankRow(row) {
  if (row.every(value => String(value ?? '').trim() === '')) return 'blank';
  if (isRecognizedSummary(row)) return 'review';
  if ([1, 4, 6, 7].some(index => String(row[index] ?? '').trim() === '')) return 'incomplete';
  return 'deposit';
}

// Only numeric amounts may reach the loader. Its DECIMAL(19,4) has room for
// 15 integer digits; using a strict grammar also prevents spreadsheet formulas.
export function normalizeAmount(value) {
  const text = String(value ?? '').trim();
  if (!/^-?\$?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,4})?$/.test(text)) return null;
  const clean = text.replace(/[$,]/g, '');
  const integer = clean.replace(/^-/, '').split('.')[0].replace(/^0+/, '');
  return integer.length <= 15 ? clean : null;
}

// Work in ten-thousandths to avoid floating-point rounding during reconciliation.
function amountUnits(value) {
  const amount = normalizeAmount(value);
  if (amount === null) return null;
  const negative = amount.startsWith('-');
  const [whole, fraction = ''] = (negative ? amount.slice(1) : amount).split('.');
  const units = BigInt(whole) * 10000n + BigInt(fraction.padEnd(4, '0'));
  return negative ? -units : units;
}

export function formatAmountTotal(values) {
  const total = values.reduce((sum, value) => {
    const units = amountUnits(value);
    if (units === null) throw new Error('Cannot total an invalid amount.');
    return sum + units;
  }, 0n);
  const negative = total < 0n;
  const magnitude = negative ? -total : total;
  const whole = magnitude / 10000n;
  let fraction = String(magnitude % 10000n).padStart(4, '0');
  while (fraction.length > 2 && fraction.endsWith('0')) fraction = fraction.slice(0, -1);
  return `${negative ? '-' : ''}${whole}.${fraction}`;
}

// Excel stores numeric values independently from the text shown by formatting.
// Refuse to silently substitute a rounded display value for the underlying
// amount. Known summary rows are removed, not imported as deposits.
export function validateExcelAmounts(workbook, XLSX, rows) {
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet['!ref']) return;
  const start = XLSX.utils.decode_range(sheet['!ref']).s;
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i] || [];
    if (isRecognizedSummary(row)) continue;
    const cell = sheet[XLSX.utils.encode_cell({ r: start.r + i, c: start.c + 6 })];
    if (cell?.t !== 'n') continue;
    const shown = amountUnits(row[6]);
    if (shown === null) continue; // The ordinary amount validation gives the error.
    const stored = amountUnits(String(cell.v));
    if (stored === null || shown !== stored) {
      throw new Error(`Row ${start.r + i + 1} shows a rounded deposit amount. Check the original file and contact support before continuing.`);
    }
  }
}

export function extractExcelDates(workbook, XLSX, rows) {
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet['!ref']) return rows;
  const start = XLSX.utils.decode_range(sheet['!ref']).s;
  for (let i = 1; i < rows.length; i++) {
    const cell = sheet[XLSX.utils.encode_cell({ r: start.r + i, c: start.c + 1 })];
    if (cell?.t === 'n' && cell.z && XLSX.SSF.is_date(cell.z)) {
      const date = XLSX.SSF.parse_date_code(cell.v, { date1904: !!workbook.Workbook?.WBProps?.date1904 });
      rows[i][1] = date ? `${date.y}-${date.m}-${date.d}` : '';
    }
  }
  return rows;
}
