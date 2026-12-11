import { createHash, randomUUID } from "node:crypto";
import { continuesSessionLimit } from "@/lib/caps/session-limit";
import { STUDIO_REQUEST_PREFIX } from "@/lib/studio/requests";

// "continue" approves eve's session-limit prompt, which starts a new usage
// window. "compact" is a manual compaction, a model call eve doesn't count.
export type EveRequestKind = "message" | "studio_message" | "continue" | "compact" | "other";

// Everything under /v1/session, with or without a service prefix. eve's routes
// (eve/dist/src/protocol/routes.js) POST to /session (create), /session/:id (a
// message or answers) and /session/:id/<control>.
const SESSION_PATH = /\/v1\/session(?:\/(.*))?$/;

// Controls that run no model call. /stubs is a GET today; it is listed so a
// POST there would stay free.
const NO_MODEL_CONTROLS = new Set(["cancel", "clear", "reset", "stubs"]);

type SessionRoute = "send" | "compact" | "control" | "unknown";

function sessionRoute(pathname: string): SessionRoute | null {
  const match = SESSION_PATH.exec(pathname);

  if (!match) {
    return null;
  }

  const segments = (match[1] ?? "").split("/").filter((segment) => segment !== "");

  if (segments.length <= 1) {
    return "send";
  }

  if (segments.length === 2 && segments[1] === "compact") {
    return "compact";
  }

  if (segments.length === 2 && NO_MODEL_CONTROLS.has(segments[1])) {
    return "control";
  }

  return "unknown";
}

// What a request does, for the caps. The stream GET and the no-model controls
// are other. A POST to any other path under the session counts as a message,
// so a route eve adds later is counted until it is known. A body that can't be
// read as JSON counts as a message: only a positively identified respond-only
// body (inputResponses, no message) is exempt, unless it approves the
// session-limit prompt.
export async function classifyEveRequest(request: Request): Promise<EveRequestKind> {
  if (request.method !== "POST") {
    return "other";
  }

  const route = sessionRoute(new URL(request.url).pathname);

  if (route === null || route === "control") {
    return "other";
  }

  if (route === "compact") {
    return "compact";
  }

  if (route === "unknown") {
    return "message";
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
    return continuesSessionLimit(inputResponses) ? "continue" : "other";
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
