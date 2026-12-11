import type { SocialPlatform } from "@/lib/drafts/types";

export type NotificationKind = "drafts_ready" | "post_published" | "post_failed" | "reconnect_needed";
export type NotificationStatus = "pending" | "sent" | "failed";
export type NotificationDelivery = "service" | "template";

export type NotificationPayload =
  | {
      readonly kind: "drafts_ready";
      readonly ideaId: string;
      readonly drafts: readonly { readonly id: string; readonly revision: number }[];
    }
  | {
      readonly kind: "post_published";
      readonly drafts: readonly { readonly id: string; readonly platform: SocialPlatform; readonly url: string | null }[];
    }
  | { readonly kind: "post_failed"; readonly draftId: string; readonly revision: number }
  | { readonly kind: "reconnect_needed"; readonly accountId: string; readonly reason: "expiring" | "expired" | "revoked" };

export type NotificationRecord = {
  readonly id: string;
  readonly brandId: string;
  readonly channel: "whatsapp";
  readonly recipient: string;
  readonly kind: NotificationKind;
  readonly dedupeKey: string;
  readonly payload: NotificationPayload;
  readonly status: NotificationStatus;
  readonly delivery: NotificationDelivery | null;
  readonly providerMessageId: string | null;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: string;
};
