import Papa from "papaparse";

import {
  getProgress,
  recordStageSession,
  setProgress,
  type MigrationProgress,
} from "./progress";
import type { ImportBatchResult, ImportJobType } from "./contracts";
import { getImportSession } from "./tradingweb-client";

export const MAX_CSV_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_CSV_ROWS = 50_000;
const MAX_PROGRESS_ERRORS = 100;
const MAX_RESULT_ERRORS = 20;

export class CsvValidationError extends Error {
  statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = "CsvValidationError";
    this.statusCode = statusCode;
  }
}

export interface ImportOptions {
  sessionId?: string;
}

export interface ImportResult {
  migration_id: string;
  type: string;
  total: number;
  success: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
  errors_truncated?: boolean;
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
  partial?: Pick<ImportBatchResult, "success" | "failed" | "errors">,
): void {
  const mappedErrors = (partial?.errors ?? []).map((error) => ({
    row: error.record_index + 1,
    message: error.message,
  }));
  setProgress(id, {
    type,
    status: "running",
    total,
    success: partial?.success ?? 0,
    failed: partial?.failed ?? 0,
    errors: mappedErrors.slice(0, MAX_PROGRESS_ERRORS),
    ...(mappedErrors.length > MAX_PROGRESS_ERRORS
      ? { errors_truncated: true }
      : {}),
  });
}

export function finishProgress(
  id: string,
  type: ImportJobType,
  result: ImportBatchResult,
): ImportResult {
  recordStageSession(type, id);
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
    errors: errors.slice(0, MAX_PROGRESS_ERRORS),
    ...(errors.length > MAX_PROGRESS_ERRORS ? { errors_truncated: true } : {}),
  };
  setProgress(id, progress);
  return {
    migration_id: id,
    type,
    total: result.total,
    success: result.success,
    failed: result.failed,
    errors: errors.slice(0, MAX_RESULT_ERRORS),
    ...(errors.length > MAX_RESULT_ERRORS ? { errors_truncated: true } : {}),
  };
}

export async function resolveMigrationProgress(
  id: string,
): Promise<MigrationProgress | undefined> {
  const local = getProgress(id);
  if (local) return local;

  try {
    const session = await getImportSession(id);
    if (!session || session.session_id !== id) {
      return undefined;
    }
    const jobs = Array.isArray(session.jobs) ? session.jobs : [];
    const totals = jobs.reduce(
      (acc, job) => ({
        total: acc.total + (job.total_rows ?? 0),
        success: acc.success + (job.success_rows ?? 0),
        failed: acc.failed + (job.failed_rows ?? 0),
      }),
      { total: 0, success: 0, failed: 0 },
    );
    const allErrors = jobs.flatMap((job) =>
      (job.errors ?? []).map((error) => ({
        row: error.record_index + 1,
        message: error.message,
      })),
    );
    const status: MigrationProgress["status"] =
      session.status === "completed"
        ? "completed"
        : session.status === "failed"
          ? "failed"
          : session.status === "running"
            ? "running"
            : "pending";
    const jobType =
      jobs.length === 1
        ? jobs[0].job_type
        : jobs.length > 1
          ? jobs[jobs.length - 1].job_type
          : "products";
    const hydrated: MigrationProgress = {
      type: jobType,
      status,
      total: totals.total,
      success: totals.success,
      failed: totals.failed,
      errors: allErrors.slice(0, MAX_PROGRESS_ERRORS),
      ...(allErrors.length > MAX_PROGRESS_ERRORS
        ? { errors_truncated: true }
        : {}),
    };
    setProgress(id, hydrated);
    return hydrated;
  } catch {
    return undefined;
  }
}

export { getProgress };
