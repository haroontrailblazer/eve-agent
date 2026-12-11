import { appUrl } from "@/lib/app-origin";
import type { SocialPlatform } from "@/lib/drafts/types";

type Env = Readonly<Record<string, string | undefined>>;

export type SocialAppConfig = { readonly clientId: string; readonly clientSecret: string };

const ENV_PAIRS: Record<SocialPlatform, readonly [string, string]> = {
  x: ["X_CLIENT_ID", "X_CLIENT_SECRET"],
  threads: ["THREADS_APP_ID", "THREADS_APP_SECRET"],
  linkedin: ["LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET"],
};

// The app credentials for a platform, or null when either half is missing.
export function getSocialAppConfig(platform: SocialPlatform, env: Env = process.env): SocialAppConfig | null {
  const [idName, secretName] = ENV_PAIRS[platform];
  const clientId = env[idName]?.trim();
  const clientSecret = env[secretName]?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function socialCallbackUrl(platform: SocialPlatform, env: Env = process.env): string {
  return appUrl(`/api/social/${platform}/callback`, env);
}
