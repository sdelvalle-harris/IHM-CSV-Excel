import { useState, useRef, DragEvent, ChangeEvent } from 'react';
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

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const MAX_ROWS = 50000; // Maximum rows to prevent browser freeze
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
] as const;

type HeaderChange = { old: string; new: string };
type DataRow = { [key: string]: string };
type RemovedRow = { [key: string]: string | number; __rowNum: number };

export default function App() {
  const [step, setStep] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  // Data State
  const [originalFileName, setOriginalFileName] = useState('');
  const [processedData, setProcessedData] = useState<DataRow[]>([]);
  const [headers, setHeaders] = useState<string[]>([]);
  const [headerChanges, setHeaderChanges] = useState<HeaderChange[]>([]);
  const [removedRows, setRemovedRows] = useState<RemovedRow[]>([]);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const resetState = () => {
    setStep(1);
    setError(null);
    setProcessedData([]);
    setHeaders([]);
    setHeaderChanges([]);
    setRemovedRows([]);
    setOriginalFileName('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const processData = (data: unknown[][]) => {
    if (!data || data.length === 0) {
      throw new Error("Error: The uploaded file appears to be completely empty.");
    }

    if (data.length < 2) {
      throw new Error("Error: The file contains headers but no actual data rows.");
    }

    if (data.length > MAX_ROWS) {
      throw new Error(`Error: File contains too many rows (${data.length}). Maximum allowed is ${MAX_ROWS}.`);
    }

    // 1. Identify valid headers in Row 1 (Index 0)
    const row1 = (data[0] as unknown[]) || [];
    const cleanedHeaders: string[] = [];
    const changes: HeaderChange[] = [];

    row1.forEach((cell) => {
      // Replace non-breaking spaces (\u00A0) with standard spaces before trimming
      const strCell = String(cell ?? '').replace(/\u00A0/g, ' ');
      const trimmed = strCell.trim();
      cleanedHeaders.push(trimmed);

      if (strCell !== trimmed && trimmed !== '') {
        changes.push({ old: strCell, new: trimmed });
      }
    });

    // Strip trailing empty headers (removes ghost columns at the far right)
    while (cleanedHeaders.length > 0 && cleanedHeaders[cleanedHeaders.length - 1] === '') {
      cleanedHeaders.pop();
    }

    // Strict 1-to-1 Column Count Validation
    if (cleanedHeaders.length !== EXPECTED_HEADERS.length) {
      throw new Error(`Error: Column count mismatch. Expected exactly ${EXPECTED_HEADERS.length} columns, but found ${cleanedHeaders.length}. Please ensure there are no extra or missing columns in your file.`);
    }

    // Strict 1-to-1 Naming and Order Validation
    const orderErrors: string[] = [];
    cleanedHeaders.forEach((hdr, idx) => {
      if (hdr !== EXPECTED_HEADERS[idx]) {
        orderErrors.push(`Column ${idx + 1} should be "${EXPECTED_HEADERS[idx]}" but found "${hdr || '(Empty)'}"`);
      }
    });

    if (orderErrors.length > 0) {
      throw new Error(`Error: Column naming or order mismatch. Issues found: ${orderErrors.join(' | ')}`);
    }

    // 2. Process Data Rows (Row 2 onwards)
    const validRows: DataRow[] = [];
    const removed: RemovedRow[] = [];

    for (let i = 1; i < data.length; i++) {
      const row = (data[i] as unknown[]) || [];

      let isRowValid = true;
      const rowObj: Record<string, string> = {};
      const previewObj: Record<string, string> = {};

      cleanedHeaders.forEach((hdr, idx) => {
        const rawVal = String(row[idx] ?? '');

        if (rawVal.trim() === '') {
          isRowValid = false;
        }

        rowObj[hdr] = rawVal;
        previewObj[hdr] = rawVal.trim() === '' ? '(Blank)' : rawVal;
      });

      if (isRowValid) {
        validRows.push(rowObj);
      } else {
        removed.push({ __rowNum: i + 1, ...previewObj });
      }
    }

    if (validRows.length === 0) {
      throw new Error("Error: After removing incomplete rows, there was no valid data left to export. Please ensure all columns are completely filled out.");
    }

    setHeaderChanges(changes);
    setRemovedRows(removed);
    setProcessedData(validRows);
    setHeaders(Array.from(EXPECTED_HEADERS));
    setStep(2);
  };

  const handleFileUpload = async (file: File | null | undefined) => {
    // Concurrency guard
    if (!file || isProcessing) return;

    setError(null);

    if (file.size > MAX_FILE_SIZE) {
      setError("Error: This file is too large (over 10MB). Please upload a smaller file.");
      return;
    }

    const isCsv = file.name.toLowerCase().endsWith('.csv');
    const isXlsx = file.name.toLowerCase().endsWith('.xlsx');

    if (!isCsv && !isXlsx) {
      setError("Error: Unsupported file format. Please upload a standard .csv or .xlsx Excel file.");
      return;
    }

    // Set original filename only after validation passes
    setOriginalFileName(file.name);
    setIsProcessing(true);

    try {
      let rawDataArray: unknown[][] = [];

      if (isCsv) {
        const text = await file.text();
        const parsed = Papa.parse(text, { skipEmptyLines: false });

        // Check for meaningful parse errors
        if (parsed.errors && parsed.errors.length > 0) {
          const meaningfulErrors = parsed.errors.filter(err => err.code !== 'UndetectableDelimiter');
          if (meaningfulErrors.length > 0) {
            throw new Error(`Error: The CSV file could not be parsed correctly. ${meaningfulErrors.map(e => e.message).join('. ')}`);
          }
        }
        if (parsed.data.length === 0) {
          throw new Error("Error: The CSV file appears to be empty.");
        }
        rawDataArray = parsed.data as unknown[][];
      } else {
        const arrayBuffer = await file.arrayBuffer();
        const workbook = XLSX.read(arrayBuffer, { type: 'array', cellDates: false });

        if (workbook.SheetNames.length > 1) {
          throw new Error("Error: Your Excel file contains multiple worksheets. Please delete any extra worksheets so only one remains, save the file, and try again.");
        }

        const firstSheet = workbook.Sheets[workbook.SheetNames[0]];
        rawDataArray = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "", raw: false }) as unknown[][];
      }

      processData(rawDataArray);

    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setError(msg.startsWith("Error:") ? msg : "Error: An unexpected error occurred while reading the file. Ensure it is not corrupted or password protected.");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDragOver = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    // Only clear dragging state if we're actually leaving the container
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDragging(false);
    }
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const files = e.dataTransfer.files;
    if (files?.length) {
      handleFileUpload(files[0]);
    }
  };

  // Sanitize cell values to prevent CSV formula injection
  const sanitizeCellValue = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    const strVal = String(value);
    const trimmed = strVal.trim();
    // Prepend apostrophe to values starting with formula characters
    if (/^[=+\-@]/.test(trimmed)) {
      return `'${trimmed}`;
    }
    return strVal;
  };

  const handleDownload = async () => {
    let url: string | null = null;
    try {
      // Sanitize all cell values to prevent formula injection
      const sanitizedData = processedData.map(row => {
        const sanitizedRow: Record<string, string> = {};
        headers.forEach(header => {
          sanitizedRow[header] = sanitizeCellValue(row[header]);
        });
        return sanitizedRow;
      });

      const csvString = Papa.unparse(sanitizedData, { columns: headers });

      const blob = new Blob([csvString], { type: 'text/csv;charset=utf-8;' });
      url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;

      const baseName = originalFileName.replace(/\.[^/.]+$/, "");
      link.setAttribute('download', `Cleaned_${baseName}.csv`);

      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
    } catch (err) {
      setError("An error occurred while generating your download.");
    } finally {
      if (url) URL.revokeObjectURL(url);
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
              <p className="text-red-700 text-sm">{error}</p>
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
                onChange={(e: ChangeEvent<HTMLInputElement>) => handleFileUpload(e.target.files?.[0])}
              />

              {isProcessing ? (
                <>
                  <RefreshCw className="text-blue-600 animate-spin mb-3" size={48} />
                  <span className="text-xl font-bold text-slate-700">Reading File...</span>
                  <span className="text-slate-500 mt-2 text-base">Please wait a moment.</span>
                </>
              ) : (
                <>
                  <UploadCloud className="text-blue-600 mb-3" size={48} />
                  <span className="text-xl font-bold text-slate-700">Click here to browse files</span>
                  <span className="text-slate-500 mt-2 text-base">or drag and drop your file here</span>
                  <div className="mt-5 flex gap-4 text-xs font-medium text-slate-400">
                    <span className="bg-white px-3 py-1 rounded-full border border-slate-200">Max Size: 10MB</span>
                    <span className="bg-white px-3 py-1 rounded-full border border-slate-200">Format: .csv, .xlsx</span>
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
                className="bg-green-600 hover:bg-green-700 text-white font-bold px-6 py-2.5 rounded-xl shadow-md hover:shadow-lg transition flex items-center gap-2 text-base w-full md:w-auto justify-center"
              >
                <Download size={20} /> Download CloudBeaver Ready File (.csv)
              </button>
            </div>

            <div className="flex flex-col gap-8 mb-8">
              <div>
                <div className="flex items-center gap-3 mb-3">
                  <div className="bg-blue-100 p-2 rounded-lg text-blue-700">
                    <Edit3 size={20} />
                  </div>
                  <h3 className="text-lg font-bold">Header Corrections</h3>
                </div>

                {headerChanges.length === 0 ? (
                  <p className="text-slate-500 text-base flex items-center gap-2 mt-3">
                    <CheckCircle className="text-green-500" size={18} />
                    All headers were perfectly formatted.
                  </p>
                ) : (
                  <ul className="space-y-2 mt-3">
                    {headerChanges.map((change, i) => (
                      <li key={i} className="flex flex-col sm:flex-row sm:items-center gap-2 text-sm bg-slate-50 p-2.5 rounded-lg border border-slate-100">
                        <span className="text-slate-400 font-mono bg-white px-2 py-1 rounded border">"{change.old}"</span>
                        <ChevronRight className="hidden sm:block text-slate-300" size={14} />
                        <span className="text-green-700 font-mono font-bold bg-green-50 px-2 py-1 rounded border border-green-100">"{change.new}"</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="flex flex-col max-h-[350px]">
                <div className="flex items-center gap-3 mb-3">
                  <div className={`p-2 rounded-lg ${removedRows.length > 0 ? 'bg-amber-100 text-amber-700' : 'bg-green-100 text-green-700'}`}>
                    <Trash2 size={20} />
                  </div>
                  <h3 className="text-lg font-bold flex-1">Rows Removed</h3>
                  <span className="bg-slate-100 text-slate-700 px-2.5 py-0.5 rounded-full font-bold text-sm">
                    {removedRows.length} total
                  </span>
                </div>

                {removedRows.length === 0 ? (
                  <p className="text-slate-500 text-base flex items-center gap-2 mt-3">
                    <CheckCircle className="text-green-500" size={18} />
                    No incomplete rows were found!
                  </p>
                ) : (
                  <>
                    <p className="text-slate-600 text-sm mb-3">
                      The following rows were removed because they were missing data in one or more required columns.
                    </p>
                    <div className="overflow-y-auto overflow-x-auto flex-1 bg-slate-50 border border-slate-200 rounded-lg p-0">
                      <table className="min-w-full text-xs text-left whitespace-nowrap">
                        <thead className="bg-slate-100 sticky top-0 shadow-sm">
                          <tr>
                            <th className="px-3 py-2 font-bold text-slate-500 border-b">Row #</th>
                            {headers.map((h, i) => (
                              <th key={i} className="px-3 py-2 font-bold text-slate-500 border-b">{h}</th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-200">
                          {removedRows.map((row, i) => (
                            <tr key={i} className="hover:bg-slate-100">
                              <td className="px-3 py-2 font-mono text-slate-400 border-r">{row.__rowNum}</td>
                              {headers.map((h, j) => (
                                <td key={j} className={`px-3 py-2 ${row[h] === '(Blank)' ? 'text-red-500 font-bold bg-red-50' : 'text-slate-600'}`}>
                                  {row[h]}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </>
                )}
              </div>
            </div>

            <div>
              <div className="pb-3 mb-3 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h3 className="text-lg font-bold text-slate-800">Final Data Preview</h3>
                  <p className="text-slate-500 text-sm mt-0.5">Showing all rows of your cleaned dataset. Ready for download.</p>
                </div>
                <span className="bg-blue-100 text-blue-800 px-2.5 py-0.5 rounded-full text-sm font-bold">
                  {processedData.length} valid rows
                </span>
              </div>

              <div className="overflow-x-auto overflow-y-auto max-h-[250px] border border-slate-200 rounded-xl shadow-sm">
                <table className="min-w-full text-left border-collapse whitespace-nowrap">
                  <thead className="bg-white sticky top-0 shadow-sm z-10">
                    <tr>
                      {headers.map((h, i) => (
                        <th key={i} className="px-4 py-3 text-sm font-bold text-slate-700 border-b border-r bg-slate-50">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {processedData.map((row, i) => (
                      <tr key={i} className="hover:bg-slate-50 transition-colors">
                        {headers.map((h, j) => (
                          <td key={j} className="px-4 py-2 text-sm text-slate-600 border-r">
                            {row[h]}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
                {processedData.length === 0 && (
                  <div className="p-6 text-center text-sm text-slate-500">No data available to preview.</div>
                )}
              </div>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
