import { describe, expect, it } from "vitest";
import type { SocialAccountRecord } from "@/lib/social/types";
import { socialNoticeFromQuery, toSocialAccountViews } from "@/lib/social/view";

const now = new Date("2026-12-11T00:00:00.000Z");
const day = 24 * 60 * 60 * 1000;

function account(overrides: Partial<SocialAccountRecord>): SocialAccountRecord {
  return {
    id: "a1",
    brandId: "b1",
    platform: "x",
    externalUserId: "u1",
    handle: "@harpy",
    status: "active",
    scopes: "",
    accessExpiresAt: null,
    refreshExpiresAt: null,
    tokensUpdatedAt: now,
    lastError: null,
    connectedByUserId: null,
    ...overrides,
  };
}

const all = { x: true, threads: true, linkedin: true };

describe("toSocialAccountViews", () => {
  it("lists the platforms in order with their states", () => {
    const views = toSocialAccountViews({
      configured: { x: true, threads: true, linkedin: false },
      accounts: [account({ platform: "x", handle: "@harpy" })],
      now,
    });
    expect(views.map((v) => v.platform)).toEqual(["x", "linkedin", "threads"]);
    const byPlatform = Object.fromEntries(views.map((v) => [v.platform, v]));
    expect(byPlatform.x).toMatchObject({ state: "connected", handle: "@harpy", label: "X" });
    expect(byPlatform.threads).toMatchObject({ state: "not_connected", handle: null });
    expect(byPlatform.linkedin).toMatchObject({ state: "not_set_up", handle: null });
  });

  it("sets reconnectBy for linkedin expiring within 10 days", () => {
    const soon = new Date(now.getTime() + 5 * day);
    const [view] = toSocialAccountViews({
      configured: all,
      accounts: [account({ platform: "linkedin", accessExpiresAt: soon })],
      now,
    }).filter((v) => v.platform === "linkedin");
    expect(view?.reconnectBy).toBe(soon.toISOString());
  });

  it("leaves reconnectBy null at 20 days and for other platforms", () => {
    const later = new Date(now.getTime() + 20 * day);
    const soon = new Date(now.getTime() + 5 * day);
    const views = toSocialAccountViews({
      configured: all,
      accounts: [
        account({ platform: "linkedin", accessExpiresAt: later }),
        account({ platform: "x", accessExpiresAt: soon }),
      ],
      now,
    });
    expect(views.every((v) => v.reconnectBy === null)).toBe(true);
  });

  it("reads a revoked account as not connected", () => {
    const views = toSocialAccountViews({
      configured: all,
      accounts: [account({ platform: "x", status: "revoked" })],
      now,
    });
    expect(views.find((v) => v.platform === "x")).toMatchObject({ state: "not_connected", handle: null });
  });

  it("reads needs_reauth", () => {
    const views = toSocialAccountViews({
      configured: all,
      accounts: [account({ platform: "threads", status: "needs_reauth" })],
      now,
    });
    expect(views.find((v) => v.platform === "threads")?.state).toBe("needs_reauth");
  });
});

describe("socialNoticeFromQuery", () => {
  it("covers connected", () => {
    expect(socialNoticeFromQuery({ social: "connected", platform: "x" })).toEqual({
      tone: "success",
      text: "X is connected.",
    });
  });

  it("covers each error reason", () => {
    expect(socialNoticeFromQuery({ social: "error", platform: "linkedin", reason: "denied" })?.text).toBe(
      "LinkedIn wasn't connected. You cancelled the sign-in.",
    );
    expect(socialNoticeFromQuery({ social: "error", platform: "x", reason: "signin" })?.text).toBe(
      "Sign in to harpy first, then connect your accounts.",
    );
    expect(socialNoticeFromQuery({ social: "error", platform: "threads", reason: "not_configured" })?.text).toBe(
      "Threads isn't set up for harpy yet.",
    );
    expect(socialNoticeFromQuery({ social: "error", platform: "threads", reason: "boom" })).toEqual({
      tone: "error",
      text: "Couldn't connect Threads. Try again.",
    });
    expect(socialNoticeFromQuery({ social: "error", platform: "x" })?.text).toBe("Couldn't connect X. Try again.");
  });

  it("returns null for an unknown platform or missing social", () => {
    expect(socialNoticeFromQuery({ social: "connected", platform: "myspace" })).toBeNull();
    expect(socialNoticeFromQuery({ social: "connected" })).toBeNull();
    expect(socialNoticeFromQuery({ platform: "x" })).toBeNull();
    expect(socialNoticeFromQuery({ social: "weird", platform: "x" })).toBeNull();
  });
});
