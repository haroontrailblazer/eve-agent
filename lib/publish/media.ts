import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { SocialPlatform } from "@/lib/drafts/types";
import { PLATFORMS } from "@/lib/platforms";
import type { PublishImage } from "@/lib/social/provider";

// Which of a draft's images each platform takes, checked before anything is
// sent so a bad image fails the draft with a reason instead of a provider error.

export type MediaAssetInfo = { readonly blobUrl: string; readonly mediaType: string; readonly byteSize: number };

const MEGABYTE = 1024 * 1024;

const RULES: Record<
  SocialPlatform,
  { readonly count: number; readonly types: readonly string[]; readonly typeNames: string; readonly maxMb: number }
> = {
  x: {
    count: 4,
    types: ["image/jpeg", "image/png", "image/gif", "image/webp"],
    typeNames: "JPEG, PNG, GIF or WebP",
    maxMb: 5,
  },
  threads: { count: 1, types: ["image/jpeg", "image/png"], typeNames: "JPEG or PNG", maxMb: 8 },
  linkedin: { count: 1, types: ["image/jpeg", "image/png", "image/gif"], typeNames: "JPEG, PNG or GIF", maxMb: 36 },
};

export function checkImages(
  platform: SocialPlatform,
  assets: readonly MediaAssetInfo[],
): { ok: true; images: PublishImage[] } | { ok: false; reason: string } {
  const rule = RULES[platform];
  const used = assets.slice(0, rule.count);
  for (const asset of used) {
    if (!rule.types.includes(asset.mediaType)) {
      return { ok: false, reason: `${PLATFORMS[platform].label} only takes ${rule.typeNames} images` };
    }
    if (asset.byteSize > rule.maxMb * MEGABYTE) {
      return { ok: false, reason: `it's larger than ${rule.maxMb} MB` };
    }
  }
  return {
    ok: true,
    images: used.map((asset) => ({ url: asset.blobUrl, mediaType: asset.mediaType, byteSize: asset.byteSize })),
  };
}

// The draft's images in the draft's order, brand-scoped. An id with no row
// (deleted) is skipped.
export async function loadMediaAssets(brandId: string, mediaIds: readonly string[]): Promise<MediaAssetInfo[]> {
  if (mediaIds.length === 0) return [];
  const ids = sql.join(
    mediaIds.map((id) => sql`${id}`),
    sql`, `,
  );
  const result = await db.execute(sql`
select "id", "blob_url", "media_type", "byte_size" from "media_asset"
where "brand_id" = ${brandId} and "id" in (${ids})`);
  const byId = new Map(
    result.rows.map((row) => [
      String(row.id),
      { blobUrl: String(row.blob_url), mediaType: String(row.media_type), byteSize: Number(row.byte_size) },
    ]),
  );
  return mediaIds.flatMap((id) => {
    const asset = byId.get(id);
    return asset ? [asset] : [];
  });
}
