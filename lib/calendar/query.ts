import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { rawDraftRow, toDraftRecord, type DraftRecord } from "@/lib/drafts/records";

// Calendar reads. Every query filters on brand_id.

export async function listCalendarDrafts(
  brandId: string,
  range: { from: Date; to: Date },
): Promise<DraftRecord[]> {
  const result = await db.execute(sql`
select * from "draft"
where "brand_id" = ${brandId}
  and "status" in ('scheduled', 'publishing', 'published', 'failed')
  and coalesce("published_at", "scheduled_at") >= ${range.from.toISOString()}::timestamptz
  and coalesce("published_at", "scheduled_at") < ${range.to.toISOString()}::timestamptz
order by coalesce("published_at", "scheduled_at")`);
  return result.rows.map((row) => toDraftRecord(rawDraftRow(row)));
}

// Approved drafts are not scheduled yet: they wait for an account to be
// connected, or (approved long ago) for the owner to reschedule or skip them.
export async function listWaitingDrafts(brandId: string): Promise<DraftRecord[]> {
  const result = await db.execute(sql`
select * from "draft"
where "brand_id" = ${brandId} and "status" = 'approved'
order by "approved_at" nulls last
limit 50`);
  return result.rows.map((row) => toDraftRecord(rawDraftRow(row)));
}
