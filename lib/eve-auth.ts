import { type AuthFn, ForbiddenError } from "eve/channels/auth";
import { auth } from "@/lib/auth";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { spendDailyCap } from "@/lib/caps/daily";
import { CAP_COPY } from "@/lib/caps/limits";
import { chatSendLimit, claimMessageOnce } from "@/lib/caps/web";
import { classifyEveRequest, messageFingerprint } from "@/lib/eve-request";
import { RateLimitError, enforceRateLimit } from "@/lib/rate-limit";
import { isAppConfigured } from "@/lib/setup";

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

  // A retry of the same message (eve retries on 409 session_not_ready) is let through uncounted.
  if (kind !== "other" && (await claimMessageOnce({ fingerprint: await messageFingerprint(request), userId: id }))) {
    if (kind === "message") {
      await enforceRateLimit(chatSendLimit(id)).catch((error: unknown) => {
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
    const daily = await spendDailyCap({ kind: "cloudTurns", userId: id, brandId, email });

    if (!daily.ok) {
      throw new ForbiddenError({ code: "daily_cap", message: CAP_COPY.cloudTurns });
    }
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
