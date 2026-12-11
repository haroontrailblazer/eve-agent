import { sql } from "drizzle-orm";
import type { AccessRequestRow, AccessStatus } from "@/lib/access/types";
import { db } from "@/lib/db/client";

// Access status rows. neon-http has no transactions, so every state change is
// one conditional update or an insert that does nothing on conflict.

function toDate(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function statusList(states: readonly AccessStatus[]) {
  return sql.join(
    states.map((state) => sql`${state}`),
    sql`, `,
  );
}

export async function findAccessStatus(userId: string): Promise<AccessStatus | null> {
  const result = await db.execute(sql`
select "status" from "user_access" where "user_id" = ${userId} limit 1`);
  const row = result.rows[0];
  return row ? (row.status as AccessStatus) : null;
}

// Returns the status that is stored, which is another request's status when two
// loads race to create the row.
export async function createAccessRow(userId: string, status: AccessStatus): Promise<AccessStatus> {
  const result = await db.execute(sql`
insert into "user_access" ("user_id", "status") values (${userId}, ${status})
on conflict ("user_id") do nothing
returning "status"`);
  const inserted = result.rows[0];
  if (inserted) return inserted.status as AccessStatus;
  return (await findAccessStatus(userId)) ?? status;
}

export async function setAccessStatus(input: {
  readonly userId: string;
  readonly from: readonly AccessStatus[];
  readonly to: AccessStatus;
  readonly decidedByUserId: string;
}): Promise<boolean> {
  const result = await db.execute(sql`
update "user_access" set "status" = ${input.to}, "decided_at" = now(), "decided_by_user_id" = ${input.decidedByUserId}
where "user_id" = ${input.userId} and "status" in (${statusList(input.from)})
returning "user_id"`);
  return result.rows.length > 0;
}

export async function listAccessRequests(): Promise<AccessRequestRow[]> {
  const result = await db.execute(sql`
select a."user_id", a."status", a."requested_at", a."decided_at", u."name", u."email", u."image"
from "user_access" a join "user" u on u."id" = a."user_id"
order by a."requested_at" desc`);
  return result.rows.map((row) => ({
    userId: String(row.user_id),
    name: String(row.name),
    email: String(row.email),
    image: row.image === null || row.image === undefined ? null : String(row.image),
    status: row.status as AccessStatus,
    requestedAt: toDate(row.requested_at).toISOString(),
    decidedAt: row.decided_at === null || row.decided_at === undefined ? null : toDate(row.decided_at).toISOString(),
  }));
}

export async function countWaitingRequests(excludeUserId: string): Promise<number> {
  const result = await db.execute(sql`
select count(*) as "count" from "user_access" where "status" = 'pending' and "user_id" <> ${excludeUserId}`);
  return Number(result.rows[0]?.count ?? 0);
}
