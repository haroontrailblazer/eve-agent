import type { SocialPlatform } from "@/lib/drafts/types";
import type { SocialProvider } from "@/lib/social/provider";

// Each provider task adds one import and one entry here.
const PROVIDERS: Partial<Record<SocialPlatform, SocialProvider>> = {};

export function getProvider(platform: SocialPlatform): SocialProvider {
  const provider = PROVIDERS[platform];
  if (!provider) throw new Error("provider not built");
  return provider;
}
