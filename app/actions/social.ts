"use server";

import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { isSocialPlatform, SOCIAL_PLATFORM_KEYS, type SocialPlatform } from "@/lib/drafts/types";
import { unscheduleForPlatform } from "@/lib/publish/schedule";
import { disconnectSocialAccount, listSocialAccounts } from "@/lib/social/accounts";
import { getSocialAppConfig } from "@/lib/social/config";
import { getProvider } from "@/lib/social/providers";
import { toSocialAccountViews, type SocialAccountView } from "@/lib/social/view";
import { getServerViewer } from "@/lib/session";

async function viewerBrand(): Promise<string | null> {
  const viewer = await getServerViewer();
  if (!viewer) return null;

  try {
    return await getBrandIdForUser(viewer);
  } catch (error) {
    if (error instanceof BrandAccessError) return null;
    throw error;
  }
}

export async function listSocialAccountsAction(): Promise<
  { readonly ok: true; readonly accounts: SocialAccountView[] } | { readonly ok: false }
> {
  try {
    const brandId = await viewerBrand();
    if (!brandId) return { ok: false };

    const configured = Object.fromEntries(
      SOCIAL_PLATFORM_KEYS.map((platform) => [platform, getSocialAppConfig(platform) !== null]),
    ) as Record<SocialPlatform, boolean>;
    const accounts = await listSocialAccounts(brandId);

    return { ok: true, accounts: toSocialAccountViews({ configured, accounts, now: new Date() }) };
  } catch {
    return { ok: false };
  }
}

export async function disconnectSocialAccountAction(platform: SocialPlatform): Promise<{ readonly ok: boolean }> {
  if (!isSocialPlatform(platform)) return { ok: false };

  try {
    const brandId = await viewerBrand();
    if (!brandId) return { ok: false };

    const old = await disconnectSocialAccount(brandId, platform);
    if (!old) return { ok: false };

    // Best effort: the account is already revoked here, so a provider failure
    // must not undo it. Nothing about the token is logged.
    const config = getSocialAppConfig(platform);
    const provider = getProvider(platform);
    if (old.accessToken && config && provider.revoke) {
      try {
        await provider.revoke({ config, accessToken: old.accessToken });
      } catch {
        // ignored
      }
    }

    await unscheduleForPlatform({ brandId, platform });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}
