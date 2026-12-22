import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const SRC_ROOT = resolve(process.cwd(), "src");

const SUPABASE_AUTH_ALLOWLIST = new Set([
  "src/storage/database/supabase-client.ts",
  "src/services/auth/auth-middleware.ts",
]);

const ALLOWED_FROM_RECEIVERS = new Set([
  "Array",
  "Buffer",
  "Uint8Array",
  "Int8Array",
  "Uint16Array",
  "Int16Array",
  "Uint32Array",
  "Int32Array",
  "Float32Array",
  "Float64Array",
  "Uint8ClampedArray",
  "BigInt64Array",
  "BigUint64Array",
]);

function collectNonTestSourceFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__") continue;
      files.push(...collectNonTestSourceFiles(fullPath));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry.name)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry.name)) continue;
    files.push(relative(process.cwd(), fullPath).replace(/\\/g, "/"));
  }
  return files.sort();
}

function findDisallowedFromCalls(source: string): string[] {
  const withoutComments = source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/[^\n]*/g, " ");
  const matches: string[] = [];
  const pattern = /([A-Za-z_$][\w$]*|\)|])\s*\.\s*from\s*\(/g;
  for (const match of withoutComments.matchAll(pattern)) {
    const receiver = match[1];
    if (!ALLOWED_FROM_RECEIVERS.has(receiver)) {
      matches.push(match[0].trim());
    }
  }
  return matches;
}

describe("migration target boundary", () => {
  const allNonTestSrcFiles = collectNonTestSourceFiles(SRC_ROOT);

  it("scans all non-test TypeScript files under src/", () => {
    expect(allNonTestSrcFiles.length).toBeGreaterThan(20);
    expect(allNonTestSrcFiles).toContain("src/services/migration/csv-importer.ts");
    expect(allNonTestSrcFiles).toContain("src/services/auth/auth-middleware.ts");
    expect(allNonTestSrcFiles).toContain("src/storage/database/supabase-client.ts");
  });

  it("restricts @supabase/supabase-js and getSupabaseClient to the auth allowlist", () => {
    const violations: string[] = [];
    for (const file of allNonTestSrcFiles) {
      if (SUPABASE_AUTH_ALLOWLIST.has(file)) continue;
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      if (
        source.includes("@supabase/supabase-js")
        || source.includes("getSupabaseClient")
        || source.includes("storage/database/supabase-client")
      ) {
        violations.push(file);
      }
    }
    expect(violations).toEqual([]);
  });

  it("forbids Supabase business-table .from() queries and service-role keys across all non-test src/ files", () => {
    const fromViolations: Array<{ file: string; calls: string[] }> = [];
    const serviceRoleViolations: string[] = [];

    for (const file of allNonTestSrcFiles) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      const disallowedFromCalls = findDisallowedFromCalls(source);
      if (disallowedFromCalls.length > 0) {
        fromViolations.push({ file, calls: disallowedFromCalls });
      }
      if (
        source.includes("COZE_SUPABASE_SERVICE_ROLE_KEY")
        || source.includes("SUPABASE_SERVICE_ROLE_KEY")
      ) {
        serviceRoleViolations.push(file);
      }
    }

    expect(fromViolations).toEqual([]);
    expect(serviceRoleViolations).toEqual([]);
  });

  it("keeps Supabase auth allowlist files limited to identity verification", () => {
    const authMiddleware = readFileSync(
      resolve(process.cwd(), "src/services/auth/auth-middleware.ts"),
      "utf8",
    );
    const supabaseClient = readFileSync(
      resolve(process.cwd(), "src/storage/database/supabase-client.ts"),
      "utf8",
    );
    expect(authMiddleware).toContain("client.auth.getUser(");
    expect(authMiddleware).not.toContain(".rpc(");
    expect(supabaseClient).not.toContain(".rpc(");
  });

  it("uses TradingWEB receiver configuration", () => {
    const source = readFileSync(
      resolve(process.cwd(), "src/services/migration/tradingweb-client.ts"),
      "utf8",
    );
    expect(source).toContain("TRADINGWEB_API_URL");
    expect(source).toContain("TRADINGWEB_IMPORT_TOKEN");
    expect(source).toContain("SHOPIFY_SOURCE_STORE");
    expect(source).toContain("Authorization");
  });
});
