import { beforeEach, describe, expect, it, vi } from "vitest";

const assertUnderRateLimit = vi.fn();
const enforceRateLimit = vi.fn();
const peekDailyCap = vi.fn();
const spendDailyCap = vi.fn();

vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  assertUnderRateLimit: (...args: unknown[]) => assertUnderRateLimit(...args),
  enforceRateLimit: (...args: unknown[]) => enforceRateLimit(...args),
}));
vi.mock("@/lib/caps/daily", () => ({
  peekDailyCap: (...args: unknown[]) => peekDailyCap(...args),
  spendDailyCap: (...args: unknown[]) => spendDailyCap(...args),
}));

import { CAP_COPY } from "@/lib/caps/limits";
import { CHAT_SEND_LIMIT, CHAT_SEND_WINDOW_SECONDS, checkWebSend } from "@/lib/caps/web";
import { RateLimitError } from "@/lib/rate-limit";

const viewer = { email: "a@x.com", id: "u1", image: null, name: "A" };

beforeEach(() => {
  assertUnderRateLimit.mockReset().mockResolvedValue(undefined);
  enforceRateLimit.mockReset();
  peekDailyCap.mockReset().mockResolvedValue({ ok: true });
  spendDailyCap.mockReset();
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
      retryAfter: 900,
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
