import type { SocialPlatform } from "@/lib/drafts/types";

export type SocialAccountStatus = "active" | "needs_reauth" | "revoked";

export type SocialAccountRecord = {
  readonly id: string;
  readonly brandId: string;
  readonly platform: SocialPlatform;
  readonly externalUserId: string;
  readonly handle: string;
  readonly status: SocialAccountStatus;
  readonly scopes: string;
  readonly accessExpiresAt: Date | null;
  readonly refreshExpiresAt: Date | null;
  readonly tokensUpdatedAt: Date;
  readonly lastError: string | null;
  readonly connectedByUserId: string | null;
};

export type ProviderTokens = {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly accessExpiresAt: Date | null;
  readonly refreshExpiresAt: Date | null;
  readonly scopes: string;
};

export type PublishedPart = {
  readonly index: number;
  readonly postId: string;
  readonly url: string | null;
};

export type PublicationStatus = "sending" | "sent" | "ambiguous" | "failed";
