import { describe, expect, it } from "vitest";
import { PUBLISH_FAILURE, scheduleMessage } from "@/lib/publish/copy";
import { formatLocalTime } from "@/lib/studio/view-model";

describe("scheduleMessage", () => {
  const at = "2026-12-14T14:30:00.000Z";

  it("says a right-away publish is under way", () => {
    expect(scheduleMessage({ kind: "scheduled", at, now: true }, "X", "UTC")).toBe(
      "Publishing the X post now. I'll send the link when it's live.",
    );
  });

  it("says when a later post is scheduled", () => {
    expect(scheduleMessage({ kind: "scheduled", at, now: false }, "LinkedIn", "Europe/Berlin")).toBe(
      `Scheduled the LinkedIn post for ${formatLocalTime(at, "Europe/Berlin")}.`,
    );
  });

  it("points to the Channels page when no account is connected", () => {
    expect(scheduleMessage({ kind: "waiting_for_account" }, "Threads", "UTC")).toBe(
      "Approved. Connect Threads on the Channels page and I'll schedule it.",
    );
  });

  it("says the draft changed", () => {
    expect(scheduleMessage({ kind: "not_schedulable" }, "X", "UTC")).toBe("That draft changed. Showing the latest.");
  });
});

describe("PUBLISH_FAILURE", () => {
  it("words each failure reason exactly", () => {
    expect(PUBLISH_FAILURE.notConnected("X")).toBe("X isn't connected. Connect it on the Channels page, then tap Retry.");
    expect(PUBLISH_FAILURE.reconnect("LinkedIn")).toBe(
      "harpy lost access to LinkedIn. Sign in again on the Channels page, then tap Retry.",
    );
    expect(PUBLISH_FAILURE.dailyLimit).toBe("harpy posts at most 25 times a day. Tap Retry tomorrow.");
    expect(PUBLISH_FAILURE.image("it's larger than 5 MB")).toBe("The image can't be posted: it's larger than 5 MB.");
    expect(PUBLISH_FAILURE.unknownOutcome("Threads")).toBe(
      "Threads didn't confirm the post. Check your profile before you tap Retry.",
    );
    expect(PUBLISH_FAILURE.generic("X", "Duplicate content.")).toBe("X said: Duplicate content.");
  });
});
