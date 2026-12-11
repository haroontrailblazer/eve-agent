import type { Viewer } from "@/lib/chat/types";
import { CAP_COPY } from "@/lib/caps/limits";
import { peekDailyCap } from "@/lib/caps/daily";
import { getRedis } from "@/lib/redis";
import { RateLimitError, assertUnderRateLimit, type LimitOptions } from "@/lib/rate-limit";

export const CHAT_SEND_LIMIT = 25;
export const CHAT_SEND_WINDOW_SECONDS = 60 * 60;

export function chatSendLimit(userId: string): LimitOptions {
  return {
    key: userId,
    limit: CHAT_SEND_LIMIT,
    prefix: "chat:send",
    windowSeconds: CHAT_SEND_WINDOW_SECONDS,
  };
}

export type WebSendCheck =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string; readonly retryAfter: number };

// retryAfter is 0 for a daily-cap refusal: the copy already says "tomorrow".
// A courtesy check for the browser. Spends nothing: eve auth spends when the message arrives.
export async function checkWebSend(input: {
  readonly viewer: Viewer;
  readonly brandId: string;
  readonly message: string | null;
}): Promise<WebSendCheck> {
  if (input.message === null) {
    return { allowed: true };
  }

  try {
    await assertUnderRateLimit(chatSendLimit(input.viewer.id));
  } catch (error) {
    if (error instanceof RateLimitError) {
      return { allowed: false, message: error.message, retryAfter: error.retryAfter };
    }

    throw error;
  }

  const daily = await peekDailyCap({
    kind: "cloudTurns",
    userId: input.viewer.id,
    brandId: input.brandId,
    email: input.viewer.email,
  });

  return daily.ok ? { allowed: true } : { allowed: false, message: CAP_COPY.cloudTurns, retryAfter: 0 };
}

// True the first time a message is seen, false for a repeat within eve's retry window. eve's client
// retries a send on 409 session_not_ready after auth has run, and one message must count once.
// eve's client stops retrying a follow-up after 20 s.
const MESSAGE_CLAIM_SECONDS = 20;

export async function claimMessageOnce(input: {
  readonly userId: string;
  readonly fingerprint: string;
}): Promise<boolean> {
  const client = getRedis();

  if (!client) {
    return true;
  }

  const claimed = await client.set(`eve:msg:${input.userId}:${input.fingerprint}`, "1", { ex: MESSAGE_CLAIM_SECONDS, nx: true });

  return claimed !== null;
}

// Frees a claim when the spend refused or failed, so the next attempt is checked again.
export async function releaseMessageClaim(input: {
  readonly userId: string;
  readonly fingerprint: string;
}): Promise<void> {
  const client = getRedis();

  if (client) {
    await client.del(`eve:msg:${input.userId}:${input.fingerprint}`);
  }
}
