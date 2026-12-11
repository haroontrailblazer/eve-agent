import { connectSlackCredentials } from "@vercel/connect/eve";
import {
  defaultSlackAuth,
  type SlackInboundMessageContext,
  type SlackMessage,
  slackChannel,
} from "eve/channels/slack";
import { decideSlackInbound, decideSlackInputResponse, slackThreadKey } from "@/lib/slack-auth";

// SLACK_CONNECTOR is the UID returned by `vercel connect create slack`.
// For local setup, create a connector with:
// `vercel connect create slack --name eve-chat-template --triggers`.
const slackConnector = process.env.SLACK_CONNECTOR ?? "slack/eve-chat-template";

// Approved, linked Slack users run as their own brand's principal; everyone
// else gets a hint in DMs and mentions, and silence elsewhere. Other channel
// messages count only in a thread harpy is already in. A thread stays with the
// brand that started it (threads from before that belong to the owner's), so
// someone from another brand gets a pointer to DMs, or silence for a plain
// message, and cannot resume the thread through an approval click either.
// A failure drops the message.
async function admit(
  ctx: SlackInboundMessageContext,
  message: SlackMessage,
  kind: { readonly isDirect: boolean; readonly isMention: boolean },
) {
  try {
    const decision = await decideSlackInbound({
      defaultAuth: defaultSlackAuth(message, ctx),
      text: message.text,
      ...kind,
      isSubscribed: () => ctx.isSubscribed(),
      threadKey: slackThreadKey(message.channelId, message.threadTs),
    });

    if (decision.kind === "turn") {
      return { auth: decision.auth };
    }

    if (decision.kind === "reply") {
      await ctx.slack.request("chat.postMessage", {
        channel: ctx.slack.channelId,
        text: decision.text,
        thread_ts: ctx.slack.threadTs ?? undefined,
      });
    }
  } catch (error) {
    console.error("slack inbound failed", error);
  }

  return null;
}

export default slackChannel({
  credentials: connectSlackCredentials(slackConnector),
  uploadPolicy: "disabled",
  onDirectMessage: (ctx, message) => admit(ctx, message, { isDirect: true, isMention: false }),
  onAppMention: (ctx, message) => admit(ctx, message, { isDirect: false, isMention: true }),
  // eve keeps mentions of harpy out of onMessage (onAppMention takes them), so
  // this is a plain channel message.
  onMessage: (ctx, message) => admit(ctx, message, { isDirect: false, isMention: false }),
  // A resumed approval keeps the linked principal, not the raw Slack one, and
  // only the brand that owns the thread may resume it. Continue on eve's
  // session-limit prompt spends a cloud turn; past the cap the prompt stays
  // open and the thread gets the cap copy.
  onInputResponse: async (ctx, submission) => {
    try {
      const decision = await decideSlackInputResponse({
        defaultAuth: ctx.defaultAuth,
        inputResponses: submission.inputResponses,
        threadKey: slackThreadKey(ctx.slack.channelId, ctx.slack.threadTs),
      });

      if (decision.kind === "accept") {
        return { auth: decision.auth };
      }

      if (decision.reply) {
        await ctx.slack.request("chat.postMessage", {
          channel: ctx.slack.channelId,
          text: decision.reply,
          thread_ts: ctx.slack.threadTs,
        });
      }
    } catch (error) {
      console.error("slack input response failed", error);
    }

    return null;
  },
});
