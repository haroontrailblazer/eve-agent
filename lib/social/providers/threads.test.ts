import { describe, expect, it } from "vitest";
import { ProviderError } from "@/lib/social/http";
import { threadsProvider, waitForContainer } from "@/lib/social/providers/threads";
import type { SocialAccountRecord } from "@/lib/social/types";

const config = { clientId: "app1", clientSecret: "s3cret" };
const now = new Date("2026-12-11T00:00:00Z");
const account: SocialAccountRecord = {
  id: "a1",
  brandId: "b1",
  platform: "threads",
  externalUserId: "9007199254740993123",
  handle: "@harpy",
  status: "active",
  scopes: "",
  accessExpiresAt: null,
  refreshExpiresAt: null,
  tokensUpdatedAt: now,
  lastError: null,
  connectedByUserId: null,
};

type Call = { url: string; init: RequestInit };
function fakeFetch(responses: Array<Response | (() => Response)>) {
  const calls: Call[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses.shift();
    if (!next) throw new Error("unexpected request");
    return typeof next === "function" ? next() : next;
  }) as typeof fetch;
  return { fn, calls };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const noSleep = async () => {};

describe("threadsProvider oauth", () => {
  it("builds the authorize url", () => {
    const url = threadsProvider.authorizeUrl({ config, redirectUri: "https://h.test/cb", state: "s", codeChallenge: null });
    expect(url.startsWith("https://threads.com/oauth/authorize?")).toBe(true);
    expect(url).toContain("client_id=app1");
    expect(url).toContain("scope=threads_basic%2Cthreads_content_publish%2Cthreads_manage_replies");
    expect(url).toContain("response_type=code");
    expect(url).toContain("state=s");
    expect(threadsProvider.usesPkce).toBe(false);
  });

  it("exchanges the code for a short token, then a long-lived one", async () => {
    const { fn, calls } = fakeFetch([
      json(200, { access_token: "short", user_id: 1 }),
      json(200, { access_token: "long", token_type: "bearer", expires_in: 5184000 }),
    ]);
    const tokens = await threadsProvider.exchangeCode({ config, code: "c", redirectUri: "https://h.test/cb", codeVerifier: null, now, fetch: fn });
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://graph.threads.com/oauth/access_token");
    expect(calls[0].init.method).toBe("POST");
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get("client_id")).toBe("app1");
    expect(form.get("client_secret")).toBe("s3cret");
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("c");
    expect(calls[1].url).toContain("https://graph.threads.com/access_token?");
    expect(calls[1].url).toContain("grant_type=th_exchange_token");
    expect(calls[1].url).toContain("access_token=short");
    expect(tokens.accessToken).toBe("long");
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.accessExpiresAt).toEqual(new Date(now.getTime() + 60 * 24 * 3600 * 1000));
  });

  it("never puts the client secret in an error", async () => {
    const { fn } = fakeFetch([json(200, { access_token: "short" }), json(400, { error: { message: "bad" } })]);
    const error = await threadsProvider
      .exchangeCode({ config, code: "c", redirectUri: "https://h.test/cb", codeVerifier: null, now, fetch: fn })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("permanent");
    expect(`${error.message} ${error.detail}`).not.toContain("s3cret");
  });

  it("refreshes with the current access token", async () => {
    const { fn, calls } = fakeFetch([json(200, { access_token: "new", expires_in: 5184000 })]);
    const tokens = await threadsProvider.refresh!({ config, accessToken: "old", refreshToken: null, now, fetch: fn });
    expect(calls[0].url).toBe("https://graph.threads.com/refresh_access_token?grant_type=th_refresh_token&access_token=old");
    expect(tokens.accessToken).toBe("new");
    expect(tokens.refreshToken).toBeNull();
  });

  // I2: Meta answers an expired or revoked token with OAuthException code 190.
  const INVALID_TOKEN = { error: { message: "Error validating access token", type: "OAuthException", code: 190 } };

  it("maps a code 190 refresh error to auth", async () => {
    const { fn } = fakeFetch([json(400, INVALID_TOKEN)]);
    const error = await threadsProvider
      .refresh!({ config, accessToken: "old", refreshToken: null, now, fetch: fn })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("auth");
    expect(error.status).toBe(400);
    expect(`${error.message} ${error.detail}`).not.toContain("old");
  });

  it("keeps any other 400 permanent", async () => {
    const { fn } = fakeFetch([json(400, { error: { message: "Invalid parameter", type: "OAuthException", code: 100 } })]);
    const error = await threadsProvider
      .refresh!({ config, accessToken: "old", refreshToken: null, now, fetch: fn })
      .catch((e) => e);
    expect(error.kind).toBe("permanent");
  });

  it("maps a code 190 error from an API call to auth", async () => {
    const { fn } = fakeFetch([json(400, INVALID_TOKEN)]);
    const error = await threadsProvider.fetchProfile({ accessToken: "tok", fetch: fn }).catch((e) => e);
    expect(error.kind).toBe("auth");
  });

  it("keeps the profile id as an exact string", async () => {
    const { fn, calls } = fakeFetch([new Response('{"id":"17841400000000001234","username":"harpy"}', { status: 200 })]);
    const profile = await threadsProvider.fetchProfile({ accessToken: "tok", fetch: fn });
    expect(calls[0].url).toBe("https://graph.threads.com/v1.0/me?fields=id%2Cusername");
    expect(profile).toEqual({ externalUserId: "17841400000000001234", handle: "@harpy" });
  });
});

