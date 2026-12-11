import { beforeEach, describe, expect, it, vi } from "vitest";

const store = vi.hoisted(() => ({ findAccessStatus: vi.fn(), createAccessRow: vi.fn() }));
vi.mock("@/lib/access/store", () => store);
const brands = vi.hoisted(() => ({ findBrandOwner: vi.fn() }));
vi.mock("@/lib/db/brands", () => brands);

import {
  ACCESS_TRANSITIONS,
  getAccessStatus,
  isApproved,
  isBrandOwnerApproved,
} from "@/lib/access/status";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("HARPY_OWNER_EMAIL", "owner@x.com");
  vi.stubEnv("HARPY_ALLOWED_EMAILS", "pre@x.com");
  store.findAccessStatus.mockReset().mockResolvedValue(null);
  store.createAccessRow.mockReset().mockImplementation(async (_id: string, s: string) => s);
});

describe("getAccessStatus", () => {
  it("approves the owner without touching the store, even with a rejected row", async () => {
    store.findAccessStatus.mockResolvedValue("rejected");
    await expect(getAccessStatus({ id: "u-o", email: " Owner@X.com " })).resolves.toBe("approved");
    expect(store.findAccessStatus).not.toHaveBeenCalled();
    expect(store.createAccessRow).not.toHaveBeenCalled();
  });

  it("keeps a rejected row for a pre-approved email", async () => {
    store.findAccessStatus.mockResolvedValue("rejected");
    await expect(getAccessStatus({ id: "u-p", email: "pre@x.com" })).resolves.toBe("rejected");
    expect(store.createAccessRow).not.toHaveBeenCalled();
  });

  it("keeps an approved row for an email no longer on the list", async () => {
    store.findAccessStatus.mockResolvedValue("approved");
    await expect(getAccessStatus({ id: "u-g", email: "gone@x.com" })).resolves.toBe("approved");
  });

  it("creates an approved row for a pre-approved email with no row", async () => {
    await expect(getAccessStatus({ id: "u-p", email: "pre@x.com" })).resolves.toBe("approved");
    expect(store.createAccessRow).toHaveBeenCalledWith("u-p", "approved");
  });

  it("creates a pending row for anyone else with no row", async () => {
    await expect(getAccessStatus({ id: "u-n", email: "new@x.com" })).resolves.toBe("pending");
    expect(store.createAccessRow).toHaveBeenCalledWith("u-n", "pending");
  });

  it("returns the winning row when another request created one first", async () => {
    store.createAccessRow.mockResolvedValue("rejected");
    await expect(getAccessStatus({ id: "u-n", email: "new@x.com" })).resolves.toBe("rejected");
  });

  it("treats the owner email as a normal person when HARPY_OWNER_EMAIL is unset", async () => {
    vi.stubEnv("HARPY_OWNER_EMAIL", "");
    await expect(getAccessStatus({ id: "u-o", email: "owner@x.com" })).resolves.toBe("pending");
  });
});

describe("isApproved", () => {
  it("is true only for approved", async () => {
    store.findAccessStatus.mockResolvedValue("approved");
    await expect(isApproved({ id: "a", email: "a@x.com" })).resolves.toBe(true);
    store.findAccessStatus.mockResolvedValue("pending");
    await expect(isApproved({ id: "a", email: "a@x.com" })).resolves.toBe(false);
    store.findAccessStatus.mockResolvedValue("rejected");
    await expect(isApproved({ id: "a", email: "a@x.com" })).resolves.toBe(false);
  });
});

describe("ACCESS_TRANSITIONS", () => {
  it("matches the decision table", () => {
    expect(ACCESS_TRANSITIONS).toEqual({
      approve: { from: ["pending", "rejected"], to: "approved" },
      reject: { from: ["pending"], to: "rejected" },
      remove: { from: ["approved"], to: "rejected" },
    });
  });
});

describe("isBrandOwnerApproved", () => {
  it("is false when the owner's stored status is rejected", async () => {
    brands.findBrandOwner.mockResolvedValue({ id: "u1", email: "new@x.com" });
    store.findAccessStatus.mockResolvedValue("rejected");
    await expect(isBrandOwnerApproved("b1")).resolves.toBe(false);
  });

  it("is false when the brand has no owner", async () => {
    brands.findBrandOwner.mockResolvedValue(null);
    await expect(isBrandOwnerApproved("b1")).resolves.toBe(false);
  });

  it("is true for the owner's email", async () => {
    brands.findBrandOwner.mockResolvedValue({ id: "u-o", email: "owner@x.com" });
    await expect(isBrandOwnerApproved("b1")).resolves.toBe(true);
  });
});
