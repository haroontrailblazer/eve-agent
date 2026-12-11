import type { AuthResult } from "eve/channels/auth";
import { getOwnerEmail } from "@/lib/allowlist";
import { type DailyCapResult, spendDailyCap } from "@/lib/caps/daily";
import { continuesSessionLimit } from "@/lib/caps/session-limit";
import { findOwnedBrandId, findUserIdByEmail } from "@/lib/db/brands";
import { claimSlackThread, findSlackThreadBrand } from "@/lib/db/slack-threads";
import { resolveChannelAuth } from "@/lib/channel-auth";
import { parseLinkCommand, redeemLinkCode } from "@/lib/link-codes";

// eve does not export SessionAuthContext; AuthResult extends it, and it is
// what defaultSlackAuth returns in shape.
type SlackAuth = Pick<
  AuthResult,
  "attributes" | "authenticator" | "issuer" | "principalId" | "principalType" | "subject"
>;

export const SLACK_COPY = {
  linked: (email: string) => `Linked. harpy knows you as ${email}.`,
  linkFailed: "That code didn't work. Make a new one on harpy's Channels page.",
  unlinked:
    "Link your Slack account first: open Channels in harpy, choose Link Slack, and send me the code here.",
  otherBrandThread: "This thread belongs to someone else's harpy. Message me directly.",
} as const;

function stringAttribute(auth: SlackAuth, name: string): string | null {
  const value = auth.attributes[name];

  return typeof value === "string" && value ? value : null;
}

// "<team>:<user>", the key a Slack identity is linked under.
export function slackExternalId(auth: SlackAuth | null): string | null {
  if (!auth) {
    return null;
  }

  const userId = stringAttribute(auth, "user_id");
  const teamId = stringAttribute(auth, "team_id") ?? /^slack:([^:]+)/.exec(auth.issuer ?? "")?.[1];

  return userId && teamId ? `${teamId}:${userId}` : null;
}

// The owner principal for a linked Slack user, or null when unlinked.
export async function resolveSlackAuth(defaultAuth: SlackAuth | null): Promise<AuthResult | null> {
  const externalId = slackExternalId(defaultAuth);

  if (!defaultAuth || !externalId) {
    return null;
  }

  const extraAttributes: Record<string, string> = {};

  for (const [name, value] of Object.entries(defaultAuth.attributes)) {
    if (typeof value === "string") {
      extraAttributes[name] = value;
    }
  }

  return resolveChannelAuth({ channel: "slack", externalId, extraAttributes });
}

// eve's continuation address for a thread, the key a thread's brand is stored under.
export function slackThreadKey(channelId: string, threadTs: string): string {
  return `${channelId}:${threadTs}`;
}

// Every thread from before threads were recorded belongs to the owner's brand,
// because every brand member used to share it. Null when there is no such brand.
async function findOwnerBrandId(): Promise<string | null> {
  const ownerEmail = getOwnerEmail();
  const ownerUserId = ownerEmail ? await findUserIdByEmail(ownerEmail) : null;

  return ownerUserId ? findOwnedBrandId(ownerUserId) : null;
}

function capInput(auth: AuthResult, brandId: string) {
  const email = auth.attributes.email;

  return {
    kind: "cloudTurns",
    userId: auth.principalId,
    brandId,
    email: typeof email === "string" ? email : null,
  } as const;
}

export type SlackInboundDecision =
  | { readonly kind: "turn"; readonly auth: AuthResult }
  | { readonly kind: "reply"; readonly text: string }
  | { readonly kind: "drop" };

