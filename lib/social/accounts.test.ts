import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { decryptSecret } from "@/lib/crypto/secret-box";

const mocks = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));

const {
  disconnectSocialAccount,
  markAccountNeedsReauth,
  readAccountTokens,
  saveRefreshedTokens,
  upsertSocialAccount,
} = await import("@/lib/social/accounts");

const dialect = new PgDialect();
function lastQuery(index = -1) {
  const calls = mocks.execute.mock.calls;
  const call = calls.at(index);
  return dialect.sqlToQuery(call?.[0]);
}

const NOW = "2026-12-01T10:00:00.000Z";
function row(overrides: Record<string, unknown> = {}) {
  return {
    id: "a1",
    brand_id: "b1",
    platform: "x",
    external_user_id: "u1",
    handle: "@h",
    status: "active",
    scopes: "tweet.write",
    access_expires_at: NOW,
    refresh_expires_at: null,
    tokens_updated_at: NOW,
    last_error: null,
    connected_by_user_id: "usr",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.execute.mockReset();
  vi.stubEnv("SOCIAL_TOKEN_ENCRYPTION_KEY", Buffer.alloc(32, 5).toString("base64"));
});

describe("upsertSocialAccount", () => {
  it("encrypts tokens, upserts on brand and platform, and reactivates", async () => {
    mocks.execute.mockResolvedValue({ rows: [row()] });
    const record = await upsertSocialAccount({
      brandId: "b1",
      platform: "x",
      externalUserId: "u1",
      handle: "@h",
      connectedByUserId: "usr",
      tokens: {
        accessToken: "plain-access",
        refreshToken: "plain-refresh",
        accessExpiresAt: new Date(NOW),
        refreshExpiresAt: null,
        scopes: "tweet.write",
      },
    });
    const query = lastQuery();
    expect(query.params).not.toContain("plain-access");
    expect(query.params).not.toContain("plain-refresh");
    const boxes = query.params.filter((p) => typeof p === "string" && p.startsWith("v1:"));
    expect(boxes.map((b) => decryptSecret(b as string)).sort()).toEqual(["plain-access", "plain-refresh"]);
    expect(query.sql).toContain('on conflict ("brand_id", "platform")');
    expect(query.sql).toContain(`"status" = 'active'`);
    expect(record.id).toBe("a1");
    expect(record.accessExpiresAt).toEqual(new Date(NOW));
    expect(JSON.stringify(record)).not.toContain("plain");
  });
});

describe("markAccountNeedsReauth", () => {
  it("filters on active and reports whether a row flipped", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: "a1" }] });
    expect(await markAccountNeedsReauth("a1", "bad")).toBe(true);
    expect(lastQuery().sql).toContain(`"status" = 'active'`);
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(await markAccountNeedsReauth("a1", "bad")).toBe(false);
  });
});

describe("saveRefreshedTokens", () => {
  it("is conditional on the previous tokens_updated_at", async () => {
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: "a1" }] });
    const prev = new Date(NOW);
    const ok = await saveRefreshedTokens({
      id: "a1",
      previousTokensUpdatedAt: prev,
      tokens: { accessToken: "n", refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null, scopes: "" },
    });
    expect(ok).toBe(true);
    const query = lastQuery();
    expect(query.sql).toMatch(/"tokens_updated_at" = /);
    expect(query.params).toContain(prev.toISOString());
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(
      await saveRefreshedTokens({
        id: "a1",
        previousTokensUpdatedAt: prev,
        tokens: { accessToken: "n", refreshToken: null, accessExpiresAt: null, refreshExpiresAt: null, scopes: "" },
      }),
    ).toBe(false);
  });
});

describe("readAccountTokens", () => {
  it("decrypts stored tokens and returns null for blank or missing", async () => {
    const { encryptSecret } = await import("@/lib/crypto/secret-box");
    mocks.execute.mockResolvedValueOnce({
      rows: [{ access_token_enc: encryptSecret("acc"), refresh_token_enc: null }],
    });
    expect(await readAccountTokens("a1")).toMatchObject({ accessToken: "acc", refreshToken: null });
    mocks.execute.mockResolvedValueOnce({ rows: [{ access_token_enc: "", refresh_token_enc: null }] });
    expect(await readAccountTokens("a1")).toBeNull();
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(await readAccountTokens("a1")).toBeNull();
  });
});

describe("disconnectSocialAccount", () => {
  it("revokes, blanks tokens and returns the old access token", async () => {
    const { encryptSecret } = await import("@/lib/crypto/secret-box");
    mocks.execute.mockResolvedValueOnce({ rows: [{ id: "a1", access_token_enc: encryptSecret("old") }] });
    expect(await disconnectSocialAccount("b1", "x")).toEqual({ accessToken: "old" });
    const query = lastQuery();
    expect(query.sql).toContain(`"status" = 'revoked'`);
    expect(query.sql).toContain(`"access_token_enc" = ''`);
    expect(query.sql).toContain(`"refresh_token_enc" = null`);
    // PostgreSQL 18 reserves "old" in RETURNING, so the CTE has another name.
    expect(query.sql).toContain("with prev as (");
    expect(query.sql).toContain(`returning prev."access_token_enc"`);
    expect(query.sql).not.toMatch(/\bold\b/);
    mocks.execute.mockResolvedValueOnce({ rows: [] });
    expect(await disconnectSocialAccount("b1", "x")).toBeNull();
  });
});
