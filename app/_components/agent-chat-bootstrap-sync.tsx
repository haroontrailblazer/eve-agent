"use client";

import { useEffect } from "react";
import {
  CHAT_BOOTSTRAP_SYNC_EVENT,
  type ChatBootstrapSyncDetail,
} from "@/app/_components/agent-chat-events";
import type { ViewerAccess } from "@/lib/access/types";
import type { ChatListItem, SetupStatus, Viewer } from "@/lib/chat/types";

export function AgentChatBootstrapSync({
  access,
  chats,
  nextCursor,
  ownerWaitingCount,
  setupStatus,
  slackConfigured,
  viewer,
  whatsappConfigured,
}: {
  readonly access: ViewerAccess;
  readonly chats: readonly ChatListItem[];
  readonly nextCursor: string | null;
  readonly ownerWaitingCount: number | null;
  readonly setupStatus: SetupStatus;
  readonly slackConfigured: boolean;
  readonly viewer: Viewer | null;
  readonly whatsappConfigured: boolean;
}) {
  useEffect(() => {
    const detail: ChatBootstrapSyncDetail = {
      access,
      chats,
      nextCursor,
      ownerWaitingCount,
      setupStatus,
      slackConfigured,
      viewer,
      whatsappConfigured,
    };
    const target = window as Window & {
      __eveChatBootstrapSync?: ChatBootstrapSyncDetail;
    };

    target.__eveChatBootstrapSync = detail;
    window.dispatchEvent(
      new CustomEvent(CHAT_BOOTSTRAP_SYNC_EVENT, {
        detail,
      }),
    );
  }, [access, chats, nextCursor, ownerWaitingCount, setupStatus, slackConfigured, viewer, whatsappConfigured]);

  return null;
}
