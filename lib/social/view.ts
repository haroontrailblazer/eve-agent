import { isSocialPlatform, type SocialPlatform } from "@/lib/drafts/types";
import { PLATFORMS, SOCIAL_PLATFORMS } from "@/lib/platforms";
import type { SocialAccountRecord } from "@/lib/social/types";

// Pure view helpers for the Channels page. Client-safe: no db, env or secrets.

const RECONNECT_WINDOW_MS = 10 * 24 * 60 * 60 * 1000;

export type SocialAccountView = {
  readonly platform: SocialPlatform;
  readonly label: string;
  readonly state: "not_set_up" | "not_connected" | "connected" | "needs_reauth";
  readonly handle: string | null;
  readonly reconnectBy: string | null;
};

export function toSocialAccountViews(input: {
  readonly configured: Readonly<Record<SocialPlatform, boolean>>;
  readonly accounts: readonly SocialAccountRecord[];
  readonly now: Date;
}): SocialAccountView[] {
  const views: SocialAccountView[] = [];

  for (const meta of SOCIAL_PLATFORMS) {
    const platform = meta.key as SocialPlatform;
    const label = meta.label;
    const account = input.accounts.find((a) => a.platform === platform && a.status !== "revoked");

    if (account) {
      const expires = account.accessExpiresAt;
      const soon =
        platform === "linkedin" &&
        expires !== null &&
        expires.getTime() - input.now.getTime() <= RECONNECT_WINDOW_MS;
      views.push({
        platform,
        label,
        state: account.status === "needs_reauth" ? "needs_reauth" : "connected",
        handle: account.handle,
        reconnectBy: soon && expires ? expires.toISOString() : null,
      });
    } else {
      views.push({
        platform,
        label,
        state: input.configured[platform] ? "not_connected" : "not_set_up",
        handle: null,
        reconnectBy: null,
      });
    }
  }

  return views;
}

export function socialNoticeFromQuery(params: {
  readonly social?: string;
  readonly platform?: string;
  readonly reason?: string;
}): { tone: "success" | "error"; text: string } | null {
  if (!isSocialPlatform(params.platform)) return null;
  const label = PLATFORMS[params.platform].label;

  if (params.social === "connected") return { tone: "success", text: `${label} is connected.` };
  if (params.social !== "error") return null;

  switch (params.reason) {
    case "denied":
      return { tone: "error", text: `${label} wasn't connected. You cancelled the sign-in.` };
    case "signin":
      return { tone: "error", text: "Sign in to harpy first, then connect your accounts." };
    case "not_configured":
      return { tone: "error", text: `${label} isn't set up for harpy yet.` };
    default:
      return { tone: "error", text: `Couldn't connect ${label}. Try again.` };
  }
}
