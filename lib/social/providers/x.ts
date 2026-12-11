import { ProviderError, requestJson } from "@/lib/social/http";
import type { PublishImage, SocialProvider } from "@/lib/social/provider";
import type { SocialAppConfig } from "@/lib/social/config";
import type { ProviderTokens } from "@/lib/social/types";

const AUTHORIZE_URL = "https://x.com/i/oauth2/authorize";
const API = "https://api.x.com/2";
const SCOPES = ["tweet.read", "tweet.write", "users.read", "media", "offline.access"] as const;
const REFRESH_LIFETIME_MS = 180 * 24 * 3600 * 1000;
const IMAGE_TIMEOUT_MS = 30_000;
const CREDITS_DETAIL = "Your X API credits ran out. Add credits in the X developer portal.";

// X rewrites links to t.co, so compare with every url collapsed.
function normalize(text: string): string {
  return text.replace(/https?:\/\/\S+/g, "<url>").replace(/\s+/g, " ").trim();
}
export function sameXText(a: string, b: string): boolean {
  return normalize(a) === normalize(b);
}

// X returns &, < and > in a post's text as HTML entities. One pass, so "&amp;lt;"
// decodes to "&lt;", not "<".
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">" };
export function decodeXText(text: string): string {
  return text.replace(/&(amp|lt|gt);/g, (match, name: string) => ENTITIES[name] ?? match);
}

function basic(config: SocialAppConfig): string {
  return `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
}
function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
function dataId(body: unknown): string | null {
  const id = record(record(body).data).id;
  return typeof id === "string" && id ? id : null;
}
function username(handle: string): string {
  return handle.replace(/^@/, "");
}
function postUrl(handle: string, id: string): string {
  return `https://x.com/${username(handle)}/status/${id}`;
}

