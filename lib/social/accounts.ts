import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { decryptSecret, encryptSecret } from "@/lib/crypto/secret-box";
import type { SocialPlatform } from "@/lib/drafts/types";
import type { ProviderTokens, SocialAccountRecord, SocialAccountStatus } from "@/lib/social/types";

// Social accounts hold OAuth tokens, always encrypted with encryptSecret. Only
// readAccountTokens and disconnectSocialAccount return plaintext. neon-http has
// no transactions, so every write is one statement.

function date(value: unknown): Date {
  return value instanceof Date ? value : new Date(String(value));
}

function dateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : date(value);
}

function toAccount(row: Record<string, unknown>): SocialAccountRecord {
  return {
    id: String(row.id),
    brandId: String(row.brand_id),
    platform: row.platform as SocialPlatform,
    externalUserId: String(row.external_user_id),
    handle: String(row.handle),
    status: row.status as SocialAccountStatus,
    scopes: String(row.scopes ?? ""),
    accessExpiresAt: dateOrNull(row.access_expires_at),
    refreshExpiresAt: dateOrNull(row.refresh_expires_at),
    tokensUpdatedAt: date(row.tokens_updated_at),
    lastError: row.last_error === null || row.last_error === undefined ? null : String(row.last_error),
    connectedByUserId:
      row.connected_by_user_id === null || row.connected_by_user_id === undefined
        ? null
        : String(row.connected_by_user_id),
  };
}

const COLUMNS = sql.raw(
  `"id", "brand_id", "platform", "external_user_id", "handle", "status", "scopes", "access_expires_at", "refresh_expires_at", "tokens_updated_at", "last_error", "connected_by_user_id"`,
);

function isoOrNull(value: Date | null): string | null {
  return value ? value.toISOString() : null;
}

export async function upsertSocialAccount(input: {
  readonly brandId: string;
  readonly platform: SocialPlatform;
  readonly externalUserId: string;
  readonly handle: string;
  readonly tokens: ProviderTokens;
  readonly connectedByUserId: string;
}): Promise<SocialAccountRecord> {
  const { tokens } = input;
  const accessEnc = encryptSecret(tokens.accessToken);
  const refreshEnc = tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null;
  const result = await db.execute(sql`
insert into "social_account" ("id", "brand_id", "platform", "external_user_id", "handle", "access_token_enc", "refresh_token_enc", "access_expires_at", "refresh_expires_at", "scopes", "status", "last_error", "tokens_updated_at", "connected_by_user_id")
values (${randomUUID()}, ${input.brandId}, ${input.platform}, ${input.externalUserId}, ${input.handle}, ${accessEnc}, ${refreshEnc}, ${isoOrNull(tokens.accessExpiresAt)}, ${isoOrNull(tokens.refreshExpiresAt)}, ${tokens.scopes}, 'active', null, now(), ${input.connectedByUserId})
on conflict ("brand_id", "platform") do update set
  "external_user_id" = excluded."external_user_id",
  "handle" = excluded."handle",
  "access_token_enc" = excluded."access_token_enc",
  "refresh_token_enc" = excluded."refresh_token_enc",
  "access_expires_at" = excluded."access_expires_at",
  "refresh_expires_at" = excluded."refresh_expires_at",
  "scopes" = excluded."scopes",
  "status" = 'active',
  "last_error" = null,
  "tokens_updated_at" = now(),
  "connected_by_user_id" = excluded."connected_by_user_id",
  "updated_at" = now()
returning ${COLUMNS}`);
  const row = result.rows[0];
  if (!row) throw new Error("Social account upsert returned no row.");
  return toAccount(row);
}

export async function getSocialAccount(
  brandId: string,
  platform: SocialPlatform,
): Promise<SocialAccountRecord | null> {
  const result = await db.execute(
    sql`select ${COLUMNS} from "social_account" where "brand_id" = ${brandId} and "platform" = ${platform} limit 1`,
  );
  const row = result.rows[0];
  return row ? toAccount(row) : null;
}

export async function getSocialAccountById(id: string): Promise<SocialAccountRecord | null> {
  const result = await db.execute(sql`select ${COLUMNS} from "social_account" where "id" = ${id} limit 1`);
  const row = result.rows[0];
  return row ? toAccount(row) : null;
}

