import { describe, expect, it } from "vitest";
import { continuesSessionLimit, isSessionLimitRequestId, SESSION_LIMIT_CONTINUE } from "@/lib/caps/session-limit";

// eve mints the session-limit prompt here. It is not a public export, so the
// path is read directly: an eve upgrade that changes the id shape fails this.
import { createSessionLimitContinuationRequest } from "../../node_modules/eve/dist/src/harness/hitl/budget-request.js";

const usage = { cacheReadTokens: 0, cacheWriteTokens: 0, inputTokens: 10, outputTokens: 5 };

describe("isSessionLimitRequestId", () => {
  it("recognises the id eve mints for its session-limit prompt", () => {
    const request = createSessionLimitContinuationRequest({
      sessionId: "wrun_A",
      total: usage,
      turnSequence: 3,
      window: usage,
      windowIndex: 0,
    }) as { requestId: string; kind: string; options: { id: string }[] };

    expect(request.kind).toBe("session-limit");
    expect(isSessionLimitRequestId(request.requestId)).toBe(true);
    expect(request.options.map((option) => option.id)).toContain(SESSION_LIMIT_CONTINUE);
  });

  it.each(["wrun_A:3:limit:usage:0", "s:1:limit:input:2", "s:1:limit:output:12", "s:1:limit:token-cost:1.5", "s:1:limit:token-cost:1e-3"])(
    "matches %s",
    (id) => {
      expect(isSessionLimitRequestId(id)).toBe(true);
    },
  );

  it.each(["call_123", "s:1:limit:usage:x", "s:1:limit:usage:1:extra", "approve"])("does not match %s", (id) => {
    expect(isSessionLimitRequestId(id)).toBe(false);
  });
});

describe("continuesSessionLimit", () => {
  const limitId = "wrun_A:3:limit:usage:0";

  it("is true when an answer approves the session-limit prompt", () => {
    expect(continuesSessionLimit([{ optionId: "continue", requestId: limitId }])).toBe(true);
    expect(
      continuesSessionLimit([
        { optionId: "approve", requestId: "call_1" },
        { optionId: "continue", requestId: limitId },
      ]),
    ).toBe(true);
  });

  it("is false for Stop, a tool approval, or anything that isn't a list of answers", () => {
    expect(continuesSessionLimit([{ optionId: "stop", requestId: limitId }])).toBe(false);
    expect(continuesSessionLimit([{ optionId: "continue", requestId: "call_1" }])).toBe(false);
    expect(continuesSessionLimit([{ requestId: limitId, text: "continue" }])).toBe(false);
    expect(continuesSessionLimit([null, "continue", 1])).toBe(false);
    expect(continuesSessionLimit({ optionId: "continue", requestId: limitId })).toBe(false);
    expect(continuesSessionLimit(undefined)).toBe(false);
  });
});