export async function decideSlackInbound(input: {
  readonly defaultAuth: SlackAuth | null;
  readonly text: string;
  readonly isDirect: boolean;
  readonly isMention: boolean;
  readonly threadKey: string;
  // Whether harpy already has a session in this thread. Called lazily, at most once.
  readonly isSubscribed: () => Promise<boolean>;
  // Counts the sender's daily cloud turn. Defaults to the real cap.
  readonly spendCloudTurn?: (auth: AuthResult) => Promise<DailyCapResult>;
}): Promise<SlackInboundDecision> {
  let subscribed: Promise<boolean> | null = null;
  const isSubscribed = () => (subscribed ??= input.isSubscribed());
  const addressed = input.isDirect || input.isMention;

  if (!addressed && !(await isSubscribed())) {
    return { kind: "drop" };
  }

  const code = input.isDirect ? parseLinkCommand(input.text) : null;
  const externalId = slackExternalId(input.defaultAuth);

  if (code && externalId) {
    const result = await redeemLinkCode({ channel: "slack", code, externalId });

    return {
      kind: "reply",
      text: result.ok ? SLACK_COPY.linked(result.email) : SLACK_COPY.linkFailed,
    };
  }

  const auth = await resolveSlackAuth(input.defaultAuth);
  const senderBrandId = auth && typeof auth.attributes.brandId === "string" ? auth.attributes.brandId : null;

  if (!auth || !senderBrandId) {
    return addressed ? { kind: "reply", text: SLACK_COPY.unlinked } : { kind: "drop" };
  }

  let threadBrandId = await findSlackThreadBrand(input.threadKey);

  if (!threadBrandId) {
    // A DM is the sender's own. A thread with a session but no row predates
    // thread records and is the owner's, whoever speaks first.
    const legacy = !input.isDirect && (await isSubscribed());
    const claimFor = legacy ? ((await findOwnerBrandId()) ?? senderBrandId) : senderBrandId;

    threadBrandId = await claimSlackThread(input.threadKey, claimFor);
  }

  if (threadBrandId === senderBrandId) {
    const spend = input.spendCloudTurn ?? ((who: AuthResult) => spendDailyCap(capInput(who, senderBrandId)));
    const spent = await spend(auth);

    if (spent.ok) {
      return { auth, kind: "turn" };
    }

    // In a busy thread the cap copy would be posted for everyone to see, on
    // every message, so only a DM or a mention gets it.
    return addressed ? { kind: "reply", text: spent.message } : { kind: "drop" };
  }

  return addressed ? { kind: "reply", text: SLACK_COPY.otherBrandThread } : { kind: "drop" };
}

// A button click or modal answer resumes a session, so it follows the same
// thread rule as a message. Never claims a thread: a click is not a start.
export async function resolveSlackInputAuth(input: {
  readonly defaultAuth: SlackAuth | null;
  readonly threadKey: string;
}): Promise<AuthResult | null> {
  const auth = await resolveSlackAuth(input.defaultAuth);
  const responderBrandId = auth && typeof auth.attributes.brandId === "string" ? auth.attributes.brandId : null;

  if (!auth || !responderBrandId) {
    return null;
  }

  const threadBrandId = (await findSlackThreadBrand(input.threadKey)) ?? (await findOwnerBrandId());

  return threadBrandId === responderBrandId ? auth : null;
}

export type SlackInputDecision =
  | { readonly kind: "accept"; readonly auth: AuthResult }
  // reply is the copy to post in the thread, or null to refuse silently.
  | { readonly kind: "refuse"; readonly reply: string | null };

// A button click or modal answer, with the thread rule of resolveSlackInputAuth.
// Approving eve's session-limit prompt starts a new usage window, so it spends
// the responder's cloud turn; past the cap it is refused and the prompt stays.
export async function decideSlackInputResponse(input: {
  readonly defaultAuth: SlackAuth | null;
  readonly threadKey: string;
  readonly inputResponses: readonly unknown[];
  // Counts the responder's daily cloud turn. Defaults to the real cap.
  readonly spendCloudTurn?: (auth: AuthResult) => Promise<DailyCapResult>;
}): Promise<SlackInputDecision> {
  const auth = await resolveSlackInputAuth(input);

  if (!auth) {
    return { kind: "refuse", reply: null };
  }

  if (continuesSessionLimit(input.inputResponses)) {
    // resolveSlackInputAuth only accepts a responder with a brand.
    const brandId = String(auth.attributes.brandId);
    const spend = input.spendCloudTurn ?? ((who: AuthResult) => spendDailyCap(capInput(who, brandId)));
    const spent = await spend(auth);

    if (!spent.ok) {
      return { kind: "refuse", reply: spent.message };
    }
  }

  return { kind: "accept", auth };
}