describe("waitForContainer", () => {
  it("polls until finished", async () => {
    const { fn } = fakeFetch([json(200, { status: "IN_PROGRESS" }), json(200, { status: "FINISHED" })]);
    const sleeps: number[] = [];
    const result = await waitForContainer({ accessToken: "t", containerId: "c1", fetch: fn, sleep: async (ms) => void sleeps.push(ms) });
    expect(result).toBe("FINISHED");
    expect(sleeps).toEqual([3000]);
  });

  it("times out after maxMs on a fake clock", async () => {
    const { fn, calls } = fakeFetch(Array.from({ length: 20 }, () => () => json(200, { status: "IN_PROGRESS" })));
    const sleeps: number[] = [];
    const result = await waitForContainer({
      accessToken: "t",
      containerId: "c1",
      fetch: fn,
      sleep: async (ms) => void sleeps.push(ms),
      pollMs: 1000,
      maxMs: 3000,
    });
    expect(result).toBe("TIMEOUT");
    expect(sleeps.reduce((a, b) => a + b, 0)).toBe(3000);
    expect(calls.length).toBeLessThanOrEqual(5);
  });
});

describe("threadsProvider publishPart", () => {
  const input = (fn: typeof fetch, over: Record<string, unknown> = {}) => ({
    accessToken: "tok",
    account,
    text: "hello",
    images: [] as { url: string; mediaType: string; byteSize: number }[],
    replyToPostId: null as string | null,
    onPendingRef: async () => {},
    fetch: fn,
    sleep: noSleep,
    ...over,
  });

  it("creates an image container, records it, polls, then publishes", async () => {
    const { fn, calls } = fakeFetch([
      json(200, { id: "c1" }),
      json(200, { status: "IN_PROGRESS" }),
      json(200, { status: "FINISHED" }),
      json(200, { id: "m1" }),
      json(200, { permalink: "https://www.threads.com/@harpy/post/abc" }),
    ]);
    const order: string[] = [];
    const result = await threadsProvider.publishPart(
      input(fn, {
        images: [{ url: "https://blob.test/i.png", mediaType: "image/png", byteSize: 3 }],
        onPendingRef: async (ref: string) => {
          order.push(`pending:${ref}:${calls.length}`);
        },
      }),
    );
    expect(calls[0].url).toBe("https://graph.threads.com/v1.0/9007199254740993123/threads");
    const create = new URLSearchParams(String(calls[0].init.body));
    expect(create.get("media_type")).toBe("IMAGE");
    expect(create.get("image_url")).toBe("https://blob.test/i.png");
    expect(create.get("text")).toBe("hello");
    expect(order).toEqual(["pending:c1:1"]);
    expect(calls[1].url).toContain("/v1.0/c1?fields=status%2Cerror_message");
    expect(calls[3].url).toBe("https://graph.threads.com/v1.0/9007199254740993123/threads_publish");
    expect(new URLSearchParams(String(calls[3].init.body)).get("creation_id")).toBe("c1");
    expect(calls[4].url).toContain("/v1.0/m1?fields=permalink");
    expect(result).toEqual({ postId: "m1", url: "https://www.threads.com/@harpy/post/abc" });
  });

  it("creates a text reply container", async () => {
    const { fn, calls } = fakeFetch([json(200, { id: "c2" }), json(200, { status: "FINISHED" }), json(200, { id: "m2" }), json(200, {})]);
    const result = await threadsProvider.publishPart(input(fn, { replyToPostId: "p1" }));
    const create = new URLSearchParams(String(calls[0].init.body));
    expect(create.get("media_type")).toBe("TEXT");
    expect(create.get("reply_to_id")).toBe("p1");
    expect(create.has("image_url")).toBe(false);
    expect(result).toEqual({ postId: "m2", url: null });
  });

  it("throws permanent when the container errors", async () => {
    const { fn } = fakeFetch([json(200, { id: "c1" }), json(200, { status: "ERROR", error_message: "Bad image" })]);
    const error = await threadsProvider.publishPart(input(fn)).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("permanent");
    expect(error.detail).toContain("Bad image");
  });

  it("throws retryable on a container timeout", async () => {
    const { fn } = fakeFetch([json(200, { id: "c1" }), ...Array.from({ length: 30 }, () => () => json(200, { status: "IN_PROGRESS" }))]);
    const error = await threadsProvider.publishPart(input(fn)).catch((e) => e);
    expect(error.kind).toBe("retryable");
  });

  it("maps a code 190 error from the container call to auth", async () => {
    const { fn } = fakeFetch([json(400, { error: { message: "Error validating access token", type: "OAuthException", code: 190 } })]);
    const error = await threadsProvider.publishPart(input(fn)).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("auth");
  });

  it("treats a container response without an id as retryable", async () => {
    const { fn } = fakeFetch([json(200, {})]);
    const error = await threadsProvider.publishPart(input(fn)).catch((e) => e);
    expect(error.kind).toBe("retryable");
  });

  it("treats a threads_publish response without an id as ambiguous", async () => {
    const { fn } = fakeFetch([json(200, { id: "c1" }), json(200, { status: "FINISHED" }), json(200, {})]);
    const error = await threadsProvider.publishPart(input(fn)).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("ambiguous");
  });
});

