import { beforeEach, describe, expect, it, vi } from "vitest";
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

function account(expires: Date | null): SocialAccountRecord {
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
  mocks.readAccountTokens.mockResolvedValue({ accessToken: "stored", refreshToken: "r1" });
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
    mocks.readAccountTokens.mockResolvedValueOnce({ accessToken: "stored", refreshToken: "r1" });
    mocks.readAccountTokens.mockResolvedValueOnce({ accessToken: "winner", refreshToken: "r3" });
    const token = await getAccessToken(account(minutes(2)), { now: NOW, provider: provider(refresh), config });
    expect(token).toBe("winner");
  });

  it("re-reads when the lock is taken", async () => {
    mocks.set.mockResolvedValue(null);
    const refresh = vi.fn();
    const token = await getAccessToken(account(minutes(2)), { now: NOW, provider: provider(refresh), config });
    expect(refresh).not.toHaveBeenCalled();
    expect(token).toBe("stored");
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
});
