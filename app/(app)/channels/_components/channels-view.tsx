"use client";

import { PlugIcon } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toast } from "sonner";
import {
  disconnectMcpAction,
  listMcpConnectionsAction,
  type McpConnectionsResult,
} from "@/app/actions/mcp";
import { disconnectSocialAccountAction, listSocialAccountsAction } from "@/app/actions/social";
import { useChatShell } from "@/app/_components/chat-shell-context";
import { ChannelStatusPill } from "@/components/harpy/channel-status-pill";
import { ConfirmActionButton } from "@/components/harpy/confirm-action-button";
import { PLATFORM_ICONS, PLATFORM_TEXT_CLASS } from "@/components/harpy/platform-icon";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import type { McpConnectionSummary } from "@/lib/mcp-summary";
import { getPlatform } from "@/lib/platforms";
import { socialNoticeFromQuery, type SocialAccountView } from "@/lib/social/view";
import { cn } from "@/lib/utils";
import { MessagingSection } from "./messaging-section";

export function ChannelsView() {
  return (
    <>
      <Section title="Social accounts">
        <Suspense fallback={null}>
          <SocialNotice />
        </Suspense>
        <SocialAccounts />
      </Section>

      <Section title="Messaging">
        <MessagingSection />
      </Section>

      <Section title="Tools">
        <ToolsList />
      </Section>
    </>
  );
}

// Reads the OAuth redirect query once and shows its fixed copy as a toast.
function SocialNotice() {
  const params = useSearchParams();
  const shown = useRef(false);
  const notice = socialNoticeFromQuery({
    social: params.get("social") ?? undefined,
    platform: params.get("platform") ?? undefined,
    reason: params.get("reason") ?? undefined,
  });
  const text = notice?.text ?? null;
  const tone = notice?.tone ?? null;

  useEffect(() => {
    if (shown.current || !text) return;
    shown.current = true;
    if (tone === "success") toast.success(text);
    else toast.error(text);
  }, [text, tone]);

  return null;
}

async function readSocialAccounts(): Promise<SocialResult> {
  try {
    return await listSocialAccountsAction();
  } catch {
    return { ok: false };
  }
}

type SocialResult = Awaited<ReturnType<typeof listSocialAccountsAction>>;

