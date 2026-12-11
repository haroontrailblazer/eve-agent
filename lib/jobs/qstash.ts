import { Client, Receiver } from "@upstash/qstash";
import { appUrl } from "@/lib/app-origin";
import { markWakeRequested } from "@/lib/jobs/store";

type Env = Readonly<Record<string, string | undefined>>;

export const TICK_PATH = "/jobs/tick";
export const WAKE_HORIZON_MS = 6 * 24 * 60 * 60 * 1000;

const DEFAULT_QSTASH_URL = "https://qstash.upstash.io";

export function tickUrl(env: Env = process.env): string {
  return appUrl(TICK_PATH, env);
}

export function getQstashConfig(
  env: Env = process.env,
): { url: string; token: string; currentSigningKey: string; nextSigningKey: string } | null {
  const token = env.QSTASH_TOKEN?.trim();
  const currentSigningKey = env.QSTASH_CURRENT_SIGNING_KEY?.trim();
  const nextSigningKey = env.QSTASH_NEXT_SIGNING_KEY?.trim();
  if (!token || !currentSigningKey || !nextSigningKey) return null;
  return { url: env.QSTASH_URL?.trim() || DEFAULT_QSTASH_URL, token, currentSigningKey, nextSigningKey };
}

export function isJobsConfigured(env: Env = process.env): boolean {
  return getQstashConfig(env) !== null;
}

type PublishBody = { url: string; body: { jobId: string }; notBefore?: number };

export async function requestWake(
  job: { id: string; nextRunAt: Date },
  deps: { now?: Date; publish?: (body: PublishBody) => Promise<unknown> } = {},
): Promise<boolean> {
  const config = getQstashConfig();
  if (!config) return false;
  const now = deps.now ?? new Date();
  if (job.nextRunAt.getTime() - now.getTime() > WAKE_HORIZON_MS) return false;

  const publish = deps.publish ?? ((body: PublishBody) => new Client({ token: config.token, baseUrl: config.url }).publishJSON(body));
  const message: PublishBody = { url: tickUrl(), body: { jobId: job.id } };
  if (job.nextRunAt.getTime() > now.getTime()) message.notBefore = Math.floor(job.nextRunAt.getTime() / 1000);

  await publish(message);
  await markWakeRequested(job.id, job.nextRunAt);
  return true;
}

export async function verifyTickSignature(input: {
  signature: string | null;
  body: string;
  env?: Env;
  receiver?: {
    verify(args: { signature: string; body: string; url: string; clockTolerance: number }): Promise<boolean>;
  };
}): Promise<boolean> {
  if (!input.signature) return false;
  const config = getQstashConfig(input.env);
  if (!config) return false;
  try {
    const receiver =
      input.receiver ??
      new Receiver({ currentSigningKey: config.currentSigningKey, nextSigningKey: config.nextSigningKey });
    return await receiver.verify({
      signature: input.signature,
      body: input.body,
      url: tickUrl(input.env),
      clockTolerance: 5,
    });
  } catch {
    return false;
  }
}
