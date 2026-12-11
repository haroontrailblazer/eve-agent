import { NextResponse } from "next/server";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { isSocialPlatform } from "@/lib/drafts/types";
import { connectRedirectPath, finishConnect } from "@/lib/social/oauth";
import { getServerViewer } from "@/lib/session";

// Never logs or echoes the query string: code and state are secrets.
export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  if (!isSocialPlatform(platform)) return new NextResponse(null, { status: 404 });

  const go = (reason: string | null) =>
    NextResponse.redirect(
      new URL(
        reason === null ? connectRedirectPath({ ok: true, platform }) : connectRedirectPath({ ok: false, platform, reason }),
        request.url,
      ),
    );

  const query = new URL(request.url).searchParams;
  if (query.has("error")) return go("denied");

  const viewer = await getServerViewer();
  if (!viewer) return NextResponse.redirect(new URL("/channels?social=error&reason=signin", request.url));

  const code = query.get("code");
  const state = query.get("state");
  if (!code || !state) return go("invalid_state");

  let brandId: string;
  try {
    brandId = await getBrandIdForUser(viewer);
  } catch (error) {
    if (error instanceof BrandAccessError) return go("forbidden");
    throw error;
  }

  try {
    const result = await finishConnect({ platform, code, state, userId: viewer.id, brandId, now: new Date() });
    return go(result.ok ? null : result.reason);
  } catch (error) {
    if (error instanceof Error && error.message === "provider not built") return go("not_configured");
    throw error;
  }
}
