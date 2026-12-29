import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET as getDashboard } from "@/app/api/admin/dashboard/route";
import { GET as getMigrationLogs } from "@/app/api/admin/migration-logs/route";
import { GET as getAdminProgress } from "@/app/api/admin/migration/progress/route";
import { GET as getCustomersProgress, POST as postCustomers } from "@/app/api/migrate/customers/route";
import { GET as getOrdersProgress, POST as postOrders } from "@/app/api/migrate/orders/route";
import { GET as getProductsProgress, POST as postProducts } from "@/app/api/migrate/products/route";
import { POST as postValidate } from "@/app/api/migrate/validate/route";
import type { ImportSessionDetail } from "@/services/migration/contracts";

const SAMPLE_SESSION: ImportSessionDetail = {
  session_id: "sess-route-1", source: "shopify", source_store: "demo.myshopify.com", status: "completed",
  jobs: [{ job_type: "products", status: "completed", total_rows: 3, success_rows: 2, failed_rows: 1, errors: [{ record_index: 2, code: "BAD_SKU", message: "Duplicate SKU" }] }],
  reconciliation: {
    completed: true, total_errors: 0,
    order_totals: { count: 2, total_amount: 150, paid_amount: 150, currency: "USD", currency_count: 1 },
    mappings: [{ source_type: "product", local_table: "products", count: 2 }, { source_type: "variant", local_table: "variants", count: 3 }, { source_type: "customer", local_table: "customers", count: 1 }],
    errors_by_code: [],
  },
  started_at: "2026-01-01T00:00:00Z", finished_at: "2026-01-01T00:05:00Z",
};

const jsonRes = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const req = (path: string, init?: { method?: string; headers?: Record<string, string>; body?: BodyInit }) => new NextRequest(`http://localhost${path}`, init);
const AUTH = { authorization: "Bearer valid-token" };

function installBoundaryFetch(userEmail = "admin@example.com") {
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://supabase.test/auth/v1/user")) return jsonRes({ id: "u-1", email: userEmail, email_confirmed_at: "2026-01-01T00:00:00Z" });
    if (url === "https://tw.test/admin/import/sessions" && init?.method === "POST") return jsonRes({ session_id: "sess-route-1", created_at: "2026-01-01T00:00:00Z" });
    if (url.startsWith("https://tw.test/admin/import/sessions?")) return jsonRes({ data: [SAMPLE_SESSION], total: 1 });
    if (url.startsWith("https://tw.test/admin/import/sessions/")) return jsonRes(SAMPLE_SESSION);
    if (url.startsWith("https://tw.test/admin/import/")) {
      const { records } = JSON.parse(String(init?.body)) as { records: unknown[] };
      const jobType = url.match(/\/admin\/import\/(products|customers|orders)/)?.[1] ?? "orders";
      return jsonRes({ ok: true, session_id: "sess-route-1", job_type: jobType, total: records.length, success: records.length, failed: 0, errors: [] });
    }
    return jsonRes({ error: `unexpected ${url}` }, 404);
  }));
}

