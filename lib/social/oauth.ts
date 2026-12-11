import { createHash, randomBytes } from "node:crypto";
import type { SocialPlatform } from "@/lib/drafts/types";
import { enqueueJob } from "@/lib/jobs/store";
import { scheduleWaitingDrafts } from "@/lib/publish/schedule";
import { getRedis } from "@/lib/redis";
import { upsertSocialAccount } from "@/lib/social/accounts";
import { getSocialAppConfig, socialCallbackUrl } from "@/lib/social/config";
import { ProviderError } from "@/lib/social/http";
import type { SocialProvider } from "@/lib/social/provider";
import { getProvider } from "@/lib/social/providers";
import type { SocialAccountRecord } from "@/lib/social/types";

type Env = Readonly<Record<string, string | undefined>>;
type Deps = { provider?: SocialProvider; env?: Env };

const STATE_TTL_SECONDS = 600;
const UPKEEP_DELAY_MS = 24 * 60 * 60 * 1000;

const stateKey = (state: string) => `social:oauth:${state}`;

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

type StoredState = { brandId: string; userId: string; platform: SocialPlatform; codeVerifier: string | null };

export async function startConnect(input: {
  platform: SocialPlatform;
  brandId: string;
  userId: string;
  deps?: Deps;
}): Promise<{ ok: true; url: string } | { ok: false; reason: "not_configured" | "unavailable" }> {
  const env = input.deps?.env ?? process.env;
  const config = getSocialAppConfig(input.platform, env);
  if (!config) return { ok: false, reason: "not_configured" };
  const redis = getRedis();
  if (!redis) return { ok: false, reason: "unavailable" };
  const provider = input.deps?.provider ?? getProvider(input.platform);

  const state = randomBytes(24).toString("base64url");
  const pkce = provider.usesPkce ? createPkcePair() : null;
  const stored: StoredState = {
    brandId: input.brandId,
    userId: input.userId,
    platform: input.platform,
    codeVerifier: pkce?.verifier ?? null,
  };
  await redis.set(stateKey(state), JSON.stringify(stored), { ex: STATE_TTL_SECONDS });

  const url = provider.authorizeUrl({
    config,
    redirectUri: socialCallbackUrl(input.platform, env),
    state,
    codeChallenge: pkce?.challenge ?? null,
  });
  return { ok: true, url };
}

function parseState(raw: unknown): StoredState | null {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!value || typeof value !== "object") return null;
    const v = value as Record<string, unknown>;
    if (typeof v.brandId !== "string" || typeof v.userId !== "string" || typeof v.platform !== "string") return null;
    return {
      brandId: v.brandId,
      userId: v.userId,
      platform: v.platform as SocialPlatform,
      codeVerifier: typeof v.codeVerifier === "string" ? v.codeVerifier : null,
    };
  } catch {
    return null;
  }
}

export async function finishConnect(input: {
  platform: SocialPlatform;
  code: string;
  state: string;
  userId: string;
  brandId: string;
  now: Date;
  deps?: Deps;
}): Promise<
  | { ok: true; account: SocialAccountRecord }
  | { ok: false; reason: "invalid_state" | "not_configured" | "exchange_failed" }
> {
  const env = input.deps?.env ?? process.env;
  const redis = getRedis();
  if (!redis) return { ok: false, reason: "invalid_state" };
  // Single use: the state is consumed whether or not it matches.
  const stored = parseState(await redis.getdel(stateKey(input.state)));
  if (
    !stored ||
    stored.platform !== input.platform ||
    stored.userId !== input.userId ||
    stored.brandId !== input.brandId
  ) {
    return { ok: false, reason: "invalid_state" };
  }
  const config = getSocialAppConfig(input.platform, env);
  if (!config) return { ok: false, reason: "not_configured" };
  const provider = input.deps?.provider ?? getProvider(input.platform);

  try {
    const tokens = await provider.exchangeCode({
      config,
      code: input.code,
      redirectUri: socialCallbackUrl(input.platform, env),
      codeVerifier: stored.codeVerifier,
      now: input.now,
    });
    const profile = await provider.fetchProfile({ accessToken: tokens.accessToken });
    const account = await upsertSocialAccount({
      brandId: input.brandId,
      platform: input.platform,
      externalUserId: profile.externalUserId,
      handle: profile.handle,
      tokens,
      connectedByUserId: input.userId,
    });
    await enqueueJob({
      brandId: input.brandId,
      kind: "token_upkeep",
      payload: { accountId: account.id },
      runAt: new Date(input.now.getTime() + UPKEEP_DELAY_MS),
      dedupeKey: `upkeep:${account.id}`,
    });
    try {
      await scheduleWaitingDrafts({ brandId: input.brandId, platform: input.platform, now: input.now });
    } catch {
      // The heartbeat picks the waiting drafts up within 5 minutes.
      console.error("scheduling waiting drafts after connect failed");
    }
    return { ok: true, account };
  } catch (error) {
    if (error instanceof ProviderError) return { ok: false, reason: "exchange_failed" };
    throw error;
  }
}

export function connectRedirectPath(
  result: { ok: true; platform: SocialPlatform } | { ok: false; platform: SocialPlatform; reason: string },
): string {
  const platform = encodeURIComponent(result.platform);
  return result.ok
    ? `/channels?social=connected&platform=${platform}`
    : `/channels?social=error&platform=${platform}&reason=${encodeURIComponent(result.reason)}`;
}
