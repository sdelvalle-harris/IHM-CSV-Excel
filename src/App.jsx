import { useState, useRef, useCallback } from 'react';
import {
  UploadCloud,
  AlertCircle,
  CheckCircle,
  Download,
  RefreshCw,
  Trash2,
  Edit3,
  ChevronRight
} from 'lucide-react';
import Papa from 'papaparse';
import * as XLSX from 'xlsx';
import { classifyBankRow, extractExcelDates, formatAmountTotal, isSummaryLabel, normalizeDepositDate, normalizeAmount, validateExcelAmounts } from './bank-dates.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const EXPECTED_HEADERS = [
  "Bank Number",
  "Batch Effective Entry Date",
  "RDFI Account Number",
  "RDFI Number",
  "Detail Receiver Name",
  "Tran Code",
  "Amount",
  "ID Number",
  "Detail Trace Number",
  "SEC Code",
  "Entry Description",
  "Batch ID Number",
  "Batch Company Originator ID",
  "Company Name",
  "ODFI ID Number",
  "Batch Originator Status Code"
];

// Utility: Escape HTML to prevent XSS
const escapeHtml = (str) =>
  String(str).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#039;'
  }[char]));

// Utility: Sanitize filename for download attribute
const sanitizeFileName = (name) =>
  name.replace(/[^a-zA-Z0-9.\-_]/g, '_');

