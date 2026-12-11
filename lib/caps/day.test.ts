import { describe, expect, it } from "vitest";
import { localDayKey, secondsUntilLocalMidnight } from "@/lib/caps/day";

describe("localDayKey", () => {
  it("rolls over at local midnight in Asia/Kolkata", () => {
    expect(localDayKey(new Date("2026-12-11T18:29:00Z"), "Asia/Kolkata")).toBe("2026-12-11");
    expect(localDayKey(new Date("2026-12-11T18:30:00Z"), "Asia/Kolkata")).toBe("2026-12-12");
  });

  it("uses the previous day west of UTC", () => {
    expect(localDayKey(new Date("2026-12-11T03:00:00Z"), "America/New_York")).toBe("2026-12-10");
  });

  it("treats an invalid or empty zone as UTC", () => {
    const now = new Date("2026-12-11T23:30:00Z");

    expect(localDayKey(now, "Mars/Base")).toBe(localDayKey(now, "UTC"));
    expect(localDayKey(now, "")).toBe("2026-12-11");
    expect(secondsUntilLocalMidnight(now, "Mars/Base")).toBe(1800);
    expect(secondsUntilLocalMidnight(now, "")).toBe(1800);
  });
});

describe("secondsUntilLocalMidnight", () => {
  it("counts to local midnight", () => {
    expect(secondsUntilLocalMidnight(new Date("2026-12-11T18:29:00Z"), "Asia/Kolkata")).toBe(60);
  });

  it("returns a full day exactly at midnight", () => {
    expect(secondsUntilLocalMidnight(new Date("2026-12-11T18:30:00Z"), "Asia/Kolkata")).toBe(86_400);
  });
});
