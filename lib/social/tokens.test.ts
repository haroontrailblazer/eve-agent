import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/social/http";
import type { SocialProvider } from "@/lib/social/provider";
import type { ProviderTokens, SocialAccountRecord } from "@/lib/social/types";

const mocks = vi.hoisted(() => ({
  readAccountTokens: vi.fn(),
  saveRefreshedTokens: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  redis: true,
}));
vi.mock("@/lib/social/accounts", () => ({
  readAccountTokens: mocks.readAccountTokens,
  saveRefreshedTokens: mocks.saveRefreshedTokens,
}));
vi.mock("@/lib/redis", () => ({
  getRedis: () => (mocks.redis ? { set: mocks.set, del: mocks.del } : null),
}));

const { getAccessToken } = await import("@/lib/social/tokens");

const NOW = new Date("2026-12-01T10:00:00.000Z");
const config = { clientId: "c", clientSecret: "s" };
const minutes = (n: number) => new Date(NOW.getTime() + n * 60_000);

const TS = new Date("2026-11-01T00:00:00.000Z");
function dbRow(expires: Date | null, extra: Record<string, unknown> = {}) {
  return { accessToken: "stored", refreshToken: "r1", accessExpiresAt: expires, tokensUpdatedAt: TS, ...extra };
}

// Builds the caller's record and makes the database row agree with it.
function account(expires: Date | null): SocialAccountRecord {
  mocks.readAccountTokens.mockResolvedValue(dbRow(expires));
  return {
    id: "a1",
    brandId: "b1",
    platform: "x",
    externalUserId: "u",
    handle: "@h",
    status: "active",
    scopes: "",
    accessExpiresAt: expires,
    refreshExpiresAt: null,
    tokensUpdatedAt: new Date("2026-11-01T00:00:00.000Z"),
    lastError: null,
    connectedByUserId: null,
  };
}
const fresh: ProviderTokens = {
  accessToken: "fresh",
  refreshToken: "r2",
  accessExpiresAt: minutes(120),
  refreshExpiresAt: null,
  scopes: "",
};
function provider(refresh?: SocialProvider["refresh"]): SocialProvider {
  return { platform: "x", refresh } as unknown as SocialProvider;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.redis = true;
  mocks.set.mockResolvedValue("OK");
});

