# ShopifyDataBridge

[![CI](https://github.com/Jasonatafricanow/ShopifyDataBridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/ShopifyDataBridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-Next.js-3178C6?logo=typescript&logoColor=white)
![Role](https://img.shields.io/badge/role-migration%20sender-555)

[LLM Reading Guide (`llms.txt`)](llms.txt)

**Migrate a Shopify store into [TradingWEB](https://github.com/Jasonatafricanow/TradingWEB) from CSV exports — retry-safe by Shopify source ID, without ever granting the migration tool direct write access to your live store database.**

<p align="center">
  <img src="docs/images/receiver-owned-migration.svg" width="880" alt="Direct DB migration script hazards vs ShopifyDataBridge receiver-owned idempotent import envelopes">
</p>

Most store-migration scripts connect straight to production tables with superuser keys — bypassing order/inventory validation and creating duplicate SKUs or broken foreign keys whenever a job retries. **ShopifyDataBridge** acts purely as an authenticated sender: it parses CSVs, preserves Shopify IDs, and lets TradingWEB own every transaction.

---

## Why ShopifyDataBridge

| Pain Point in Direct-DB Migration Scripts | What ShopifyDataBridge Enforces |
| :--- | :--- |
| **Bypassed business rules corrupt live tables** | **Receiver owns every write.** DataBridge posts standard import envelopes; TradingWEB validates schemas, writes inside transactions, and returns session reconciliation. |
| **Re-running a failed CSV creates duplicate rows** | **Retry-safe by Shopify identity.** Products, variants, customers, addresses, and orders keep their Shopify IDs so `external_source_mappings` resolves repeats idempotently. |
| **Single admin secret leaked to the browser** | **Two isolated credentials.** Supabase + `MIGRATION_ADMIN_EMAILS` verify the operator at the UI; `TRADINGWEB_IMPORT_TOKEN` stays strictly server-side (zero Supabase service-role keys). |
| **Regression creep reintroduces direct DB writes** | **Hardening test suite** actively guards against direct target-table writes, hardcoded domains, and missing admin allowlists. |

---

## 30-Second Quickstart

Configure your `.env.local` (full reference in [docs/MIGRATION_SPEC.md](docs/MIGRATION_SPEC.md)):

```env
COZE_SUPABASE_URL=https://...
COZE_SUPABASE_ANON_KEY=...
MIGRATION_ADMIN_EMAILS=admin@example.com
TRADINGWEB_API_URL=https://tradingweb.example.com/api
TRADINGWEB_IMPORT_TOKEN=<TradingWEB admin/operator bearer token>
SHOPIFY_SOURCE_STORE=my-shop.myshopify.com
```

Run locally or execute the CI validation & hardening suite:

```bash
pnpm install --frozen-lockfile
pnpm dev             # local migration UI
pnpm validate && pnpm test
```

---

## Honest Scope & Documentation

ShopifyDataBridge is a **purpose-built Shopify → TradingWEB sender** (products/variants/images/stock, customers/addresses, and historical orders/line items) — not a general-purpose ETL engine. TradingWEB owns target schemas, transactions, idempotency, and business truth.

| Document | Contents |
| :--- | :--- |
| [ARCHITECTURE.md](ARCHITECTURE.md) | One-page module map, receiver contract, and known pitfalls |
| [docs/MIGRATION_SPEC.md](docs/MIGRATION_SPEC.md) | Mermaid flow, two-credential auth model, import dependencies, audit architecture correction, and bounded completeness |

Next.js · React · TypeScript · PapaParse · Supabase Auth · Vitest · MIT License ([LICENSE](LICENSE))
