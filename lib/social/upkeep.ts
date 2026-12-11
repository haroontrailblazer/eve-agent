import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { enqueueJob } from "@/lib/jobs/store";
import type { JobHandler } from "@/lib/jobs/types";
import { markAccountNeedsReauth, getSocialAccountById } from "@/lib/social/accounts";
import { getSocialAppConfig } from "@/lib/social/config";
import { ProviderError } from "@/lib/social/http";
import { getProvider } from "@/lib/social/providers";
import { getAccessToken } from "@/lib/social/tokens";
import type { SocialAccountRecord } from "@/lib/social/types";

const DAY_MS = 86_400_000;
const THREADS_REFRESH_AFTER_MS = 7 * DAY_MS;
const X_KEEPALIVE_AFTER_MS = 30 * DAY_MS;
const LINKEDIN_REMIND_WITHIN_MS = 10 * DAY_MS;

type Reason = "expiring" | "expired" | "revoked";

function reconnectKey(account: SocialAccountRecord, reason: Reason, expiry: Date | null): string {
  return `reconnect:${account.id}:${reason}:${expiry ? expiry.toISOString() : "none"}`;
}

async function enqueueReconnect(
  account: SocialAccountRecord,
  reason: Reason,
  now: Date,
  expiry: Date | null,
): Promise<void> {
  await enqueueJob({
    brandId: account.brandId,
    kind: "notify_reconnect",
    payload: { accountId: account.id, reason },
    runAt: now,
    dedupeKey: reconnectKey(account, reason, expiry),
  });
}

// Marks the account and sends one reconnect notice, only for the call that
// flipped it from active.
async function needReconnect(
  account: SocialAccountRecord,
  reason: "expired" | "revoked",
  message: string,
  now: Date,
): Promise<void> {
  if (await markAccountNeedsReauth(account.id, message)) {
    await enqueueReconnect(account, reason, now, account.accessExpiresAt);
  }
}

async function refreshNow(account: SocialAccountRecord, now: Date): Promise<void> {
  const config = getSocialAppConfig(account.platform);
  if (!config) return;
  await getAccessToken(account, { now, provider: getProvider(account.platform), config, force: true });
}

export const runTokenUpkeep: JobHandler<"token_upkeep"> = async (job, now) => {
  const account = await getSocialAccountById(job.payload.accountId);
  if (!account || account.status !== "active") return { kind: "done" };

  const again = { kind: "reschedule", at: new Date(now.getTime() + DAY_MS) } as const;
  const age = now.getTime() - account.tokensUpdatedAt.getTime();

  try {
    if (account.platform === "threads" && age >= THREADS_REFRESH_AFTER_MS) {
      await refreshNow(account, now);
    } else if (account.platform === "x" && age >= X_KEEPALIVE_AFTER_MS) {
      await refreshNow(account, now);
    } else if (account.platform === "linkedin" && account.accessExpiresAt) {
      const left = account.accessExpiresAt.getTime() - now.getTime();
      if (left <= 0) {
        await needReconnect(account, "expired", "The sign-in has expired.", now);
        return { kind: "done" };
      }
      if (left <= LINKEDIN_REMIND_WITHIN_MS) {
        await enqueueReconnect(account, "expiring", now, account.accessExpiresAt);
      }
    }
  } catch (error) {
    if (error instanceof ProviderError && error.kind === "auth") {
      await needReconnect(account, "revoked", "The sign-in was rejected during token upkeep.", now);
      return { kind: "done" };
    }
    // A permanent or ambiguous answer won't clear in minutes, and a job that
    // fails out is re-enqueued by the heartbeat at once: try again tomorrow.
    // Retryable and unexpected errors throw, so the job retries soon.
    if (error instanceof ProviderError && error.kind !== "retryable") {
      console.error(`token upkeep failed account=${account.id} kind=${error.kind} status=${error.status ?? "none"}`);
      return again;
    }
    throw error;
  }

  return again;
};

// Heartbeat step: every active account needs a live upkeep job.
export async function ensureUpkeepJobs(now: Date): Promise<void> {
  const result = await db.execute(sql`
select a."id", a."brand_id" from "social_account" a
where a."status" = 'active'
  and not exists (
    select 1 from "scheduled_job" j
    where j."dedupe_key" = 'upkeep:' || a."id" and j."status" in ('pending', 'running'))`);
  for (const row of result.rows) {
    const accountId = String(row.id);
    try {
      await enqueueJob({
        brandId: String(row.brand_id),
        kind: "token_upkeep",
        payload: { accountId },
        runAt: now,
        dedupeKey: `upkeep:${accountId}`,
      });
    } catch {
      console.error(`upkeep enqueue failed account=${accountId}`);
    }
  }
}
