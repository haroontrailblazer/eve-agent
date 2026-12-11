import { PgDialect } from "drizzle-orm/pg-core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JobRecord } from "@/lib/jobs/types";
import { ProviderError } from "@/lib/social/http";
import type { SocialAccountRecord } from "@/lib/social/types";

const mocks = vi.hoisted(() => ({
  execute: vi.fn(),
  enqueueJob: vi.fn(),
  getSocialAccountById: vi.fn(),
  markAccountNeedsReauth: vi.fn(),
  getAccessToken: vi.fn(),
  getSocialAppConfig: vi.fn(),
}));

vi.mock("@/lib/db/client", () => ({ db: { execute: mocks.execute } }));
vi.mock("@/lib/jobs/store", () => ({ enqueueJob: mocks.enqueueJob }));
vi.mock("@/lib/social/accounts", () => ({
  getSocialAccountById: mocks.getSocialAccountById,
  markAccountNeedsReauth: mocks.markAccountNeedsReauth,
}));
vi.mock("@/lib/social/tokens", () => ({ getAccessToken: mocks.getAccessToken }));
vi.mock("@/lib/social/config", () => ({ getSocialAppConfig: mocks.getSocialAppConfig }));
vi.mock("@/lib/social/providers", () => ({ getProvider: (platform: string) => ({ platform }) }));

const { ensureUpkeepJobs, runTokenUpkeep } = await import("@/lib/social/upkeep");

const NOW = new Date("2026-12-11T10:00:00.000Z");
const DAY = 86_400_000;
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);
const ahead = (days: number) => new Date(NOW.getTime() + days * DAY);

function account(overrides: Partial<SocialAccountRecord> = {}): SocialAccountRecord {
  return {
    id: "a1",
    brandId: "b1",
    platform: "threads",
    externalUserId: "u",
    handle: "@h",
    status: "active",
    scopes: "",
    accessExpiresAt: null,
    refreshExpiresAt: null,
    tokensUpdatedAt: NOW,
    lastError: null,
    connectedByUserId: null,
    ...overrides,
  };
}

function job(): JobRecord<"token_upkeep"> {
  return {
    id: "j1",
    brandId: "b1",
    kind: "token_upkeep",
    payload: { accountId: "a1" },
    nextRunAt: NOW,
    status: "running",
    attempts: 1,
    leaseToken: "l",
    lastError: null,
    dedupeKey: "upkeep:a1",
  };
}

const NEXT = new Date(NOW.getTime() + DAY);

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSocialAppConfig.mockReturnValue({ clientId: "c", clientSecret: "s" });
  mocks.getAccessToken.mockResolvedValue("tok");
  mocks.markAccountNeedsReauth.mockResolvedValue(true);
  mocks.enqueueJob.mockResolvedValue({});
});

