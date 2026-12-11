import { describe, expect, it } from "vitest";
import { classifyEveRequest, messageFingerprint } from "@/lib/eve-request";

const base = "https://harpy.test";

function post(path: string, body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) {
  return new Request(`${base}${path}`, {
    body: typeof body === "string" ? body : JSON.stringify(body),
    headers,
    method: "POST",
  });
}

describe("classifyEveRequest", () => {
  it("treats the stream GET as other", async () => {
    expect(await classifyEveRequest(new Request(`${base}/eve/v1/session/s1/stream`))).toBe("other");
  });

  it.each(["cancel", "clear", "reset", "stubs", "reset/"])("treats POST %s as other", async (control) => {
    expect(await classifyEveRequest(post(`/eve/v1/session/s1/${control}`, {}))).toBe("other");
  });

  it("treats POST compact as compact", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session/s1/compact", {}))).toBe("compact");
    expect(await classifyEveRequest(post("/_eve_internal/eve/v1/session/s1/compact/", {}))).toBe("compact");
  });

  it("counts a POST to any other path under the session as a message", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session/s1/rewind", {}))).toBe("message");
    expect(await classifyEveRequest(post("/eve/v1/session/s1/cancel/now", {}))).toBe("message");
    expect(await classifyEveRequest(post("/eve/v1/session/s1/rewind", { inputResponses: [] }))).toBe("message");
  });

  it("leaves POSTs outside the session routes alone", async () => {
    expect(await classifyEveRequest(post("/eve/v1/callback/t1", { message: "hi" }))).toBe("other");
    expect(await classifyEveRequest(post("/eve/v1/sessions", { message: "hi" }))).toBe("other");
  });

  it("treats approving the session-limit prompt as continue", async () => {
    const body = { inputResponses: [{ optionId: "continue", requestId: "wrun_A:3:limit:usage:0" }] };

    expect(await classifyEveRequest(post("/eve/v1/session/wrun_A", body))).toBe("continue");
    expect(await classifyEveRequest(post("/eve/v1/session/wrun_A/", body))).toBe("continue");
  });

  it("treats Stop on the session-limit prompt, or continue on another request, as other", async () => {
    expect(
      await classifyEveRequest(
        post("/eve/v1/session/wrun_A", { inputResponses: [{ optionId: "stop", requestId: "wrun_A:3:limit:usage:0" }] }),
      ),
    ).toBe("other");
    expect(
      await classifyEveRequest(post("/eve/v1/session/wrun_A", { inputResponses: [{ optionId: "continue", requestId: "call_1" }] })),
    ).toBe("other");
  });

  it("treats a session create with a message as a message", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session", { message: "hi" }))).toBe("message");
  });

  it("treats a Studio request as a studio message", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session/s1", { message: "Studio request: Draft idea i1." }))).toBe(
      "studio_message",
    );
  });

  it("treats a respond-only body as other", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session/s1", { inputResponses: [{ id: "a" }] }))).toBe("other");
  });

  it("counts a body with both a message and inputResponses as a message", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session/s1", { inputResponses: [], message: "hi" }))).toBe(
      "message",
    );
  });

  it("counts a non-JSON body as a message", async () => {
    const form = new FormData();
    form.append("file", new Blob(["x"]), "x.txt");

    expect(
      await classifyEveRequest(new Request(`${base}/eve/v1/session`, { body: form, method: "POST" })),
    ).toBe("message");
    expect(await classifyEveRequest(post("/eve/v1/session", "not json"))).toBe("message");
  });

  it("counts a JSON body that is not an object as a message", async () => {
    expect(await classifyEveRequest(post("/eve/v1/session", "[1]"))).toBe("message");
  });

  it("ignores a service prefix", async () => {
    expect(await classifyEveRequest(post("/_eve_internal/eve/v1/session", { message: "hi" }))).toBe("message");
    expect(await classifyEveRequest(post("/_eve_internal/eve/v1/session/s1/cancel", {}))).toBe("other");
  });

  it("leaves the original body readable", async () => {
    const request = post("/eve/v1/session", { message: "hi" });

    await classifyEveRequest(request);

    expect(await request.json()).toEqual({ message: "hi" });
  });
});

describe("messageFingerprint", () => {
  it("is stable for the same path and body, and changes with either", async () => {
    const a = await messageFingerprint(post("/eve/v1/session/s1", { message: "hi" }));

    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(await messageFingerprint(post("/eve/v1/session/s1", { message: "hi" }))).toBe(a);
    expect(await messageFingerprint(post("/eve/v1/session/s2", { message: "hi" }))).not.toBe(a);
    expect(await messageFingerprint(post("/eve/v1/session/s1", { message: "yo" }))).not.toBe(a);
  });

  it("leaves the body readable", async () => {
    const request = post("/eve/v1/session/s1", { message: "hi" });

    await messageFingerprint(request);

    expect(await request.json()).toEqual({ message: "hi" });
  });
});