export async function listSocialAccounts(brandId: string): Promise<SocialAccountRecord[]> {
  const result = await db.execute(
    sql`select ${COLUMNS} from "social_account" where "brand_id" = ${brandId} order by "platform"`,
  );
  return result.rows.map(toAccount);
}

export type StoredTokens = {
  readonly accessToken: string;
  readonly refreshToken: string | null;
  readonly accessExpiresAt: Date | null;
  readonly tokensUpdatedAt: Date | null;
};

export async function readAccountTokens(
  id: string,
): Promise<StoredTokens | null> {
  const result = await db.execute(
    sql`select "access_token_enc", "refresh_token_enc", "access_expires_at", "tokens_updated_at" from "social_account" where "id" = ${id} limit 1`,
  );
  const row = result.rows[0];
  if (!row) return null;
  const access = String(row.access_token_enc ?? "");
  if (!access) return null;
  const refresh = row.refresh_token_enc ? String(row.refresh_token_enc) : null;
  return {
    accessToken: decryptSecret(access),
    refreshToken: refresh ? decryptSecret(refresh) : null,
    accessExpiresAt: dateOrNull(row.access_expires_at),
    tokensUpdatedAt: row.tokens_updated_at === undefined ? null : dateOrNull(row.tokens_updated_at),
  };
}

// Conditional on tokens_updated_at, so only one concurrent refresh wins. The
// column has microsecond precision and a JS Date only milliseconds, so compare
// at millisecond precision.
export async function saveRefreshedTokens(input: {
  readonly id: string;
  readonly previousTokensUpdatedAt: Date;
  readonly tokens: ProviderTokens;
}): Promise<boolean> {
  const { tokens } = input;
  const accessEnc = encryptSecret(tokens.accessToken);
  const refreshEnc = tokens.refreshToken ? encryptSecret(tokens.refreshToken) : null;
  const result = await db.execute(sql`
update "social_account" set
  "access_token_enc" = ${accessEnc},
  "refresh_token_enc" = coalesce(${refreshEnc}, "refresh_token_enc"),
  "access_expires_at" = ${isoOrNull(tokens.accessExpiresAt)},
  "refresh_expires_at" = coalesce(${isoOrNull(tokens.refreshExpiresAt)}, "refresh_expires_at"),
  "scopes" = case when ${tokens.scopes} = '' then "scopes" else ${tokens.scopes} end,
  "last_error" = null,
  "tokens_updated_at" = now(),
  "updated_at" = now()
where "id" = ${input.id}
  and "status" = 'active'
  and date_trunc('milliseconds', "tokens_updated_at") = ${input.previousTokensUpdatedAt.toISOString()}::timestamptz
returning "id"`);
  return result.rows.length > 0;
}

// True only for the call that flips an active row, so the reconnect notice goes
// out once.
export async function markAccountNeedsReauth(id: string, error: string): Promise<boolean> {
  const result = await db.execute(sql`
update "social_account" set "status" = 'needs_reauth', "last_error" = ${error.slice(0, 300)}, "updated_at" = now()
where "id" = ${id} and "status" = 'active'
returning "id"`);
  return result.rows.length > 0;
}

// Revokes the row and wipes its tokens. Returns the old access token so the
// caller can revoke it at the provider.
export async function disconnectSocialAccount(
  brandId: string,
  platform: SocialPlatform,
): Promise<{ accessToken: string } | null> {
  // The CTE captures the old value: in an UPDATE, RETURNING sees the new row.
  // It isn't named "old": PostgreSQL 18 reserves that name in RETURNING.
  const result = await db.execute(sql`
with prev as (
  select "id", "access_token_enc" from "social_account"
  where "brand_id" = ${brandId} and "platform" = ${platform} and "status" <> 'revoked'
)
update "social_account" s set "status" = 'revoked', "access_token_enc" = '', "refresh_token_enc" = null, "updated_at" = now()
from prev
where s."id" = prev."id"
returning prev."access_token_enc" as "access_token_enc"`);
  const row = result.rows[0];
  if (!row) return null;
  const enc = String(row.access_token_enc ?? "");
  return { accessToken: enc ? decryptSecret(enc) : "" };
}
