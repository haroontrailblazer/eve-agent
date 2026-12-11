// Every WhatsApp reply harpy writes itself. Replies from the model live in the
// agent; replies for taps, link codes and limits come from here.

export type PostedItem = { readonly label: string; readonly url: string | null };

export const COPY = {
  linked: (email: string) => `Linked. harpy knows this number as ${email}.`,
  linkFailed: "That code didn't work. Make a new one on the Channels page.",
  rateLimited: "You're sending messages faster than I can keep up. Give me a few minutes.",
  reset: "Started a new conversation. Your drafts, calendar and voice are kept.",
  voiceFailed: "I couldn't make out that voice note. Could you type it?",
  approved: (label: string) => `Approved the ${label} draft. It waits in Studio under Up next.`,
  skipped: (label: string) => `Skipped the ${label} draft. You can restore it in Studio.`,
  alreadyApproved: "That draft is already approved.",
  alreadySkipped: "That draft was skipped. You can restore it in Studio.",
  editPrompt: (label: string) => `What should I change in the ${label} draft? Reply with text or a voice note.`,
  nothingToReview: "Nothing from that idea is waiting for review.",
  posted: (items: readonly PostedItem[]) => {
    const line = (item: PostedItem) => `${item.label}: ${item.url ?? "live"}`;
    return items.length === 1
      ? `Posted to ${items[0]!.label}: ${items[0]!.url ?? "live"}`
      : ["Posted:", ...items.map(line)].join("\n");
  },
  reconnect: (label: string, by: string, url: string) =>
    `harpy needs you to sign in to ${label} again by ${by}. Open Channels: ${url}`,
} as const;
