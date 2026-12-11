import { Client, ClientError } from "eve/client";
import { CAP_COPY } from "@/lib/caps/limits";

// Browser only. Starts a harpy session with a Studio request and returns as
// soon as the server accepts it. It never awaits result(): the Studio polls
// the snapshot to see the drafts land.
export async function startHarpyRun(message: string): Promise<{ readonly sessionId: string }> {
  const client = new Client({ host: window.location.origin, redirect: "error" });
  const { response } = await client.sessions.create({ message });
  return { sessionId: response.sessionId };
}

// The cloud-turn cap refusal, when startHarpyRun failed because eve auth
// counted the turn past the cap (lib/eve-auth.ts). The Studio's own check
// only peeks, so another tab or channel can spend the last turn first.
export function dailyCapRefusal(error: unknown): { readonly message: string; readonly code: "daily_cap" } | null {
  return error instanceof ClientError && error.code === "daily_cap"
    ? { message: CAP_COPY.cloudTurns, code: "daily_cap" }
    : null;
}
