import { handleTick } from "@/lib/jobs/tick";

// QStash calls this every 5 minutes, and at each job's exact time. It is a
// Next.js route because eve publishes only /eve/v1/** on Vercel, so a custom
// eve channel route would 404. The tick runs for up to 240 seconds.
export const maxDuration = 300;

export function POST(request: Request) {
  return handleTick(request);
}
