import { headers } from "next/headers";
import type { ViewerAccess } from "@/lib/access/types";
import { getAccessStatus, isApproved } from "@/lib/access/status";
import { auth } from "@/lib/auth";
import type { SetupStatus, Viewer } from "@/lib/chat/types";
import { getSetupStatus } from "@/lib/setup";

export async function getServerViewer(setupStatus?: SetupStatus): Promise<Viewer | null> {
  const status = setupStatus ?? (await getSetupStatus());

  if (!status.appReady) {
    return null;
  }

  try {
    const session = await auth.api.getSession({
      headers: await headers(),
    });

    // A session for an account that isn't approved (pending, rejected or
    // removed) reads as signed out. Status is read on every call.
    if (
      !session?.user ||
      !(await isApproved({ email: session.user.email, id: session.user.id }))
    ) {
      return null;
    }

    return {
      email: session.user.email,
      id: session.user.id,
      image: session.user.image ?? null,
      name: session.user.name,
    };
  } catch {
    return null;
  }
}

// For the app shell only: it picks between the app and the waiting screen.
// It authorizes nothing. Every data path goes through getServerViewer,
// getBrandIdForUser or resolveChannelAuth.
export async function getViewerAccess(setupStatus?: SetupStatus): Promise<ViewerAccess> {
  const signedOut: ViewerAccess = { email: null, state: "signed-out" };

  try {
    const status = setupStatus ?? (await getSetupStatus());

    if (!status.appReady) {
      return signedOut;
    }

    const session = await auth.api.getSession({ headers: await headers() });

    if (!session?.user) {
      return signedOut;
    }

    return {
      email: session.user.email,
      state: await getAccessStatus({ email: session.user.email, id: session.user.id }),
    };
  } catch {
    return signedOut;
  }
}
