import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveChannelAuth = vi.fn();
vi.mock("@/lib/channel-auth", () => ({
  resolveChannelAuth: (...args: unknown[]) => resolveChannelAuth(...args),
}));
const redeemLinkCode = vi.fn();
vi.mock("@/lib/link-codes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/link-codes")>()),
  redeemLinkCode: (...args: unknown[]) => redeemLinkCode(...args),
}));

vi.mock("@/lib/caps/daily", () => ({
  spendDailyCap: vi.fn().mockResolvedValue({ ok: true }),
  peekDailyCap: vi.fn().mockResolvedValue({ ok: true }),
}));

const findSlackThreadBrand = vi.fn();
const claimSlackThread = vi.fn();
vi.mock("@/lib/db/slack-threads", () => ({
  claimSlackThread: (...args: unknown[]) => claimSlackThread(...args),
  findSlackThreadBrand: (...args: unknown[]) => findSlackThreadBrand(...args),
}));
const findUserIdByEmail = vi.fn();
const findOwnedBrandId = vi.fn();
vi.mock("@/lib/db/brands", () => ({
  findOwnedBrandId: (...args: unknown[]) => findOwnedBrandId(...args),
  findUserIdByEmail: (...args: unknown[]) => findUserIdByEmail(...args),
}));

import { spendDailyCap } from "@/lib/caps/daily";
import { CAP_COPY } from "@/lib/caps/limits";
import {
  decideSlackInbound,
  decideSlackInputResponse,
  resolveSlackAuth,
  resolveSlackInputAuth,
  SLACK_COPY,
  slackExternalId,
  slackThreadKey,
} from "@/lib/slack-auth";

const slackAuth = (attributes: Record<string, string | readonly string[]>, issuer = "slack:T1") => ({
  attributes,
  authenticator: "eve-slack",
  issuer,
  principalId: "slack:T1:U1",
  principalType: "user",
});

const defaultAuth = slackAuth({ team_id: "T1", user_id: "U1", scopes: ["a", "b"] });
const linkedAuth = {
  attributes: { brandId: "b1", channel: "slack", email: "owner@example.com" },
  authenticator: "harpy-slack",
  issuer: "slack",
  principalId: "user-1",
  principalType: "user",
};

beforeEach(() => {
  resolveChannelAuth.mockReset();
  redeemLinkCode.mockReset();
  findSlackThreadBrand.mockReset().mockResolvedValue(null);
  claimSlackThread.mockReset().mockImplementation(async (_key: string, brandId: string) => brandId);
  findUserIdByEmail.mockReset().mockResolvedValue("owner-user");
  findOwnedBrandId.mockReset().mockResolvedValue("b-owner");
  vi.stubEnv("HARPY_OWNER_EMAIL", "owner@example.com");
});

describe("slackExternalId", () => {
  it("joins team and user ids", () => {
    expect(slackExternalId(defaultAuth)).toBe("T1:U1");
  });

  it("falls back to the issuer for the team", () => {
    expect(slackExternalId(slackAuth({ user_id: "U1" }, "slack:T9"))).toBe("T9:U1");
  });

  it("is null without a user id or auth", () => {
    expect(slackExternalId(slackAuth({ team_id: "T1" }))).toBeNull();
    expect(slackExternalId(null)).toBeNull();
  });
});

describe("resolveSlackAuth", () => {
  it("passes the external id and only string attributes", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);

    await expect(resolveSlackAuth(defaultAuth)).resolves.toBe(linkedAuth);
    expect(resolveChannelAuth).toHaveBeenCalledWith({
      channel: "slack",
      externalId: "T1:U1",
      extraAttributes: { team_id: "T1", user_id: "U1" },
    });
  });

  it("is null without an external id", async () => {
    await expect(resolveSlackAuth(null)).resolves.toBeNull();
    expect(resolveChannelAuth).not.toHaveBeenCalled();
  });
});

