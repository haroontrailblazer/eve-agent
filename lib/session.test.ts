import { beforeEach, describe, expect, it, vi } from "vitest";

const getSession = vi.fn();
const getSetupStatus = vi.fn();
const isApproved = vi.fn();
const getAccessStatus = vi.fn();

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/auth", () => ({
  auth: { api: { getSession: (...args: unknown[]) => getSession(...args) } },
}));
vi.mock("@/lib/setup", () => ({ getSetupStatus: (...args: unknown[]) => getSetupStatus(...args) }));
vi.mock("@/lib/access/status", () => ({
  getAccessStatus: (...args: unknown[]) => getAccessStatus(...args),
  isApproved: (...args: unknown[]) => isApproved(...args),
}));

import { getServerViewer, getViewerAccess } from "@/lib/session";

const sessionUser = { email: "a@x.com", id: "u1", image: null, name: "A" };

beforeEach(() => {
  getSession.mockReset().mockResolvedValue({ user: sessionUser });
  getSetupStatus.mockReset().mockResolvedValue({ appReady: true });
  isApproved.mockReset().mockResolvedValue(true);
  getAccessStatus.mockReset().mockResolvedValue("approved");
});

describe("getServerViewer", () => {
  it("returns the viewer for an approved user", async () => {
    expect(await getServerViewer()).toEqual({ email: "a@x.com", id: "u1", image: null, name: "A" });
    expect(isApproved).toHaveBeenCalledWith({ email: "a@x.com", id: "u1" });
  });

  it("is null for a pending or rejected user", async () => {
    isApproved.mockResolvedValue(false);

    expect(await getServerViewer()).toBeNull();
  });

  it("is null without a session", async () => {
    getSession.mockResolvedValue(null);

    expect(await getServerViewer()).toBeNull();
  });

  it("is null without reading the session when the app is not ready", async () => {
    expect(await getServerViewer({ appReady: false } as never)).toBeNull();
    expect(getSession).not.toHaveBeenCalled();
  });

  it("is null when the status check throws", async () => {
    isApproved.mockRejectedValue(new Error("db down"));

    expect(await getServerViewer()).toBeNull();
  });
});

describe("getViewerAccess", () => {
  it("is signed out without a session", async () => {
    getSession.mockResolvedValue(null);

    expect(await getViewerAccess()).toEqual({ email: null, state: "signed-out" });
  });

  it.each(["pending", "rejected", "approved"] as const)("reports %s", async (state) => {
    getAccessStatus.mockResolvedValue(state);

    expect(await getViewerAccess()).toEqual({ email: "a@x.com", state });
    expect(getAccessStatus).toHaveBeenCalledWith({ email: "a@x.com", id: "u1" });
  });

  it("is signed out when the app is not ready", async () => {
    expect(await getViewerAccess({ appReady: false } as never)).toEqual({
      email: null,
      state: "signed-out",
    });
    expect(getSession).not.toHaveBeenCalled();
  });

  it("is signed out when the status read throws", async () => {
    getAccessStatus.mockRejectedValue(new Error("db down"));

    expect(await getViewerAccess()).toEqual({ email: null, state: "signed-out" });
  });
});
