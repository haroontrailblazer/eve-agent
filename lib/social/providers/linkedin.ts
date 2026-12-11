import { ProviderError, requestJson } from "@/lib/social/http";
import type { PublishImage, SocialProvider } from "@/lib/social/provider";
import type { ProviderTokens } from "@/lib/social/types";

export const LINKEDIN_VERSION = "202611";

const AUTHORIZE_URL = "https://www.linkedin.com/oauth/v2/authorization";
const TOKEN_URL = "https://www.linkedin.com/oauth/v2/accessToken";
const API = "https://api.linkedin.com";
const SCOPES = ["openid", "profile", "email", "w_member_social"] as const;
const DEFAULT_LIFETIME_S = 60 * 24 * 3600;
const IMAGE_TIMEOUT_MS = 30_000;

const WORD = "\\p{L}\\p{N}_";
const COMMENTARY_PATTERN = new RegExp(`(?<![${WORD}])#([${WORD}]+)|[|{}@\\[\\]()<>#\\\\*_~]`, "gu");

// LinkedIn commentary is little-markup: reserved characters need a backslash and
// hashtags must be written as {hashtag|\#|word} to be linked.
export function toLinkedInCommentary(text: string): string {
  return text.replace(COMMENTARY_PATTERN, (match, tag: string | undefined) =>
    tag ? `{hashtag|\\#|${tag}}` : `\\${match}`,
  );
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
function restHeaders(token: string): Record<string, string> {
  return {
    ...bearer(token),
    "Linkedin-Version": LINKEDIN_VERSION,
    "X-Restli-Protocol-Version": "2.0.0",
    "Content-Type": "application/json",
  };
}
function personUrn(externalUserId: string): string {
  return `urn:li:person:${externalUserId}`;
}

async function uploadImage(image: PublishImage, owner: string, accessToken: string, fetchImpl: typeof fetch): Promise<string> {
  let bytes: ArrayBuffer;
  try {
    const download = await fetchImpl(image.url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT_MS) });
    if (!download.ok) throw new Error("download failed");
    bytes = await download.arrayBuffer();
  } catch {
    throw new ProviderError({ kind: "retryable", status: null, detail: "The image could not be downloaded." });
  }

  const { body } = await requestJson(`${API}/rest/images?action=initializeUpload`, {
    method: "POST",
    headers: restHeaders(accessToken),
    body: JSON.stringify({ initializeUploadRequest: { owner } }),
    fetch: fetchImpl,
  });
  const value = record(record(body).value);
  const uploadUrl = str(value.uploadUrl);
  const imageUrn = str(value.image);
  if (!uploadUrl || !imageUrn) {
    throw new ProviderError({ kind: "retryable", status: null, detail: "LinkedIn returned no image upload target." });
  }

  await requestJson(uploadUrl, {
    method: "PUT",
    headers: { ...bearer(accessToken), "Content-Type": image.mediaType },
    body: bytes,
    timeoutMs: IMAGE_TIMEOUT_MS,
    fetch: fetchImpl,
  });
  return imageUrn;
}

export const linkedinProvider: SocialProvider = {
  platform: "linkedin",
  usesPkce: false,
  scopes: SCOPES,

  authorizeUrl({ config, redirectUri, state }) {
    const params = new URLSearchParams({
      response_type: "code",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      state,
      scope: SCOPES.join(" "),
    });
    return `${AUTHORIZE_URL}?${params.toString()}`;
  },

  async exchangeCode({ config, code, redirectUri, now, fetch: fetchImpl }) {
    const { body } = await requestJson(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: config.clientId,
        client_secret: config.clientSecret,
        redirect_uri: redirectUri,
      }).toString(),
      fetch: fetchImpl,
    });
    const data = record(body);
    const accessToken = str(data.access_token);
    if (!accessToken) {
      throw new ProviderError({ kind: "permanent", status: null, detail: "LinkedIn returned no access token." });
    }
    const expiresIn = typeof data.expires_in === "number" ? data.expires_in : DEFAULT_LIFETIME_S;
    const tokens: ProviderTokens = {
      accessToken,
      refreshToken: null,
      accessExpiresAt: new Date(now.getTime() + expiresIn * 1000),
      refreshExpiresAt: null,
      scopes: str(data.scope) ?? SCOPES.join(" "),
    };
    return tokens;
  },

  async fetchProfile({ accessToken, fetch: fetchImpl }) {
    const { body } = await requestJson(`${API}/v2/userinfo`, { headers: bearer(accessToken), fetch: fetchImpl });
    const data = record(body);
    const sub = str(data.sub);
    if (!sub) throw new ProviderError({ kind: "permanent", status: null, detail: "LinkedIn returned no profile." });
    return { externalUserId: sub, handle: str(data.name) ?? sub };
  },

  async publishPart({ accessToken, account, text, images, fetch: fetchImpl = fetch }) {
    const author = personUrn(account.externalUserId);
    const payload: Record<string, unknown> = {
      author,
      commentary: toLinkedInCommentary(text),
      visibility: "PUBLIC",
      distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: "PUBLISHED",
      isReshareDisabledByAuthor: false,
    };
    if (images.length > 0) {
      const imageUrn = await uploadImage(images[0], author, accessToken, fetchImpl);
      payload.content = { media: { id: imageUrn } };
    }

    const { headers } = await requestJson(`${API}/rest/posts`, {
      method: "POST",
      headers: restHeaders(accessToken),
      body: JSON.stringify(payload),
      write: true,
      fetch: fetchImpl,
    });
    const postId = headers.get("x-restli-id");
    if (!postId) {
      throw new ProviderError({ kind: "ambiguous", status: null, detail: "LinkedIn accepted the post but returned no id." });
    }
    return { postId, url: `https://www.linkedin.com/feed/update/${postId}/` };
  },

  // A self-serve app cannot read posts back, so nothing can be confirmed.
  async checkPart() {
    return { kind: "unknown" };
  },
};
