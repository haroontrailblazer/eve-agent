import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

// Which brand a Slack thread belongs to. The key is eve's continuation
// address, "<channelId>:<threadTs>". Rows are never updated or deleted.

type BrandRow = { readonly brand_id: string };

export async function findSlackThreadBrand(threadKey: string): Promise<string | null> {
  const result = await db.execute(
    sql`select "brand_id" from "slack_thread" where "thread_key" = ${threadKey} limit 1`,
  );

  return (result.rows[0] as BrandRow | undefined)?.brand_id ?? null;
}

// Records the thread for a brand unless another turn got there first, and
// returns the brand that owns it either way.
export async function claimSlackThread(threadKey: string, brandId: string): Promise<string> {
  const inserted = await db.execute(
    sql`insert into "slack_thread" ("thread_key", "brand_id") values (${threadKey}, ${brandId}) on conflict ("thread_key") do nothing returning "brand_id"`,
  );
  const won = (inserted.rows[0] as BrandRow | undefined)?.brand_id;

  if (won) {
    return won;
  }

  const existing = await findSlackThreadBrand(threadKey);

  if (!existing) {
    throw new Error(`Could not claim or find the Slack thread ${threadKey}.`);
  }

  return existing;
}
