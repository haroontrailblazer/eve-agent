export type JobPayloads = {
  publish_post: { draftId: string; revision: number };
  notify_published: Record<string, never>;
  notify_failed: { draftId: string; revision: number };
  notify_reconnect: { accountId: string; reason: string };
  token_upkeep: { accountId: string };
};

export type JobKind = keyof JobPayloads;

export type JobStatus = "pending" | "running" | "done" | "failed" | "cancelled";

export type JobRecord<K extends JobKind = JobKind> = {
  readonly id: string;
  readonly brandId: string;
  readonly kind: K;
  readonly payload: JobPayloads[K];
  readonly nextRunAt: Date;
  readonly status: JobStatus;
  readonly attempts: number;
  readonly leaseToken: string | null;
  readonly lastError: string | null;
  readonly dedupeKey: string;
};

export type JobOutcome =
  | { readonly kind: "done" }
  | { readonly kind: "reschedule"; readonly at: Date }
  | { readonly kind: "retry"; readonly at: Date; readonly error: string }
  | { readonly kind: "failed"; readonly error: string };

export type JobHandler<K extends JobKind> = (job: JobRecord<K>, now: Date) => Promise<JobOutcome>;

export type JobHandlers = { readonly [K in JobKind]?: JobHandler<K> };