export default function App() {
  const [step, setStep] = useState(1);
  const [error, setError] = useState(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const [originalFileName, setOriginalFileName] = useState('');
  const [processedData, setProcessedData] = useState([]);
  const [headers, setHeaders] = useState([]);
  const [headerChanges, setHeaderChanges] = useState([]);
  const [removedRows, setRemovedRows] = useState([]);
  const [removedRowsReviewed, setRemovedRowsReviewed] = useState(false);
  const needsRemovedReview = removedRows.some(row => row.__formatter_meta_requires_review);

  const fileInputRef = useRef(null);

  const resetState = useCallback(() => {
    setStep(1);
    setError(null);
    setProcessedData([]);
    setHeaders([]);
    setHeaderChanges([]);
    setRemovedRows([]);
    setRemovedRowsReviewed(false);
    setOriginalFileName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }, []);

  /**
   * Sanitizes values to prevent CSV formula injection.
   * Prepends a single quote if value starts with suspicious characters (=, +, -, @).
   */
  const sanitizeForCsv = (value) => {
    const s = String(value ?? '');
    return /^[=+\-@]/.test(s) ? `'${s}` : s;
  };

  /**
   * Pure function to validate and transform raw data array.
   * Returns a results object or throws an error.
   */
  const validateAndTransform = (data) => {
    if (!data || data.length === 0) {
      throw new Error("The uploaded file appears to be completely empty.");
    }

    if (data.length < 2) {
      throw new Error("The file contains headers but no actual data rows.");
    }

    // 1. Validate Headers
    const row1 = data[0] || [];
    const cleanedHeaders = [];
    const changes = [];

    row1.forEach((cell) => {
      const strCell = String(cell ?? '').replace(/\u00A0/g, ' ');
      const trimmed = strCell.trim();
      cleanedHeaders.push(trimmed);

      if (strCell !== trimmed && trimmed !== '') {
        changes.push({ old: strCell, new: trimmed });
      }
    });

    // Remove trailing ghost columns
    while (cleanedHeaders.length > 0 && cleanedHeaders[cleanedHeaders.length - 1] === '') {
      cleanedHeaders.pop();
    }

    if (cleanedHeaders.length !== EXPECTED_HEADERS.length) {
      throw new Error(`Column count mismatch. Expected exactly ${EXPECTED_HEADERS.length} columns, but found ${cleanedHeaders.length}.`);
    }

    const orderErrors = [];
    cleanedHeaders.forEach((hdr, idx) => {
      if (hdr !== EXPECTED_HEADERS[idx]) {
        orderErrors.push(`Col ${idx + 1} should be "${EXPECTED_HEADERS[idx]}" but found "${hdr || '(Empty)'}"`);
      }
    });

    if (orderErrors.length > 0) {
      throw new Error(`Column mismatch. Issues found: ${orderErrors.join(' | ')}`);
    }

    // 2. Process Rows
    const validRows = [];
    const removed = [];
    const depositMonths = new Set();

    for (let i = 1; i < data.length; i++) {
      const row = data[i] || [];
      const rowType = classifyBankRow(row);
      const rowObj = {};
      const previewObj = {};

      cleanedHeaders.forEach((hdr, idx) => {
        const rawVal = String(row[idx] ?? '');
        rowObj[hdr] = sanitizeForCsv(rawVal);
        previewObj[hdr] = rawVal.trim() === '' ? '(Blank)' : rawVal;
      });

      if (row.slice(cleanedHeaders.length).some(value => String(value ?? '').trim())) {
        throw new Error(`Row ${i + 1} has data in an extra column. Check the source file before trying again.`);
      }

      if (rowType === 'incomplete') {
        throw new Error(`Row ${i + 1} is missing a deposit date, receiver, amount, or ID. Keep the original file and contact support before continuing.`);
      }

      if (rowType === 'deposit') {
        if (isSummaryLabel(row[0])) {
          throw new Error(`Row ${i + 1} is labeled as a total but also has deposit details. Keep the original file and contact support before continuing.`);
        }
        const date = normalizeDepositDate(row[1]);
        if (!date) {
          throw new Error(`Row ${i + 1} needs a valid deposit date. Check the original file and try again.`);
        }
        rowObj['Batch Effective Entry Date'] = date;
        depositMonths.add(date.slice(0, 7));
        const amount = normalizeAmount(row[6]);
        if (!amount) {
          throw new Error(`Row ${i + 1} needs a valid deposit amount. Check the original file and try again.`);
        }
        rowObj.Amount = amount;
      }

      if (rowType === 'deposit') {
        validRows.push(rowObj);
      } else {
        // Use an internal metadata key to avoid collisions with bank data
        removed.push({ __formatter_meta_row: i + 1, __formatter_meta_requires_review: rowType === 'review', ...previewObj });
      }
    }

    if (validRows.length === 0) {
      throw new Error("No valid data rows found after processing.");
    }

    if (depositMonths.size > 1) {
      throw new Error('The file contains deposits from more than one month. Check the original statement and contact support before continuing.');
    }

    return {
      validRows,
      removed,
      changes,
      finalHeaders: EXPECTED_HEADERS
    };
  };

  const handleFileUpload = async (file) => {
    if (!file || isProcessing) return;

    setError(null);
    setProcessedData([]);
    setHeaders([]);
    setRemovedRows([]);
    setRemovedRowsReviewed(false);
    setHeaderChanges([]);
    setStep(1);
    if (file.size > MAX_FILE_SIZE) {
      setError("This file is too large (over 10MB).");
      return;
    }

    const isCsv = file.name.toLowerCase().endsWith('.csv');
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');

    if (!isCsv && !isXlsx) {
      setError("Unsupported file format. Please use .csv or .xlsx.");
      return;
    }

    setOriginalFileName(file.name);
    setIsProcessing(true);

    try {
      await new Promise(resolve => setTimeout(resolve, 50));

      let rawDataArray = [];

      if (isCsv) {
        const text = await file.text();
        const parsed = Papa.parse(text, { skipEmptyLines: false });

        // Remove BOM from first header if present (Excel UTF-8 CSV exports often include it)
        if (parsed.data.length > 0 && Array.isArray(parsed.data[0]) && parsed.data[0][0]) {
          const firstHeader = parsed.data[0][0];
          if (firstHeader.startsWith('\uFEFF')) {
            parsed.data[0][0] = firstHeader.slice(1);
          }
        }

        // Report parse errors if data exists, fail if no data
        if (parsed.data.length === 0) {
          if (parsed.errors && parsed.errors.length > 0) {
            throw new Error("The CSV file could not be parsed. Check for formatting issues.");
          }
          throw new Error("The uploaded file appears to be completely empty.");
        }

        if (parsed.errors && parsed.errors.length > 0) {
          throw new Error('The CSV file could not be read safely. Check its formatting and try again.');
        }

        rawDataArray = parsed.data;
      } else {
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array', cellDates: false, cellNF: true });

        if (workbook.SheetNames.length > 1) {
          throw new Error("Your Excel file contains multiple worksheets. Please use a single-worksheet file.");
        }

        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        rawDataArray = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "", raw: false });
        extractExcelDates(workbook, XLSX, rawDataArray);
        validateExcelAmounts(workbook, XLSX, rawDataArray);
      }

      const results = validateAndTransform(rawDataArray);

      // Update all state at once after full validation
      setHeaderChanges(results.changes);
      setRemovedRows(results.removed);
      setProcessedData(results.validRows);
      setHeaders(results.finalHeaders);
      setStep(2);

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      if (fileInputRef.current) fileInputRef.current.value = '';
      console.warn("Formatting Requirement Not Met:", msg);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDragOver = (e) => { e.preventDefault(); setIsDragging(true); };
  const handleDragLeave = (e) => { e.preventDefault(); setIsDragging(false); };
  const handleDrop = (e) => {
    e.preventDefault();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files?.length) {
      const file = files[0];
      const fileName = file.name.toLowerCase();
      const isCsv = fileName.endsWith('.csv');
      const isXlsx = fileName.endsWith('.xlsx');

      if (!isCsv && !isXlsx) {
        setError('Please drop a .csv or .xlsx file.');
        return;
      }

      handleFileUpload(file);
    }
  };

  const handleDownload = () => {
    if (needsRemovedReview && !removedRowsReviewed) return;
    let url = null;
    let link = null;
    try {
      // FIX: Use 'headers' directly as columns.
      // 1. Keys in 'processedData' match 'headers' exactly.
      // 2. 'headers' is validated against EXPECTED_HEADERS (hardcoded allowlist).
      // 3. Values in 'processedData' are already sanitized.
      const csvString = Papa.unparse(processedData, { columns: headers });

      const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
      url = URL.createObjectURL(blob);
      link = document.createElement('a');
      link.href = url;

      // Sanitize filename to prevent injection attacks
      const baseName = sanitizeFileName(originalFileName.replace(/\.[^/.]+$/, ""));
      link.setAttribute('download', `Cleaned_${baseName}.csv`);

      document.body.appendChild(link);
      link.click();
    } catch {
      setError("An error occurred while generating your download.");
    } finally {
      if (link && link.parentNode) link.parentNode.removeChild(link);
      if (url) setTimeout(() => URL.revokeObjectURL(url), 100);
    }
  };

  return (
    <div className="min-h-screen bg-white font-sans text-slate-900">
      <main className="max-w-5xl mx-auto p-4 md:p-6">
        {error && (
          <div className="mb-6 bg-red-50 border-l-4 border-red-600 p-4 rounded-r-lg shadow-sm flex gap-4 items-start">
            <AlertCircle className="text-red-600 mt-0.5 flex-shrink-0" size={20} />
            <div>
              <h3 className="text-red-800 font-bold text-base mb-1">Attention Required</h3>
              <p
                className="text-red-700 text-sm"
                dangerouslySetInnerHTML={{
                  __html: escapeHtml(error).replace(/\n/g, '<br />')
                }}
              />
            </div>
          </div>
        )}

        {step === 1 && (
          <section className="text-center py-6 md:py-8">
            <h2 className="text-2xl font-semibold mb-2">WSFS Bank File Formatter</h2>
            <p className="text-slate-500 text-base mb-6 max-w-2xl mx-auto">
              Please upload a single-worksheet Excel (.xlsx) or CSV file.<br />
              We will automatically format for use with CloudBeaver.
            </p>

            <label
              onDragOver={handleDragOver}
              onDragLeave={handleDragLeave}
              onDrop={handleDrop}
              className={`
                flex flex-col items-center justify-center border-4 border-dashed rounded-2xl p-10 cursor-pointer transition-colors duration-200
                ${isDragging ? 'border-blue-500 bg-blue-50' : 'border-slate-300 bg-slate-50 hover:bg-slate-100 hover:border-slate-400'}
                ${isProcessing ? 'opacity-50 cursor-not-allowed pointer-events-none' : ''}
              `}
            >
              <input
                type="file"
                accept=".csv, .xlsx"
                className="hidden"
                ref={fileInputRef}
                onChange={(e) => handleFileUpload(e.target.files?.[0])}
              />

              {isProcessing ? (
                <>
                  <RefreshCw className="text-blue-600 animate-spin mb-3" size={48} />
                  <span className="text-xl font-bold text-slate-700">Reading File...</span>
                </>
              ) : (
                <>
                  <UploadCloud className="text-blue-600 mb-3" size={48} />
                  <span className="text-xl font-bold text-slate-700">Click to browse files</span>
                  <span className="text-slate-500 mt-2 text-base">or drag and drop here</span>
                  <div className="mt-5 flex gap-4 text-xs font-medium text-slate-400">
                    <span className="bg-white px-3 py-1 rounded-full border border-slate-200">Max Size: 10MB</span>
                  </div>
                </>
              )}
            </label>
          </section>
        )}

        {step === 2 && (
          <section className="animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex flex-col md:flex-row items-center justify-between mb-6 gap-3 py-2">
              <button
                onClick={resetState}
                className="text-slate-600 hover:text-slate-900 font-medium px-4 py-2 rounded-lg border border-slate-300 bg-white shadow-sm hover:bg-slate-50 transition flex items-center gap-2 text-base"
              >
                <RefreshCw size={18} /> Upload a different file
              </button>
              <button
                onClick={handleDownload}
                disabled={needsRemovedReview && !removedRowsReviewed}
                className="bg-green-600 hover:bg-green-700 disabled:bg-slate-400 disabled:cursor-not-allowed text-white font-bold px-6 py-2.5 rounded-xl shadow-md hover:shadow-lg transition flex items-center gap-2 text-base w-full md:w-auto justify-center"
              >
                <Download size={20} /> Download CloudBeaver Ready File (.csv)
              </button>
            </div>

            <div className="flex flex-col gap-8 mb-8">
              <div>
                <div className="flex items-center gap-3 mb-3">
                  <div className="bg-blue-100 p-2 rounded-lg text-blue-700"><Edit3 size={20} /></div>
                  <h3 className="text-lg font-bold">Header Corrections</h3>
                </div>
                {headerChanges.length === 0 ? (
                  <p className="text-slate-500 text-sm flex items-center gap-2 mt-3"><CheckCircle className="text-green-500" size={18} />All headers were correct.</p>
                ) : (
                  <ul className="space-y-2 mt-3">
                    {headerChanges.map((change, i) => (
                      <li key={i} className="flex flex-col sm:flex-row sm:items-center gap-2 text-xs bg-slate-50 p-2 rounded-lg border border-slate-100">
                        <span className="text-slate-600 font-mono font-bold">&ldquo;{escapeHtml(change.old)}&rdquo;</span>
                        <ChevronRight size={14} className="text-slate-400" />
                        <span className="text-green-700 font-mono font-bold">&ldquo;{escapeHtml(change.new)}&rdquo;</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-col max-h-[350px]">
                <div className="flex items-center gap-3 mb-3">
                  <div className={`p-2 rounded-lg ${removedRows.length > 0 ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}><Trash2 size={20} /></div>
                  <h3 className="text-lg font-bold flex-1">Rows Removed</h3>
                  <span className="bg-slate-100 text-slate-700 px-2 py-0.5 rounded-full font-bold text-xs">{removedRows.length} total</span>
                </div>
                {removedRows.length === 0 ? (
                  <p className="text-slate-500 text-sm flex items-center gap-2 mt-3">
                    <CheckCircle className="text-green-500" size={18} />
                    No incomplete rows were found!
                  </p>
                ) : (
                  <div className="overflow-auto border border-slate-200 rounded-lg">
                    <table className="min-w-full text-[10px] text-left whitespace-nowrap">
                      <thead className="bg-slate-100 sticky top-0">
                        <tr>
                          <th className="px-2 py-1 border-b">Row #</th>
                          {headers.map((h, i) => <th key={i} className="px-2 py-1 border-b">{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {removedRows.map((row, i) => (
                          <tr key={i} className="hover:bg-slate-50 border-b">
                            <td className="px-2 py-1 font-mono text-slate-400">{row.__formatter_meta_row}</td>
                            {headers.map((h, j) => (
                              <td key={j} className={`px-2 py-1 ${row[h] === '(Blank)' ? 'text-red-500 bg-red-50' : ''}`}>
                                {escapeHtml(row[h])}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                {needsRemovedReview && (
                  <label className="mt-3 flex items-start gap-2 text-sm text-slate-800">
                    <input type="checkbox" className="mt-1" checked={removedRowsReviewed} onChange={event => setRemovedRowsReviewed(event.target.checked)} />
                    <span>I checked the removed rows against the original file. They do not include deposits.</span>
                  </label>
                )}
              </div>
            </div>

            <div>
              <div className="pb-3 mb-3 border-b flex items-center justify-between">
                <h3 className="text-lg font-bold">Final Data Preview</h3>
                <div className="flex flex-wrap items-center justify-end gap-2">
                  <span className="bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full text-xs font-bold">{processedData.length} valid rows</span>
                  <span className="bg-blue-100 text-blue-800 px-2 py-0.5 rounded-full text-xs font-bold">Deposit total: {formatAmountTotal(processedData.map(row => row.Amount))}</span>
                </div>
              </div>
              <div className="overflow-auto max-h-[250px] border rounded-xl">
                <table className="min-w-full text-left whitespace-nowrap text-xs border-collapse">
                  <thead className="bg-slate-50 sticky top-0 border-b">
                    <tr>{headers.map((h, i) => <th key={i} className="px-4 py-2 font-bold border-r">{h}</th>)}</tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {processedData.map((row, i) => (
                      <tr key={i} className="hover:bg-slate-50">
                        {headers.map((h, j) => <td key={j} className="px-4 py-1.5 border-r border-slate-100">{escapeHtml(row[h])}</td>)}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