describe("decideSlackInbound", () => {
  const base = {
    defaultAuth,
    isDirect: true,
    isMention: false,
    isSubscribed: async () => false,
    text: "hello",
    threadKey: "C1:171.1",
  };
  const mention = { ...base, isDirect: false, isMention: true };
  const plain = { ...base, isDirect: false, isSubscribed: async () => true };

  it("starts a turn for a linked user", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);

    await expect(decideSlackInbound(base)).resolves.toEqual({ auth: linkedAuth, kind: "turn" });
  });

  it("a refused cloud turn returns a reply with CAP_COPY.cloudTurns", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: false, message: CAP_COPY.cloudTurns, retryAfter: 60 });

    await expect(decideSlackInbound({ ...base, spendCloudTurn })).resolves.toEqual({
      kind: "reply",
      text: CAP_COPY.cloudTurns,
    });
    expect(spendCloudTurn).toHaveBeenCalledWith(linkedAuth);
  });

  it("answers a refused mention with the cap copy", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: false, message: CAP_COPY.cloudTurns, retryAfter: 60 });

    await expect(decideSlackInbound({ ...mention, spendCloudTurn })).resolves.toEqual({
      kind: "reply",
      text: CAP_COPY.cloudTurns,
    });
  });

  it("drops a refused plain message in a thread harpy is in, without posting the cap copy", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);
    findSlackThreadBrand.mockResolvedValue("b1");
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: false, message: CAP_COPY.cloudTurns, retryAfter: 60 });

    await expect(decideSlackInbound({ ...plain, spendCloudTurn })).resolves.toEqual({ kind: "drop" });
    expect(spendCloudTurn).toHaveBeenCalledWith(linkedAuth);
  });

  it("spendCloudTurn is not called for drop or other-brand replies", async () => {
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: true });

    resolveChannelAuth.mockResolvedValue(null);
    await decideSlackInbound({ ...base, isDirect: false, spendCloudTurn });
    await decideSlackInbound({ ...base, spendCloudTurn });

    resolveChannelAuth.mockResolvedValue(linkedAuth);
    findSlackThreadBrand.mockResolvedValue("b-owner");
    await decideSlackInbound({ ...mention, spendCloudTurn });
    await decideSlackInbound({ ...plain, spendCloudTurn });

    expect(spendCloudTurn).not.toHaveBeenCalled();
  });

  it("hints to an unlinked DM or mention", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    await expect(decideSlackInbound(base)).resolves.toEqual({ kind: "reply", text: SLACK_COPY.unlinked });
    await expect(decideSlackInbound({ ...base, isDirect: false, isMention: true })).resolves.toEqual({
      kind: "reply",
      text: SLACK_COPY.unlinked,
    });
  });

  it("drops an unlinked plain channel message", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    await expect(decideSlackInbound({ ...base, isDirect: false })).resolves.toEqual({ kind: "drop" });
  });

  it("drops a linked user's channel message outside a thread harpy is in", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);

    await expect(decideSlackInbound({ ...base, isDirect: false })).resolves.toEqual({
      kind: "drop",
    });
    expect(resolveChannelAuth).not.toHaveBeenCalled();
  });

  it("starts a turn for a linked user's message in a thread harpy is in", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);
    findSlackThreadBrand.mockResolvedValue("b1");

    await expect(decideSlackInbound(plain)).resolves.toEqual({
      auth: linkedAuth,
      kind: "turn",
    });
  });

  it("drops an unlinked user's message in a thread harpy is in", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    await expect(decideSlackInbound(plain)).resolves.toEqual({
      kind: "drop",
    });
  });

  it("answers DMs and mentions whether or not the thread is subscribed", async () => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);

    await expect(decideSlackInbound(base)).resolves.toEqual({
      auth: linkedAuth,
      kind: "turn",
    });
    await expect(
      decideSlackInbound(mention),
    ).resolves.toEqual({ auth: linkedAuth, kind: "turn" });
  });

  it("links on a LINK code in a DM", async () => {
    redeemLinkCode.mockResolvedValue({ email: "owner@example.com", ok: true });

    await expect(decideSlackInbound({ ...base, text: "LINK 123456" })).resolves.toEqual({
      kind: "reply",
      text: SLACK_COPY.linked("owner@example.com"),
    });
    expect(redeemLinkCode).toHaveBeenCalledWith({ channel: "slack", code: "123456", externalId: "T1:U1" });
  });

  it("replies with the failure copy for a bad code", async () => {
    redeemLinkCode.mockResolvedValue({ ok: false, reason: "invalid" });

    await expect(decideSlackInbound({ ...base, text: "link 000000" })).resolves.toEqual({
      kind: "reply",
      text: SLACK_COPY.linkFailed,
    });
  });

  it("does not treat a LINK code in a channel mention as a command", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    const decision = await decideSlackInbound({ ...base, isDirect: false, isMention: true, text: "LINK 123456" });

    expect(redeemLinkCode).not.toHaveBeenCalled();
    expect(decision).toEqual({ kind: "reply", text: SLACK_COPY.unlinked });
  });
});

