# AGENTS.md — ShopifyDataBridge

## Untrusted Boundaries (Parse & Validate Here Only)
- **Shopify CSV uploads**: `src/services/migration/csv-importer.ts`, `src/services/migration/validator.ts`, `src/lib/security.ts` (allowlist HTML/CSV sanitization).
- **HTTP API & TradingWEB responses**: `src/app/api/**` and `src/services/migration/tradingweb-client.ts`.
- **Auth tokens/cookies & browser storage**: `src/services/auth/auth-middleware.ts`, `src/lib/client-auth.ts`.
- DataBridge is a **sender only** — never write directly to any business database; TradingWEB owns persistence, validation, transactions, and idempotency.

## Single Sources of Truth (SSOT)
- Import envelope & record contracts: `src/services/migration/contracts.ts`.
- TradingWEB transport (only caller; `TRADINGWEB_IMPORT_TOKEN` server-only): `src/services/migration/tradingweb-client.ts`.
- Admin auth allowlist (`MIGRATION_ADMIN_EMAILS`, fail-closed when unset): `src/services/auth/auth-middleware.ts`.

## Strict Supabase Isolation
- `@supabase/supabase-js` is **strictly forbidden** across `src/**` except `src/storage/database/supabase-client.ts` (enforced by ESLint `no-restricted-imports`).
- `@/storage/database/supabase-client` is restricted to `src/services/auth/auth-middleware.ts` for operator identity (`auth.getUser`) only — never `.from()`, `.rpc()`, or service-role keys.

## Testing & Density Law
- Write black-box contract tests (`src/__tests__/*.contract.test.ts`) locking external CSV/HTTP I/O; never mock internal domain modules or weaken assertions.
- **Bugfix / refactor PRs**: scrutinize Net LOC (prefer net deletion); strip redundant wrappers and core-domain try-catch armor.
- **New features**: keep abstraction layers minimal, fail closed at boundaries, zero `any`, zero empty/useless `catch`, zero ESLint warnings, and zero Knip dead-code regressions.
- Verify before committing: `pnpm validate && pnpm knip:check && pnpm test && pnpm build`.
