import { describe, expect, it } from "vitest";
import { studioDraft } from "@/lib/studio/test-fixtures";
import { buildWeek, isoToLocalInput, localInputToIso, weekRange, weekStartFor } from "@/lib/calendar/view-model";

describe("weekStartFor", () => {
  it("gives the local Monday", () => {
    expect(weekStartFor(new Date("2026-12-13T20:00:00Z"), "Asia/Kolkata")).toBe("2026-12-14");
    expect(weekStartFor(new Date("2026-12-13T12:00:00Z"), "Asia/Kolkata")).toBe("2026-12-07");
  });
});

describe("weekRange", () => {
  it("covers local Monday to the next Monday", () => {
    const { from, to } = weekRange("2026-12-14", "Asia/Kolkata");
    expect(from.toISOString()).toBe("2026-12-13T18:30:00.000Z");
    expect(to.toISOString()).toBe("2026-12-20T18:30:00.000Z");
  });
});

describe("localInputToIso", () => {
  it("handles the spring-forward day in London", () => {
    expect(localInputToIso("2027-03-28T09:30", "Europe/London")).toBe("2027-03-28T08:30:00.000Z");
    expect(localInputToIso("2027-03-27T09:30", "Europe/London")).toBe("2027-03-27T09:30:00.000Z");
  });
  it("returns null for invalid input", () => {
    expect(localInputToIso("nope", "UTC")).toBeNull();
    expect(localInputToIso("2027-02-31T09:30", "UTC")).toBeNull();
  });
});

describe("isoToLocalInput", () => {
  it("formats in the zone", () => {
    expect(isoToLocalInput("2027-03-28T08:30:00.000Z", "Europe/London")).toBe("2027-03-28T09:30");
  });
});

describe("buildWeek", () => {
  it("puts a late-UTC post on the next local day and sorts by time", () => {
    const week = buildWeek({
      weekStart: "2026-12-14",
      timezone: "Asia/Kolkata",
      drafts: [
        studioDraft({ id: "late", status: "published", publishedAt: "2026-12-14T23:30:00Z", scheduledAt: "2026-12-14T10:00:00Z", externalUrl: "https://x.com/p" }),
        studioDraft({ id: "b", status: "scheduled", scheduledAt: "2026-12-15T09:00:00Z", text: "Second\nmore" }),
        studioDraft({ id: "a", status: "failed", scheduledAt: "2026-12-15T03:00:00Z", error: "nope" }),
      ],
    });
    expect(week.days).toHaveLength(7);
    expect(week.days[0].label).toBe("Mon 14");
    expect(week.days[0].items).toHaveLength(0);
    expect(week.days[1].items.map((i) => i.draftId)).toEqual(["late", "a", "b"]);
    expect(week.days[1].items[0].url).toBe("https://x.com/p");
    expect(week.days[1].items[1].error).toBe("nope");
    expect(week.days[1].items[2].title).toBe("Second");
  });
});
