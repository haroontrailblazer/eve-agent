import { ProviderError, type ProviderErrorKind, requestJson } from "@/lib/social/http";
import type { SocialAppConfig } from "@/lib/social/config";
import type { SocialProvider } from "@/lib/social/provider";
import type { ProviderTokens } from "@/lib/social/types";

const GRAPH = "https://graph.threads.com";
const API = `${GRAPH}/v1.0`;
const AUTHORIZE_URL = "https://threads.com/oauth/authorize";
const SCOPES = ["threads_basic", "threads_content_publish", "threads_manage_replies"] as const;
const DEFAULT_LIFETIME_S = 60 * 24 * 3600;
const POLL_MS = 3_000;
const MAX_WAIT_MS = 45_000;

export type ContainerStatus = "FINISHED" | "PUBLISHED" | "ERROR" | "EXPIRED" | "TIMEOUT";

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}
function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}
function bearer(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}` };
}
function qs(params: Record<string, string>): string {
  return new URLSearchParams(params).toString();
}
function normalize(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

// Meta answers an expired, revoked or otherwise invalid token with
// OAuthException code 190, usually as a 400: only a new sign-in fixes it.
function graphErrorKind(_status: number, body: unknown): ProviderErrorKind | null {
  return record(record(body).error).code === 190 ? "auth" : null;
}
function graphJson(url: string, init: Parameters<typeof requestJson>[1]) {
  return requestJson(url, { ...init, classify: graphErrorKind });
}

function toTokens(body: unknown, now: Date): ProviderTokens {
  const data = record(body);
  const accessToken = str(data.access_token);
  if (!accessToken) {
    throw new ProviderError({ kind: "permanent", status: null, detail: "Threads returned no access token." });
  }
  const expiresIn = typeof data.expires_in === "number" ? data.expires_in : DEFAULT_LIFETIME_S;
  return {
    accessToken,
    refreshToken: null,
    accessExpiresAt: new Date(now.getTime() + expiresIn * 1000),
    refreshExpiresAt: null,
    scopes: SCOPES.join(","),
  };
}

async function pollContainer(accessToken: string, containerId: string, fetchImpl?: typeof fetch) {
  const { body } = await graphJson(`${API}/${containerId}?${qs({ fields: "status,error_message" })}`, {
    headers: bearer(accessToken),
    fetch: fetchImpl,
  });
  const data = record(body);
  return { status: str(data.status), errorMessage: str(data.error_message) };
}

async function wait(input: {
  accessToken: string;
  containerId: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  maxMs?: number;
}): Promise<{ status: ContainerStatus; errorMessage: string | null }> {
  const { pollMs = POLL_MS, maxMs = MAX_WAIT_MS, sleep = defaultSleep } = input;
  let elapsed = 0;
  for (;;) {
    const { status, errorMessage } = await pollContainer(input.accessToken, input.containerId, input.fetch);
    if (status === "FINISHED" || status === "PUBLISHED" || status === "ERROR" || status === "EXPIRED") {
      return { status, errorMessage };
    }
    if (elapsed >= maxMs) return { status: "TIMEOUT", errorMessage: null };
    await sleep(pollMs);
    elapsed += pollMs;
  }
}

export async function waitForContainer(input: {
  accessToken: string;
  containerId: string;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  maxMs?: number;
}): Promise<ContainerStatus> {
  return (await wait(input)).status;
}

export const threadsProvider: SocialProvider = {
  platform: "threads",
  usesPkce: false,
  scopes: SCOPES,

  authorizeUrl({ config, redirectUri, state }) {
    const params = new URLSearchParams({
      client_id: config.clientId,
      redirect_uri: redirectUri,
      scope: SCOPES.join(","),
      response_type: "code",
      state,
    });
    return `${AUTHORIZE_URL}?${params.toString()}`;
  },

  async exchangeCode({ config, code, redirectUri, now, fetch: fetchImpl }) {
    const { body: short } = await graphJson(`${GRAPH}/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: qs({
        client_id: config.clientId,
        client_secret: config.clientSecret,
        grant_type: "authorization_code",
        redirect_uri: redirectUri,
        code,
      }),
      fetch: fetchImpl,
    });
    const shortToken = str(record(short).access_token);
    if (!shortToken) {
      throw new ProviderError({ kind: "permanent", status: null, detail: "Threads returned no access token." });
    }
    // The secret travels in the query string here; requestJson errors never carry the URL.
    const { body: long } = await graphJson(
      `${GRAPH}/access_token?${qs({ grant_type: "th_exchange_token", client_secret: config.clientSecret, access_token: shortToken })}`,
      { fetch: fetchImpl },
    );
    return toTokens(long, now);
  },

  async refresh({ accessToken, now, fetch: fetchImpl }: { config: SocialAppConfig; accessToken: string; now: Date; fetch?: typeof fetch }) {
    const { body } = await graphJson(
      `${GRAPH}/refresh_access_token?${qs({ grant_type: "th_refresh_token", access_token: accessToken })}`,
      { fetch: fetchImpl },
    );
    return toTokens(body, now);
  },

  async fetchProfile({ accessToken, fetch: fetchImpl }) {
    const { body } = await graphJson(`${API}/me?${qs({ fields: "id,username" })}`, {
      headers: bearer(accessToken),
      fetch: fetchImpl,
    });
    const data = record(body);
    const id = str(data.id);
    const username = str(data.username);
    if (!id || !username) {
      throw new ProviderError({ kind: "permanent", status: null, detail: "Threads returned no profile." });
    }
    return { externalUserId: id, handle: `@${username}` };
  },

  async publishPart({ accessToken, account, text, images, replyToPostId, onPendingRef, fetch: fetchImpl, sleep }) {
    const params: Record<string, string> = { media_type: images.length > 0 ? "IMAGE" : "TEXT", text };
    if (images.length > 0) params.image_url = images[0].url;
    if (replyToPostId) params.reply_to_id = replyToPostId;

    const { body: created } = await graphJson(`${API}/${account.externalUserId}/threads`, {
      method: "POST",
      headers: { ...bearer(accessToken), "Content-Type": "application/x-www-form-urlencoded" },
      body: qs(params),
      fetch: fetchImpl,
    });
    const containerId = str(record(created).id);
    if (!containerId) {
      throw new ProviderError({ kind: "retryable", status: null, detail: "Threads returned no container id." });
    }
    await onPendingRef(containerId);

    const { status, errorMessage } = await wait({ accessToken, containerId, fetch: fetchImpl, sleep });
    if (status === "ERROR" || status === "EXPIRED") {
      throw new ProviderError({
        kind: "permanent",
        status: null,
        detail: errorMessage ?? `Threads container ${status.toLowerCase()}.`,
      });
    }
    if (status === "TIMEOUT") {
      throw new ProviderError({ kind: "retryable", status: null, detail: "Threads was still preparing the post." });
    }

    const { body: published } = await graphJson(`${API}/${account.externalUserId}/threads_publish`, {
      method: "POST",
      headers: { ...bearer(accessToken), "Content-Type": "application/x-www-form-urlencoded" },
      body: qs({ creation_id: containerId }),
      write: true,
      fetch: fetchImpl,
    });
    const mediaId = str(record(published).id);
    if (!mediaId) {
      throw new ProviderError({ kind: "ambiguous", status: null, detail: "Threads accepted the post but returned no id." });
    }
    let url: string | null = null;
    try {
      const { body } = await graphJson(`${API}/${mediaId}?${qs({ fields: "permalink" })}`, {
        headers: bearer(accessToken),
        fetch: fetchImpl,
      });
      url = str(record(body).permalink);
    } catch {
      // The post is live; a missing permalink is not worth failing the part.
    }
    return { postId: mediaId, url };
  },

  async checkPart({ accessToken, text, partIndex, pendingRef, since, fetch: fetchImpl }) {
    if (!pendingRef) return { kind: "not_found" };
    const container = await pollContainer(accessToken, pendingRef, fetchImpl);
    if (container.status !== "PUBLISHED") return { kind: "not_found" };

    const edge = partIndex === 0 ? "threads" : "replies";
    const sinceSeconds = Math.floor(since.getTime() / 1000) - 60;
    const { body } = await graphJson(
      `${API}/me/${edge}?${qs({ fields: "id,text,permalink", since: String(sinceSeconds) })}`,
      { headers: bearer(accessToken), fetch: fetchImpl },
    );
    const items = record(body).data;
    if (Array.isArray(items)) {
      for (const item of items) {
        const row = record(item);
        const id = str(row.id);
        if (id && typeof row.text === "string" && normalize(row.text) === normalize(text)) {
          return { kind: "published", postId: id, url: str(row.permalink) };
        }
      }
    }
    return { kind: "unknown" };
  },
};
