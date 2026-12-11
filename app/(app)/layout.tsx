import { Suspense, type ReactNode } from "react";
import { AgentChatBootstrapSync } from "@/app/_components/agent-chat-bootstrap-sync";
import { AppShell } from "@/app/_components/app-shell";
import { listChatsPageByUser } from "@/lib/db/queries";
import { isWhatsAppConfigured } from "@/lib/whatsapp/config";
import { getServerViewer, getViewerAccess } from "@/lib/session";
import { getInitialSetupStatus, getSetupStatus } from "@/lib/setup";

export default function AppLayout({ children }: { readonly children: ReactNode }) {
  const setupStatus = getInitialSetupStatus();

  return (
    <AppShell
      bootstrap={
        <Suspense fallback={null}>
          <ResolvedAppBootstrap />
        </Suspense>
      }
      setupStatus={setupStatus}
    >
      {children}
    </AppShell>
  );
}

async function ResolvedAppBootstrap() {
  const setupStatus = await getSetupStatus();
  const access = await getViewerAccess(setupStatus);
  const viewer = access.state === "approved" ? await getServerViewer(setupStatus) : null;
  const appReady = setupStatus.appReady;
  const initialChatsPage =
    viewer && appReady
      ? await listChatsPageByUser(viewer.id)
      : { items: [], nextCursor: null };

  return (
    <AgentChatBootstrapSync
      access={access}
      chats={initialChatsPage.items}
      nextCursor={initialChatsPage.nextCursor}
      setupStatus={setupStatus}
      slackConfigured={Boolean(process.env.SLACK_CONNECTOR)}
      viewer={viewer}
      whatsappConfigured={isWhatsAppConfigured()}
    />
  );
}
