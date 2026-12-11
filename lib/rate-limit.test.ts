import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getRedis: vi.fn() }));

vi.mock("@/lib/redis", () => ({ getRedis: mocks.getRedis }));

const { assertUnderRateLimit, RateLimitError } = await import("@/lib/rate-limit");

const options = { key: "k", limit: 3, prefix: "p", windowSeconds: 60 };
const redis = { get: vi.fn(), incr: vi.fn() };

beforeEach(() => {
  redis.get.mockReset();
  redis.incr.mockReset();
  mocks.getRedis.mockReset().mockReturnValue(redis);
});

describe("assertUnderRateLimit", () => {
  it("throws when the window already holds the limit", async () => {
    redis.get.mockResolvedValue(3);

    await expect(assertUnderRateLimit(options)).rejects.toBeInstanceOf(RateLimitError);
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it("passes below the limit and when empty", async () => {
    redis.get.mockResolvedValueOnce(2).mockResolvedValueOnce(null);

    await expect(assertUnderRateLimit(options)).resolves.toBeUndefined();
    await expect(assertUnderRateLimit(options)).resolves.toBeUndefined();
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it("passes when Redis is not configured", async () => {
    mocks.getRedis.mockReturnValue(null);

    await expect(assertUnderRateLimit(options)).resolves.toBeUndefined();
  });
});
