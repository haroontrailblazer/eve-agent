import { type AuthFn, ForbiddenError } from "eve/channels/auth";
import { isOwnerEmail } from "@/lib/allowlist";
import { auth } from "@/lib/auth";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { spendDailyCap } from "@/lib/caps/daily";
import { CAP_COPY } from "@/lib/caps/limits";
import { chatSendLimit, claimMessageOnce, releaseMessageClaim } from "@/lib/caps/web";
import { classifyEveRequest, isFollowUpSend, messageFingerprint, type EveRequestKind } from "@/lib/eve-request";
import { RateLimitError, enforceRateLimit } from "@/lib/rate-limit";
import { isAppConfigured } from "@/lib/setup";

const COMPACT_REFUSED_MESSAGE = "That isn't available.";

export const betterAuthEveAuth: AuthFn<Request> = async (request) => {
  if (!(await isAppConfigured())) {
    return null;
  }

  const session = await auth.api.getSession({
    headers: request.headers,
  });

  if (!session?.user) {
    return null;
  }

  const { email, id, name } = session.user;

  // getBrandIdForUser checks approval. Throw rather than return null: null
  // would fall through to the next entry in the auth walk (localDev() during
  // development).
  const brandId = await getBrandIdForUser({ email, id }).catch((error: unknown) => {
    if (error instanceof BrandAccessError) {
      throw new ForbiddenError({ code: error.code, message: error.message });
    }

    throw error;
  });

  const kind = await classifyEveRequest(request);

  // A manual compaction runs a summary on the agent's model that eve doesn't
  // count as session usage. No harpy screen offers it.
  if (kind === "compact" && !isOwnerEmail(email)) {
    throw new ForbiddenError({ code: "forbidden", message: COMPACT_REFUSED_MESSAGE });
  }

  if (kind === "message" || kind === "studio_message" || kind === "continue") {
    await spendCaps({ brandId, email, kind, request, userId: id });
  }

  return {
    // Tools read the brand from here and never from their input.
    attributes: {
      brandId,
      channel: "web",
      email,
      name,
    },
    authenticator: "better-auth",
    issuer: "better-auth",
    principalId: id,
    principalType: "user",
    subject: email,
  };
};

async function spendCaps(input: {
  readonly brandId: string;
  readonly email: string;
  readonly kind: EveRequestKind;
  readonly request: Request;
  readonly userId: string;
}) {
  const { brandId, email, kind, request, userId } = input;

  // eve's client retries a follow-up on 409 session_not_ready for up to 20 s with the
  // same body, after auth has run. The claim makes those retries count once. Creates are
  // never retried, so they always spend. A claim that can't be checked (a Redis error)
  // is skipped and the request spends: counting a retry twice is safe.
  let claim = isFollowUpSend(request)
    ? { fingerprint: await messageFingerprint(request), userId }
    : null;

  if (claim) {
    const fresh = await claimMessageOnce(claim).catch(() => null);

    if (fresh === false) {
      return;
    }

    if (fresh === null) {
      claim = null;
    }
  }

  try {
    // Only a typed message has the hourly limit. A Studio request and a
    // session-limit Continue spend a cloud turn only.
    if (kind === "message") {
      await enforceRateLimit(chatSendLimit(userId)).catch((error: unknown) => {
        if (error instanceof RateLimitError) {
          throw new ForbiddenError({
            code: "rate_limited",
            message: `${error.message} Retry in ${error.retryAfter}s.`,
          });
        }

        throw error;
      });
    }

    // The owner exemption lives inside spendDailyCap.
    const daily = await spendDailyCap({ kind: "cloudTurns", userId, brandId, email });

    if (!daily.ok) {
      throw new ForbiddenError({ code: "daily_cap", message: CAP_COPY.cloudTurns });
    }
  } catch (error) {
    // Release so the next attempt is checked and spent again.
    if (claim) {
      await releaseMessageClaim(claim).catch(() => undefined);
    }

    throw error;
  }
}
