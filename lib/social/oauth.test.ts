import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderError } from "@/lib/social/http";
import type { SocialProvider } from "@/lib/social/provider";

const mocks = vi.hoisted(() => ({
  store: new Map<string, string>(),
  set: vi.fn(),
  getdel: vi.fn(),
  redis: true,
  upsert: vi.fn(),
  enqueue: vi.fn(),
  scheduleWaiting: vi.fn(),
}));
vi.mock("@/lib/redis", () => ({
  getRedis: () => (mocks.redis ? { set: mocks.set, getdel: mocks.getdel } : null),
}));
vi.mock("@/lib/social/accounts", () => ({ upsertSocialAccount: mocks.upsert }));
vi.mock("@/lib/jobs/store", () => ({ enqueueJob: mocks.enqueue }));
vi.mock("@/lib/publish/schedule", () => ({ scheduleWaitingDrafts: mocks.scheduleWaiting }));

const { createPkcePair, startConnect, finishConnect, connectRedirectPath } = await import("@/lib/social/oauth");

const env = { X_CLIENT_ID: "id", X_CLIENT_SECRET: "secret", NEXT_PUBLIC_APP_URL: "https://harpy.example" };
const NOW = new Date("2026-12-01T10:00:00.000Z");
const tokens = { accessToken: "a", refreshToken: "r", accessExpiresAt: null, refreshExpiresAt: null, scopes: "s" };

function fakeProvider(usesPkce: boolean, overrides: Partial<SocialProvider> = {}): SocialProvider {
  return {
    platform: "x",
    usesPkce,
    scopes: [],
    authorizeUrl: ({ state, codeChallenge }) => `https://p.example/auth?state=${state}&c=${codeChallenge}`,
    exchangeCode: vi.fn(async () => tokens),
    fetchProfile: vi.fn(async () => ({ externalUserId: "u1", handle: "h" })),
    publishPart: vi.fn(),
    checkPart: vi.fn(),
    ...overrides,
  } as SocialProvider;
}

beforeEach(() => {
  mocks.store.clear();
  mocks.redis = true;
  mocks.set.mockReset().mockImplementation(async (k: string, v: string) => void mocks.store.set(k, v));
  mocks.getdel.mockReset().mockImplementation(async (k: string) => {
    const v = mocks.store.get(k) ?? null;
    mocks.store.delete(k);
    return v;
  });
  mocks.upsert.mockReset().mockResolvedValue({ id: "acc1" });
  mocks.enqueue.mockReset().mockResolvedValue({});
});

describe("createPkcePair", () => {
  it("makes a 64 char verifier and an S256 challenge", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{64}$/);
    expect(challenge).toBe(createHash("sha256").update(verifier).digest("base64url"));
  });
});

describe("startConnect", () => {
  it("stores state for 600s and builds a pkce url", async () => {
    const r = await startConnect({ platform: "x", brandId: "b", userId: "u", deps: { provider: fakeProvider(true), env } });
    expect(r.ok).toBe(true);
    const [key, value, opts] = mocks.set.mock.calls[0]!;
    expect(key).toMatch(/^social:oauth:/);
    expect(opts).toEqual({ ex: 600 });
    const saved = JSON.parse(value as string);
    expect(saved).toMatchObject({ brandId: "b", userId: "u", platform: "x" });
    expect(saved.codeVerifier).toHaveLength(64);
    if (r.ok) {
      expect(r.url).toContain(`state=${(key as string).slice("social:oauth:".length)}`);
      expect(r.url).toContain(`c=${createHash("sha256").update(saved.codeVerifier).digest("base64url")}`);
    }
  });

  it("passes a null challenge when the provider has no pkce", async () => {
    const r = await startConnect({ platform: "x", brandId: "b", userId: "u", deps: { provider: fakeProvider(false), env } });
    expect(r.ok && r.url).toContain("c=null");
    expect(JSON.parse(mocks.set.mock.calls[0]![1] as string).codeVerifier).toBeNull();
  });

  it("reports not_configured and unavailable", async () => {
    expect(await startConnect({ platform: "x", brandId: "b", userId: "u", deps: { provider: fakeProvider(true), env: {} } })).toEqual({
      ok: false,
      reason: "not_configured",
    });
    mocks.redis = false;
    expect(await startConnect({ platform: "x", brandId: "b", userId: "u", deps: { provider: fakeProvider(true), env } })).toEqual({
      ok: false,
      reason: "unavailable",
    });
  });
});

describe("finishConnect", () => {
  async function begin(provider: SocialProvider) {
    const r = await startConnect({ platform: "x", brandId: "b", userId: "u", deps: { provider, env } });
    if (!r.ok) throw new Error("setup");
    return new URL(r.url).searchParams.get("state")!;
  }
  const base = { platform: "x" as const, code: "code", userId: "u", brandId: "b", now: NOW };

  it("rejects a state stored for another user, consuming it", async () => {
    const provider = fakeProvider(true);
    const state = await begin(provider);
    const r = await finishConnect({ ...base, state, userId: "other", deps: { provider, env } });
    expect(r).toEqual({ ok: false, reason: "invalid_state" });
    expect(provider.exchangeCode).not.toHaveBeenCalled();
    expect(mocks.store.size).toBe(0);
  });

  it("rejects an unknown state", async () => {
    const r = await finishConnect({ ...base, state: "nope", deps: { provider: fakeProvider(true), env } });
    expect(r).toEqual({ ok: false, reason: "invalid_state" });
  });

  it("upserts and enqueues token_upkeep", async () => {
    const provider = fakeProvider(true);
    const state = await begin(provider);
    const r = await finishConnect({ ...base, state, deps: { provider, env } });
    expect(r).toEqual({ ok: true, account: { id: "acc1" } });
    expect(mocks.upsert).toHaveBeenCalledTimes(1);
    expect(mocks.enqueue).toHaveBeenCalledWith({
      brandId: "b",
      kind: "token_upkeep",
      payload: { accountId: "acc1" },
      runAt: new Date(NOW.getTime() + 86_400_000),
      dedupeKey: "upkeep:acc1",
    });
  });

  it("maps a ProviderError to exchange_failed", async () => {
    const provider = fakeProvider(true, {
      exchangeCode: vi.fn(async () => {
        throw new ProviderError({ kind: "permanent", status: 400, detail: "bad" });
      }),
    });
    const state = await begin(provider);
    expect(await finishConnect({ ...base, state, deps: { provider, env } })).toEqual({ ok: false, reason: "exchange_failed" });
    expect(mocks.upsert).not.toHaveBeenCalled();
  });
});

describe("connectRedirectPath", () => {
  it("builds both shapes", () => {
    expect(connectRedirectPath({ ok: true, platform: "x" })).toBe("/channels?social=connected&platform=x");
    expect(connectRedirectPath({ ok: false, platform: "x", reason: "denied" })).toBe(
      "/channels?social=error&platform=x&reason=denied",
    );
  });
});
