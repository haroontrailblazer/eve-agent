import { createHash, randomUUID } from "node:crypto";
import { STUDIO_REQUEST_PREFIX } from "@/lib/studio/requests";

export type EveRequestKind = "message" | "studio_message" | "other";

// POST /eve/v1/session and POST /eve/v1/session/:id, with or without a service prefix.
const SESSION_POST = /\/v1\/session(?:\/[^/]+)?\/?$/;

// What a request does, for the caps. The /cancel, /compact, /clear and /reset controls
// and the stream GET never match. A body that can't be read as JSON counts as a message:
// only a positively identified respond-only body (inputResponses, no message) is exempt.
export async function classifyEveRequest(request: Request): Promise<EveRequestKind> {
  if (request.method !== "POST" || !SESSION_POST.test(new URL(request.url).pathname)) {
    return "other";
  }

  let body: unknown;

  try {
    body = await request.clone().json();
  } catch {
    return "message";
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return "message";
  }

  const { inputResponses, message } = body as { inputResponses?: unknown; message?: unknown };

  if (inputResponses !== undefined && message === undefined) {
    return "other";
  }

  return typeof message === "string" && message.startsWith(STUDIO_REQUEST_PREFIX) ? "studio_message" : "message";
}

// Identifies one message, so a retry of the same POST (eve's client retries on 409
// session_not_ready) is recognised. An unreadable body gets a unique value and counts.
export async function messageFingerprint(request: Request): Promise<string> {
  try {
    const text = await request.clone().text();

    return createHash("sha256")
      .update(`${new URL(request.url).pathname}\n${text}`)
      .digest("hex");
  } catch {
    return randomUUID();
  }
}

// POST /eve/v1/session/:id, as opposed to a create at /eve/v1/session.
export function isFollowUpSend(request: Request): boolean {
  return request.method === "POST" && /\/v1\/session\/[^/]+\/?$/.test(new URL(request.url).pathname);
}
