import { assertValidMigrationId } from "@/lib/security";
import type {
  ImportBatchResult,
  ImportEnvelope,
  ImportJobType,
  ImportSessionDetail,
} from "./contracts";

export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
const MIN_REQUEST_TIMEOUT_MS = 1_000;
const MAX_REQUEST_TIMEOUT_MS = 300_000;

const LOCALHOST_HOSTNAMES = new Set([
  "localhost",
  "127.0.0.1",
  "[::1]",
  "::1",
]);

export interface TradingWebConfig {
  baseUrl: string;
  token: string;
  sourceStore: string;
  timeoutMs?: number;
}

export function validateTradingWebUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("TRADINGWEB_API_URL is required");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("TRADINGWEB_API_URL must be a valid URL");
  }

  if (parsed.username || parsed.password) {
    throw new Error("TRADINGWEB_API_URL must not contain credentials");
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLocalhost = LOCALHOST_HOSTNAMES.has(hostname);
  if (parsed.protocol === "https:") {
    return trimmed;
  }
  if (parsed.protocol === "http:" && isLocalhost) {
    return trimmed;
  }

  throw new Error(
    "TRADINGWEB_API_URL must use https: for non-localhost origins",
  );
}

function resolveRequestTimeoutMs(configTimeoutMs?: number): number {
  if (
    typeof configTimeoutMs === "number"
    && Number.isFinite(configTimeoutMs)
    && configTimeoutMs > 0
  ) {
    return Math.min(configTimeoutMs, MAX_REQUEST_TIMEOUT_MS);
  }
  const envRaw = process.env.TRADINGWEB_TIMEOUT_MS?.trim();
  if (envRaw) {
    const parsed = Number.parseInt(envRaw, 10);
    if (Number.isFinite(parsed) && parsed >= MIN_REQUEST_TIMEOUT_MS) {
      return Math.min(parsed, MAX_REQUEST_TIMEOUT_MS);
    }
  }
  return DEFAULT_REQUEST_TIMEOUT_MS;
}

export function getTradingWebConfig(): TradingWebConfig {
  const rawBaseUrl = process.env.TRADINGWEB_API_URL?.trim();
  const token = process.env.TRADINGWEB_IMPORT_TOKEN?.trim();
  const sourceStore = process.env.SHOPIFY_SOURCE_STORE?.trim();

  if (!rawBaseUrl) throw new Error("TRADINGWEB_API_URL is required");
  const baseUrl = validateTradingWebUrl(rawBaseUrl);
  if (!token) throw new Error("TRADINGWEB_IMPORT_TOKEN is required");
  if (!sourceStore) throw new Error("SHOPIFY_SOURCE_STORE is required");

  return { baseUrl, token, sourceStore };
}

function extractTradingWebErrorMessage(body: unknown, status: number): string {
  const fallback = `TradingWEB request failed with HTTP ${status}`;
  if (!body || typeof body !== "object") return fallback;
  const rawError = (body as { error?: unknown }).error;
  if (typeof rawError === "string" && rawError.trim()) {
    return rawError.trim();
  }
  if (rawError && typeof rawError === "object") {
    const errObj = rawError as { code?: unknown; message?: unknown };
    const code =
      typeof errObj.code === "string" && errObj.code.trim()
        ? errObj.code.trim()
        : "";
    const msg =
      typeof errObj.message === "string" && errObj.message.trim()
        ? errObj.message.trim()
        : "";
    if (code && msg) return `[${code}] ${msg}`;
    if (msg) return msg;
    if (code) return `TradingWEB error (${code})`;
  }
  const topMessage = (body as { message?: unknown }).message;
  if (typeof topMessage === "string" && topMessage.trim()) {
    return topMessage.trim();
  }
  return fallback;
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<T> {
  const baseUrl = validateTradingWebUrl(config.baseUrl);
  const timeoutMs = resolveRequestTimeoutMs(config.timeoutMs);

  const controller = new AbortController();
  const externalSignal = init.signal;
  let timedOut = false;

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort(
      new Error(`TradingWEB request timed out after ${timeoutMs}ms`),
    );
  }, timeoutMs);

  try {
    const response = await fetch(`${baseUrl}${path}`, {
      ...init,
      signal: controller.signal,
      headers: {
        Authorization: `Bearer ${config.token}`,
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
      cache: "no-store",
    });

    const text = await response.text();
    let body: unknown = {};
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = { error: text.slice(0, 500) };
      }
    }

    if (!response.ok) {
      throw new Error(extractTradingWebErrorMessage(body, response.status));
    }
    return body as T;
  } catch (err) {
    if (timedOut) {
      throw new Error(`TradingWEB request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
    externalSignal?.removeEventListener("abort", onExternalAbort);
  }
}

export async function createImportSession(
  jobType: ImportJobType,
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<{ session_id: string; created_at: string }> {
  const session = await requestJson<{ session_id: string; created_at: string }>(
    "/admin/import/sessions",
    {
      method: "POST",
      body: JSON.stringify({
        source: "shopify",
        source_store: config.sourceStore,
        expected_jobs: [jobType],
        customer_link_strategy: "auto_create_user",
      }),
    },
    config,
  );
  assertValidMigrationId(session.session_id);
  return session;
}

export async function sendImportEnvelope<T>(
  jobType: ImportJobType,
  sessionId: string,
  envelope: ImportEnvelope<T>,
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<ImportBatchResult> {
  const validSessionId = assertValidMigrationId(sessionId);
  return requestJson(
    `/admin/import/${jobType}?session_id=${encodeURIComponent(validSessionId)}`,
    { method: "POST", body: JSON.stringify(envelope) },
    config,
  );
}

export async function validateImportEnvelope<T>(
  jobType: ImportJobType,
  envelope: ImportEnvelope<T>,
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<ImportBatchResult> {
  return requestJson(
    `/admin/import/validate?type=${encodeURIComponent(jobType)}&check_references=${jobType === "orders"}`,
    { method: "POST", body: JSON.stringify(envelope) },
    config,
  );
}

export async function getImportSession(
  sessionId: string,
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<ImportSessionDetail> {
  const validSessionId = assertValidMigrationId(sessionId);
  return requestJson(
    `/admin/import/sessions/${encodeURIComponent(validSessionId)}`,
    { method: "GET" },
    config,
  );
}

export async function listImportSessions(
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<{ data: ImportSessionDetail[]; total: number }> {
  const query = new URLSearchParams({
    source: "shopify",
    source_store: config.sourceStore,
    pageSize: "50",
  });
  return requestJson(
    `/admin/import/sessions?${query.toString()}`,
    { method: "GET" },
    config,
  );
}

export async function importEnvelope<T>(
  jobType: ImportJobType,
  records: T[],
  config: TradingWebConfig = getTradingWebConfig(),
): Promise<{ sessionId: string; result: ImportBatchResult }> {
  const session = await createImportSession(jobType, config);
  const envelope: ImportEnvelope<T> = {
    source: "shopify",
    source_store: config.sourceStore,
    schema_version: "1",
    records,
  };
  const result = await sendImportEnvelope(
    jobType,
    session.session_id,
    envelope,
    config,
  );
  return { sessionId: session.session_id, result };
}
