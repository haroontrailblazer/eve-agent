import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ listAccessRequests: vi.fn(), setAccessStatus: vi.fn() }));
vi.mock("@/lib/access/store", () => store);
vi.mock("@/lib/db/brands", () => ({ findBrandOwner: vi.fn() }));

import { decideAccessForOwner, listAccessForOwner } from "@/lib/access/admin";
import { ACCESS_COPY } from "@/lib/access/copy";

const owner = { id: "u-o", email: "owner@x.com" };
const other = { id: "u2", email: "a@x.com" };
const row = (userId: string) => ({
  decidedAt: null,
  email: `${userId}@x.com`,
  image: null,
  name: userId,
  requestedAt: "2026-01-01T00:00:00.000Z",
  status: "pending" as const,
  userId,
});

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com");
  store.listAccessRequests.mockReset().mockResolvedValue([row("u-o"), row("u2")]);
  store.setAccessStatus.mockReset().mockResolvedValue(true);
});

describe("listAccessForOwner", () => {
  it("refuses anyone but the owner", async () => {
    for (const caller of [null, other]) {
      expect(await listAccessForOwner(caller)).toEqual({ message: ACCESS_COPY.notOwner, ok: false });
    }
    expect(store.listAccessRequests).not.toHaveBeenCalled();
  });

  it("leaves out the owner's own row", async () => {
    const result = await listAccessForOwner(owner);

    expect(result).toEqual({ ok: true, requests: [row("u2")] });
  });
});

describe("decideAccessForOwner", () => {
  it("refuses a non-owner without writing", async () => {
    expect(await decideAccessForOwner(other, { decision: "approve", userId: "u3" })).toEqual({
      message: ACCESS_COPY.notOwner,
      ok: false,
    });
    expect(store.setAccessStatus).not.toHaveBeenCalled();
  });

  it("refuses a decision on the caller's own id", async () => {
    expect(await decideAccessForOwner(owner, { decision: "remove", userId: "u-o" })).toEqual({
      message: ACCESS_COPY.self,
      ok: false,
    });
    expect(store.setAccessStatus).not.toHaveBeenCalled();
  });

  it("applies each transition with the guarded update", async () => {
    expect(await decideAccessForOwner(owner, { decision: "approve", userId: "u2" })).toEqual({
      ok: true,
      status: "approved",
    });
    expect(store.setAccessStatus).toHaveBeenLastCalledWith({
      decidedByUserId: "u-o",
      from: ["pending", "rejected"],
      to: "approved",
      userId: "u2",
    });

    await decideAccessForOwner(owner, { decision: "remove", userId: "u2" });
    expect(store.setAccessStatus).toHaveBeenLastCalledWith({
      decidedByUserId: "u-o",
      from: ["approved"],
      to: "rejected",
      userId: "u2",
    });

    await decideAccessForOwner(owner, { decision: "reject", userId: "u2" });
    expect(store.setAccessStatus).toHaveBeenLastCalledWith({
      decidedByUserId: "u-o",
      from: ["pending"],
      to: "rejected",
      userId: "u2",
    });
  });

  it("answers stale when the guarded update matched no row", async () => {
    store.setAccessStatus.mockResolvedValue(false);

    expect(await decideAccessForOwner(owner, { decision: "approve", userId: "u2" })).toEqual({
      message: ACCESS_COPY.stale,
      ok: false,
    });
  });

  it("checks the owner env on every call", async () => {
    vi.stubEnv("HARPY_OWNER_EMAIL", "new@x.com");

    expect(await decideAccessForOwner(owner, { decision: "approve", userId: "u2" })).toEqual({
      message: ACCESS_COPY.notOwner,
      ok: false,
    });
    expect(await listAccessForOwner(owner)).toEqual({ message: ACCESS_COPY.notOwner, ok: false });
  });
});
