import type { SocialPlatform } from "@/lib/drafts/types";
import type { SocialProvider } from "@/lib/social/provider";
import { xProvider } from "@/lib/social/providers/x";

// Each provider task adds one import and one entry here.
const PROVIDERS: Partial<Record<SocialPlatform, SocialProvider>> = { x: xProvider };

export function getProvider(platform: SocialPlatform): SocialProvider {
  const provider = PROVIDERS[platform];
  if (!provider) throw new Error("provider not built");
  return provider;
}