beforeEach(() => {
  vi.stubEnv("COZE_SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("COZE_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("MIGRATION_ADMIN_EMAILS", "admin@example.com");
  vi.stubEnv("TRADINGWEB_API_URL", "https://tw.test");
  vi.stubEnv("TRADINGWEB_IMPORT_TOKEN", "tw-secret");
  vi.stubEnv("SHOPIFY_SOURCE_STORE", "demo.myshopify.com");
  installBoundaryFetch();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("API routes auth guard & contracts", () => {
  it.each([
    ["POST /api/migrate/products", () => postProducts(req("/api/migrate/products", { method: "POST" }))],
    ["GET /api/migrate/products", () => getProductsProgress(req("/api/migrate/products?id=x"))],
    ["POST /api/migrate/customers", () => postCustomers(req("/api/migrate/customers", { method: "POST" }))],
    ["POST /api/migrate/orders", () => postOrders(req("/api/migrate/orders", { method: "POST" }))],
    ["POST /api/migrate/validate", () => postValidate(req("/api/migrate/validate", { method: "POST", body: "{}" }))],
    ["GET /api/admin/migration-logs", () => getMigrationLogs(req("/api/admin/migration-logs"))],
    ["GET /api/admin/migration/progress", () => getAdminProgress(req("/api/admin/migration/progress"))],
    ["GET /api/admin/dashboard", () => getDashboard(req("/api/admin/dashboard"))],
  ])("%s rejects unauthenticated requests with 401", async (_name, invoke) => { expect((await invoke()).status).toBe(401); });

  it("enforces admin allowlist (403) and fail-closed config (503) at route boundary", async () => {
    installBoundaryFetch("outsider@example.com");
    expect((await getDashboard(req("/api/admin/dashboard", { headers: AUTH }))).status).toBe(403);
    vi.stubEnv("MIGRATION_ADMIN_EMAILS", "");
    expect((await getDashboard(req("/api/admin/dashboard", { headers: AUTH }))).status).toBe(503);
  });

  it.each([
    ["products", postProducts, getProductsProgress, "Handle,Title\nhat,Hat\n"],
    ["customers", postCustomers, getCustomersProgress, "Email,First Name\na@b.com,Ann\n"],
    ["orders", postOrders, getOrdersProgress, "Order ID,Name,Lineitem name\no1,#1,Hat\n"],
  ] as const)("handles %s upload, missing file 400, and progress GET", async (kind, postHandler, getHandler, csv) => {
    expect((await postHandler(req(`/api/migrate/${kind}`, { method: "POST", headers: AUTH, body: new FormData() }))).status).toBe(400);
    const form = new FormData();
    form.append("file", new File([csv], `${kind}.csv`, { type: "text/csv" }));
    const imported = await postHandler(req(`/api/migrate/${kind}`, { method: "POST", headers: AUTH, body: form }));
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({ migration_id: "sess-route-1", type: kind, total: 1, success: 1, failed: 0, errors: [] });
    expect((await getHandler(req(`/api/migrate/${kind}`, { headers: AUTH }))).status).toBe(400);
    expect((await getHandler(req(`/api/migrate/${kind}?id=nope`, { headers: AUTH }))).status).toBe(404);
    const progress = await getHandler(req(`/api/migrate/${kind}?id=sess-route-1`, { headers: AUTH }));
    expect(progress.status).toBe(200);
    expect(await progress.json()).toMatchObject({ type: kind, status: "completed", total: 1, success: 1 });
  });

  it.each([
    ["customers missing email", postCustomers, "customers", "Email,First Name\n,NoEmail\n", /Customer row 1 is missing email/],
    ["orders missing line item title", postOrders, "orders", "Order ID,Name,Lineitem name\no1,#1,\n", /Order o1 has a line item without a title/],
    ["products missing title", postProducts, "products", "ID,Handle,Title\np1,,   \n", /Product p1 has no title/],
  ] as const)("returns HTTP 400 (not 500) on row-level CSV field validation failure: %s", async (_label, postHandler, kind, badCsv, expectedMsg) => {
    const form = new FormData();
    form.append("file", new File([badCsv], `${kind}.csv`, { type: "text/csv" }));
    const res = await postHandler(req(`/api/migrate/${kind}`, { method: "POST", headers: AUTH, body: form }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toMatch(expectedMsg);
  });

  it("validates sessions and serves admin progress, logs, and dashboard contracts", async () => {
    expect((await postValidate(req("/api/migrate/validate", { method: "POST", headers: AUTH, body: "{}" }))).status).toBe(400);
    const val = await postValidate(req("/api/migrate/validate", { method: "POST", headers: AUTH, body: JSON.stringify({ migration_id: "sess-route-1" }) }));
    expect(val.status).toBe(200);
    expect(await val.json()).toMatchObject({ overall: "fail", summary: { products: 2, variants: 3, customers: 1 } });

    expect(await (await getAdminProgress(req("/api/admin/migration/progress", { headers: AUTH }))).json()).toEqual({ data: [] });
    expect((await getAdminProgress(req("/api/admin/migration/progress?id=none", { headers: AUTH }))).status).toBe(404);
    expect(await (await getAdminProgress(req("/api/admin/migration/progress?id=sess-route-1", { headers: AUTH }))).json()).toMatchObject({ data: { status: "completed" } });

    const logsRes = await getMigrationLogs(req("/api/admin/migration-logs", { headers: AUTH }));
    expect(logsRes.status).toBe(200);
    expect(await logsRes.json()).toEqual({
      logs: [{
        id: "sess-route-1", migration_type: "products", status: "completed", source: "shopify",
        records_total: 3, records_success: 2, records_failed: 1, error_details: [{ row: 3, message: "Duplicate SKU" }],
        created_at: "2026-01-01T00:00:00Z", completed_at: "2026-01-01T00:05:00Z",
      }],
    });
    const dashRes = await getDashboard(req("/api/admin/dashboard", { headers: AUTH }));
    expect(dashRes.status).toBe(200);
    expect(await dashRes.json()).toEqual({
      stats: { products: 2, variants: 3, customers: 1, orders: 2, order_items: 0, inventory: 3, categories: 0, total_revenue: "150", import_sessions: 1 },
      recent_orders: [], low_stock: [],
    });
  });
});
