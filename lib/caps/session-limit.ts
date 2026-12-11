// eve's session-limit prompt. When a session's usage window reaches the agent's
// limit (lib/agent-limits.ts), eve pauses the turn and asks to continue.
// Continue starts a new usage window and resumes the same turn, so it costs as
// much as a new message and counts as a cloud turn on every channel.
//
// eve doesn't export these, so they mirror eve/dist/src/harness/hitl/budget-request.js:
// the request id is `<sessionId>:<turn>:limit:usage:<window>` (older sessions
// may use input, output or token-cost), and Continue's option id is "continue".
// lib/caps/session-limit.test.ts checks them against eve's own prompt.

export const SESSION_LIMIT_CONTINUE = "continue";

export function isSessionLimitRequestId(requestId: string): boolean {
  return (
    /:limit:(?:usage|input|output):\d+$/u.test(requestId) ||
    /:limit:token-cost:\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(requestId)
  );
}

// True when the answers approve the session-limit prompt. Takes the raw
// inputResponses from a request body, so anything that isn't a list of
// answers is false.
export function continuesSessionLimit(responses: unknown): boolean {
  if (!Array.isArray(responses)) {
    return false;
  }

  return responses.some((response: unknown) => {
    if (typeof response !== "object" || response === null) {
      return false;
    }

    const { optionId, requestId } = response as { optionId?: unknown; requestId?: unknown };

    return optionId === SESSION_LIMIT_CONTINUE && typeof requestId === "string" && isSessionLimitRequestId(requestId);
  });
}
