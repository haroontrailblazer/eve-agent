import type { SocialPlatform } from "@/lib/drafts/types";
import type { SocialAppConfig } from "@/lib/social/config";
import type { ProviderTokens, SocialAccountRecord } from "@/lib/social/types";

export type PublishImage = { readonly url: string; readonly mediaType: string; readonly byteSize: number };

export type CheckPartResult =
  | { readonly kind: "published"; readonly postId: string; readonly url: string | null }
  | { readonly kind: "not_found" }
  | { readonly kind: "unknown" };

export interface SocialProvider {
  readonly platform: SocialPlatform;
  readonly usesPkce: boolean;
  readonly scopes: readonly string[];
  authorizeUrl(input: {
    config: SocialAppConfig;
    redirectUri: string;
    state: string;
    codeChallenge: string | null;
  }): string;
  exchangeCode(input: {
    config: SocialAppConfig;
    code: string;
    redirectUri: string;
    codeVerifier: string | null;
    now: Date;
    fetch?: typeof fetch;
  }): Promise<ProviderTokens>;
  fetchProfile(input: {
    accessToken: string;
    fetch?: typeof fetch;
  }): Promise<{ externalUserId: string; handle: string }>;
  refresh?(input: {
    config: SocialAppConfig;
    accessToken: string;
    refreshToken: string | null;
    now: Date;
    fetch?: typeof fetch;
  }): Promise<ProviderTokens>;
  revoke?(input: { config: SocialAppConfig; accessToken: string; fetch?: typeof fetch }): Promise<void>;
  publishPart(input: {
    accessToken: string;
    account: SocialAccountRecord;
    text: string;
    images: readonly PublishImage[];
    replyToPostId: string | null;
    onPendingRef: (ref: string) => Promise<void>;
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
  }): Promise<{ postId: string; url: string | null }>;
  checkPart(input: {
    accessToken: string;
    account: SocialAccountRecord;
    text: string;
    partIndex: number;
    pendingRef: string | null;
    since: Date;
    fetch?: typeof fetch;
  }): Promise<CheckPartResult>;
}
