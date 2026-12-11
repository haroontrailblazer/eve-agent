import { beforeEach, describe, expect, it, vi } from "vitest";

const spendDailyCap = vi.fn();
vi.mock("@/lib/caps/daily", () => ({
  spendDailyCap: (...args: unknown[]) => spendDailyCap(...args),
}));

import { CAP_COPY } from "@/lib/caps/limits";
import { decodeEveInputAction, resolveWhatsAppInputAuth } from "@/lib/whatsapp/input-auth";
// eve renders its HITL buttons here. Neither is a public export, so the paths
// are read directly: an eve upgrade that changes the button ids fails this.
import { createSessionLimitContinuationRequest } from "../../node_modules/eve/dist/src/harness/hitl/budget-request.js";
import { renderInputRequests } from "../../node_modules/eve/dist/src/public/channels/chat-sdk/input-actions.js";

const AUTH = {
  attributes: { brandId: "b1", channel: "whatsapp", email: "a@example.com", waId: "w1" },
  authenticator: "harpy-whatsapp",
  issuer: "whatsapp",
  principalId: "u1",
  principalType: "user",
  subject: "a@example.com",
};
const usage = { cacheReadTokens: 0, cacheWriteTokens: 0, inputTokens: 10, outputTokens: 5 };

type Button = { readonly type: string; readonly id: string; readonly value: string };

// The buttons of eve's own card for its session-limit prompt.
function sessionLimitButtons(): { continueTap: Button; stopTap: Button } {
  const request = createSessionLimitContinuationRequest({
    sessionId: "wrun_A",
    total: usage,
    turnSequence: 3,
    window: usage,
    windowIndex: 0,
  });
  const { card } = renderInputRequests([request], "eve_input:") as unknown as {
    card: { children: { type: string; children?: Button[] }[] };
  };
  const buttons = card.children.flatMap((child) => child.children ?? []).filter((child) => child.type === "button");
  const find = (value: string) => {
    const button = buttons.find((candidate) => candidate.value === value);
    if (!button) throw new Error(`no ${value} button`);
    return button;
  };

  return { continueTap: find("continue"), stopTap: find("stop") };
}

const tap = (button: { readonly id: string; readonly value?: string }) => ({
  actionId: button.id,
  value: button.value,
  user: { userId: "w1" },
});

function deps(overrides: Record<string, unknown> = {}) {
  return {
    resolveAuth: vi.fn().mockResolvedValue(AUTH),
    spendCloudTurn: vi.fn().mockResolvedValue({ ok: true }),
    send: vi.fn().mockResolvedValue({ ok: true, wamid: "x" }),
    ...overrides,
  };
}

beforeEach(() => {
  spendDailyCap.mockReset().mockResolvedValue({ ok: true });
});

describe("decodeEveInputAction", () => {
  it("reads the request and option from eve's button", () => {
    const { continueTap } = sessionLimitButtons();

    expect(decodeEveInputAction(continueTap.id, continueTap.value)).toEqual({
      optionId: "continue",
      requestId: "wrun_A:3:limit:usage:0",
    });
  });

  it("takes the option from the id when there is no value", () => {
    expect(decodeEveInputAction("eve_input:call_1:approve", undefined)).toEqual({ optionId: "approve", requestId: "call_1" });
  });

  it("is null for harpy's own buttons and for a malformed id", () => {
    expect(decodeEveInputAction("approve:d1:3", "approve:d1:3")).toBeNull();
    expect(decodeEveInputAction("eve_input::continue", "continue")).toBeNull();
    expect(decodeEveInputAction("eve_input:%E0%A4%A:continue", "continue")).toBeNull();
  });
});

describe("resolveWhatsAppInputAuth", () => {
  it("resumes a tool approval with the linked principal, spending nothing", async () => {
    const d = deps();

    await expect(resolveWhatsAppInputAuth(tap({ id: "eve_input:call_1:approve", value: "approve" }), d)).resolves.toBe(AUTH);
    expect(d.resolveAuth).toHaveBeenCalledWith({ channel: "whatsapp", externalId: "w1", extraAttributes: { waId: "w1" } });
    expect(d.spendCloudTurn).not.toHaveBeenCalled();
  });

  it("spends a cloud turn for Continue on the session-limit prompt, then resumes", async () => {
    const d = deps();

    await expect(resolveWhatsAppInputAuth(tap(sessionLimitButtons().continueTap), d)).resolves.toBe(AUTH);
    expect(d.spendCloudTurn).toHaveBeenCalledWith(AUTH);
    expect(d.send).not.toHaveBeenCalled();
  });

  it("lets Stop through without spending", async () => {
    const d = deps();

    await expect(resolveWhatsAppInputAuth(tap(sessionLimitButtons().stopTap), d)).resolves.toBe(AUTH);
    expect(d.spendCloudTurn).not.toHaveBeenCalled();
  });

  it("refuses a Continue past the cap: replies with the cap copy and throws so eve doesn't resume", async () => {
    const d = deps({
      spendCloudTurn: vi.fn().mockResolvedValue({ ok: false, message: CAP_COPY.cloudTurns, retryAfter: 60 }),
    });

    await expect(resolveWhatsAppInputAuth(tap(sessionLimitButtons().continueTap), d)).rejects.toThrow();
    expect(d.send).toHaveBeenCalledWith({ to: "w1", type: "text", text: { preview_url: false, body: CAP_COPY.cloudTurns } });
  });

  it("refuses a Continue from someone who isn't linked, silently", async () => {
    const d = deps({ resolveAuth: vi.fn().mockResolvedValue(null) });

    await expect(resolveWhatsAppInputAuth(tap(sessionLimitButtons().continueTap), d)).rejects.toThrow();
    expect(d.spendCloudTurn).not.toHaveBeenCalled();
    expect(d.send).not.toHaveBeenCalled();
  });

  it("leaves any other tap from someone who isn't linked as it was", async () => {
    const d = deps({ resolveAuth: vi.fn().mockResolvedValue(null) });

    await expect(resolveWhatsAppInputAuth(tap({ id: "eve_input:call_1:approve", value: "approve" }), d)).resolves.toBeNull();
  });

  it("counts the Continue against the person's own cap, with their email for the owner exemption", async () => {
    const { spendCloudTurn: _unused, ...rest } = deps();

    await resolveWhatsAppInputAuth(tap(sessionLimitButtons().continueTap), rest);

    expect(spendDailyCap).toHaveBeenCalledWith({ kind: "cloudTurns", userId: "u1", brandId: "b1", email: "a@example.com" });
  });
});
