import { beforeEach, describe, expect, it, vi } from "vitest";

const assertUnderRateLimit = vi.fn();
const enforceRateLimit = vi.fn();
const peekDailyCap = vi.fn();
const spendDailyCap = vi.fn();
const getRedis = vi.fn();

vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  assertUnderRateLimit: (...args: unknown[]) => assertUnderRateLimit(...args),
  enforceRateLimit: (...args: unknown[]) => enforceRateLimit(...args),
}));
vi.mock("@/lib/redis", () => ({ getRedis: () => getRedis() }));
vi.mock("@/lib/caps/daily", () => ({
  peekDailyCap: (...args: unknown[]) => peekDailyCap(...args),
  spendDailyCap: (...args: unknown[]) => spendDailyCap(...args),
}));

import { BrandAccessError } from "@/lib/brand-access";
import { CAP_COPY } from "@/lib/caps/limits";
import {
  CHAT_SEND_LIMIT,
  CHAT_SEND_WINDOW_SECONDS,
  checkViewerSend,
  checkWebSend,
  claimMessageOnce,
  releaseMessageClaim,
} from "@/lib/caps/web";
import { RateLimitError } from "@/lib/rate-limit";

const viewer = { email: "a@x.com", id: "u1", image: null, name: "A" };

beforeEach(() => {
  assertUnderRateLimit.mockReset().mockResolvedValue(undefined);
  enforceRateLimit.mockReset();
  peekDailyCap.mockReset().mockResolvedValue({ ok: true });
  spendDailyCap.mockReset();
  getRedis.mockReset().mockReturnValue(null);
});

describe("checkWebSend", () => {
  it("allows a send with no message without checking anything", async () => {
    expect(await checkWebSend({ brandId: "b1", message: null, viewer })).toEqual({ allowed: true });
    expect(assertUnderRateLimit).not.toHaveBeenCalled();
    expect(peekDailyCap).not.toHaveBeenCalled();
  });

  it("refuses over the hourly limit", async () => {
    assertUnderRateLimit.mockRejectedValue(new RateLimitError(42));

    expect(await checkWebSend({ brandId: "b1", message: "hi", viewer })).toEqual({
      allowed: false,
      message: "Too many requests. Please wait a moment and try again.",
      retryAfter: 42,
    });
  });

  it("refuses at the daily cap", async () => {
    peekDailyCap.mockResolvedValue({ ok: false, message: "x", retryAfter: 900 });

    expect(await checkWebSend({ brandId: "b1", message: "hi", viewer })).toEqual({
      allowed: false,
      message: CAP_COPY.cloudTurns,
      retryAfter: 0,
    });
  });

  it("only peeks and never spends", async () => {
    await checkWebSend({ brandId: "b1", message: "hi", viewer });

    expect(assertUnderRateLimit).toHaveBeenCalledWith({
      key: "u1",
      limit: CHAT_SEND_LIMIT,
      prefix: "chat:send",
      windowSeconds: CHAT_SEND_WINDOW_SECONDS,
    });
    expect(peekDailyCap).toHaveBeenCalledWith({ brandId: "b1", email: "a@x.com", kind: "cloudTurns", userId: "u1" });
    expect(enforceRateLimit).not.toHaveBeenCalled();
    expect(spendDailyCap).not.toHaveBeenCalled();
  });

  it("rethrows other errors", async () => {
    assertUnderRateLimit.mockRejectedValue(new Error("redis down"));

    await expect(checkWebSend({ brandId: "b1", message: "hi", viewer })).rejects.toThrow("redis down");
  });
});

describe("checkViewerSend", () => {
  it("checks a respond without looking up the brand", async () => {
    const brandIdFor = vi.fn();

    expect(await checkViewerSend({ brandIdFor, message: null, viewer })).toEqual({ allowed: true });
    expect(brandIdFor).not.toHaveBeenCalled();
  });

  it("checks a message against the viewer's brand", async () => {
    const brandIdFor = vi.fn().mockResolvedValue("b1");

    expect(await checkViewerSend({ brandIdFor, message: "hi", viewer })).toEqual({ allowed: true });
    expect(brandIdFor).toHaveBeenCalledWith(viewer);
    expect(peekDailyCap).toHaveBeenCalledWith(expect.objectContaining({ brandId: "b1" }));
  });

  it("refuses a removed or waiting person with the access copy instead of throwing", async () => {
    const brandIdFor = vi.fn().mockRejectedValue(new BrandAccessError("not_allowed"));

    expect(await checkViewerSend({ brandIdFor, message: "hi", viewer })).toEqual({
      allowed: false,
      message: "This account doesn't have access to harpy.",
      retryAfter: 0,
    });
  });

  it("rethrows any other lookup failure", async () => {
    const brandIdFor = vi.fn().mockRejectedValue(new Error("db down"));

    await expect(checkViewerSend({ brandIdFor, message: "hi", viewer })).rejects.toThrow("db down");
  });
});

describe("claimMessageOnce", () => {
  it("is true the first time and false for a repeat", async () => {
    const store = new Map<string, string>();
    const set = vi.fn(async (key: string, value: string, options: { ex: number; nx: boolean }) => {
      if (options.nx && store.has(key)) return null;
      store.set(key, value);
      return "OK";
    });
    getRedis.mockReturnValue({ set });

    expect(await claimMessageOnce({ fingerprint: "f", userId: "u1" })).toBe(true);
    expect(await claimMessageOnce({ fingerprint: "f", userId: "u1" })).toBe(false);
    expect(set).toHaveBeenCalledWith("eve:msg:u1:f", "1", { ex: 20, nx: true });
  });

  it("is true when Redis is not configured", async () => {
    expect(await claimMessageOnce({ fingerprint: "f", userId: "u1" })).toBe(true);
  });

  it("propagates a Redis error", async () => {
    getRedis.mockReturnValue({ set: async () => Promise.reject(new Error("redis down")) });

    await expect(claimMessageOnce({ fingerprint: "f", userId: "u1" })).rejects.toThrow("redis down");
  });
});

describe("releaseMessageClaim", () => {
  it("deletes the key", async () => {
    const del = vi.fn(async () => 1);
    getRedis.mockReturnValue({ del });

    await releaseMessageClaim({ fingerprint: "f", userId: "u1" });

    expect(del).toHaveBeenCalledWith("eve:msg:u1:f");
  });

  it("does nothing without Redis", async () => {
    await expect(releaseMessageClaim({ fingerprint: "f", userId: "u1" })).resolves.toBeUndefined();
  });
});
