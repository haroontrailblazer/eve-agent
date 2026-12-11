import { getRedis } from "@/lib/redis";
import { readAccountTokens, saveRefreshedTokens, type StoredTokens } from "@/lib/social/accounts";
import type { SocialAppConfig } from "@/lib/social/config";
import { ProviderError } from "@/lib/social/http";
import type { SocialProvider } from "@/lib/social/provider";
import type { SocialAccountRecord } from "@/lib/social/types";

export const REFRESH_SKEW_MS = 300_000;
const LOCK_SECONDS = 30;

async function readStored(id: string): Promise<StoredTokens> {
  const tokens = await readAccountTokens(id);
  if (!tokens) throw new Error("This social account has no stored tokens.");
  return tokens;
}

function dueForRefresh(expiresAt: Date | null, now: Date): boolean {
  return expiresAt !== null && expiresAt.getTime() - now.getTime() < REFRESH_SKEW_MS;
}

// The access token to use now, refreshing it first when it is about to expire.
// `force` skips the due check (token upkeep). The decision uses the database row, not the caller's record, which may be
// stale: another process may have refreshed (and rotated the refresh token).
export async function getAccessToken(
  account: SocialAccountRecord,
  deps: { now: Date; provider: SocialProvider; config: SocialAppConfig; fetch?: typeof fetch; force?: boolean },
): Promise<string> {
  const { provider } = deps;
  const first = await readStored(account.id);

  const force = deps.force === true;

  if (!provider.refresh || (!force && !dueForRefresh(first.accessExpiresAt, deps.now))) {
    return first.accessToken;
  }

  const redis = getRedis();
  const lockKey = `social:refresh:${account.id}`;
  let locked = false;

  if (redis) {
    locked = (await redis.set(lockKey, "1", { nx: true, ex: LOCK_SECONDS })) !== null;
    if (!locked) {
      // Another process is refreshing. Use its token once saved; until then a
      // token that is expired or about to be would only fail at the provider.
      const stored = await readStored(account.id);
      if (dueForRefresh(stored.accessExpiresAt, deps.now)) {
        throw new ProviderError({ kind: "retryable", status: null, detail: "Another request is refreshing the sign-in." });
      }
      return stored.accessToken;
    }
  }

  try {
    // Re-read under the lock: a refresh may have finished since the first read.
    const stored = await readStored(account.id);
    if (force) {
      // Forced refresh: skip the due check, but if another process refreshed
      // since the caller loaded its record, keep that token (X rotates refresh
      // tokens, so a second refresh would waste the new one).
      const storedAt = stored.tokensUpdatedAt?.getTime() ?? 0;
      if (storedAt > account.tokensUpdatedAt.getTime()) return stored.accessToken;
    } else if (!dueForRefresh(stored.accessExpiresAt, deps.now)) {
      return stored.accessToken;
    }

    const fresh = await provider.refresh({
      config: deps.config,
      accessToken: stored.accessToken,
      refreshToken: stored.refreshToken,
      now: deps.now,
      fetch: deps.fetch,
    });
    const saved = await saveRefreshedTokens({
      id: account.id,
      previousTokensUpdatedAt: stored.tokensUpdatedAt ?? account.tokensUpdatedAt,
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
