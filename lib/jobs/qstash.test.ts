import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({
  listJobsNeedingWake: vi.fn(),
  markWakeRequested: vi.fn(),
}));

vi.mock("@/lib/jobs/store", () => store);

const { requestWake, verifyTickSignature, getQstashConfig, isJobsConfigured } = await import("@/lib/jobs/qstash");

const NOW = new Date("2026-12-11T10:00:00.000Z");
const ENV = {
  BETTER_AUTH_URL: "https://eve-harpy.vercel.app",
  QSTASH_TOKEN: "t",
  QSTASH_CURRENT_SIGNING_KEY: "c",
  QSTASH_NEXT_SIGNING_KEY: "n",
};

function useEnv(env: Record<string, string>) {
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
}

describe("getQstashConfig", () => {
  it("defaults the url and needs all three secrets", () => {
    expect(getQstashConfig(ENV)?.url).toBe("https://qstash.upstash.io");
    expect(getQstashConfig({ ...ENV, QSTASH_URL: "https://q.example" })?.url).toBe("https://q.example");
    expect(getQstashConfig({ ...ENV, QSTASH_NEXT_SIGNING_KEY: undefined })).toBeNull();
    expect(isJobsConfigured(ENV)).toBe(true);
    expect(isJobsConfigured({})).toBe(false);
  });
});

describe("requestWake", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
  });

  it("publishes a future job with notBefore and marks it", async () => {
    useEnv(ENV);
    const publish = vi.fn().mockResolvedValue({});
    const nextRunAt = new Date(NOW.getTime() + 600_000);
    const ok = await requestWake({ id: "j1", nextRunAt }, { now: NOW, publish });
    expect(ok).toBe(true);
    expect(publish).toHaveBeenCalledWith({
      url: "https://eve-harpy.vercel.app/jobs/tick",
      body: { jobId: "j1" },
      notBefore: Math.floor(nextRunAt.getTime() / 1000),
    });
    expect(store.markWakeRequested).toHaveBeenCalledWith("j1", nextRunAt);
  });

  it("skips jobs beyond the horizon", async () => {
    useEnv(ENV);
    const publish = vi.fn();
    const ok = await requestWake({ id: "j1", nextRunAt: new Date(NOW.getTime() + 7 * 86_400_000) }, { now: NOW, publish });
    expect(ok).toBe(false);
    expect(publish).not.toHaveBeenCalled();
    expect(store.markWakeRequested).not.toHaveBeenCalled();
  });

  it("publishes a past-due job without notBefore", async () => {
    useEnv(ENV);
    const publish = vi.fn().mockResolvedValue({});
    await requestWake({ id: "j1", nextRunAt: new Date(NOW.getTime() - 1000) }, { now: NOW, publish });
    expect(publish.mock.calls[0][0]).not.toHaveProperty("notBefore");
  });

  it("returns false without config", async () => {
    const publish = vi.fn();
    expect(await requestWake({ id: "j1", nextRunAt: NOW }, { now: NOW, publish })).toBe(false);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("verifyTickSignature", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    useEnv(ENV);
  });

  it("is false without a signature", async () => {
    const verify = vi.fn();
    expect(await verifyTickSignature({ signature: null, body: "{}", receiver: { verify } })).toBe(false);
    expect(verify).not.toHaveBeenCalled();
  });

  it("is false when verify throws", async () => {
    const verify = vi.fn().mockRejectedValue(new Error("bad"));
    expect(await verifyTickSignature({ signature: "s", body: "{}", receiver: { verify } })).toBe(false);
  });

  it("is true when verify resolves true, with the tick url", async () => {
    const verify = vi.fn().mockResolvedValue(true);
    expect(await verifyTickSignature({ signature: "s", body: "{}", receiver: { verify } })).toBe(true);
    expect(verify).toHaveBeenCalledWith({
      signature: "s",
      body: "{}",
      url: "https://eve-harpy.vercel.app/jobs/tick",
      clockTolerance: 5,
    });
  });
});
