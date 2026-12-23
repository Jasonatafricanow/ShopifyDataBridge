# ShopifyDataBridge — Migration Specification, Auth & Architecture Correction

> Detailed authentication setup, supported import paths, target-side validation contract, architecture correction history, and bounded-completeness notes moved from [README.md](../README.md).

---

## 1. Runtime Path

```mermaid
flowchart LR
  CSV["Shopify CSV"] --> P["parse / sanitize"]
  P --> M["map stable Shopify<br/>source IDs"]
  M --> S["create TradingWEB<br/>import session"]
  S --> POST["POST standard<br/>import envelope"]
  subgraph TW["TradingWEB (owns every write)"]
    direction LR
    V["validation"] --> I["idempotent receiver"] --> TX["transaction"] --> DB[("TradingWEB database")]
  end
  POST --> V
```

Products, variants, customers, orders, addresses, and line items preserve their Shopify IDs as source identities whenever provided. TradingWEB records those identities in `external_source_mappings` for idempotent retries and cross-entity reference resolution.

---

## 2. Two-Credential Authentication Model

DataBridge never uses a Supabase service-role key for migration:

1. **Operator UI identity (Supabase + explicit email allowlist)**: Supabase proves who opened the migration UI, and the account email must appear in `MIGRATION_ADMIN_EMAILS`.
2. **Server-side write token (TradingWEB)**: Writes use `TRADINGWEB_IMPORT_TOKEN` strictly server-side; the browser never sees this token.

Required environment variables:

```env
# DataBridge login identity only
COZE_SUPABASE_URL=https://...
COZE_SUPABASE_ANON_KEY=...
MIGRATION_ADMIN_EMAILS=admin@example.com,operator@example.com

# TradingWEB import receiver
TRADINGWEB_API_URL=https://tradingweb.example.com/api
TRADINGWEB_IMPORT_TOKEN=<active TradingWEB admin/operator bearer token>
SHOPIFY_SOURCE_STORE=my-shop.myshopify.com
```

---

## 3. Supported Imports & Reconciliation

- Products + variants + images + inventory quantities
- Customers + addresses
- Historical orders + line items (uses the same `SHOPIFY_SOURCE_STORE` namespace as earlier product/customer imports so TradingWEB resolves references cleanly)

DataBridge performs CSV parsing and input sanitization before submission; TradingWEB owns schema validation, reference checks, idempotency, and transactions. Migration logs and reconciliation are read directly back from TradingWEB import sessions (`migration_id` in the UI equals TradingWEB's `session_id`).

---

## 4. Architecture Correction & Bounded Completeness

An earlier prototype carried direct target-database ownership. Audit repair `fix: route migrations through the TradingWEB receiver (#2)` removed service-role escalation and direct target writes, adding regression tests that block direct target-table writes from ever re-entering the codebase and enforce migration-admin allowlisting.

DataBridge is deliberately compact because it owns only the **sender contract** (CSV parsing/sanitization, stable Shopify identity mapping, session/envelope submission, operator auth, and reconciliation display) while TradingWEB remains the single business authority.
