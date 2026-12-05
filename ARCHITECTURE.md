# ShopifyDataBridge architecture (one-page map)

A short map for someone about to change the code: how the layers depend on each other, the contract with
the TradingWEB import receiver, and the mistakes already made once. The boundary record is in
[DEVELOPMENT.md](DEVELOPMENT.md).

Checked against `main` on 2026-12-05.

## 1. Core module dependencies

Next.js app. DataBridge is a **sender**: it parses Shopify CSV exports and submits them to TradingWEB,
which owns every write. Arrows mean "imports" or "calls".

```mermaid
flowchart TB
  UI["src/app/admin + components/migration<br/>operator UI"] --> API
  API["src/app/api/migrate/* · api/admin/*"] --> AUTH["services/auth/auth-middleware.ts<br/>Supabase login + MIGRATION_ADMIN_EMAILS"]
  API --> MIG["services/migration/<br/>csv-importer, product/customer/order-importer,<br/>validator, contracts"]
  MIG --> CLIENT["services/migration/tradingweb-client.ts<br/>server-side Bearer TRADINGWEB_IMPORT_TOKEN"]
  CLIENT -->|"HTTPS"| TW[("TradingWEB<br/>/api/admin/import/*")]
  AUTH --> SB["storage/database/supabase-client.ts<br/>operator identity only"]
  MIG --> LIB["lib/<br/>migration-utils, security"]
```

| Part | Owns |
|---|---|
| [`services/migration/`](src/services/migration) | CSV parsing and sanitizing, mapping stable Shopify ids, building import envelopes |
| [`services/migration/tradingweb-client.ts`](src/services/migration/tradingweb-client.ts) | The only path to TradingWEB; the import token stays on the server |
| [`services/migration/contracts.ts`](src/services/migration/contracts.ts) | `ImportEnvelope<T>` and the product / customer / order record types |
| [`services/auth/auth-middleware.ts`](src/services/auth/auth-middleware.ts) | Operator login (Supabase) restricted to `MIGRATION_ADMIN_EMAILS`; empty list means migration is disabled |
| [`storage/database/`](src/storage/database) | Supabase client for operator identity only, never for business data |

## 2. Interface contracts

**Envelope** ([`contracts.ts`](src/services/migration/contracts.ts)):
`{ source: "shopify", source_store, schema_version, records: T[] }`, job types `products`, `customers`,
`orders`.

**TradingWEB calls** (relative to `TRADINGWEB_API_URL`):

| Call | Purpose |
|---|---|
| `POST /admin/import/sessions` | Open an import session; its `session_id` is the `migration_id` shown in the UI |
| `POST /admin/import/{products,customers,orders}?session_id=…` | Submit records |
| `POST /admin/import/validate?type=…` | Dry-run validation (`check_references` for orders) |
| `GET /admin/import/sessions/{id}`, `GET /admin/import/sessions?…` | Read progress and reconciliation back |

- Shopify ids are kept as source identities; TradingWEB stores them in `external_source_mappings` and uses
  them for retries and reference resolution.
- Orders must use the same `SHOPIFY_SOURCE_STORE` as the earlier product and customer imports, or their
  references will not resolve.
- Two credentials, never mixed: the Supabase session identifies the operator; `TRADINGWEB_IMPORT_TOKEN`
  authorizes the server-to-server call. The browser never sees the token, and there is no Supabase
  service-role key.

## 3. Pitfalls already hit

| What went wrong | Fix | Guard now |
|---|---|---|
| The first public version wrote to the target database itself and could escalate to a Supabase service role, making it a second business authority next to TradingWEB. | [#2](https://github.com/Jasonatafricanow/ShopifyDataBridge/pull/2): every write goes through the TradingWEB receiver; service role removed; explicit admin allowlist. | [`src/__tests__/migration-target-boundary.test.ts`](src/__tests__/migration-target-boundary.test.ts) fails if a migration file touches Supabase business tables |
| Any valid Supabase account could open the migration UI. | [#2](https://github.com/Jasonatafricanow/ShopifyDataBridge/pull/2): `MIGRATION_ADMIN_EMAILS`, fail closed when unset. | [`src/__tests__/migration-admin-auth.test.ts`](src/__tests__/migration-admin-auth.test.ts) |
| Next.js had two critical unauthenticated RCE advisories; an unused SDK pulled in vulnerable transitive packages. | [#3](https://github.com/Jasonatafricanow/ShopifyDataBridge/pull/3): Next 16.4.0, SDK removed; `pnpm audit --prod` clean when merged. | — |
| Production auth and migration utilities were only tested through mocks. | [#5](https://github.com/Jasonatafricanow/ShopifyDataBridge/pull/5) | [`src/__tests__/auth-middleware.test.ts`](src/__tests__/auth-middleware.test.ts), [`src/__tests__/migration-utils.test.ts`](src/__tests__/migration-utils.test.ts) |

## 4. Rules a change must keep

- DataBridge never writes TradingWEB data directly; validation, idempotency and transactions stay in
  TradingWEB.
- The import token is server-side only.
- Reconciliation is read back from TradingWEB sessions, not from a second copy of the data.
- `package.json` still carries dependencies from the original scaffold; remove them only after checking
  the active UI and build paths.
