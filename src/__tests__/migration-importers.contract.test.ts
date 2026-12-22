import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { finishProgress, getProgress, groupRows, parseCsvRows, setRunningProgress } from "@/services/migration/csv-importer";
import { importCustomers } from "@/services/migration/customer-importer";
import { importOrders } from "@/services/migration/order-importer";
import { importProducts } from "@/services/migration/product-importer";
import type { ImportBatchResult, ImportCustomerRecord, ImportEnvelope, ImportOrderRecord, ImportProductRecord } from "@/services/migration/contracts";

const csvFile = (content: string, name = "data.csv") => new File([content], name, { type: "text/csv" });
const jsonRes = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

function stubTradingWebFetch(resultOverride: Partial<ImportBatchResult> = {}) {
  const calls: Array<{ url: string; body: unknown }> = [];
  vi.stubGlobal("fetch", vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, body });
    if (url.endsWith("/admin/import/sessions")) return jsonRes({ session_id: "sess-100", created_at: "2026-01-01T00:00:00Z" });
    const total = (body as ImportEnvelope<unknown>).records.length;
    const jobType = (url.match(/\/admin\/import\/(products|customers|orders)/)?.[1] ?? "orders") as ImportBatchResult["job_type"];
    return jsonRes({ ok: true, session_id: "sess-100", job_type: jobType, total, success: total, failed: 0, errors: [], ...resultOverride });
  }));
  return calls;
}