describe("threadsProvider checkPart", () => {
  const since = new Date("2026-12-11T00:10:00Z");
  const checkInput = (fn: typeof fetch, over: Record<string, unknown> = {}) => ({
    accessToken: "tok",
    account,
    text: "hello there",
    partIndex: 0,
    pendingRef: "c1" as string | null,
    since,
    fetch: fn,
    ...over,
  });

  it("returns not_found without a pending ref", async () => {
    const { fn, calls } = fakeFetch([]);
    expect(await threadsProvider.checkPart(checkInput(fn, { pendingRef: null }))).toEqual({ kind: "not_found" });
    expect(calls).toHaveLength(0);
  });

  it("returns not_found when the container is not published", async () => {
    const { fn } = fakeFetch([json(200, { status: "FINISHED" })]);
    expect(await threadsProvider.checkPart(checkInput(fn))).toEqual({ kind: "not_found" });
  });

  it("finds a published reply for a later part", async () => {
    const { fn, calls } = fakeFetch([
      json(200, { status: "PUBLISHED" }),
      json(200, { data: [{ id: "r0", text: "other" }, { id: "r1", text: "hello   there", permalink: "https://www.threads.com/@harpy/post/r1" }] }),
    ]);
    const result = await threadsProvider.checkPart(checkInput(fn, { partIndex: 1 }));
    expect(result).toEqual({ kind: "published", postId: "r1", url: "https://www.threads.com/@harpy/post/r1" });
    expect(calls[0].url).toContain("/v1.0/c1?fields=status");
    expect(calls[1].url).toContain("/v1.0/me/replies?");
    expect(calls[1].url).toContain("fields=id%2Ctext%2Cpermalink");
    expect(calls[1].url).toContain(`since=${Math.floor(since.getTime() / 1000) - 60}`);
  });

  it("uses me/threads for part 0 and returns unknown without a match", async () => {
    const { fn, calls } = fakeFetch([json(200, { status: "PUBLISHED" }), json(200, { data: [{ id: "t1", text: "nope" }] })]);
    expect(await threadsProvider.checkPart(checkInput(fn))).toEqual({ kind: "unknown" });
    expect(calls[1].url).toContain("/v1.0/me/threads?");
  });
});
