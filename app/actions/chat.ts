"use server";

import type { ClientSessionState } from "eve/client";
import {
  appendChatEvents,
  createChat,
  deleteChatForUser,
  finalizeChatTurn,
  listChatsByUser,
  markChatPendingMessage,
  saveChatSession,
} from "@/lib/db/queries";
import type { IndexedChatEvent } from "@/lib/chat/event-rows";
import { assertChatMessageLength } from "@/lib/chat/limits";
import type { ChatListItem } from "@/lib/chat/types";
import { CHAT_SEND_LIMIT, CHAT_SEND_WINDOW_SECONDS, checkWebSend } from "@/lib/caps/web";
import { getBrandIdForUser } from "@/lib/brand-access";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getServerViewer } from "@/lib/session";

export async function createChatAction(input?: { readonly pendingUserMessage?: string }) {
  const viewer = await requireViewer();

  if (input?.pendingUserMessage) {
    assertChatMessageLength(input.pendingUserMessage);
  }

  await enforceRateLimit({
    key: viewer.id,
    limit: CHAT_SEND_LIMIT,
    prefix: "chat:create",
    windowSeconds: CHAT_SEND_WINDOW_SECONDS,
  });

  return createChat(viewer.id, {
    pendingUserMessage: input?.pendingUserMessage,
  });
}

// Spends nothing: eve auth counts the message when it arrives.
export async function checkSendLimitAction(input?: { readonly message?: string }) {
  const viewer = await requireViewer();

  if (input?.message) {
    assertChatMessageLength(input.message);
  }

  return checkWebSend({
    brandId: await getBrandIdForUser(viewer),
    message: input?.message ?? null,
    viewer,
  });
}

export async function markChatPendingMessageAction(input: {
  readonly chatId: string;
  readonly message: string;
}): Promise<ChatListItem> {
  const viewer = await requireViewer();

  assertChatMessageLength(input.message);

  return markChatPendingMessage({
    chatId: input.chatId,
    message: input.message,
    userId: viewer.id,
  });
}

export async function appendChatEventsAction(input: {
  chatId: string;
  events: readonly IndexedChatEvent[];
}): Promise<{ ok: true }> {
  const viewer = await requireViewer();

  assertChatId(input.chatId);

  await appendChatEvents({
    chatId: input.chatId,
    events: input.events,
    userId: viewer.id,
  });

  return { ok: true };
}

export async function saveChatSessionAction(input: {
  chatId: string;
  session: ClientSessionState;
}): Promise<{ ok: true }> {
  const viewer = await requireViewer();

  assertChatId(input.chatId);

  await saveChatSession({
    chatId: input.chatId,
    session: input.session,
    userId: viewer.id,
  });

  return { ok: true };
}

export async function finalizeChatTurnAction(input: {
  chatId: string;
  session: ClientSessionState | null;
}): Promise<ChatListItem> {
  const viewer = await requireViewer();

  assertChatId(input.chatId);

  const item = await finalizeChatTurn({
    chatId: input.chatId,
    session: input.session,
    userId: viewer.id,
  });

  if (!item) {
    throw new Error("Chat not found.");
  }

  return item;
}

export async function deleteChatAction(chatId: string) {
  const viewer = await requireViewer();

  await deleteChatForUser(chatId, viewer.id);

  return listChatsByUser(viewer.id);
}

function assertChatId(chatId: string) {
  if (typeof chatId !== "string" || chatId.trim() === "") {
    throw new Error("Chat id is required.");
  }
}

async function requireViewer() {
  const viewer = await getServerViewer();

  if (!viewer) {
    throw new Error("Sign in with Vercel to continue.");
  }

  return viewer;
}
