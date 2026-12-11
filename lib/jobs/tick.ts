import { JOB_HANDLERS } from "@/lib/jobs/handlers";
import { runHeartbeat } from "@/lib/jobs/heartbeat";
import { verifyTickSignature } from "@/lib/jobs/qstash";
import { runDueJobs } from "@/lib/jobs/run";

export const TICK_BUDGET_MS = 240_000;

type Env = Readonly<Record<string, string | undefined>>;

export async function handleTick(
  request: Request,
  deps: {
    env?: Env;
    verify?: typeof verifyTickSignature;
    heartbeat?: typeof runHeartbeat;
    run?: typeof runDueJobs;
    now?: () => Date;
  } = {},
): Promise<Response> {
  const env = deps.env ?? process.env;
  const verify = deps.verify ?? verifyTickSignature;
  const heartbeat = deps.heartbeat ?? runHeartbeat;
  const run = deps.run ?? runDueJobs;
  const now = deps.now ?? (() => new Date());

  const body = await request.text();
  const verified = await verify({ signature: request.headers.get("upstash-signature"), body, env });
  const devTick = env.NODE_ENV !== "production" && request.headers.get("x-harpy-dev-tick") === "1";
  if (!verified && !devTick) return new Response("Unauthorized", { status: 401 });

  // The body's jobId is informational: every tick runs whatever is due.
  await heartbeat(now());
  const result = await run({ handlers: JOB_HANDLERS, budgetMs: TICK_BUDGET_MS });
  await heartbeat(now());
  return Response.json({ ran: result.ran, retried: result.retried, failed: result.failed });
}
