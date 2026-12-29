import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const authMocks = vi.hoisted(() => ({
  getUser: vi.fn(),
  client: vi.fn(),
}));

vi.mock("@/storage/database/supabase-client", () => ({
  getSupabaseClient: authMocks.client,
}));

import nextConfig, { SECURITY_HEADERS } from "../../next.config";
import {
  authFetchOptions,
  authHeaders,
  clearAuthToken,
  readAuthToken,
  setAuthToken,
} from "@/lib/client-auth";
import {
  CsvValidationError,
  MAX_CSV_FILE_BYTES,
  parseCsvRows,
  validateCsvFile,
} from "@/services/migration/csv-importer";
import {
  clearProgressStore,
  getProgress,
  getProgressStoreSize,
  MAX_PROGRESS_ENTRIES,
  PROGRESS_TTL_MS,
  setProgress,
} from "@/services/migration/progress";
import {
  getImportSession,
  getTradingWebConfig,
  sendImportEnvelope,
  validateTradingWebUrl,
} from "@/services/migration/tradingweb-client";
import { importProducts } from "@/services/migration/product-importer";
import { importCustomers } from "@/services/migration/customer-importer";
import { importOrders } from "@/services/migration/order-importer";
import { POST as validatePost } from "@/app/api/migrate/validate/route";
import {
  GET as customersGet,
  POST as customersPost,
} from "@/app/api/migrate/customers/route";
import {
  GET as ordersGet,
  POST as ordersPost,
} from "@/app/api/migrate/orders/route";
import {
  GET as productsGet,
  POST as productsPost,
} from "@/app/api/migrate/products/route";
import { GET as progressGet } from "@/app/api/admin/migration/progress/route";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearAuthToken();
  clearProgressStore();
  authMocks.client.mockReturnValue({ auth: { getUser: authMocks.getUser } });
  authMocks.getUser.mockResolvedValue({
    data: {
      user: {
        id: "admin-1",
        email: "admin@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      },
    },
    error: null,
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  clearAuthToken();
  clearProgressStore();
});

describe("P2-44 security headers, dev origins, CSS imports, and client auth", () => {
  it("configures defensive HTTP security headers and removes wildcard allowedDevOrigins", async () => {
    expect(nextConfig.allowedDevOrigins).toBeUndefined();
    expect(typeof nextConfig.headers).toBe("function");

    const rules = await nextConfig.headers!();
    expect(rules.length).toBeGreaterThan(0);
    const headerMap = new Map(
      rules[0].headers.map((h) => [h.key, h.value]),
    );

    expect(headerMap.get("Content-Security-Policy")).toContain("default-src 'self'");
    expect(headerMap.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(headerMap.get("X-Frame-Options")).toBe("DENY");
    expect(headerMap.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headerMap.get("Referrer-Policy")).toBe("no-referrer");
    expect(headerMap.get("Strict-Transport-Security")).toContain("max-age=");
    expect(SECURITY_HEADERS.length).toBeGreaterThanOrEqual(5);
  });

  it("removes external fonts.googleapis.cn import from globals.css and avoids localStorage JWT guidance", () => {
    const globalsCss = readFileSync(
      resolve(process.cwd(), "src/app/globals.css"),
      "utf8",
    );
    expect(globalsCss).not.toContain("fonts.googleapis.cn");

    const migrationPage = readFileSync(
      resolve(process.cwd(), "src/app/admin/migration/page.tsx"),
      "utf8",
    );
    expect(migrationPage).not.toContain("localStorage");
  });

  it("prefers in-memory and sessionStorage tokens without writing to localStorage", () => {
    const sessionStorage = createMemoryStorage();
    const localStorage = createMemoryStorage();
    vi.stubGlobal("window", { sessionStorage, localStorage });

    // Ignores manual raw JWT placed in localStorage.moveshopify.authToken
    localStorage.setItem("moveshopify.authToken", "stale-local-jwt");
    expect(readAuthToken()).toBeNull();

    // Reads Supabase session entry as backward-compatible fallback
    localStorage.setItem(
      "sb-demo-auth-token",
      JSON.stringify({ access_token: "sb-local-jwt" }),
    );
    expect(readAuthToken()).toBe("sb-local-jwt");

    // Prefers sessionStorage over localStorage
    sessionStorage.setItem("moveshopify.authToken", "session-jwt");
    expect(readAuthToken()).toBe("session-jwt");

    // Prefers in-memory token over sessionStorage and never touches localStorage
    setAuthToken("memory-jwt");
    expect(readAuthToken()).toBe("memory-jwt");
    expect(authHeaders()).toEqual({ Authorization: "Bearer memory-jwt" });
    expect(sessionStorage.getItem("moveshopify.authToken")).toBeNull();
    expect(localStorage.getItem("moveshopify.authToken")).toBe("stale-local-jwt");

    const fetchOpts = authFetchOptions({ "Content-Type": "application/json" });
    expect(fetchOpts.credentials).toBe("same-origin");
    const hdrs = new Headers(fetchOpts.headers);
    expect(hdrs.get("Authorization")).toBe("Bearer memory-jwt");
    expect(hdrs.get("Content-Type")).toBe("application/json");

    clearAuthToken();
    expect(readAuthToken()).toBe("sb-local-jwt");
  });
});

describe("P3 TradingWEB client hardening", () => {
  it("requires https: for non-localhost TRADINGWEB_API_URL and allows localhost http:", () => {
    expect(validateTradingWebUrl("https://tradingweb.example.com/api/")).toBe(
      "https://tradingweb.example.com/api",
    );
    expect(validateTradingWebUrl("http://localhost:3000/api")).toBe(
      "http://localhost:3000/api",
    );
    expect(validateTradingWebUrl("http://127.0.0.1:8080/api")).toBe(
      "http://127.0.0.1:8080/api",
    );
    expect(validateTradingWebUrl("http://[::1]:8080/api")).toBe(
      "http://[::1]:8080/api",
    );

    expect(() =>
      validateTradingWebUrl("http://tradingweb.example.com/api"),
    ).toThrow(/https:/i);
    expect(() =>
      validateTradingWebUrl("http://localhost.evil.test/api"),
    ).toThrow(/https:/i);
    expect(() =>
      validateTradingWebUrl("ftp://tradingweb.example.com/api"),
    ).toThrow(/https:/i);
    expect(() =>
      validateTradingWebUrl("https://user:pass@tradingweb.example.com/api"),
    ).toThrow(/credentials/i);

    vi.stubEnv("TRADINGWEB_API_URL", "http://tradingweb.example.com/api");
    vi.stubEnv("TRADINGWEB_IMPORT_TOKEN", "secret-token");
    vi.stubEnv("SHOPIFY_SOURCE_STORE", "shop.myshopify.com");
    expect(() => getTradingWebConfig()).toThrow(/https:/i);
  });

  it("rejects traversal migration_id in client calls before sending HTTP requests", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const config = {
      baseUrl: "https://tradingweb.example.com/api",
      token: "tok",
      sourceStore: "shop.myshopify.com",
    };

    for (const badId of [".", "..", "../admin", "a/b", "sess?x=1"]) {
      await expect(getImportSession(badId, config)).rejects.toThrow(
        /Invalid migration_id/i,
      );
      await expect(
        sendImportEnvelope(
          "products",
          badId,
          {
            source: "shopify",
            source_store: "shop.myshopify.com",
            schema_version: "1",
            records: [],
          },
          config,
        ),
      ).rejects.toThrow(/Invalid migration_id/i);
    }
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("aborts stalled TradingWEB requests via AbortController timeout", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              reject(init.signal?.reason ?? new Error("Aborted"));
            });
          }),
      ),
    );

    await expect(
      getImportSession("sess-timeout-1", {
        baseUrl: "https://tradingweb.example.com/api",
        token: "tok",
        sourceStore: "shop.myshopify.com",
        timeoutMs: 25,
      }),
    ).rejects.toThrow(/timed out/i);
  });

  it("extracts readable code and message from structured TradingWEB AppError payloads instead of [object Object]", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            error: {
              code: "VALIDATION_ERROR",
              message: "import session not found: sess-missing",
              retryable: false,
            },
          }),
          { status: 400, headers: { "Content-Type": "application/json" } },
        ),
      ),
    );

    const err = await getImportSession("sess-missing", {
      baseUrl: "https://tradingweb.example.com/api",
      token: "tok",
      sourceStore: "shop.myshopify.com",
    }).catch((caught: unknown) => caught);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe(
      "[VALIDATION_ERROR] import session not found: sess-missing",
    );
    expect((err as Error).message).not.toContain("[object Object]");
  });
});

