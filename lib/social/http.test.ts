import { describe, expect, it } from "vitest";
import { ProviderError, requestJson } from "@/lib/social/http";

function reply(status: number, body: unknown, headers: Record<string, string> = {}) {
  return async () => new Response(JSON.stringify(body), { status, headers });
}
function throwing(name: string) {
  return async () => {
    throw Object.assign(new Error("boom"), { name });
  };
}
async function failure(promise: Promise<unknown>): Promise<ProviderError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderError);
    return error as ProviderError;
  }
  throw new Error("expected a ProviderError");
}

describe("requestJson", () => {
  it("returns status and body for 200 JSON", async () => {
    const result = await requestJson("https://x.test", { fetch: reply(200, { ok: true }) });
    expect(result.status).toBe(200);
    expect(result.body).toEqual({ ok: true });
  });

  it("maps 401 to auth", async () => {
    const error = await failure(requestJson("https://x.test", { fetch: reply(401, {}) }));
    expect(error.kind).toBe("auth");
  });

  it("maps 429 with retry-after to retryable", async () => {
    const error = await failure(
      requestJson("https://x.test", { fetch: reply(429, {}, { "retry-after": "30" }) }),
    );
    expect(error.kind).toBe("retryable");
    expect(error.retryAfterMs).toBe(30000);
  });

  it("maps 503 to retryable for reads and ambiguous for writes", async () => {
    const read = await failure(requestJson("https://x.test", { write: false, fetch: reply(503, {}) }));
    const write = await failure(requestJson("https://x.test", { write: true, fetch: reply(503, {}) }));
    expect(read.kind).toBe("retryable");
    expect(write.kind).toBe("ambiguous");
  });

  it("maps 400 to permanent with the provider detail", async () => {
    const error = await failure(
      requestJson("https://x.test", { fetch: reply(400, { detail: "Your Tweet text is too long." }) }),
    );
    expect(error.kind).toBe("permanent");
    expect(error.detail).toBe("Your Tweet text is too long.");
  });

  it("maps 403 to permanent with the provider detail", async () => {
    const error = await failure(requestJson("https://x.test", { fetch: reply(403, { detail: "Duplicate content." }) }));
    expect(error.kind).toBe("permanent");
    expect(error.detail).toBe("Duplicate content.");
  });

  it("maps 402 to permanent", async () => {
    const error = await failure(requestJson("https://x.test", { fetch: reply(402, {}) }));
    expect(error.kind).toBe("permanent");
  });

  it("maps an abort to ambiguous for writes and retryable for reads", async () => {
    const write = await failure(requestJson("https://x.test", { write: true, fetch: throwing("AbortError") }));
    const read = await failure(requestJson("https://x.test", { write: false, fetch: throwing("AbortError") }));
    expect(write.kind).toBe("ambiguous");
    expect(read.kind).toBe("retryable");
  });

  it("lets the caller classify an error from its body before the status rules", async () => {
    const body = { error: { message: "Error validating access token", type: "OAuthException", code: 190 } };
    const classify = (status: number, value: unknown) =>
      status === 400 && (value as { error?: { code?: number } }).error?.code === 190 ? ("auth" as const) : null;
    const auth = await failure(requestJson("https://x.test", { classify, fetch: reply(400, body) }));
    expect(auth.kind).toBe("auth");
    expect(auth.status).toBe(400);
    expect(auth.detail).toBe("Error validating access token");
    // null falls through to the status rules.
    const other = await failure(requestJson("https://x.test", { classify, fetch: reply(400, { error: { code: 100 } }) }));
    expect(other.kind).toBe("permanent");
  });

  it("truncates detail and never echoes request headers or body", async () => {
    const error = await failure(
      requestJson("https://x.test", {
        method: "POST",
        headers: { authorization: "Bearer secret-token" },
        body: "secret-body",
        fetch: reply(400, { error: { message: "x".repeat(300) } }),
      }),
    );
    expect(error.detail.length).toBeLessThanOrEqual(140);
    expect(`${error.message}${error.detail}`).not.toContain("secret");
  });
});
