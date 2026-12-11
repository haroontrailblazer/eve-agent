import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getRedis: vi.fn(),
  getBrandSettings: vi.fn(),
  getUserEmail: vi.fn(),
}));

vi.mock("@/lib/redis", () => ({ getRedis: mocks.getRedis }));
vi.mock("@/lib/db/brands", () => ({ getBrandSettings: mocks.getBrandSettings }));
vi.mock("@/lib/db/users", () => ({ getUserEmail: mocks.getUserEmail }));

const { spendDailyCap, peekDailyCap } = await import("@/lib/caps/daily");
const { CAP_COPY } = await import("@/lib/caps/limits");
const { secondsUntilLocalMidnight } = await import("@/lib/caps/day");

const store = new Map<string, number>();
const redis = {
  incr: vi.fn(async (key: string) => {
    const next = (store.get(key) ?? 0) + 1;
    store.set(key, next);
    return next;
  }),
  get: vi.fn(async (key: string) => store.get(key) ?? null),
  expire: vi.fn(async () => 1),
};

const now = new Date("2026-12-11T18:29:00Z");
const input = { kind: "cloudTurns", userId: "user-1", brandId: "brand-1", email: "a@x.com", now } as const;

beforeEach(() => {
  store.clear();
  redis.incr.mockClear();
  redis.get.mockClear();
  redis.expire.mockClear();
  mocks.getRedis.mockReset().mockReturnValue(redis);
  mocks.getBrandSettings.mockReset().mockResolvedValue({ timezone: "Asia/Kolkata", name: "B" });
  mocks.getUserEmail.mockReset().mockResolvedValue(null);
  vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com");
});

describe("spendDailyCap", () => {
  it("spends 20 cloud turns and refuses the 21st", async () => {
    for (let i = 0; i < 20; i += 1) {
      expect(await spendDailyCap(input)).toEqual({ ok: true });
    }

    expect(await spendDailyCap(input)).toEqual({
      ok: false,
      message: CAP_COPY.cloudTurns,
      retryAfter: 60,
    });
  });

  it("keys by user and local day and sets expiry once", async () => {
    await spendDailyCap(input);
    await spendDailyCap(input);

    expect(redis.incr).toHaveBeenCalledWith("cap:cloudTurns:user-1:2026-12-11");
    expect(redis.expire).toHaveBeenCalledTimes(1);
    expect(redis.expire).toHaveBeenCalledWith(
      "cap:cloudTurns:user-1:2026-12-11",
      secondsUntilLocalMidnight(now, "Asia/Kolkata") + 3600,
    );
  });

  it("never caps the owner", async () => {
    for (let i = 0; i < 25; i += 1) {
      expect(await spendDailyCap({ ...input, email: "Owner@X.com " })).toEqual({ ok: true });
    }

    expect(redis.incr).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
  });

  it("looks up the email when none is given", async () => {
    mocks.getUserEmail.mockResolvedValue("owner@x.com");

    expect(await spendDailyCap({ ...input, email: undefined })).toEqual({ ok: true });
    expect(mocks.getUserEmail).toHaveBeenCalledWith("user-1");
    expect(redis.incr).not.toHaveBeenCalled();
  });

  it("uses the brand time zone, falling back to UTC", async () => {
    const late = new Date("2026-12-11T18:30:00Z");

    await spendDailyCap({ ...input, now: late });
    expect(redis.incr).toHaveBeenLastCalledWith("cap:cloudTurns:user-1:2026-12-12");

    mocks.getBrandSettings.mockResolvedValue({ timezone: "Mars/Base", name: "B" });
    await spendDailyCap({ ...input, now: late });
    expect(redis.incr).toHaveBeenLastCalledWith("cap:cloudTurns:user-1:2026-12-11");

    mocks.getBrandSettings.mockResolvedValue(null);
    await spendDailyCap({ ...input, now: late });
    expect(redis.incr).toHaveBeenLastCalledWith("cap:cloudTurns:user-1:2026-12-11");
  });

  it("allows when Redis is not configured", async () => {
    mocks.getRedis.mockReturnValue(null);

    expect(await spendDailyCap(input)).toEqual({ ok: true });
  });
});

describe("peekDailyCap", () => {
  it("does not increment", async () => {
    for (let i = 0; i < 19; i += 1) {
      await spendDailyCap(input);
    }

    expect(await peekDailyCap(input)).toEqual({ ok: true });
    await spendDailyCap(input);

    const result = await peekDailyCap(input);

    expect(result).toMatchObject({ ok: false, message: CAP_COPY.cloudTurns });
    expect(store.get("cap:cloudTurns:user-1:2026-12-11")).toBe(20);
  });
});
