import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createImportSession, getImportSession, getTradingWebConfig, importEnvelope, listImportSessions, validateImportEnvelope } from "@/services/migration/tradingweb-client";
import { validateMigration } from "@/services/migration/validator";
import type { ImportSessionDetail } from "@/services/migration/contracts";

function mockFetchOnce(status: number, body: string) {
  const fn = vi.fn(async () => new Response(body, { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

function makeSession(overrides: Partial<ImportSessionDetail> = {}): ImportSessionDetail {
  return {
    session_id: "sess-1", source: "shopify", source_store: "demo.myshopify.com", status: "completed",
    jobs: [{ job_type: "products", status: "completed", total_rows: 2, success_rows: 2, failed_rows: 0 }],
    reconciliation: {
      completed: true, total_errors: 0,
      order_totals: { count: 1, total_amount: 100, paid_amount: 100, currency: "USD", currency_count: 1 },
      mappings: [
        { source_type: "product", local_table: "products", count: 2 }, { source_type: "variant", local_table: "variants", count: 4 },
        { source_type: "customer", local_table: "customers", count: 3 }, { source_type: "order", local_table: "orders", count: 1 },
        { source_type: "order_item", local_table: "order_items", count: 2 },
      ],
      errors_by_code: [],
    },
    started_at: "2026-01-01T00:00:00Z", ...overrides,
  };
}

beforeEach(() => {
  vi.stubEnv("TRADINGWEB_API_URL", "https://tw.test/");
  vi.stubEnv("TRADINGWEB_IMPORT_TOKEN", "tok-123");
  vi.stubEnv("SHOPIFY_SOURCE_STORE", "demo.myshopify.com");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("tradingweb-client HTTP boundary", () => {
  it.each([
    ["TRADINGWEB_API_URL", "TRADINGWEB_API_URL is required"],
    ["TRADINGWEB_IMPORT_TOKEN", "TRADINGWEB_IMPORT_TOKEN is required"],
    ["SHOPIFY_SOURCE_STORE", "SHOPIFY_SOURCE_STORE is required"],
  ])("fails when %s is missing", (key, message) => { vi.stubEnv(key, ""); expect(() => getTradingWebConfig()).toThrow(message); });

  it("strips trailing slash and sends auth headers, validated ids, and envelopes", async () => {
    expect(getTradingWebConfig().baseUrl).toBe("https://tw.test");
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/admin/import/sessions")) return new Response(JSON.stringify({ session_id: "sess_1", created_at: "now" }));
      if (url.includes("/admin/import/products?")) return new Response(JSON.stringify({ ok: true, job_type: "products", total: 1, success: 1, failed: 0, errors: [] }));
      if (url.includes("/admin/import/validate")) return new Response(JSON.stringify({ ok: true, job_type: "orders", total: 0, success: 0, failed: 0, errors: [] }));
      return new Response(JSON.stringify({ data: [], total: 0 }));
    });
    vi.stubGlobal("fetch", fetchMock);

    const imported = await importEnvelope("products", [{ id: 1 }]);
    expect(imported.sessionId).toBe("sess_1");
    expect(fetchMock).toHaveBeenNthCalledWith(1, "https://tw.test/admin/import/sessions", expect.objectContaining({
      method: "POST", cache: "no-store", headers: { Authorization: "Bearer tok-123", "Content-Type": "application/json" },
    }));
    expect(fetchMock.mock.calls[1][0]).toBe("https://tw.test/admin/import/products?session_id=sess_1");
    await validateImportEnvelope("orders", { source: "shopify", source_store: "demo.myshopify.com", schema_version: "1", records: [] });
    expect(fetchMock.mock.calls[2][0]).toBe("https://tw.test/admin/import/validate?type=orders&check_references=true");
    await listImportSessions();
    expect(fetchMock.mock.calls[3][0]).toBe("https://tw.test/admin/import/sessions?source=shopify&source_store=demo.myshopify.com&pageSize=50");
    await getImportSession("sess-valid-2");
    expect(fetchMock.mock.calls[4][0]).toBe("https://tw.test/admin/import/sessions/sess-valid-2");
    await expect(getImportSession("id/with space")).rejects.toThrow(/Invalid migration_id/);
  });

  it.each([
    [400, JSON.stringify({ error: "bad payload" }), "bad payload"],
    [401, JSON.stringify({ error: "unauthorized" }), "unauthorized"],
    [500, "upstream gateway crash", "upstream gateway crash"],
    [502, "", "TradingWEB request failed with HTTP 502"],
  ])("surfaces HTTP %i error cleanly", async (status, body, expectedMessage) => {
    mockFetchOnce(status, body);
    await expect(createImportSession("products")).rejects.toThrow(expectedMessage);
  });
});
describe("validator reconciliation contracts", () => {
  it("rejects missing migrationId and missing reconciliation payload", async () => {
    await expect(validateMigration(undefined)).rejects.toThrow("migration_id is required");
    mockFetchOnce(200, JSON.stringify(makeSession({ reconciliation: undefined })));
    await expect(validateMigration("sess-1")).rejects.toThrow("did not return reconciliation data");
  });

  it.each([
    ["pass on clean reconciliation", {}, "pass"],
    ["warning on empty mappings", { reconciliation: { ...makeSession().reconciliation!, mappings: [] } }, "warning"],
    ["warning on multi-currency orders", { reconciliation: { ...makeSession().reconciliation!, order_totals: { count: 2, total_amount: 50, paid_amount: 50, currency: null, currency_count: 2 } } }, "warning"],
    ["fail on reconciliation errors", { reconciliation: { ...makeSession().reconciliation!, total_errors: 1 } }, "fail"],
    ["fail on job failed_rows", { jobs: [{ job_type: "orders", status: "completed", total_rows: 2, success_rows: 1, failed_rows: 1 }] }, "fail"],
    ["fail on failed session status", { status: "failed" }, "fail"],
  ] as Array<[string, Partial<ImportSessionDetail>, "pass" | "warning" | "fail"]>)("computes %s", async (_label, overrides, expectedOverall) => {
    mockFetchOnce(200, JSON.stringify(makeSession(overrides)));
    const result = await validateMigration("sess-1");
    expect(result.overall).toBe(expectedOverall);
    if (expectedOverall === "pass") expect(result.summary).toEqual({ products: 2, variants: 4, customers: 3, orders: 1, order_items: 2, inventory: 4 });
  });
});
