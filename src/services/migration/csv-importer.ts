import Papa from "papaparse";

import {
  getProgress,
  setProgress,
  type MigrationProgress,
} from "./progress";
import type { ImportBatchResult, ImportJobType } from "./contracts";

export const MAX_CSV_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_CSV_ROWS = 50_000;

export class CsvValidationError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CsvValidationError";
    this.statusCode = statusCode;
  }
}

export interface ImportResult {
  migration_id: string;
  type: string;
  total: number;
  success: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
}

export function validateCsvFile(
  entry: unknown,
  maxBytes = MAX_CSV_FILE_BYTES,
): File {
  if (!(entry instanceof File)) {
    throw new CsvValidationError("请上传CSV文件", 400);
  }
  if (entry.size === 0) {
    throw new CsvValidationError("上传的CSV文件为空", 400);
  }
  if (entry.size > maxBytes) {
    throw new CsvValidationError(
      `CSV file exceeds maximum size of ${maxBytes} bytes`,
      413,
    );
  }
  return entry;
}

export async function parseCsvRows(
  file: File,
  options: { maxBytes?: number; maxRows?: number } = {},
): Promise<Record<string, string>[]> {
  const maxBytes = options.maxBytes ?? MAX_CSV_FILE_BYTES;
  const maxRows = options.maxRows ?? MAX_CSV_ROWS;

  validateCsvFile(file, maxBytes);

  const text = await file.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new CsvValidationError(
      `CSV file exceeds maximum size of ${maxBytes} bytes`,
      413,
    );
  }

  const parsed = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
    preview: maxRows + 1,
  });

  if (parsed.data.length > maxRows) {
    throw new CsvValidationError(
      `CSV row count exceeds maximum of ${maxRows}`,
      413,
    );
  }

  const errors = parsed.errors.filter((error) => error.type !== "Delimiter");
  if (errors.length > 0) {
    throw new CsvValidationError(
      `CSV parse failed: ${errors
        .slice(0, 5)
        .map((error) => error.message)
        .join("; ")}`,
      400,
    );
  }
  return parsed.data;
}

export function groupRows(
  rows: Record<string, string>[],
  keyOf: (row: Record<string, string>) => string,
): Array<[string, Record<string, string>[]]> {
  const groups = new Map<string, Record<string, string>[]>();
  for (const row of rows) {
    const key = keyOf(row).trim();
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return [...groups.entries()];
}

export function setRunningProgress(
  id: string,
  type: ImportJobType,
  total: number,
): void {
  setProgress(id, {
    type,
    status: "running",
    total,
    success: 0,
    failed: 0,
    errors: [],
  });
}

export function finishProgress(
  id: string,
  type: ImportJobType,
  result: ImportBatchResult,
): ImportResult {
  const errors = result.errors.map((error) => ({
    row: error.record_index + 1,
    message: error.message,
  }));
  const progress: MigrationProgress = {
    type,
    status: result.failed === 0 ? "completed" : "failed",
    total: result.total,
    success: result.success,
    failed: result.failed,
    errors: errors.slice(0, 100),
  };
  setProgress(id, progress);
  return {
    migration_id: id,
    type,
    total: result.total,
    success: result.success,
    failed: result.failed,
    errors: errors.slice(0, 20),
  };
}

export { getProgress };