describe("slack threads", () => {
  const base = {
    defaultAuth,
    isDirect: false,
    isMention: true,
    isSubscribed: vi.fn(async () => false),
    text: "hello",
    threadKey: "C1:171.1",
  };

  beforeEach(() => {
    base.isSubscribed.mockClear();
    resolveChannelAuth.mockResolvedValue(linkedAuth);
  });

  it("builds eve's continuation key", () => {
    expect(slackThreadKey("C1", "171.1")).toBe("C1:171.1");
  });

  it("claims a new thread for the sender and starts a turn", async () => {
    await expect(decideSlackInbound(base)).resolves.toEqual({ auth: linkedAuth, kind: "turn" });
    expect(claimSlackThread).toHaveBeenCalledWith("C1:171.1", "b1");
  });

  it("starts a turn in the sender's own thread without claiming or asking eve", async () => {
    findSlackThreadBrand.mockResolvedValue("b1");

    await expect(decideSlackInbound(base)).resolves.toEqual({ auth: linkedAuth, kind: "turn" });
    expect(claimSlackThread).not.toHaveBeenCalled();
    expect(base.isSubscribed).not.toHaveBeenCalled();
  });

  it("points another brand's mention to DMs and drops its plain message", async () => {
    findSlackThreadBrand.mockResolvedValue("b-owner");

    await expect(decideSlackInbound(base)).resolves.toEqual({ kind: "reply", text: SLACK_COPY.otherBrandThread });
    await expect(
      decideSlackInbound({ ...base, isMention: false, isSubscribed: async () => true }),
    ).resolves.toEqual({ kind: "drop" });
  });

  it("gives an old thread with a session and no row to the owner's brand, even for another brand", async () => {
    await expect(decideSlackInbound({ ...base, isSubscribed: async () => true })).resolves.toEqual({
      kind: "reply",
      text: SLACK_COPY.otherBrandThread,
    });
    expect(claimSlackThread).toHaveBeenCalledWith("C1:171.1", "b-owner");
  });

  it("lets the owner's brand continue an old thread", async () => {
    const ownerAuth = { ...linkedAuth, attributes: { ...linkedAuth.attributes, brandId: "b-owner" } };
    resolveChannelAuth.mockResolvedValue(ownerAuth);

    await expect(decideSlackInbound({ ...base, isSubscribed: async () => true })).resolves.toEqual({
      auth: ownerAuth,
      kind: "turn",
    });
  });

  it("claims an old thread for the sender when there is no owner brand", async () => {
    findOwnedBrandId.mockResolvedValue(null);

    await expect(decideSlackInbound({ ...base, isSubscribed: async () => true })).resolves.toEqual({
      auth: linkedAuth,
      kind: "turn",
    });
    expect(claimSlackThread).toHaveBeenCalledWith("C1:171.1", "b1");
  });

  it("claims a new DM thread for the sender", async () => {
    await expect(decideSlackInbound({ ...base, isDirect: true, isMention: false })).resolves.toEqual({
      auth: linkedAuth,
      kind: "turn",
    });
    expect(claimSlackThread).toHaveBeenCalledWith("C1:171.1", "b1");
    expect(base.isSubscribed).not.toHaveBeenCalled();
  });

  it("hints to an unlinked person without touching threads", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    await expect(decideSlackInbound(base)).resolves.toEqual({ kind: "reply", text: SLACK_COPY.unlinked });
    expect(claimSlackThread).not.toHaveBeenCalled();
  });
});