function SocialAccounts() {
  const { requestSignIn, viewer } = useChatShell();
  const viewerId = viewer?.id ?? null;
  const [result, setResult] = useState<SocialResult | null>(null);

  const load = useCallback(async () => {
    setResult(await readSocialAccounts());
  }, []);

  useEffect(() => {
    if (!viewerId) return;
    let cancelled = false;

    void readSocialAccounts().then((next) => {
      if (!cancelled) setResult(next);
    });

    return () => {
      cancelled = true;
    };
  }, [viewerId]);

  if (!viewerId) {
    return (
      <Card className="flex-row items-center justify-between gap-3 p-4">
        <p className="text-small text-muted-foreground">Sign in to connect your social accounts.</p>
        <Button onClick={() => requestSignIn()} size="sm" type="button" variant="outline">
          Sign in
        </Button>
      </Card>
    );
  }

  if (result === null) {
    return <Skeleton className="h-24 w-full" />;
  }

  if (!result.ok) {
    return (
      <Card className="flex-row items-center justify-between gap-3 p-4" role="alert">
        <p className="text-small text-muted-foreground">Couldn&apos;t load your social accounts.</p>
        <Button
          onClick={() => {
            setResult(null);
            void load();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      </Card>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-3">
      {result.accounts.map((account) => (
        <SocialCard account={account} key={account.platform} onChanged={load} />
      ))}
    </div>
  );
}

function SocialCard({
  account,
  onChanged,
}: {
  readonly account: SocialAccountView;
  readonly onChanged: () => Promise<void>;
}) {
  const Icon = PLATFORM_ICONS[account.platform];
  const { label, platform } = account;
  const connectHref = `/api/social/${platform}/connect`;

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-center gap-2">
        <Icon className={cn("size-4", PLATFORM_TEXT_CLASS[platform])} />
        <span className="text-small font-medium text-foreground">{label}</span>
      </div>
      {account.state === "not_set_up" ? (
        <p className="text-small text-muted-foreground">
          Not set up yet. The setup guide is docs/social-setup.md.
        </p>
      ) : null}
      {account.state === "not_connected" ? (
        <Button asChild size="sm" variant="outline">
          <a href={connectHref}>Connect</a>
        </Button>
      ) : null}
      {account.state === "connected" ? (
        <>
          <p className="truncate text-small text-foreground">{account.handle}</p>
          <div>
            <ChannelStatusPill platform={platform} state="connected" />
          </div>
          {account.reconnectBy ? (
            <p className="text-meta text-muted-foreground">
              Sign in again by {formatReconnectBy(account.reconnectBy)}.{" "}
              <a className="underline underline-offset-2" href={connectHref}>
                Sign in again
              </a>
            </p>
          ) : null}
          <ConfirmActionButton
            confirmBody={`harpy will stop posting to ${label}. Scheduled ${label} posts wait until you connect again.`}
            confirmLabel="Disconnect"
            confirmTitle={`Disconnect ${label}?`}
            label="Disconnect"
            onConfirm={async () => {
              const outcome = await disconnectSocialAccountAction(platform);

              if (!outcome.ok) {
                throw new Error(`Could not disconnect ${label}.`);
              }

              await onChanged();
            }}
            pendingLabel="Disconnecting..."
          />
        </>
      ) : null}
      {account.state === "needs_reauth" ? (
        <>
          {account.handle ? <p className="truncate text-small text-foreground">{account.handle}</p> : null}
          <div>
            <ChannelStatusPill platform={platform} state="needs_attention" />
          </div>
          <Button asChild size="sm" variant="outline">
            <a href={connectHref}>Sign in again</a>
          </Button>
        </>
      ) : null}
    </Card>
  );
}

function formatReconnectBy(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function Section({ children, title }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-heading text-foreground">{title}</h2>
      {children}
    </section>
  );
}

// A failed request reads the same as a failed listing: the tools could not be
// loaded, which is never shown as "no tools".
async function readConnections(): Promise<McpConnectionsResult> {
  try {
    return await listMcpConnectionsAction();
  } catch {
    return { ok: false };
  }
}

function ToolsList() {
  const { requestSignIn, viewer } = useChatShell();
  const viewerId = viewer?.id ?? null;
  const [result, setResult] = useState<McpConnectionsResult | null>(null);

  const load = useCallback(async () => {
    setResult(await readConnections());
  }, []);

  useEffect(() => {
    if (!viewerId) return;
    let cancelled = false;

    void readConnections().then((next) => {
      if (!cancelled) setResult(next);
    });

    return () => {
      cancelled = true;
    };
  }, [viewerId]);

  if (!viewerId) {
    return (
      <Card className="flex-row items-center justify-between gap-3 p-4">
        <p className="text-small text-muted-foreground">Sign in to see your connected tools.</p>
        <Button onClick={() => requestSignIn()} size="sm" type="button" variant="outline">
          Sign in
        </Button>
      </Card>
    );
  }

  if (result === null) {
    return <Skeleton className="h-16 w-full" />;
  }

  if (!result.ok) {
    return (
      <Card className="flex-row items-center justify-between gap-3 p-4" role="alert">
        <p className="text-small text-muted-foreground">Couldn&apos;t load tools.</p>
        <Button
          onClick={() => {
            setResult(null);
            void load();
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      </Card>
    );
  }

  const connections = result.connections;

  if (connections.length === 0) {
    return (
      <Card className="p-4">
        <p className="text-small text-muted-foreground">
          No tools connected yet. In chat, ask harpy to connect one, for example the DeepWiki MCP.
        </p>
      </Card>
    );
  }

  return (
    <ul className="flex flex-col gap-2">
      {connections.map((connection) => (
        <ConnectionRow connection={connection} key={connection.platform} onChanged={load} />
      ))}
    </ul>
  );
}

function ConnectionRow({
  connection,
  onChanged,
}: {
  readonly connection: McpConnectionSummary;
  readonly onChanged: () => Promise<void>;
}) {
  const known = getPlatform(connection.platform);
  const Icon = known ? PLATFORM_ICONS[known.key] : PlugIcon;
  const label =
    known?.label ?? connection.platform.charAt(0).toUpperCase() + connection.platform.slice(1);

  return (
    <li>
      <Card className="flex-row items-center gap-3 p-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-background">
          <Icon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-small font-medium text-foreground">{label}</p>
          <p className="truncate text-meta text-muted-foreground">
            {connection.needsReconnect
              ? `Its saved sign-in can't be read. Ask harpy to connect ${label} again.`
              : connection.account
                ? `Account: ${connection.account}`
                : "No account set"}
          </p>
        </div>
        {connection.needsReconnect ? (
          <span className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground">
            <span aria-hidden="true" className="size-1.5 rounded-full bg-status-failed" />
            Needs reconnect
          </span>
        ) : (
          <span className="shrink-0 text-meta text-muted-foreground">
            {connection.enabled ? "Connected" : "Disabled"}
          </span>
        )}
        <ConfirmActionButton
          confirmBody={`harpy will stop using ${label}. You can connect it again from chat.`}
          confirmLabel="Disconnect"
          confirmTitle={`Disconnect ${label}?`}
          label="Disconnect"
          onConfirm={async () => {
            const result = await disconnectMcpAction(connection.platform);

            if (!result.ok) {
              throw new Error(`Could not disconnect ${label}.`);
            }

            await onChanged();
          }}
          pendingLabel="Disconnecting..."
        />
      </Card>
    </li>
  );
}
