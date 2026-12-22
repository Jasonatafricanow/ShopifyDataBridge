# ShopifyDataBridge

[![CI](https://github.com/Jasonatafricanow/ShopifyDataBridge/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Jasonatafricanow/ShopifyDataBridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![TypeScript](https://img.shields.io/badge/TypeScript-Next.js-3178C6?logo=typescript&logoColor=white)
![Role](https://img.shields.io/badge/role-migration%20sender-555)

**Moves a Shopify store into TradingWEB from CSV exports, without ever writing TradingWEB's database itself.**

- **The receiver owns every write.** DataBridge parses and submits standard import envelopes; TradingWEB validates, writes in a transaction, and reports reconciliation back.
- **Retry-safe by identity.** Products, variants, customers and orders keep their Shopify IDs as source identities, so re-running an import resolves to the same records.
- **Two separate credentials.** Supabase only proves who the operator is (and they must be an allow-listed migration admin); the TradingWEB import token stays server-side.

```bash
pnpm install
pnpm dev
```

---

ShopifyDataBridge converts Shopify CSV exports into TradingWEB's import
contract. It does not write TradingWEB database tables directly.

One-page architecture map (module dependencies, interface contracts, pitfalls already hit): [ARCHITECTURE.md](ARCHITECTURE.md).

## Runtime path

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

Products, variants, customers, orders, addresses and line items keep their
Shopify IDs as source identities whenever the export provides them. TradingWEB
uses those identities in `external_source_mappings` for retries and reference
resolution.

## Authentication

There are two separate credentials.

DataBridge uses Supabase only to verify the person opening the migration UI.
A valid Supabase account is not enough: the account email must also appear in
`MIGRATION_ADMIN_EMAILS`.

TradingWEB writes use a server-side bearer credential from
`TRADINGWEB_IMPORT_TOKEN`. The browser never receives this token.

Required environment:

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

DataBridge does not use a Supabase service-role key for migration.

## Imports

Supported sender paths:

- products + variants + images + inventory quantity;
- customers + addresses;
- historical orders + line items.

Order imports depend on the same `SHOPIFY_SOURCE_STORE` namespace used for the
earlier product/customer imports so TradingWEB can resolve source mappings.

Migration logs and reconciliation are read back from TradingWEB import
sessions. `migration_id` in the DataBridge UI is the TradingWEB
`session_id`.

## Validation

TradingWEB owns target-side validation. DataBridge performs CSV parsing and
input sanitization before submission; TradingWEB validates the envelope,
references and target constraints before accepting records.

After an import, DataBridge reads the TradingWEB session reconciliation result
rather than querying a second copy of the target database.

## Architecture correction

The first public version still carried a more direct migration shape. A later audit moved
target writes behind TradingWEB's import receiver and removed DataBridge's service-role
escalation/direct target-database ownership. Regression tests now prevent reintroducing
direct target writes and require explicit migration-administrator authorization.

This correction is visible in `fix: route migrations through the TradingWEB receiver (#2)`.

## Bounded completeness

DataBridge is intentionally smaller after the architecture correction because target-side
authority was removed from it.

It owns:

- Shopify CSV parsing and sanitization;
- preservation/mapping of stable Shopify source identities;
- creation/submission of TradingWEB import sessions/envelopes;
- operator authentication at the migration UI boundary;
- presentation of TradingWEB reconciliation results.

TradingWEB owns target schema validation, reference resolution, idempotency, transactions
and final database mutation. Re-implementing those responsibilities inside DataBridge
would increase code size by recreating a second business authority—the failure mode the
current architecture explicitly removed.

The repository should therefore be evaluated on whether the sender contract is complete and
whether tests prevent target-write authority from leaking back in.

## Verification

```bash
pnpm install --frozen-lockfile
pnpm validate
pnpm test
```

CI runs the same TypeScript/lint/test gates on `main` and pull requests.

## Run

```bash
pnpm install
pnpm dev
```

## Scope

This is a Shopify-to-TradingWEB migration adapter, not a general ETL platform.
TradingWEB remains the owner of target schemas, transactions, idempotency and
business data.

## Stack

Next.js · React · TypeScript · PapaParse · Supabase Auth · Vitest
