import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ getUser: vi.fn(), client: vi.fn() }));
vi.mock("@/storage/database/supabase-client", () => ({
  getSupabaseClient: mocks.client,
}));
import {
  requireUser,
  errorResponse,
  AuthError,
} from "@/services/auth/auth-middleware";

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
  mocks.client.mockReturnValue({ auth: { getUser: mocks.getUser } });
});

describe("production authentication middleware", () => {
  it.each([undefined, "", "Basic token"])(
    "rejects an absent or invalid header %s before provider access",
    async (header) => {
      await expect(
        requireUser(
          new Request("https://app.test", {
            headers: header ? { authorization: header } : {},
          }),
        ),
      ).rejects.toBeInstanceOf(AuthError);
      expect(mocks.client).not.toHaveBeenCalled();
    },
  );

  it("passes the actual bearer to Supabase and uses its verified identity", async () => {
    vi.stubEnv("MIGRATION_ADMIN_EMAILS", "buyer@example.com");
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "verified",
          email: "buyer@example.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    await expect(
      requireUser(
        new Request("https://app.test", {
          headers: { authorization: "Bearer token" },
        }),
      ),
    ).resolves.toEqual({ id: "verified", email: "buyer@example.com" });
    expect(mocks.client).toHaveBeenCalledWith("token");
    expect(mocks.getUser).toHaveBeenCalledWith("token");
  });

  it("accepts a server-set HttpOnly auth cookie when Authorization header is absent", async () => {
    vi.stubEnv("MIGRATION_ADMIN_EMAILS", "buyer@example.com");
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "cookie-user",
          email: "buyer@example.com",
          email_confirmed_at: "2026-01-01T00:00:00Z",
        },
      },
      error: null,
    });
    await expect(
      requireUser(
        new Request("https://app.test", {
          headers: { cookie: "__Host-sb-access-token=cookie-jwt-value; other=1" },
        }),
      ),
    ).resolves.toEqual({ id: "cookie-user", email: "buyer@example.com" });
    expect(mocks.client).toHaveBeenCalledWith("cookie-jwt-value");
    expect(mocks.getUser).toHaveBeenCalledWith("cookie-jwt-value");
  });

  it.each([
    { id: "u1", email: "admin@example.com", email_confirmed_at: null },
    { id: "u2", email: "admin@example.com", email_confirmed_at: undefined },
    { id: "u3", email: "admin@example.com", email_confirmed_at: "" },
    { id: "u4", email: "admin@example.com", email_confirmed_at: "   " },
    { id: "u5", email: "", email_confirmed_at: "2026-01-01T00:00:00Z" },
    { id: "u6", email: undefined, email_confirmed_at: "2026-01-01T00:00:00Z" },
  ])(
    "rejects unverified or missing email with 403 before admin check (%j)",
    async (user) => {
      vi.stubEnv("MIGRATION_ADMIN_EMAILS", "admin@example.com");
      mocks.getUser.mockResolvedValue({ data: { user }, error: null });
      await expect(
        requireUser(
          new Request("https://app.test", {
            headers: { authorization: "Bearer token" },
          }),
        ),
      ).rejects.toMatchObject({ statusCode: 403 });
    },
  );

  it("enforces email_confirmed_at before checking MIGRATION_ADMIN_EMAILS configuration", async () => {
    delete process.env.MIGRATION_ADMIN_EMAILS;
    mocks.getUser.mockResolvedValue({
      data: {
        user: {
          id: "unverified-admin",
          email: "admin@example.com",
          email_confirmed_at: null,
        },
      },
      error: null,
    });
    await expect(
      requireUser(
        new Request("https://app.test", {
          headers: { authorization: "Bearer token" },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it.each([
    { data: { user: null }, error: null },
    { data: { user: { id: "claimed" } }, error: { message: "expired" } },
  ])("rejects missing identity or provider errors", async (result) => {
    mocks.getUser.mockResolvedValue(result);
    await expect(
      requireUser(
        new Request("https://app.test", {
          headers: { authorization: "Bearer token" },
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("preserves explicit auth status and masks internal exceptions", async () => {
    expect(errorResponse(new AuthError("Forbidden", 403)).status).toBe(403);
    const response = errorResponse(new Error("database password=private"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private");
  });
});