describe("P3 CSV limits, importer formula neutralization, progress bounds, and route validation", () => {
  it("validates File instance, size limit, and row count limit", async () => {
    expect(() => validateCsvFile("not-a-file")).toThrow(CsvValidationError);
    expect(() => validateCsvFile(null)).toThrow(CsvValidationError);
    expect(() => validateCsvFile(new File([], "empty.csv"))).toThrow(
      CsvValidationError,
    );

    const oversized = {
      size: MAX_CSV_FILE_BYTES + 1,
    };
    Object.setPrototypeOf(oversized, File.prototype);
    expect(() => validateCsvFile(oversized)).toThrow(/exceeds maximum size/i);

    const smallFile = new File(["a,b\n1,2\n3,4\n5,6\n"], "rows.csv", {
      type: "text/csv",
    });
    await expect(parseCsvRows(smallFile, { maxRows: 2 })).rejects.toMatchObject(
      {
        statusCode: 413,
      },
    );
    await expect(
      parseCsvRows(smallFile, { maxBytes: 5 }),
    ).rejects.toMatchObject({
      statusCode: 413,
    });
  });

  it("neutralizes multi-tag/code CSV formulas and XSS in product, customer, and order importers", async () => {
    vi.stubEnv("TRADINGWEB_API_URL", "https://tradingweb.example.com/api");
    vi.stubEnv("TRADINGWEB_IMPORT_TOKEN", "server-token");
    vi.stubEnv("SHOPIFY_SOURCE_STORE", "demo.myshopify.com");

    const submittedPayloads: unknown[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url.endsWith("/admin/import/sessions")) {
          return new Response(
            JSON.stringify({
              session_id: "550e8400-e29b-41d4-a716-446655440000",
              created_at: "2026-01-01T00:00:00Z",
            }),
            { status: 200 },
          );
        }
        submittedPayloads.push(JSON.parse(String(init?.body ?? "{}")));
        return new Response(
          JSON.stringify({
            ok: true,
            job_type: "products",
            total: 1,
            success: 1,
            failed: 0,
            errors: [],
          }),
          { status: 200 },
        );
      }),
    );

    const productCsv = new File(
      [
        'Handle,Title,Body (HTML),Tags,Variant Price\nshirt,Shirt,"<img/onerror=alert(1) src=https://cdn.shopify.com/a.png><scr<script>ipt>x</scr</script>ipt>","cotton, =CMD()|calc, +1+1",19.99\n',
      ],
      "products.csv",
      { type: "text/csv" },
    );
    await importProducts(productCsv);

    const customerCsv = new File(
      [
        'ID,Email,First Name,Tags\nc1,=cmd()@evil.test,Alice,"vip, =HYPERLINK(""https://evil.test""), -2+3"\n',
      ],
      "customers.csv",
      { type: "text/csv" },
    );
    await importCustomers(customerCsv);

    const orderCsv = new File(
      [
        'Order ID,Name,Email,Discount Codes,Lineitem name,Lineitem quantity,Lineitem price,Total\no1,#1001,+evil@evil.test,"SAVE10, =1+1, @SUM(A1)",Shirt,1,19.99,19.99\n',
      ],
      "orders.csv",
      { type: "text/csv" },
    );
    await importOrders(orderCsv);

    const productEnvelope = submittedPayloads[0] as {
      records: Array<{ description: string; tags: string[] }>;
    };
    expect(productEnvelope.records[0].tags).toEqual([
      "cotton",
      "'=CMD()|calc",
      "'+1+1",
    ]);
    expect(productEnvelope.records[0].description).not.toContain("onerror");
    expect(productEnvelope.records[0].description.toLowerCase()).not.toContain(
      "<script",
    );

    const customerEnvelope = submittedPayloads[1] as {
      records: Array<{ email: string; tags: string[] }>;
    };
    expect(customerEnvelope.records[0].email).toBe("'=cmd()@evil.test");
    expect(customerEnvelope.records[0].tags).toEqual([
      "vip",
      '\'=HYPERLINK("https://evil.test")',
      "'-2+3",
    ]);

    const orderEnvelope = submittedPayloads[2] as {
      records: Array<{ email: string; discount_codes: string[] }>;
    };
    expect(orderEnvelope.records[0].email).toBe("'+evil@evil.test");
    expect(orderEnvelope.records[0].discount_codes).toEqual([
      "SAVE10",
      "'=1+1",
      "'@SUM(A1)",
    ]);
  });

  it("bounds progressStore size and evicts expired entries", () => {
    expect(() =>
      setProgress("../bad", {
        type: "products",
        status: "running",
        total: 1,
        success: 0,
        failed: 0,
        errors: [],
      }),
    ).toThrow(/Invalid migration_id/i);
    expect(getProgress("../bad")).toBeUndefined();

    const baseTime = 1_700_000_000_000;
    for (let i = 0; i < MAX_PROGRESS_ENTRIES + 25; i++) {
      setProgress(
        `sess-${i}`,
        {
          type: "products",
          status: "completed",
          total: 1,
          success: 1,
          failed: 0,
          errors: [],
        },
        baseTime + i,
      );
    }

    expect(getProgressStoreSize()).toBe(MAX_PROGRESS_ENTRIES);
    expect(getProgress("sess-0", baseTime + MAX_PROGRESS_ENTRIES + 25)).toBeUndefined();
    expect(
      getProgress(`sess-${MAX_PROGRESS_ENTRIES + 24}`, baseTime + MAX_PROGRESS_ENTRIES + 25),
    ).toBeDefined();

    // TTL expiration
    expect(
      getProgress(
        `sess-${MAX_PROGRESS_ENTRIES + 24}`,
        baseTime + MAX_PROGRESS_ENTRIES + 24 + PROGRESS_TTL_MS + 1,
      ),
    ).toBeUndefined();
  });

  it("rejects invalid migration_id and non-File uploads at API route boundaries", async () => {
    vi.stubEnv("MIGRATION_ADMIN_EMAILS", "admin@example.com");

    const badValidateReq = new NextRequest(
      "https://app.test/api/migrate/validate",
      {
        method: "POST",
        headers: {
          authorization: "Bearer valid-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ migration_id: "../admin" }),
      },
    );
    const validateRes = await validatePost(badValidateReq);
    expect(validateRes.status).toBe(400);

    const badProgressReq = new NextRequest(
      "https://app.test/api/admin/migration/progress?id=..",
      {
        headers: { authorization: "Bearer valid-token" },
      },
    );
    const progressRes = await progressGet(badProgressReq);
    expect(progressRes.status).toBe(400);

    for (const [kind, getHandler, postHandler] of [
      ["products", productsGet, productsPost],
      ["customers", customersGet, customersPost],
      ["orders", ordersGet, ordersPost],
    ] as const) {
      const badGetReq = new NextRequest(
        `https://app.test/api/migrate/${kind}?id=foo/bar`,
        {
          headers: { authorization: "Bearer valid-token" },
        },
      );
      expect((await getHandler(badGetReq)).status).toBe(400);

      const form = new FormData();
      form.append("file", "not-a-file");
      const nonFileReq = new NextRequest(
        `https://app.test/api/migrate/${kind}`,
        {
          method: "POST",
          headers: { authorization: "Bearer valid-token" },
          body: form,
        },
      );
      expect((await postHandler(nonFileReq)).status).toBe(400);

      const oversizedForm = new FormData();
      oversizedForm.append(
        "file",
        new File(
          [new Uint8Array(MAX_CSV_FILE_BYTES + 1)],
          `${kind}-huge.csv`,
          { type: "text/csv" },
        ),
      );
      const oversizedReq = new NextRequest(
        `https://app.test/api/migrate/${kind}`,
        {
          method: "POST",
          headers: { authorization: "Bearer valid-token" },
          body: oversizedForm,
        },
      );
      expect((await postHandler(oversizedReq)).status).toBe(413);
    }
  });
});

describe("P3 README and CI workflow hygiene", () => {
  it("replaces live domain in README.md and restricts CI workflow permissions", () => {
    const readme = readFileSync(resolve(process.cwd(), "README.md"), "utf8");
    expect(readme).not.toContain("fjglobal.online");
    expect(readme).toContain("https://tradingweb.example.com/api");

    const ci = readFileSync(
      resolve(process.cwd(), ".github/workflows/ci.yml"),
      "utf8",
    );
    expect(ci).toMatch(/^permissions:\s*\n\s+contents:\s*read/m);
    expect(ci).toContain(
      "actions/checkout@11d5960a326750d5838078e36cf38b85af677262",
    );
    expect(ci).toContain(
      "pnpm/action-setup@f40ffcd9367d9f12939873eb1018b921a783ffaa",
    );
    expect(ci).toContain(
      "actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020",
    );
  });
});
