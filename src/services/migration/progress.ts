import { assertValidMigrationId, isValidMigrationId } from "@/lib/security";

/**
 * 迁移进度追踪（内存级，进程重启后丢失；带容量上限与 TTL 淘汰）
 */
export interface MigrationProgress {
  type: string;
  status: "pending" | "running" | "completed" | "failed";
  total: number;
  success: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
}

interface ProgressEntry {
  progress: MigrationProgress;
  updatedAt: number;
}

export const MAX_PROGRESS_ENTRIES = 200;
export const PROGRESS_TTL_MS = 60 * 60 * 1000;

const progressStore = new Map<string, ProgressEntry>();

function pruneExpired(now: number): void {
  for (const [key, entry] of progressStore.entries()) {
    if (now - entry.updatedAt > PROGRESS_TTL_MS) {
      progressStore.delete(key);
    }
  }
}

export function setProgress(
  id: string,
  progress: MigrationProgress,
  now = Date.now(),
): void {
  const validId = assertValidMigrationId(id);
  pruneExpired(now);

  if (progressStore.has(validId)) {
    progressStore.delete(validId);
  }
  progressStore.set(validId, { progress, updatedAt: now });

  while (progressStore.size > MAX_PROGRESS_ENTRIES) {
    const oldestKey = progressStore.keys().next().value;
    if (oldestKey === undefined) break;
    progressStore.delete(oldestKey);
  }
}

export function getProgress(
  id: string,
  now = Date.now(),
): MigrationProgress | undefined {
  if (!isValidMigrationId(id)) return undefined;
  const entry = progressStore.get(id);
  if (!entry) return undefined;
  if (now - entry.updatedAt > PROGRESS_TTL_MS) {
    progressStore.delete(id);
    return undefined;
  }
  return entry.progress;
}

export function clearProgressStore(): void {
  progressStore.clear();
}

export function getProgressStoreSize(): number {
  return progressStore.size;
}
