import { describe, expect, it } from "vitest";
import { ProviderError } from "@/lib/social/http";
import { LINKEDIN_VERSION, linkedinProvider, toLinkedInCommentary } from "@/lib/social/providers/linkedin";
import type { SocialAccountRecord } from "@/lib/social/types";

const config = { clientId: "app1", clientSecret: "s3cret" };
const now = new Date("2026-12-11T00:00:00Z");
const account: SocialAccountRecord = {
  id: "a1",
  brandId: "b1",
  platform: "linkedin",
  externalUserId: "s1",
  handle: "Haroon",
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
const json = (status: number, body: unknown, headers?: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers });
const created = (id?: string) => new Response(null, { status: 201, headers: id ? { "x-restli-id": id } : {} });
const onPendingRef = async () => {};
const base = { accessToken: "tok", account, replyToPostId: null, onPendingRef };

describe("toLinkedInCommentary", () => {
  it("converts hashtags and escapes reserved characters", () => {
    expect(toLinkedInCommentary("Ship it (today) #buildinpublic @team")).toBe(
      "Ship it \\(today\\) {hashtag|\\#|buildinpublic} \\@team",
    );
    expect(toLinkedInCommentary("a_b * c")).toBe("a\\_b \\* c");
  });

  it("escapes a # that is not a hashtag and every other reserved character", () => {
    expect(toLinkedInCommentary("issue#5 # x")).toBe("issue\\#5 \\# x");
    expect(toLinkedInCommentary("| { } [ ] < > \\ ~")).toBe("\\| \\{ \\} \\[ \\] \\< \\> \\\\ \\~");
  });
});

describe("linkedinProvider oauth", () => {
  it("builds the authorize url", () => {
    const url = linkedinProvider.authorizeUrl({ config, redirectUri: "https://h.test/cb", state: "s", codeChallenge: null });
    expect(url.startsWith("https://www.linkedin.com/oauth/v2/authorization?")).toBe(true);
    expect(url).toContain("response_type=code");
    expect(url).toContain("client_id=app1");
    expect(url).toContain("state=s");
    expect(url).toContain("scope=openid+profile+email+w_member_social");
    expect(linkedinProvider.usesPkce).toBe(false);
    expect(linkedinProvider.refresh).toBeUndefined();
  });

  it("exchanges the code with the secret in the form body", async () => {
    const { fn, calls } = fakeFetch([json(200, { access_token: "t", expires_in: 5184000 })]);
    const tokens = await linkedinProvider.exchangeCode({ config, code: "c", redirectUri: "https://h.test/cb", codeVerifier: null, now, fetch: fn });
    expect(calls[0].url).toBe("https://www.linkedin.com/oauth/v2/accessToken");
    expect(calls[0].init.method).toBe("POST");
    const form = new URLSearchParams(String(calls[0].init.body));
    expect(form.get("grant_type")).toBe("authorization_code");
    expect(form.get("code")).toBe("c");
    expect(form.get("client_id")).toBe("app1");
    expect(form.get("client_secret")).toBe("s3cret");
    expect(form.get("redirect_uri")).toBe("https://h.test/cb");
    expect(tokens.accessToken).toBe("t");
    expect(tokens.refreshToken).toBeNull();
    expect(tokens.accessExpiresAt).toEqual(new Date(now.getTime() + 5184000 * 1000));
  });

  it("never puts the client secret or code in an error", async () => {
    const { fn } = fakeFetch([json(400, { error: "invalid_grant", error_description: "bad" })]);
    const error = await linkedinProvider
      .exchangeCode({ config, code: "thecode", redirectUri: "https://h.test/cb", codeVerifier: null, now, fetch: fn })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(String(error.message)).not.toContain("s3cret");
    expect(String(error.message)).not.toContain("thecode");
  });

  it("fetches the profile from userinfo", async () => {
    const { fn, calls } = fakeFetch([json(200, { sub: "s1", name: "Haroon K" })]);
    const profile = await linkedinProvider.fetchProfile({ accessToken: "tok", fetch: fn });
    expect(calls[0].url).toBe("https://api.linkedin.com/v2/userinfo");
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    expect(profile).toEqual({ externalUserId: "s1", handle: "Haroon K" });
  });
});

