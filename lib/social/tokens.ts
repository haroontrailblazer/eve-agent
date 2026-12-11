import { getRedis } from "@/lib/redis";
import { readAccountTokens, saveRefreshedTokens } from "@/lib/social/accounts";
import type { SocialAppConfig } from "@/lib/social/config";
import type { SocialProvider } from "@/lib/social/provider";
import type { SocialAccountRecord } from "@/lib/social/types";

export const REFRESH_SKEW_MS = 300_000;
const LOCK_SECONDS = 30;

async function readStored(id: string): Promise<{ accessToken: string; refreshToken: string | null }> {
  const tokens = await readAccountTokens(id);
  if (!tokens) throw new Error("This social account has no stored tokens.");
  return tokens;
}

// The access token to use now, refreshing it first when it is about to expire.
export async function getAccessToken(
  account: SocialAccountRecord,
  deps: { now: Date; provider: SocialProvider; config: SocialAppConfig; fetch?: typeof fetch },
): Promise<string> {
  const stored = await readStored(account.id);
  const { provider } = deps;
  const expiresAt = account.accessExpiresAt;

  if (!provider.refresh || !expiresAt || expiresAt.getTime() - deps.now.getTime() >= REFRESH_SKEW_MS) {
    return stored.accessToken;
  }

  const redis = getRedis();
  const lockKey = `social:refresh:${account.id}`;
  let locked = false;

  if (redis) {
    locked = (await redis.set(lockKey, "1", { nx: true, ex: LOCK_SECONDS })) !== null;
    if (!locked) return (await readStored(account.id)).accessToken;
  }

  try {
    const fresh = await provider.refresh({
      config: deps.config,
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      now: deps.now,
      fetch: deps.fetch,
    });
    const saved = await saveRefreshedTokens({
      id: account.id,
      previousTokensUpdatedAt: account.tokensUpdatedAt,
      tokens: fresh,
    });
    return saved ? fresh.accessToken : (await readStored(account.id)).accessToken;
  } finally {
    if (locked && redis) {
      try {
        await redis.del(lockKey);
      } catch {
        // The lock expires on its own after 30 seconds.
      }
    }
  }
}
