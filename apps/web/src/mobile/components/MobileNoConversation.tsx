import { useGT } from "gt-react";
import { Button } from "~/ui/primitives/button";
import { MobileConnectionActions } from "./MobileConnectionActions";
import { MobileUnframedBottomNav } from "./MobileNavigationChrome";
import type { MobileTab, MobileWorkspaceViewData } from "../mobileState";

export function MobileNoConversation({
  data,
  composerDraft,
  onSelectTab,
  onRetryConnection,
  onOpenConnections,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly composerDraft: string;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onRetryConnection?: (() => void) | undefined;
  readonly onOpenConnections?: (() => void) | undefined;
}) {
  const gt = useGT();
  const hostConnectionState = data.hostConnectionState ?? "offline";
  const isHostConnected = hostConnectionState === "connected";
  const directoryStatus = data.botDirectoryStatus ?? "ready";
  return (
    <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen="chat-no-target">
      <header data-mobile-part="header">
        <Button variant="ghost" size="sm" onClick={() => onSelectTab("inbox")}>
          {gt("Inbox")}
        </Button>
        <div data-mobile-part="header-title">{gt("Conversations")}</div>
        <span />
      </header>
      <main data-mobile-slot="scroll" data-mobile-part="chat-scroll">
        <section data-mobile-slot="paper-card" className="mt-4 grid gap-3 p-4">
          <div data-mobile-slot="title">
            {isHostConnected ? gt("Choose a conversation") : data.hostStatusLabel}
          </div>
          <p data-mobile-slot="body">
            {isHostConnected
              ? data.bots.length === 0 && data.rooms.length === 0
                ? directoryStatus === "error"
                  ? gt("Assistant list unavailable.")
                  : directoryStatus !== "ready"
                    ? gt("Loading assistants…")
                    : gt("No assistants on this host. Create a Bot on desktop.")
                : gt("Open the Bot directory and choose an assistant or room.")
              : gt("Connect to your host to open a conversation.")}
          </p>
          {composerDraft.trim().length > 0 ? (
            <p role="status">{gt("Your draft is preserved.")}</p>
          ) : null}
          <Button onClick={() => onSelectTab("bots")}>{gt("Open Bot directory")}</Button>
          <MobileConnectionActions
            hostState={hostConnectionState}
            onRetry={onRetryConnection}
            onOpenConnections={onOpenConnections}
            canSwitchHost={Boolean(
              data.environments?.some((entry) => entry.environmentId !== data.environmentId),
            )}
          />
        </section>
      </main>
      <MobileUnframedBottomNav
        activeTab="chat"
        activeBot={null}
        hasPending={data.pendingCards.length > 0}
        onSelectTab={onSelectTab}
      />
    </div>
  );
}