describe("getAccessToken", () => {
  it("does not refresh when expiry is 10 minutes away", async () => {
    const refresh = vi.fn();
    const token = await getAccessToken(account(minutes(10)), { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("stored");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes once when expiry is 2 minutes away", async () => {
    const refresh = vi.fn().mockResolvedValue(fresh);
    mocks.saveRefreshedTokens.mockResolvedValue(true);
    const token = await getAccessToken(account(minutes(2)), { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("fresh");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith("social:refresh:a1", "1", { nx: true, ex: 30 });
    expect(mocks.del).toHaveBeenCalledWith("social:refresh:a1");
  });

  it("re-reads stored tokens when the save loses the race", async () => {
    const refresh = vi.fn().mockResolvedValue(fresh);
    mocks.saveRefreshedTokens.mockResolvedValue(false);
    const acct = account(minutes(2));
    mocks.readAccountTokens
      .mockResolvedValueOnce(dbRow(minutes(2)))
      .mockResolvedValueOnce(dbRow(minutes(2)))
      .mockResolvedValueOnce(dbRow(minutes(120), { accessToken: "winner", refreshToken: "r3" }));
    const token = await getAccessToken(acct, { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("winner");
  });

  it("re-reads when the lock is taken and uses the token the holder saved", async () => {
    mocks.set.mockResolvedValue(null);
    const refresh = vi.fn();
    const acct = account(minutes(2));
    mocks.readAccountTokens
      .mockResolvedValueOnce(dbRow(minutes(2)))
      .mockResolvedValueOnce(dbRow(minutes(120), { accessToken: "refreshed" }));
    const token = await getAccessToken(acct, { now: NOW, provider: provider(refresh), config });
    expect(refresh).not.toHaveBeenCalled();
    expect(token).toBe("refreshed");
  });

  // M4: the holder hasn't saved yet. An expired token (or one inside the
  // skew) would only fail at the provider, so the caller retries shortly.
  it.each([
    ["expired", minutes(-5)],
    ["inside the skew", minutes(2)],
  ])("throws retryable when the lock is taken and the stored token is %s", async (_label, expires) => {
    mocks.set.mockResolvedValue(null);
    const refresh = vi.fn();
    const error = await getAccessToken(account(expires), { now: NOW, provider: provider(refresh), config }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).kind).toBe("retryable");
    expect(`${(error as ProviderError).message}`).not.toContain("stored");
    expect(refresh).not.toHaveBeenCalled();
    expect(mocks.readAccountTokens).toHaveBeenCalledTimes(2);
    expect(mocks.del).not.toHaveBeenCalled();
  });

  it("refreshes without a lock when there is no redis", async () => {
    mocks.redis = false;
    const refresh = vi.fn().mockResolvedValue(fresh);
    mocks.saveRefreshedTokens.mockResolvedValue(true);
    expect(await getAccessToken(account(minutes(1)), { now: NOW, provider: provider(refresh), config })).toBe("fresh");
  });

  it("returns the stored token when the provider cannot refresh", async () => {
    const token = await getAccessToken(account(minutes(-60)), { now: NOW, provider: provider(), config });
    expect(token).toBe("stored");
  });

  it("propagates a refresh error and releases the lock", async () => {
    const refresh = vi.fn().mockRejectedValue(new Error("auth"));
    await expect(
      getAccessToken(account(minutes(2)), { now: NOW, provider: provider(refresh), config }),
    ).rejects.toThrow("auth");
    expect(mocks.del).toHaveBeenCalled();
  });

  it("skips the refresh when the database row was already refreshed", async () => {
    const stale = account(minutes(2));
    mocks.readAccountTokens.mockResolvedValue(dbRow(minutes(120), { accessToken: "newer" }));
    const refresh = vi.fn();
    const token = await getAccessToken(stale, { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("newer");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("skips the refresh when the row is refreshed after the lock is taken", async () => {
    const stale = account(minutes(2));
    mocks.readAccountTokens
      .mockResolvedValueOnce(dbRow(minutes(2)))
      .mockResolvedValueOnce(dbRow(minutes(120), { accessToken: "newer" }));
    const refresh = vi.fn();
    const token = await getAccessToken(stale, { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("newer");
    expect(refresh).not.toHaveBeenCalled();
    expect(mocks.del).toHaveBeenCalled();
  });

  it("force refreshes a token that is not due", async () => {
    const refresh = vi.fn().mockResolvedValue(fresh);
    mocks.saveRefreshedTokens.mockResolvedValue(true);
    const token = await getAccessToken(account(minutes(600)), {
      now: NOW,
      provider: provider(refresh),
      config,
      force: true,
    });
    expect(token).toBe("fresh");
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(mocks.set).toHaveBeenCalledWith("social:refresh:a1", "1", { nx: true, ex: 30 });
    expect(mocks.del).toHaveBeenCalled();
  });

  it("force does not refresh when the stored row is newer than the caller's record", async () => {
    const stale = account(minutes(600));
    mocks.readAccountTokens.mockResolvedValue(
      dbRow(minutes(600), { accessToken: "rotated", tokensUpdatedAt: new Date("2026-11-30T00:00:00.000Z") }),
    );
    const refresh = vi.fn();
    const token = await getAccessToken(stale, { now: NOW, provider: provider(refresh), config, force: true });
    expect(token).toBe("rotated");
    expect(refresh).not.toHaveBeenCalled();
    expect(mocks.saveRefreshedTokens).not.toHaveBeenCalled();
    expect(mocks.del).toHaveBeenCalled();
  });

  it("force with a lock held by another process returns the stored token", async () => {
    mocks.set.mockResolvedValue(null);
    const refresh = vi.fn();
    const token = await getAccessToken(account(minutes(600)), {
      now: NOW,
      provider: provider(refresh),
      config,
      force: true,
    });
    expect(token).toBe("stored");
    expect(refresh).not.toHaveBeenCalled();
  });

  it("compares and swaps against the freshly read timestamp", async () => {
    const stale = account(minutes(2));
    const dbStamp = new Date("2026-11-20T00:00:00.000Z");
    mocks.readAccountTokens.mockResolvedValue(dbRow(minutes(2), { tokensUpdatedAt: dbStamp }));
    mocks.saveRefreshedTokens.mockResolvedValue(true);
    const refresh = vi.fn().mockResolvedValue(fresh);
    await getAccessToken(stale, { now: NOW, provider: provider(refresh), config });
    expect(mocks.saveRefreshedTokens).toHaveBeenCalledWith(
      expect.objectContaining({ previousTokensUpdatedAt: dbStamp }),
    );
    expect(stale.tokensUpdatedAt).not.toEqual(dbStamp);
  });
});