describe("runTokenUpkeep", () => {
  it("returns done with no provider call for a missing account", async () => {
    mocks.getSocialAccountById.mockResolvedValue(null);
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("returns done with no provider call for a revoked account", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ status: "revoked" }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("refreshes a threads token 8 days old with a forced refresh and reschedules in 24 h", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ tokensUpdatedAt: ago(8) }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.getAccessToken.mock.calls[0]![1]).toMatchObject({ now: NOW, force: true });
  });

  it("does not refresh a threads token 2 days old", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ tokensUpdatedAt: ago(2) }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("keeps an x token alive after 30 days but not before", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "x", tokensUpdatedAt: ago(29) }));
    await runTokenUpkeep(job(), NOW);
    expect(mocks.getAccessToken).not.toHaveBeenCalled();

    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "x", tokensUpdatedAt: ago(30) }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    expect(mocks.getAccessToken).toHaveBeenCalledTimes(1);
    expect(mocks.getAccessToken.mock.calls[0]![1]).toMatchObject({ force: true });
  });

  it("marks needs_reauth and enqueues revoked once when an x refresh is rejected", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "x", tokensUpdatedAt: ago(31) }));
    mocks.getAccessToken.mockRejectedValue(new ProviderError({ kind: "auth", status: 401, detail: "" }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.markAccountNeedsReauth).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith({
      brandId: "b1",
      kind: "notify_reconnect",
      payload: { accountId: "a1", reason: "revoked" },
      runAt: NOW,
      dedupeKey: "reconnect:a1:revoked:none",
    });
  });

  it("does not enqueue revoked when another path already marked the account", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "x", tokensUpdatedAt: ago(31) }));
    mocks.getAccessToken.mockRejectedValue(new ProviderError({ kind: "auth", status: 401, detail: "" }));
    mocks.markAccountNeedsReauth.mockResolvedValue(false);
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("rethrows a retryable refresh error so the job retries", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ tokensUpdatedAt: ago(9) }));
    mocks.getAccessToken.mockRejectedValue(new ProviderError({ kind: "retryable", status: 503, detail: "" }));
    await expect(runTokenUpkeep(job(), NOW)).rejects.toThrow();
    expect(mocks.markAccountNeedsReauth).not.toHaveBeenCalled();
  });

  // I2: a permanent or ambiguous error won't clear in minutes, and a dead job
  // would be re-enqueued by the heartbeat at once. Try again tomorrow.
  it.each([
    ["permanent", 403],
    ["ambiguous", null],
  ] as const)("reschedules in 24 h on a %s refresh error, leaving the account active", async (kind, status) => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getSocialAccountById.mockResolvedValue(account({ tokensUpdatedAt: ago(9) }));
    mocks.getAccessToken.mockRejectedValue(new ProviderError({ kind, status, detail: "Something went wrong" }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    expect(mocks.markAccountNeedsReauth).not.toHaveBeenCalled();
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it("rethrows an unexpected error so the job retries", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ tokensUpdatedAt: ago(9) }));
    mocks.getAccessToken.mockRejectedValue(new Error("db blip"));
    await expect(runTokenUpkeep(job(), NOW)).rejects.toThrow("db blip");
  });

  it("reminds once per token when linkedin has 9 days left, and again the next day with the same key", async () => {
    const expiry = ahead(9);
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "linkedin", accessExpiresAt: expiry }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    const expected = {
      brandId: "b1",
      kind: "notify_reconnect",
      payload: { accountId: "a1", reason: "expiring" },
      runAt: NOW,
      dedupeKey: `reconnect:a1:expiring:${expiry.toISOString()}`,
    };
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expected);

    const tomorrow = new Date(NOW.getTime() + DAY);
    expect(await runTokenUpkeep(job(), tomorrow)).toEqual({
      kind: "reschedule",
      at: new Date(tomorrow.getTime() + DAY),
    });
    expect(mocks.enqueueJob).toHaveBeenLastCalledWith({ ...expected, runAt: tomorrow });
    expect(mocks.enqueueJob.mock.calls[1]![0].dedupeKey).toBe(expected.dedupeKey);
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
  });

  it("does not remind when linkedin has 11 days left", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "linkedin", accessExpiresAt: ahead(11) }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "reschedule", at: NEXT });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });

  it("marks an expired linkedin login, enqueues expired and returns done", async () => {
    const expiry = ago(1);
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "linkedin", accessExpiresAt: expiry }));
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.markAccountNeedsReauth).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueJob).toHaveBeenCalledWith({
      brandId: "b1",
      kind: "notify_reconnect",
      payload: { accountId: "a1", reason: "expired" },
      runAt: NOW,
      dedupeKey: `reconnect:a1:expired:${expiry.toISOString()}`,
    });
  });

  it("does not enqueue expired when the mark did not transition", async () => {
    mocks.getSocialAccountById.mockResolvedValue(account({ platform: "linkedin", accessExpiresAt: ago(1) }));
    mocks.markAccountNeedsReauth.mockResolvedValue(false);
    expect(await runTokenUpkeep(job(), NOW)).toEqual({ kind: "done" });
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });
});

describe("ensureUpkeepJobs", () => {
  it("runs one query and enqueues token_upkeep at now for each account without a live job", async () => {
    mocks.execute.mockResolvedValue({
      rows: [
        { id: "a1", brand_id: "b1" },
        { id: "a2", brand_id: "b2" },
      ],
    });
    await ensureUpkeepJobs(NOW);
    expect(mocks.execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(mocks.execute.mock.calls[0]![0]);
    expect(query.sql).toContain(`"status" = 'active'`);
    expect(query.sql).toContain("upkeep:");
    expect(query.sql).toMatch(/'pending'/);
    expect(query.sql).toMatch(/'running'/);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(2);
    expect(mocks.enqueueJob).toHaveBeenCalledWith({
      brandId: "b1",
      kind: "token_upkeep",
      payload: { accountId: "a1" },
      runAt: NOW,
      dedupeKey: "upkeep:a1",
    });
    expect(mocks.enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ dedupeKey: "upkeep:a2", brandId: "b2" }));
  });

  it("keeps going when one enqueue fails", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.execute.mockResolvedValue({
      rows: [
        { id: "a1", brand_id: "b1" },
        { id: "a2", brand_id: "b2" },
      ],
    });
    mocks.enqueueJob.mockRejectedValueOnce(new Error("db down")).mockResolvedValue({});
    await ensureUpkeepJobs(NOW);
    expect(mocks.enqueueJob).toHaveBeenCalledTimes(2);
    spy.mockRestore();
  });

  it("enqueues nothing when every account has a live job", async () => {
    mocks.execute.mockResolvedValue({ rows: [] });
    await ensureUpkeepJobs(NOW);
    expect(mocks.enqueueJob).not.toHaveBeenCalled();
  });
});
