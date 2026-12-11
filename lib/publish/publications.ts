import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { SocialPlatform } from "@/lib/drafts/types";
import type { PublicationStatus, PublishedPart } from "@/lib/social/types";

// One post_publication row per draft revision, keyed "<draftId>:<revision>".
// It records every posted thread part, so a part is never sent twice. neon-http
// has no transactions: each write is one conditional statement.
//
// `attempts` counts tries of the part in flight only: recordPart resets it.

export type PublicationRecord = {
  readonly id: string;
  readonly status: PublicationStatus;
  readonly parts: PublishedPart[];
  readonly pendingRef: string | null;
  readonly attempts: number;
  readonly startedAt: Date;
};

function toParts(value: unknown): PublishedPart[] {
  const raw = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item: Record<string, unknown>) => ({
      index: Number(item.index),
      postId: String(item.postId),
      url: typeof item.url === "string" ? item.url : null,
    }))
    .sort((a, b) => a.index - b.index);
}

function toPublication(row: Record<string, unknown>): PublicationRecord {
  return {
    id: String(row.id),
    status: row.status as PublicationStatus,
    parts: toParts(row.parts),
    pendingRef: row.pending_ref === null || row.pending_ref === undefined ? null : String(row.pending_ref),
    attempts: Number(row.attempts),
    startedAt: row.started_at instanceof Date ? row.started_at : new Date(String(row.started_at)),
  };
}

// A where-clause guard for a write to "draft" (unaliased) that bumps or
// prepares a new revision: it refuses while the current revision's
// publication has a posted part. The next revision would open a fresh
// publication and post those parts again.
export function noPostedPartsGuard() {
  return sql`and not exists (select 1 from "post_publication" p where p."draft_id" = "draft"."id" and p."revision" = "draft"."revision" and jsonb_array_length(p."parts") > 0)`;
}

// Whether this revision of the draft already has a posted part. Read only to
// name the reason after a guarded write changed nothing.
export async function hasPostedParts(input: {
  readonly brandId: string;
  readonly draftId: string;
  readonly revision: number;
}): Promise<boolean> {
  const result = await db.execute(sql`
select 1 as "posted" from "post_publication"
where "draft_id" = ${input.draftId} and "brand_id" = ${input.brandId} and "revision" = ${input.revision} and jsonb_array_length("parts") > 0
limit 1`);
  return result.rows.length > 0;
}

export async function openPublication(input: {
  readonly brandId: string;
  readonly draftId: string;
  readonly revision: number;
  readonly platform: SocialPlatform;
}): Promise<PublicationRecord> {
  const key = `${input.draftId}:${input.revision}`;
  await db.execute(sql`
insert into "post_publication" ("id", "brand_id", "draft_id", "revision", "platform", "idempotency_key")
values (${randomUUID()}, ${input.brandId}, ${input.draftId}, ${input.revision}, ${input.platform}, ${key})
on conflict ("idempotency_key") do nothing`);
  const result = await db.execute(sql`
select "id", "status", "parts", "pending_ref", "attempts", "started_at" from "post_publication"
where "idempotency_key" = ${key} and "brand_id" = ${input.brandId}
limit 1`);
  const row = result.rows[0];
  if (!row) throw new Error("The publication row could not be read.");
  return toPublication(row);
}

// Never on a sent row: that would send a finished post again.
export async function beginAttempt(id: string): Promise<number> {
  const result = await db.execute(sql`
update "post_publication" set "status" = 'sending', "attempts" = "attempts" + 1, "finished_at" = null, "updated_at" = now()
where "id" = ${id} and "status" <> 'sent'
returning "attempts"`);
  const row = result.rows[0];
  if (!row) throw new Error("This publication is already sent.");
  return Number(row.attempts);
}

export async function setPendingRef(id: string, ref: string | null): Promise<void> {
  await db.execute(sql`
update "post_publication" set "pending_ref" = ${ref}, "updated_at" = now()
where "id" = ${id}`);
}

export async function recordPart(id: string, part: PublishedPart): Promise<void> {
  const entry = JSON.stringify([{ index: part.index, postId: part.postId, url: part.url }]);
  const guard = JSON.stringify([{ index: part.index }]);
  await db.execute(sql`
update "post_publication" set "parts" = "parts" || ${entry}::jsonb, "pending_ref" = null, "attempts" = 0, "updated_at" = now()
where "id" = ${id} and not ("parts" @> ${guard}::jsonb)`);
}

// resetAttempts is for a failed draft: the owner's Retry then gets a fresh
// budget for the part in flight.
export async function finishPublication(
  id: string,
  status: "sent" | "ambiguous" | "failed",
  error: string | null,
  options: { readonly resetAttempts?: boolean } = {},
): Promise<void> {
  const reset = options.resetAttempts ?? false;
  await db.execute(sql`
update "post_publication" set "status" = ${status}, "last_error" = ${error}, "attempts" = case when ${reset} then 0 else "attempts" end, "finished_at" = now(), "updated_at" = now()
where "id" = ${id} and "status" <> 'sent'`);
}

export async function countSentSince(brandId: string, since: Date): Promise<number> {
  const result = await db.execute(sql`
select count(*)::int as "count" from "post_publication"
where "brand_id" = ${brandId} and "status" = 'sent' and "finished_at" >= ${since.toISOString()}::timestamptz`);
  return Number(result.rows[0]?.count ?? 0);
}
