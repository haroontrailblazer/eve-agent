import { ForbiddenError } from "eve/channels/auth";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const getBrandIdForUser = vi.fn();
const spendDailyCap = vi.fn();
const enforceRateLimit = vi.fn();
const claimMessageOnce = vi.fn();
const releaseMessageClaim = vi.fn();

vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));
vi.mock("@/lib/setup", () => ({ isAppConfigured: async () => true }));
vi.mock("@/lib/brand-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/brand-access")>()),
  getBrandIdForUser: (...args: unknown[]) => getBrandIdForUser(...args),
}));

vi.mock("@/lib/caps/daily", () => ({
  spendDailyCap: (...args: unknown[]) => spendDailyCap(...args),
}));
vi.mock("@/lib/caps/web", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/caps/web")>()),
  claimMessageOnce: (...args: unknown[]) => claimMessageOnce(...args),
  releaseMessageClaim: (...args: unknown[]) => releaseMessageClaim(...args),
}));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  enforceRateLimit: (...args: unknown[]) => enforceRateLimit(...args),
}));

import { CAP_COPY } from "@/lib/caps/limits";
import { RateLimitError } from "@/lib/rate-limit";
import { BrandAccessError } from "@/lib/brand-access";
import { betterAuthEveAuth } from "@/lib/eve-auth";

const request = new Request("https://harpy.test/api/eve");
const continueAnswer = { optionId: "continue", requestId: "wrun_A:3:limit:usage:0" };

beforeEach(() => {
  getSession.mockReset().mockResolvedValue({ user: { email: "a@x.com", id: "u1", name: "A" } });
  getBrandIdForUser.mockReset().mockResolvedValue("b1");
  spendDailyCap.mockReset().mockResolvedValue({ ok: true });
  enforceRateLimit.mockReset().mockResolvedValue(undefined);
  const seen = new Set<string>();
  releaseMessageClaim.mockReset().mockImplementation(async ({ fingerprint, userId }: { fingerprint: string; userId: string }) => {
    seen.delete(`${userId}:${fingerprint}`);
  });
  claimMessageOnce.mockReset().mockImplementation(async ({ fingerprint, userId }: { fingerprint: string; userId: string }) => {
    const key = `${userId}:${fingerprint}`;
    const fresh = !seen.has(key);
    seen.add(key);
    return fresh;
  });
});

function post(path: string, body: unknown) {
  return new Request(`https://harpy.test${path}`, {
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
    method: "POST",
  });
}

async function rejection(request: Request) {
  return (await Promise.resolve(betterAuthEveAuth?.(request)).catch((e: unknown) => e)) as ForbiddenError;
}

