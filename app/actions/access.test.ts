import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/access/admin", () => ({
  decideAccessForOwner: vi.fn(async () => {
    throw new Error("db down");
  }),
  listAccessForOwner: vi.fn(async () => {
    throw new Error("db down");
  }),
}));
vi.mock("@/lib/session", () => ({ getServerViewer: vi.fn(async () => ({})) }));

import { decideAccessAction, listAccessRequestsAction } from "@/app/actions/access";
import { ACCESS_COPY } from "@/lib/access/copy";

describe("access actions", () => {
  afterEach(() => vi.restoreAllMocks());

  it("logs a fixed label and returns the failed copy when listing throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(listAccessRequestsAction()).resolves.toEqual({ message: ACCESS_COPY.failed, ok: false });
    expect(spy).toHaveBeenCalledWith("Could not list access requests", expect.any(Error));
  });

  it("logs a fixed label and returns the failed copy when deciding throws", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(decideAccessAction({ decision: "approve", userId: "u1" })).resolves.toEqual({
      message: ACCESS_COPY.failed,
      ok: false,
    });
    expect(spy).toHaveBeenCalledWith("Could not decide access", expect.any(Error));
  });
});
