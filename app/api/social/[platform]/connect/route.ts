import { NextResponse } from "next/server";
import { BrandAccessError, getBrandIdForUser } from "@/lib/brand-access";
import { isSocialPlatform } from "@/lib/drafts/types";
import { connectRedirectPath, startConnect } from "@/lib/social/oauth";
import { getServerViewer } from "@/lib/session";

export async function GET(request: Request, { params }: { params: Promise<{ platform: string }> }) {
  const { platform } = await params;
  if (!isSocialPlatform(platform)) return new NextResponse(null, { status: 404 });

  const viewer = await getServerViewer();
  if (!viewer) return NextResponse.redirect(new URL("/channels?social=error&reason=signin", request.url));

  let brandId: string;
  try {
    brandId = await getBrandIdForUser(viewer);
  } catch (error) {
    if (error instanceof BrandAccessError) {
      return NextResponse.redirect(new URL(connectRedirectPath({ ok: false, platform, reason: "forbidden" }), request.url));
    }
    throw error;
  }

  try {
    const result = await startConnect({ platform, brandId, userId: viewer.id });
    if (result.ok) return NextResponse.redirect(result.url);
    return NextResponse.redirect(new URL(connectRedirectPath({ ok: false, platform, reason: result.reason }), request.url));
  } catch (error) {
    if (error instanceof Error && error.message === "provider not built") {
      return NextResponse.redirect(
        new URL(connectRedirectPath({ ok: false, platform, reason: "not_configured" }), request.url),
      );
    }
    throw error;
  }
}
