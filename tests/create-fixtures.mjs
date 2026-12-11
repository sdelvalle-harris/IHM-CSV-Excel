// Synthetic files for local UI review. No customer or bank data is used.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import XLSX from 'xlsx';
import Papa from 'papaparse';

const headers = [
  'Bank Number', 'Batch Effective Entry Date', 'RDFI Account Number', 'RDFI Number',
  'Detail Receiver Name', 'Tran Code', 'Amount', 'ID Number', 'Detail Trace Number',
  'SEC Code', 'Entry Description', 'Batch ID Number', 'Batch Company Originator ID',
  'Company Name', 'ODFI ID Number', 'Batch Originator Status Code',
];
const example = (date, amount, id) => [
  'example bank', date, 'sample account', 'sample rdfi', 'Example Person', '22',
  amount, id, 'sample trace', 'PPD', 'sample description', 'batch', 'originator',
  'sample company', 'odfi', '1',
];
const footer = Array(16).fill('');
footer[6] = '95.00';
const out = path.join(os.tmpdir(), 'wsfs-cleaner-synthetic');
fs.mkdirSync(out, { recursive: true });

const workbook = XLSX.utils.book_new();
const sheet = XLSX.utils.aoa_to_sheet([
  headers.map(h => ` ${h} `),
  example(46268, 100, '000000001ABC'),
  example(46269, -5, '000000002ABC'),
  footer,
]);
sheet.B2.z = 'm/d/yy';
sheet.B3.z = 'm/d/yy';
XLSX.utils.book_append_sheet(workbook, sheet, 'Sheet1');
XLSX.writeFile(workbook, path.join(out, 'sample.xlsx'));
fs.writeFileSync(path.join(out, 'invalid-date.csv'), Papa.unparse([headers, example('2/29/23', '1.00', '000000001ABC')]));
fs.writeFileSync(path.join(out, 'partial.csv'), Papa.unparse([headers, example('', '1.00', '000000001ABC')]));
const optionalFieldsBlank = Array(16).fill('');
optionalFieldsBlank[1] = '9/3/26';
optionalFieldsBlank[4] = 'Example Person';
optionalFieldsBlank[6] = '1.00';
optionalFieldsBlank[7] = '000000001ABC';
fs.writeFileSync(path.join(out, 'optional-blanks.csv'), Papa.unparse([headers, optionalFieldsBlank]));
const optionalFirst = [...optionalFieldsBlank];
optionalFirst[6] = '100.00';
const optionalSecond = [...optionalFieldsBlank];
optionalSecond[1] = '9/4/26';
optionalSecond[6] = '-5.00';
optionalSecond[7] = '000000002ABC';
fs.writeFileSync(path.join(out, 'optional-two.csv'), Papa.unparse([headers, optionalFirst, optionalSecond, footer]));
fs.writeFileSync(path.join(out, 'invalid-amount.csv'), Papa.unparse([headers, example('9/3/26', '-1+2', '000000001ABC')]));
fs.writeFileSync(path.join(out, 'mixed-month.csv'), Papa.unparse([headers,
  example('9/30/26', '1.00', '000000001ABC'), example('10/1/26', '2.00', '000000002ABC')]));
fs.writeFileSync(path.join(out, 'year-boundary.csv'), Papa.unparse([headers,
  example('12/31/26', '1.00', '000000001ABC'), example('1/1/27', '2.00', '000000002ABC')]));
fs.writeFileSync(path.join(out, 'leap-month.csv'), Papa.unparse([headers,
  example('2/28/24', '1.00', '000000001ABC'), example('2/29/24', '2.00', '000000002ABC')]));
const fullTotal = example('9/3/26', '1.00', '000000001ABC');
fullTotal[0] = 'Total';
fs.writeFileSync(path.join(out, 'full-total.csv'), Papa.unparse([headers, fullTotal]));
console.log(`Synthetic files created in ${out}`);
