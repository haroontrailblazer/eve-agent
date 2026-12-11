import { describe, expect, it } from "vitest";
import type { AccessRequestRow } from "@/lib/access/types";
import {
  accessDecisionsFor,
  accessDisplayName,
  accessRowTime,
  groupAccessRequests,
  waitingScreenState,
} from "@/lib/access/view";

describe("waitingScreenState", () => {
  it("is null with no access or signed out", () => {
    expect(waitingScreenState(null)).toBeNull();
    expect(waitingScreenState({ email: null, state: "signed-out" })).toBeNull();
  });

  it("maps pending and rejected to themselves", () => {
    expect(waitingScreenState({ email: "a@x.com", state: "pending" })).toBe("pending");
    expect(waitingScreenState({ email: "a@x.com", state: "rejected" })).toBe("rejected");
  });

  it("is null for approved", () => {
    expect(waitingScreenState({ email: "a@x.com", state: "approved" })).toBeNull();
  });
});

describe("access grouping helpers", () => {
  const row = (over: Partial<AccessRequestRow>): AccessRequestRow => ({
    decidedAt: null,
    email: "a@x.com",
    image: null,
    name: "A",
    requestedAt: "2026-12-11T09:00:00Z",
    status: "pending",
    userId: "u",
    ...over,
  });

  it("groups rows and sorts each group newest first", () => {
    const groups = groupAccessRequests([
      row({ requestedAt: "2026-12-11T10:00:00Z", userId: "w1" }),
      row({ requestedAt: "2026-12-11T11:00:00Z", userId: "w2" }),
      row({ requestedAt: "2026-12-05T10:00:00Z", status: "approved", userId: "a1" }),
      row({ decidedAt: "2026-12-08T10:00:00Z", requestedAt: "2026-12-01T10:00:00Z", status: "approved", userId: "a2" }),
      row({ decidedAt: "2026-12-02T10:00:00Z", status: "rejected", userId: "r1" }),
    ]);

    expect(groups.waiting.map((r) => r.userId)).toEqual(["w2", "w1"]);
    expect(groups.approved.map((r) => r.userId)).toEqual(["a2", "a1"]);
    expect(groups.rejected.map((r) => r.userId)).toEqual(["r1"]);
  });

  it("maps each status to its decisions", () => {
    expect(accessDecisionsFor("pending")).toEqual(["approve", "reject"]);
    expect(accessDecisionsFor("approved")).toEqual(["remove"]);
    expect(accessDecisionsFor("rejected")).toEqual(["approve"]);
  });

  it("labels the row time", () => {
    const now = new Date("2026-12-11T10:00:00Z");

    expect(accessRowTime(row({ requestedAt: "2026-12-11T09:55:00Z" }), now)).toBe("Asked 5 min ago");
    expect(
      accessRowTime(row({ decidedAt: "2026-12-01T10:00:00Z", status: "rejected" }), now),
    ).toBe("Rejected Dec 1");
    expect(accessRowTime(row({ status: "approved" }), now)).toBe("Approved 1 h ago");
  });

  it("falls back to the email for a blank name", () => {
    expect(accessDisplayName(row({ email: "a@x.com", name: "  " }))).toBe("a@x.com");
    expect(accessDisplayName(row({ name: " Ada " }))).toBe("Ada");
  });
});