beforeEach(() => {
  vi.stubEnv("TRADINGWEB_API_URL", "https://tw.test");
  vi.stubEnv("TRADINGWEB_IMPORT_TOKEN", "tw-secret");
  vi.stubEnv("SHOPIFY_SOURCE_STORE", "demo.myshopify.com");
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
describe("csv-importer primitives", () => {
  it.each([
    ["standard", "Handle,Title\nhat,Sun Hat\n", [{ Handle: "hat", Title: "Sun Hat" }]],
    ["quoted comma & newline", 'Handle,Title\nhat,"Hat, ""Warm""\nEdition"\n', [{ Handle: "hat", Title: 'Hat, "Warm"\nEdition' }]],
    ["UTF-8 BOM", "\uFEFFHandle,Title\ncap,Cap\n", [{ Handle: "cap", Title: "Cap" }]],
  ])("parses %s CSV accurately", async (_label, raw, expected) => {
    await expect(parseCsvRows(csvFile(raw))).resolves.toEqual(expected);
  });

  it("throws on malformed CSV, groups trimmed keys, and caps finishProgress errors", async () => {
    await expect(parseCsvRows(csvFile('Handle,Title\nhat,"Unclosed'))).rejects.toThrow(/CSV parse failed:/);
    expect(groupRows([{ k: " a " }, { k: "  " }, { k: "a" }, { k: "b" }], (r) => r.k)).toEqual([
      ["a", [{ k: " a " }, { k: "a" }]], ["b", [{ k: "b" }]],
    ]);
    setRunningProgress("prog-1", "products", 120);
    expect(getProgress("prog-1")).toMatchObject({ status: "running", total: 120 });
    const manyErrors = Array.from({ length: 105 }, (_, i) => ({ record_index: i, code: "BAD", message: `err-${i}` }));
    const res = finishProgress("prog-1", "products", { ok: false, job_type: "products", total: 120, success: 15, failed: 105, errors: manyErrors });
    expect(res).toMatchObject({ migration_id: "prog-1", failed: 105 });
    expect(res.errors).toHaveLength(20);
    expect(res.errors[0]).toEqual({ row: 1, message: "err-0" });
    expect(getProgress("prog-1")).toMatchObject({ status: "failed" });
    expect(getProgress("prog-1")?.errors).toHaveLength(100);
  });
});

describe("Shopify CSV importers -> ImportEnvelope contracts", () => {
  it("maps multi-variant Shopify products with sanitization, image allowlist, and status", async () => {
    const calls = stubTradingWebFetch();
    const csv = [
      "ID,Handle,Title,Body (HTML),Vendor,Type,Tags,Published,Option1 Name,Option1 Value,Variant ID,Variant SKU,Variant Price,Variant Grams,Variant Inventory Qty,Image Src,Image Alt Text,Image Position,SEO Title",
      'p1,linen-shirt,=Shirt,"<script>x()</script><p onclick=""bad()"">Soft</p>",Acme,Apparel,"summer, linen, summer",false,Size,S,v1,SKU-S,29.99,500,10,https://cdn.shopify.com/a.jpg,Front,1,SEO Shirt',
      ",linen-shirt,,,,,,false,Size,M,,SKU-M,34.99,600,4,https://evil.test/x.jpg,Bad,2,",
      ",linen-shirt,,,,,,false,Size,L,,,,0,0,https://cdn.shopify.com/a.jpg,Dup,3,",
    ].join("\n");

    const result = await importProducts(csvFile(csv, "products.csv"));
    expect(result).toEqual({ migration_id: "sess-100", type: "products", total: 1, success: 1, failed: 0, errors: [] });
    const envelope = calls[1].body as ImportEnvelope<ImportProductRecord>;
    expect(envelope).toMatchObject({ source: "shopify", source_store: "demo.myshopify.com", schema_version: "1" });
    expect(envelope.records).toHaveLength(1);
    const [product] = envelope.records;
    expect(product).toMatchObject({
      source_id: "p1", title: "'=Shirt", description: "<p>Soft</p>", vendor: "Acme", type: "physical",
      category: "Apparel", tags: ["summer", "linen"], status: "draft",
      legacy_paths: ["/products/linen-shirt"], seo: { meta_title: "SEO Shirt", meta_description: null },
      images: [{ url: "https://cdn.shopify.com/a.jpg", alt: "Front", position: 1 }],
      variants: [
        expect.objectContaining({ source_id: "v1", sku: "SKU-S", options: { Size: "S" }, price: "29.99", weight: "0.5", weight_unit: "kg", image: "https://cdn.shopify.com/a.jpg", is_default: true, inventory_quantity: 10 }),
        expect.objectContaining({ source_id: "SKU-M", options: { Size: "M" }, image: null, is_default: false, inventory_quantity: 4 }),
        expect.objectContaining({ source_id: "p1:variant:2", options: { Size: "L" }, price: "0", is_default: false }),
      ],
    });
  });

  it("maps Shopify customers and rejects rows without email", async () => {
    const calls = stubTradingWebFetch();
    const csv = [
      "ID,Email,First Name,Last Name,Phone,Accepts Marketing,Tags,Address1,City,Country Code,Total Spent,Orders Count,Note",
      'c1," Alice@Example.COM ",Alice,=Smith,+123,yes,"vip, vip",123 Main,Austin,US,199.50,3,Regular',
      ",bob@example.com,Bob,Lee,,no,,Only Street,,US,0,0,",
    ].join("\n");

    const result = await importCustomers(csvFile(csv, "customers.csv"));
    expect(result).toMatchObject({ migration_id: "sess-100", type: "customers", total: 2, success: 2 });
    const envelope = calls[1].body as ImportEnvelope<ImportCustomerRecord>;
    expect(envelope.records).toEqual([
      expect.objectContaining({
        source_id: "c1", email: "alice@example.com", first_name: "Alice", last_name: "'=Smith",
        phone: "'+123", accepts_marketing: true, tags: ["vip"], total_spent: "199.50", orders_count: 3, note: "Regular",
        addresses: [expect.objectContaining({ address1: "123 Main", city: "Austin", country_code: "US", is_default: true })],
      }),
      expect.objectContaining({ source_id: "bob@example.com", email: "bob@example.com", accepts_marketing: false, addresses: [] }),
    ]);
    await expect(importCustomers(csvFile("Email,First Name\n,NoEmail\n"))).rejects.toThrow("Customer row 1 is missing email");
  });

  it("maps multi-line Shopify orders and rejects line items missing title", async () => {
    const calls = stubTradingWebFetch();
    const csv = [
      "Order ID,Name,Customer ID,Email,Financial Status,Fulfillment Status,Currency,Total,Subtotal,Shipping,Taxes,Discount Code,Discount Amount,Shipping Address1,Shipping City,Lineitem name,Lineitem sku,Lineitem quantity,Lineitem price,Created at",
      'o1,#1001,c1,Alice@Example.com,paid,fulfilled,USD,110.00,100.00,5.00,5.00,"SAVE10, SAVE10",10.00,123 Main,Austin,Linen Shirt,SKU-S,2,50.00,2026-01-01T10:00:00Z',
      "o1,#1001,,,,,,,,,,,,123 Main,Austin,Wool Hat,SKU-H,1,10.00,",
    ].join("\n");

    const result = await importOrders(csvFile(csv, "orders.csv"));
    expect(result).toMatchObject({ migration_id: "sess-100", type: "orders", total: 1, success: 1 });
    const envelope = calls[1].body as ImportEnvelope<ImportOrderRecord>;
    expect(envelope.records).toEqual([
      expect.objectContaining({
        source_id: "o1", order_number: "#1001", customer_source_id: "c1", email: "alice@example.com",
        financial_status: "paid", fulfillment_status: "fulfilled", currency: "USD", total_price: "110.00",
        discount_codes: ["SAVE10"], billing_address: null, created_at: "2026-01-01T10:00:00Z",
        shipping_address: expect.objectContaining({ address1: "123 Main", city: "Austin" }),
        line_items: [
          expect.objectContaining({ title: "Linen Shirt", sku: "SKU-S", quantity: 2, price: "50.00" }),
          expect.objectContaining({ title: "Wool Hat", sku: "SKU-H", quantity: 1, price: "10.00" }),
        ],
      }),
    ]);
    await expect(importOrders(csvFile("Order ID,Lineitem name\no2,\n"))).rejects.toThrow("Order o2 has a line item without a title");
  });
});
