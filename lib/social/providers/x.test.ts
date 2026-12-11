import { describe, expect, it } from "vitest";
import { ProviderError } from "@/lib/social/http";
import { sameXText, xProvider } from "@/lib/social/providers/x";
import type { SocialAccountRecord } from "@/lib/social/types";

const config = { clientId: "cid", clientSecret: "csecret" };
const now = new Date("2026-12-11T00:00:00Z");
const account: SocialAccountRecord = {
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
const publishInput = (over: Record<string, unknown> = {}) => ({
  accessToken: "tok",
  account,
  text: "hello",
  images: [] as { url: string; mediaType: string; byteSize: number }[],
  replyToPostId: null as string | null,
  onPendingRef: async () => {},
  ...over,
});

describe("xProvider oauth", () => {
  it("builds the authorize url", () => {
    const url = xProvider.authorizeUrl({ config, redirectUri: "https://h.test/cb", state: "s", codeChallenge: "ch" });
    expect(url).toContain("https://x.com/i/oauth2/authorize?");
    expect(url).toContain("code_challenge_method=S256");
    expect(url).toContain("scope=tweet.read%20tweet.write%20users.read%20media%20offline.access");
    expect(url).toContain("code_challenge=ch");
  });

  it("exchanges a code with basic auth and maps expiry", async () => {
    const { fn, calls } = fakeFetch([json(200, { access_token: "at", refresh_token: "rt", expires_in: 7200, scope: "a b" })]);
    const tokens = await xProvider.exchangeCode({ config, code: "c", redirectUri: "https://h.test/cb", codeVerifier: "v", now, fetch: fn });
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Basic ${Buffer.from("cid:csecret").toString("base64")}`);
    const body = String(calls[0].init.body);
    expect(body).not.toContain("client_id");
    expect(body).toContain("code_verifier=v");
    expect(tokens.accessExpiresAt).toEqual(new Date(now.getTime() + 2 * 3600 * 1000));
    expect(tokens.refreshToken).toBe("rt");
  });
});

describe("xProvider refresh", () => {
  const refreshInput = (fn: typeof fetch) => ({ config, accessToken: "at", refreshToken: "rt", now, fetch: fn });

  // I2: X answers a revoked or spent refresh token with 400 invalid_request.
  it("maps a 400 from the token endpoint to auth", async () => {
    const { fn } = fakeFetch([
      json(400, { error: "invalid_request", error_description: "Value passed for the token was invalid." }),
    ]);
    const error = await xProvider.refresh!(refreshInput(fn)).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("auth");
    expect(error.status).toBe(400);
    expect(`${error.message}`).not.toContain("rt");
  });

  it("maps a 401 from the token endpoint to auth", async () => {
    const { fn } = fakeFetch([json(401, { error: "unauthorized_client" })]);
    const error = await xProvider.refresh!(refreshInput(fn)).catch((e) => e);
    expect(error.kind).toBe("auth");
  });

  it("keeps a 503 from the token endpoint retryable", async () => {
    const { fn } = fakeFetch([json(503, {})]);
    const error = await xProvider.refresh!(refreshInput(fn)).catch((e) => e);
    expect(error.kind).toBe("retryable");
  });

  it("returns rotated tokens", async () => {
    const { fn, calls } = fakeFetch([json(200, { access_token: "at2", refresh_token: "rt2", expires_in: 7200 })]);
    const tokens = await xProvider.refresh!(refreshInput(fn));
    expect(tokens).toMatchObject({ accessToken: "at2", refreshToken: "rt2" });
    expect(String(calls[0].init.body)).toContain("grant_type=refresh_token");
  });
});

describe("xProvider publishPart", () => {
  it("downloads, uploads media, then posts", async () => {
    const { fn, calls } = fakeFetch([
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      json(200, { data: { id: "m1" } }),
      json(201, { data: { id: "t1" } }),
    ]);
    const result = await xProvider.publishPart(
      publishInput({ images: [{ url: "https://blob.test/i.png", mediaType: "image/png", byteSize: 3 }], fetch: fn }),
    );
    expect(calls.map((c) => c.url)).toEqual(["https://blob.test/i.png", "https://api.x.com/2/media/upload", "https://api.x.com/2/tweets"]);
    expect(JSON.parse(String(calls[2].init.body)).media).toEqual({ media_ids: ["m1"] });
    expect(result).toEqual({ postId: "t1", url: "https://x.com/harpy/status/t1" });
  });

  it("sends a reply without media", async () => {
    const { fn, calls } = fakeFetch([json(201, { data: { id: "t2" } })]);
    await xProvider.publishPart(publishInput({ replyToPostId: "p1", fetch: fn }));
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.reply).toEqual({ in_reply_to_tweet_id: "p1" });
    expect(body.media).toBeUndefined();
  });

  it("maps 402 to a permanent credits error", async () => {
    const { fn } = fakeFetch([json(402, { detail: "x" })]);
    const error = await xProvider.publishPart(publishInput({ fetch: fn })).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("permanent");
    expect(error.detail).toContain("X API credits ran out");
  });

  it("treats a tweet response without an id as ambiguous", async () => {
    const { fn } = fakeFetch([new Response("", { status: 201 })]);
    const error = await xProvider.publishPart(publishInput({ fetch: fn })).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("ambiguous");
  });

  it("treats a media response without an id as retryable", async () => {
    const { fn } = fakeFetch([new Response(new Uint8Array([1]), { status: 200 }), new Response("", { status: 200 })]);
    const error = await xProvider
      .publishPart(publishInput({ images: [{ url: "https://blob.test/i.png", mediaType: "image/png", byteSize: 1 }], fetch: fn }))
      .catch((e) => e);
    expect(error.kind).toBe("retryable");
  });
});

describe("sameXText and checkPart", () => {
  it("ignores link rewrites and whitespace", () => {
    expect(sameXText("see https://a.co/x now", "see  https://t.co/abc now")).toBe(true);
    expect(sameXText("a", "b")).toBe(false);
  });

  const checkInput = (fn: typeof fetch) => ({ accessToken: "tok", account, text: "hello there", partIndex: 0, pendingRef: null, since: now, fetch: fn });

  it("finds a published part", async () => {
    const { fn, calls } = fakeFetch([json(200, { data: [{ id: "x1", text: "other" }, { id: "x2", text: "hello  there" }] })]);
    const result = await xProvider.checkPart(checkInput(fn));
    expect(result).toEqual({ kind: "published", postId: "x2", url: "https://x.com/harpy/status/x2" });
    expect(calls[0].url).toContain("/2/users/u1/tweets?max_results=10&start_time=2026-12-10T23%3A59%3A00.000Z");
  });

  // M3: X returns &, < and > as HTML entities, and a long post's full text in note_tweet.
  it("decodes &amp;, &lt; and &gt; in X's text before comparing", async () => {
    const { fn } = fakeFetch([json(200, { data: [{ id: "x3", text: "Q&amp;A: 1 &lt; 2 &gt; 0 &amp;lt;" }] })]);
    const result = await xProvider.checkPart({ ...checkInput(fn), text: "Q&A: 1 < 2 > 0 &lt;" });
    expect(result).toEqual({ kind: "published", postId: "x3", url: "https://x.com/harpy/status/x3" });
  });

  it("asks for note_tweet and compares a long post's full text", async () => {
    const long = `${"word ".repeat(70)}end`;
    const { fn, calls } = fakeFetch([
      json(200, {
        data: [{ id: "x4", text: `${"word ".repeat(55)}… https://t.co/abc`, note_tweet: { text: long } }],
      }),
    ]);
    const result = await xProvider.checkPart({ ...checkInput(fn), text: long });
    expect(result).toEqual({ kind: "published", postId: "x4", url: "https://x.com/harpy/status/x4" });
    expect(new URL(calls[0].url).searchParams.get("tweet.fields")).toBe("note_tweet");
  });

  it("returns not_found when nothing matches", async () => {
    const { fn } = fakeFetch([json(200, { data: [{ id: "x1", text: "other" }] })]);
    expect(await xProvider.checkPart(checkInput(fn))).toEqual({ kind: "not_found" });
    const empty = fakeFetch([json(200, { meta: { result_count: 0 } })]);
    expect(await xProvider.checkPart(checkInput(empty.fn))).toEqual({ kind: "not_found" });
  });
});