describe("betterAuthEveAuth", () => {
  it("rejects with a forbidden error when the user is not approved", async () => {
    getBrandIdForUser.mockRejectedValue(new BrandAccessError("not_allowed"));

    const error = await Promise.resolve(betterAuthEveAuth?.(request)).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ForbiddenError);
    const response = (error as ForbiddenError).response;
    expect(response.status).toBe(403);
    expect(await response.text()).toContain("not_allowed");
  });

  it("resolves an approved user with their brand", async () => {
    const result = await betterAuthEveAuth?.(request);

    expect(result?.attributes).toMatchObject({ brandId: "b1", channel: "web" });
  });

  it("resolves null without a session", async () => {
    getSession.mockResolvedValue(null);

    expect(await betterAuthEveAuth?.(request)).toBeNull();
  });

  it("a message POST spends chat:send and the cloud-turn cap once", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session", { message: "hi" }));

    expect(enforceRateLimit).toHaveBeenCalledTimes(1);
    expect(enforceRateLimit).toHaveBeenCalledWith({
      key: "u1",
      limit: 25,
      prefix: "chat:send",
      windowSeconds: 3600,
    });
    expect(spendDailyCap).toHaveBeenCalledTimes(1);
    expect(spendDailyCap).toHaveBeenCalledWith({ brandId: "b1", email: "a@x.com", kind: "cloudTurns", userId: "u1" });
  });

  it("a studio_message spends only the cloud-turn cap", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "Studio request: Draft idea i1." }));

    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(spendDailyCap).toHaveBeenCalledTimes(1);
  });

  it("GET and other POSTs spend nothing", async () => {
    await betterAuthEveAuth?.(new Request("https://harpy.test/eve/v1/session/s1/stream"));
    await betterAuthEveAuth?.(post("/eve/v1/session/s1/cancel", {}));
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { inputResponses: [{ id: "a" }] }));

    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("a refused cloud turn throws ForbiddenError with code daily_cap", async () => {
    spendDailyCap.mockResolvedValue({ ok: false, message: "x", retryAfter: 100 });

    const error = await rejection(post("/eve/v1/session", { message: "hi" }));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.response.status).toBe(403);
    expect(await error.response.json()).toEqual({ code: "daily_cap", error: CAP_COPY.cloudTurns, ok: false });
  });

  it("a refused hourly send throws ForbiddenError with code rate_limited and the retry time", async () => {
    enforceRateLimit.mockRejectedValue(new RateLimitError(30));

    const error = await rejection(post("/eve/v1/session/s1", { message: "hi" }));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(await error.response.json()).toEqual({
      code: "rate_limited",
      error: "Too many requests. Please wait a moment and try again. Retry in 30s.",
      ok: false,
    });
    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("passes the session email so the owner exemption can apply", async () => {
    getSession.mockResolvedValue({ user: { email: "owner@x.com", id: "u9", name: "O" } });

    await betterAuthEveAuth?.(post("/eve/v1/session", { message: "hi" }));

    expect(spendDailyCap).toHaveBeenCalledWith(expect.objectContaining({ email: "owner@x.com" }));
  });

  it("rethrows an unexpected rate limit failure", async () => {
    enforceRateLimit.mockRejectedValue(new Error("redis down"));

    const error = await rejection(post("/eve/v1/session", { message: "hi" }));

    expect(error).not.toBeInstanceOf(ForbiddenError);
    expect(error.message).toBe("redis down");
  });

  it("two identical message POSTs spend once", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));
    const retried = await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));

    expect(retried?.attributes).toMatchObject({ brandId: "b1" });
    expect(enforceRateLimit).toHaveBeenCalledTimes(1);
    expect(spendDailyCap).toHaveBeenCalledTimes(1);
  });

  it("different bodies spend twice", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi again" }));

    expect(enforceRateLimit).toHaveBeenCalledTimes(2);
    expect(spendDailyCap).toHaveBeenCalledTimes(2);
  });

  it("a refused message resent within the window is refused again", async () => {
    spendDailyCap.mockResolvedValue({ ok: false, message: "x", retryAfter: 100 });

    await rejection(post("/eve/v1/session/s1", { message: "hi" }));
    const second = await rejection(post("/eve/v1/session/s1", { message: "hi" }));

    expect(second).toBeInstanceOf(ForbiddenError);
    expect(spendDailyCap).toHaveBeenCalledTimes(2);
    expect(releaseMessageClaim).toHaveBeenCalledTimes(2);
  });

  it("a create is never deduped", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session", { message: "hi" }));
    await betterAuthEveAuth?.(post("/eve/v1/session", { message: "hi" }));

    expect(claimMessageOnce).not.toHaveBeenCalled();
    expect(spendDailyCap).toHaveBeenCalledTimes(2);
  });

  it("approving the session-limit prompt spends a cloud turn and no hourly send", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { inputResponses: [continueAnswer] }));

    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(spendDailyCap).toHaveBeenCalledTimes(1);
    expect(spendDailyCap).toHaveBeenCalledWith({ brandId: "b1", email: "a@x.com", kind: "cloudTurns", userId: "u1" });
  });

  it("a Continue past the cap is refused with daily_cap", async () => {
    spendDailyCap.mockResolvedValue({ ok: false, message: "x", retryAfter: 100 });

    const error = await rejection(post("/eve/v1/session/s1", { inputResponses: [continueAnswer] }));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.response.status).toBe(403);
    expect(await error.response.json()).toEqual({ code: "daily_cap", error: CAP_COPY.cloudTurns, ok: false });
  });

  it("passes the owner's email with a Continue, so the owner stays exempt", async () => {
    getSession.mockResolvedValue({ user: { email: "owner@x.com", id: "u9", name: "O" } });

    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { inputResponses: [continueAnswer] }));

    expect(spendDailyCap).toHaveBeenCalledWith(expect.objectContaining({ email: "owner@x.com", kind: "cloudTurns" }));
  });

  it("Stop on the session-limit prompt spends nothing", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { inputResponses: [{ ...continueAnswer, optionId: "stop" }] }));

    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("refuses manual compaction for a non-owner", async () => {
    vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com");

    const error = await rejection(post("/eve/v1/session/s1/compact", {}));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(error.response.status).toBe(403);
    expect(await error.response.json()).toEqual({ code: "forbidden", error: "That isn't available.", ok: false });
    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("lets the owner compact, spending nothing", async () => {
    vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com");
    getSession.mockResolvedValue({ user: { email: "owner@x.com", id: "u9", name: "O" } });

    const result = await betterAuthEveAuth?.(post("/eve/v1/session/s1/compact", {}));

    expect(result?.attributes).toMatchObject({ brandId: "b1" });
    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("counts a POST to a session path it doesn't know", async () => {
    await betterAuthEveAuth?.(post("/eve/v1/session/s1/rewind", {}));

    expect(enforceRateLimit).toHaveBeenCalledTimes(1);
    expect(spendDailyCap).toHaveBeenCalledTimes(1);
  });

  it("still spends when the message claim fails, and skips the dedupe", async () => {
    claimMessageOnce.mockRejectedValue(new Error("redis down"));

    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));

    expect(enforceRateLimit).toHaveBeenCalledTimes(2);
    expect(spendDailyCap).toHaveBeenCalledTimes(2);
  });

  it("doesn't release a claim it never took", async () => {
    claimMessageOnce.mockRejectedValue(new Error("redis down"));
    spendDailyCap.mockResolvedValue({ ok: false, message: "x", retryAfter: 100 });

    const error = await rejection(post("/eve/v1/session/s1", { message: "hi" }));

    expect(error).toBeInstanceOf(ForbiddenError);
    expect(releaseMessageClaim).not.toHaveBeenCalled();
  });

  it("a thrown spend releases the claim", async () => {
    spendDailyCap.mockRejectedValueOnce(new Error("redis down"));

    await rejection(post("/eve/v1/session/s1", { message: "hi" }));
    await betterAuthEveAuth?.(post("/eve/v1/session/s1", { message: "hi" }));

    expect(releaseMessageClaim).toHaveBeenCalledTimes(1);
    expect(spendDailyCap).toHaveBeenCalledTimes(2);
  });
});