describe("linkedinProvider publishPart", () => {
  it("posts text and returns the id from x-restli-id", async () => {
    const { fn, calls } = fakeFetch([created("urn:li:share:9")]);
    const result = await linkedinProvider.publishPart({ ...base, text: "Hello #hi", images: [], fetch: fn });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.linkedin.com/rest/posts");
    expect(calls[0].init.method).toBe("POST");
    const body = JSON.parse(String(calls[0].init.body));
    expect(body.author).toBe("urn:li:person:s1");
    expect(body.commentary).toBe("Hello {hashtag|\\#|hi}");
    expect(body.visibility).toBe("PUBLIC");
    expect(body.lifecycleState).toBe("PUBLISHED");
    expect(body.content).toBeUndefined();
    expect(result).toEqual({ postId: "urn:li:share:9", url: "https://www.linkedin.com/feed/update/urn:li:share:9/" });
  });

  it("uploads an image in order: download, init, put, post", async () => {
    const { fn, calls } = fakeFetch([
      new Response(new Uint8Array([1, 2, 3]), { status: 200 }),
      json(200, { value: { uploadUrl: "https://upload.li.test/u1", image: "urn:li:image:img1" } }),
      new Response(null, { status: 201 }),
      created("urn:li:share:9"),
    ]);
    const result = await linkedinProvider.publishPart({
      ...base,
      text: "pic",
      images: [{ url: "https://cdn.test/a.png", mediaType: "image/png", byteSize: 3 }],
      fetch: fn,
    });
    expect(calls.map((c) => c.url)).toEqual([
      "https://cdn.test/a.png",
      "https://api.linkedin.com/rest/images?action=initializeUpload",
      "https://upload.li.test/u1",
      "https://api.linkedin.com/rest/posts",
    ]);
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ initializeUploadRequest: { owner: "urn:li:person:s1" } });
    expect(calls[2].init.method).toBe("PUT");
    expect((calls[2].init.headers as Record<string, string>).Authorization).toBe("Bearer tok");
    const post = JSON.parse(String(calls[3].init.body));
    expect(post.content.media.id).toBe("urn:li:image:img1");
    expect(post.author).toBe("urn:li:person:s1");
    expect(result.postId).toBe("urn:li:share:9");
  });

  it("sends the version headers on every /rest/ request", async () => {
    expect(LINKEDIN_VERSION).toBe("202611");
    const { fn, calls } = fakeFetch([
      new Response(new Uint8Array([1]), { status: 200 }),
      json(200, { value: { uploadUrl: "https://upload.li.test/u1", image: "urn:li:image:img1" } }),
      new Response(null, { status: 201 }),
      created("urn:li:share:9"),
    ]);
    await linkedinProvider.publishPart({
      ...base,
      text: "pic",
      images: [{ url: "https://cdn.test/a.png", mediaType: "image/png", byteSize: 1 }],
      fetch: fn,
    });
    const rest = calls.filter((c) => c.url.startsWith("https://api.linkedin.com/rest/"));
    expect(rest).toHaveLength(2);
    for (const call of rest) {
      const headers = call.init.headers as Record<string, string>;
      expect(headers["Linkedin-Version"]).toBe("202611");
      expect(headers["X-Restli-Protocol-Version"]).toBe("2.0.0");
      expect(headers.Authorization).toBe("Bearer tok");
    }
  });

  it("treats a post response without x-restli-id as ambiguous", async () => {
    const { fn } = fakeFetch([created()]);
    const error = await linkedinProvider.publishPart({ ...base, text: "x", images: [], fetch: fn }).catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("ambiguous");
  });

  it("fails retryable when initializeUpload lacks the upload url or image urn", async () => {
    const { fn, calls } = fakeFetch([
      new Response(new Uint8Array([1]), { status: 200 }),
      json(200, { value: { image: "urn:li:image:img1" } }),
    ]);
    const error = await linkedinProvider
      .publishPart({ ...base, text: "x", images: [{ url: "https://cdn.test/a.png", mediaType: "image/png", byteSize: 1 }], fetch: fn })
      .catch((e) => e);
    expect(error).toBeInstanceOf(ProviderError);
    expect(error.kind).toBe("retryable");
    expect(calls).toHaveLength(2);
  });

  it("maps a failed image download to retryable", async () => {
    const { fn } = fakeFetch([new Response("no", { status: 404 })]);
    const error = await linkedinProvider
      .publishPart({ ...base, text: "x", images: [{ url: "https://cdn.test/a.png", mediaType: "image/png", byteSize: 1 }], fetch: fn })
      .catch((e) => e);
    expect(error.kind).toBe("retryable");
  });
});

describe("linkedinProvider checkPart", () => {
  it("is always unknown", async () => {
    const result = await linkedinProvider.checkPart({
      accessToken: "tok",
      account,
      text: "x",
      partIndex: 0,
      pendingRef: null,
      since: now,
    });
    expect(result).toEqual({ kind: "unknown" });
  });
});
