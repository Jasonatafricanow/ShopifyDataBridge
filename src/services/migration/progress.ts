import { assertValidMigrationId, isValidMigrationId } from "@/lib/security";
import type { ImportJobType } from "./contracts";

/**
 * 迁移进度追踪（本地热缓存 + 阶段会话关联；冷重启未命中时由路由回源 TradingWEB 恢复）
 */
export interface MigrationProgress {
  type: string;
  status: "pending" | "running" | "completed" | "failed";
  total: number;
  success: number;
  failed: number;
  errors: Array<{ row: number; message: string }>;
  errors_truncated?: boolean;
}

interface ProgressEntry {
  progress: MigrationProgress;
  updatedAt: number;
}

export const MAX_PROGRESS_ENTRIES = 200;
export const PROGRESS_TTL_MS = 60 * 60 * 1000;

const progressStore = new Map<string, ProgressEntry>();
const stageSessionStore = new Map<ImportJobType, string>();

export function recordStageSession(jobType: ImportJobType, sessionId: string): void {
  const validId = assertValidMigrationId(sessionId);
  stageSessionStore.set(jobType, validId);
}

export function getRelatedStageSessionIds(sessionId: string): string[] {
  if (!isValidMigrationId(sessionId)) return [];
  const tracked = [...stageSessionStore.values()];
  if (!tracked.includes(sessionId)) {
    return [sessionId];
  }
  return Array.from(new Set([sessionId, ...tracked]));
}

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
  stageSessionStore.clear();
}

export function getProgressStoreSize(): number {
  return progressStore.size;
}