function toTokens(body: unknown, now: Date, fallbackRefresh: string | null): ProviderTokens {
  const data = record(body);
  const accessToken = data.access_token;
  if (typeof accessToken !== "string" || !accessToken) {
    throw new ProviderError({ kind: "permanent", status: null, detail: "X returned no access token." });
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : 7200;
  const refreshToken = typeof data.refresh_token === "string" && data.refresh_token ? data.refresh_token : fallbackRefresh;
  return {
    accessToken,
    refreshToken,
    accessExpiresAt: new Date(now.getTime() + expiresIn * 1000),
    refreshExpiresAt: refreshToken ? new Date(now.getTime() + REFRESH_LIFETIME_MS) : null,
    scopes: typeof data.scope === "string" ? data.scope : SCOPES.join(" "),
  };
}

async function tokenRequest(config: SocialAppConfig, form: URLSearchParams, fetchImpl?: typeof fetch) {
  const { body } = await requestJson(`${API}/oauth2/token`, {
    method: "POST",
    headers: { Authorization: basic(config), "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    fetch: fetchImpl,
  });
  return body;
}

function mapWriteError(error: unknown): unknown {
  if (error instanceof ProviderError && error.status === 402) {
    return new ProviderError({ kind: "permanent", status: 402, detail: CREDITS_DETAIL });
  }
  return error;
}

async function uploadImage(image: PublishImage, accessToken: string, fetchImpl: typeof fetch): Promise<string> {
  let bytes: ArrayBuffer;
  try {
    const download = await fetchImpl(image.url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!download.ok) throw new Error("download failed");
    bytes = await download.arrayBuffer();
  } catch {
    throw new ProviderError({ kind: "retryable", status: null, detail: "The image could not be downloaded." });
  }
  const form = new FormData();
  form.set("media", new Blob([bytes], { type: image.mediaType }), "image");
  form.set("media_category", "tweet_image");
  const { body } = await requestJson(`${API}/media/upload`, {
    method: "POST",
    headers: bearer(accessToken),
    body: form,
    timeoutMs: IMAGE_TIMEOUT_MS,
    fetch: fetchImpl,
  }).catch((error) => {
    throw mapWriteError(error);
  });
  const id = dataId(body);
  if (!id) throw new ProviderError({ kind: "retryable", status: null, detail: "X returned no media id." });
  return id;
}

export const xProvider: SocialProvider = {
  platform: "x",
  usesPkce: true,
  scopes: SCOPES,

  authorizeUrl({ config, redirectUri, state, codeChallenge }) {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: SCOPES.join(" "),
      state,
      code_challenge: codeChallenge ?? "",
      code_challenge_method: "S256",
    });
    return `${AUTHORIZE_URL}?${params.toString().replace(/\+/g, "%20")}`;
  },

  async exchangeCode({ config, code, redirectUri, codeVerifier, now, fetch: fetchImpl }) {
    const form = new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier ?? "",
    });
    return toTokens(await tokenRequest(config, form, fetchImpl), now, null);
  },

  async refresh({ config, refreshToken, now, fetch: fetchImpl }) {
    if (!refreshToken) throw new ProviderError({ kind: "auth", status: null, detail: "No refresh token." });
    const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken });
    let body: unknown;
    try {
      body = await tokenRequest(config, form, fetchImpl);
    } catch (error) {
      // X answers a revoked or already used refresh token with 400
      // invalid_request: only a new sign-in fixes that.
      if (error instanceof ProviderError && (error.status === 400 || error.status === 401)) {
        throw new ProviderError({ kind: "auth", status: error.status, detail: error.detail });
      }
      throw error;
    }
    return toTokens(body, now, null);
  },

  async revoke({ config, accessToken, fetch: fetchImpl }) {
    try {
      await requestJson(`${API}/oauth2/revoke`, {
        method: "POST",
        headers: { Authorization: basic(config), "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: accessToken, token_type_hint: "access_token" }).toString(),
        fetch: fetchImpl,
      });
    } catch {
      // Revoking is best effort.
    }
  },

  async fetchProfile({ accessToken, fetch: fetchImpl }) {
    const { body } = await requestJson(`${API}/users/me`, { headers: bearer(accessToken), fetch: fetchImpl });
    const data = record(record(body).data);
    if (typeof data.id !== "string" || typeof data.username !== "string") {
      throw new ProviderError({ kind: "permanent", status: null, detail: "X returned no profile." });
    }
    return { externalUserId: data.id, handle: `@${data.username}` };
  },

  async publishPart({ accessToken, account, text, images, replyToPostId, fetch: fetchImpl = fetch }) {
    const mediaIds: string[] = [];
    for (const image of images) mediaIds.push(await uploadImage(image, accessToken, fetchImpl));

    const payload: Record<string, unknown> = { text };
    if (replyToPostId) payload.reply = { in_reply_to_tweet_id: replyToPostId };
    if (mediaIds.length > 0) payload.media = { media_ids: mediaIds };

    const { body } = await requestJson(`${API}/tweets`, {
      method: "POST",
      headers: { ...bearer(accessToken), "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      write: true,
      fetch: fetchImpl,
    }).catch((error) => {
      throw mapWriteError(error);
    });
    const id = dataId(body);
    if (!id) {
      throw new ProviderError({ kind: "ambiguous", status: null, detail: "X accepted the post but returned no id." });
    }
    return { postId: id, url: postUrl(account.handle, id) };
  },

  async checkPart({ accessToken, account, text, since, fetch: fetchImpl }) {
    const params = new URLSearchParams({
      max_results: "10",
      start_time: new Date(since.getTime() - 60_000).toISOString(),
      "tweet.fields": "note_tweet",
    });
    const { body } = await requestJson(`${API}/users/${account.externalUserId}/tweets?${params.toString()}`, {
      headers: bearer(accessToken),
      fetch: fetchImpl,
    });
    const items = record(body).data;
    if (Array.isArray(items)) {
      for (const item of items) {
        const row = record(item);
        // A post over 280 characters comes back cut short in text, whole in note_tweet.
        const note = record(row.note_tweet).text;
        const full = typeof note === "string" ? note : row.text;
        if (typeof row.id === "string" && typeof full === "string" && sameXText(decodeXText(full), text)) {
          return { kind: "published", postId: row.id, url: postUrl(account.handle, row.id) };
        }
      }
    }
    return { kind: "not_found" };
  },
};