describe("resolveSlackInputAuth", () => {
  const input = { defaultAuth, threadKey: "C1:171.1" };

  beforeEach(() => resolveChannelAuth.mockResolvedValue(linkedAuth));

  it("accepts the brand that owns the thread", async () => {
    findSlackThreadBrand.mockResolvedValue("b1");

    await expect(resolveSlackInputAuth(input)).resolves.toBe(linkedAuth);
  });

  it("refuses another brand", async () => {
    findSlackThreadBrand.mockResolvedValue("b2");

    await expect(resolveSlackInputAuth(input)).resolves.toBeNull();
  });

  it("treats a thread with no row as the owner's and never claims it", async () => {
    await expect(resolveSlackInputAuth(input)).resolves.toBeNull();
    expect(claimSlackThread).not.toHaveBeenCalled();
  });

  it("is null when the person is not linked", async () => {
    resolveChannelAuth.mockResolvedValue(null);

    await expect(resolveSlackInputAuth(input)).resolves.toBeNull();
  });
});

describe("decideSlackInputResponse", () => {
  const continueAnswer = { optionId: "continue", requestId: "wrun_A:3:limit:usage:0" };
  const input = { defaultAuth, threadKey: "C1:171.1" };

  beforeEach(() => {
    resolveChannelAuth.mockResolvedValue(linkedAuth);
    findSlackThreadBrand.mockResolvedValue("b1");
    vi.mocked(spendDailyCap).mockClear();
  });

  it("accepts a tool approval without spending", async () => {
    const spendCloudTurn = vi.fn();

    await expect(
      decideSlackInputResponse({ ...input, inputResponses: [{ optionId: "approve", requestId: "call_1" }], spendCloudTurn }),
    ).resolves.toEqual({ kind: "accept", auth: linkedAuth });
    expect(spendCloudTurn).not.toHaveBeenCalled();
  });

  it("spends a cloud turn for a session-limit Continue, then accepts it", async () => {
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: true });

    await expect(decideSlackInputResponse({ ...input, inputResponses: [continueAnswer], spendCloudTurn })).resolves.toEqual({
      kind: "accept",
      auth: linkedAuth,
    });
    expect(spendCloudTurn).toHaveBeenCalledWith(linkedAuth);
  });

  it("refuses a Continue past the cap with the cap copy", async () => {
    const spendCloudTurn = vi.fn().mockResolvedValue({ ok: false, message: CAP_COPY.cloudTurns, retryAfter: 60 });

    await expect(decideSlackInputResponse({ ...input, inputResponses: [continueAnswer], spendCloudTurn })).resolves.toEqual({
      kind: "refuse",
      reply: CAP_COPY.cloudTurns,
    });
  });

  it("refuses another brand silently, spending nothing", async () => {
    findSlackThreadBrand.mockResolvedValue("b2");
    const spendCloudTurn = vi.fn();

    await expect(decideSlackInputResponse({ ...input, inputResponses: [continueAnswer], spendCloudTurn })).resolves.toEqual({
      kind: "refuse",
      reply: null,
    });
    expect(spendCloudTurn).not.toHaveBeenCalled();
  });

  it("counts a Continue against the responder's own cap, with their email for the owner exemption", async () => {
    await decideSlackInputResponse({ ...input, inputResponses: [continueAnswer] });

    expect(spendDailyCap).toHaveBeenCalledWith({
      kind: "cloudTurns",
      userId: "user-1",
      brandId: "b1",
      email: "owner@example.com",
    });
  });
});
