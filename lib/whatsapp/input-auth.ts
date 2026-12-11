import type { AuthResult } from "eve/channels/auth";
import { type DailyCapResult, spendDailyCap } from "@/lib/caps/daily";
import { continuesSessionLimit } from "@/lib/caps/session-limit";
import { resolveChannelAuth } from "@/lib/channel-auth";
import { sendWhatsApp, textMessage } from "@/lib/whatsapp/cloud-api";

// eve's chat-sdk channel names its HITL buttons `eve_input:<requestId>:<optionId>`,
// each part URI-encoded, and gives the option id as the button's value. This
// mirrors decodeInputAction in eve/dist/src/public/channels/chat-sdk/input-actions.js,
// which eve doesn't export. harpy keeps eve's default prefix.
const EVE_INPUT_PREFIX = "eve_input:";

export function decodeEveInputAction(
  actionId: string,
  value: string | undefined,
): { readonly requestId: string; readonly optionId: string } | null {
  if (!actionId.startsWith(EVE_INPUT_PREFIX)) {
    return null;
  }

  const rest = actionId.slice(EVE_INPUT_PREFIX.length);
  const separator = rest.indexOf(":");

  if (separator <= 0) {
    return null;
  }

  try {
    return {
      optionId: value ?? decodeURIComponent(rest.slice(separator + 1)),
      requestId: decodeURIComponent(rest.slice(0, separator)),
    };
  } catch {
    return null;
  }
}

// Thrown to stop eve from resuming: its resolveInputAuth has no other way to refuse.
class InputRefusedError extends Error {
  constructor() {
    super("whatsapp: a session-limit Continue was refused");
    this.name = "InputRefusedError";
  }
}

export type InputAuthDeps = {
  readonly resolveAuth: typeof resolveChannelAuth;
  readonly spendCloudTurn: (auth: AuthResult) => Promise<DailyCapResult>;
  readonly send: typeof sendWhatsApp;
};

const REAL_DEPS: InputAuthDeps = {
  resolveAuth: resolveChannelAuth,
  spendCloudTurn: (auth) => {
    const { brandId, email } = auth.attributes;

    return spendDailyCap({
      kind: "cloudTurns",
      userId: auth.principalId,
      brandId: typeof brandId === "string" ? brandId : "",
      email: typeof email === "string" ? email : null,
    });
  },
  send: sendWhatsApp,
};

type InputTap = {
  readonly actionId: string;
  readonly value?: string;
  readonly user: { readonly userId: string };
};

// A tap on one of eve's buttons resumes the session as the linked person.
// Continue on eve's session-limit prompt starts a new usage window, so it
// spends that person's cloud turn. Past the cap they get the cap copy, and a
// sender who isn't linked gets nothing; either way the tap throws, so eve
// doesn't resume and the prompt stays open.
export async function resolveWhatsAppInputAuth(
  tap: InputTap,
  overrides: Partial<InputAuthDeps> = {},
): Promise<AuthResult | null> {
  const deps: InputAuthDeps = { ...REAL_DEPS, ...overrides };
  const waId = tap.user.userId;
  const auth = await deps.resolveAuth({ channel: "whatsapp", externalId: waId, extraAttributes: { waId } });
  const answer = decodeEveInputAction(tap.actionId, tap.value);

  if (!answer || !continuesSessionLimit([answer])) {
    return auth;
  }

  if (!auth) {
    throw new InputRefusedError();
  }

  const spent = await deps.spendCloudTurn(auth);

  if (!spent.ok) {
    await deps.send(textMessage(waId, spent.message)).catch(() => undefined);
    throw new InputRefusedError();
  }

  return auth;
}
