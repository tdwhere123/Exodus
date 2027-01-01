import { CaretRight, List } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { Button } from "~/ui/primitives/button";
import { MobileConnectionActions } from "../components/MobileConnectionActions";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import {
  MobileCompanionIslandBar,
  MobileUnframedBottomNav,
} from "../components/MobileNavigationChrome";
import type { MobileBotSummary, MobileTab, MobileWorkspaceViewData } from "../mobileState";

export interface MobileBotsScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly activeBot: MobileBotSummary | null;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenMenu: () => void;
  readonly onOpenConnections?: (() => void) | undefined;
  readonly onRetryConnection?: (() => void) | undefined;
  readonly onOpenBotChat: (botId: string) => void;
  readonly onOpenRoomChat: (roomId: string) => void;
}

export function MobileBotsScreen({
  data,
  activeBot,
  onSelectTab,
  onOpenMenu,
  onOpenConnections,
  onRetryConnection,
  onOpenBotChat,
  onOpenRoomChat,
}: MobileBotsScreenProps) {
  const gt = useGT();
  const currentBot = activeBot ?? data.bots[0] ?? null;
  const otherBots = data.bots.filter((bot) => bot.id !== currentBot?.id);
  const collaboratingNames = data.bots
    .filter((b) => b.isRunning || b.pendingCount > 0)
    .slice(0, 2)
    .map((b) => b.name);
  const hostConnectionState = data.hostConnectionState ?? "offline";
  const isHostConnected = hostConnectionState === "connected";
  const directoryStatus = data.botDirectoryStatus ?? "ready";
  const statusText = !isHostConnected
    ? data.hostStatusLabel
    : collaboratingNames.length > 0
      ? gt("Collaborating: {names}", { names: collaboratingNames.join("、") })
      : gt("Assistants on duty: {count}", { count: data.bots.length });

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="08-bots-directory">
      {currentBot ? (
        <MobileCompanionIslandBar
          botName={gt("Bot directory")}
          botAvatar={currentBot?.avatar ?? null}
          clusterBots={data.bots}
          statusText={statusText}
          statusDot={isHostConnected}
          leftIcon="menu"
          onLeftClick={onOpenMenu}
          onIslandClick={() => onOpenBotChat(currentBot.id)}
        />
      ) : (
        <header data-mobile-part="header">
          <Button
            variant="ghost"
            size="sm"
            aria-label={gt("Open workspace menu")}
            onClick={onOpenMenu}
          >
            <List size={18} />
          </Button>
          <div data-mobile-part="header-title">{gt("Bot directory")}</div>
          <span />
        </header>
      )}

      <main data-mobile-slot="paper-stage" data-mobile-part="stage-sheet">
        <div data-mobile-slot="scroll" data-mobile-part="bots-scroll">
          {currentBot ? (
            <section aria-label={gt("Current conversation")}>
              <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                {gt("Current conversation")}
              </div>
              <button
                type="button"
                data-mobile-slot="approval-paper"
                data-mobile-part="bot-featured-card"
                onClick={() => onOpenBotChat(currentBot.id)}
              >
                <NeighborAvatar
                  name={currentBot.name}
                  avatar={currentBot.avatar}
                  variant="headshot"
                  size={44}
                  decorative
                />
                <div data-mobile-part="flex-fill">
                  <div data-mobile-part="row-between">
                    <span data-mobile-slot="title">{currentBot.name}</span>
                    <span data-mobile-part="bot-status" data-tone={currentBot.statusTone}>
                      {currentBot.statusLabel}
                    </span>
                  </div>
                  <div data-mobile-slot="body" data-mobile-part="body-compact mt-xs truncate">
                    {currentBot.summary}
                  </div>
                  <div data-mobile-slot="meta" data-mobile-part="mt-sm">
                    {currentBot.modelLabel} · {currentBot.timestampLabel}
                  </div>
                </div>
              </button>
            </section>
          ) : null}

          {!currentBot ? (
            <section data-mobile-slot="paper-card" className="grid gap-3 p-4">
              <div data-mobile-slot="title">
                {isHostConnected
                  ? directoryStatus === "error"
                    ? gt("Assistant list unavailable.")
                    : directoryStatus !== "ready"
                      ? gt("Loading assistants…")
                      : gt("No assistants on this host")
                  : data.hostStatusLabel}
              </div>
              <p data-mobile-slot="body">
                {isHostConnected
                  ? directoryStatus === "ready"
                    ? gt("Create a Bot on desktop, then return here.")
                    : gt("Your assistants will appear when the host data is ready.")
                  : hostConnectionState === "connecting"
                    ? gt("Connecting to the host. Your assistants will appear when it is ready.")
                    : hostConnectionState === "unpaired"
                      ? gt("Connect to a host before choosing an assistant.")
                      : gt("Your assistants will sync after reconnecting.")}
              </p>
              <MobileConnectionActions
                hostState={hostConnectionState}
                onRetry={onRetryConnection}
                onOpenConnections={onOpenConnections}
                canSwitchHost={Boolean(
                  data.environments?.some((entry) => entry.environmentId !== data.environmentId),
                )}
              />
            </section>
          ) : null}
          {otherBots.length > 0 ? (
            <section aria-label={gt("Other Bots")}>
              <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-sm">
                {gt("Other Bots")}
              </div>
              <div data-mobile-part="col">
                {otherBots.map((bot) => (
                  <button
                    key={bot.id}
                    type="button"
                    data-mobile-part="bot-row"
                    onClick={() => onOpenBotChat(bot.id)}
                  >
                    <NeighborAvatar
                      name={bot.name}
                      avatar={bot.avatar}
                      variant="headshot"
                      size={40}
                      decorative
                    />
                    <div data-mobile-part="flex-fill">
                      <div data-mobile-part="row-between">
                        <span data-mobile-slot="title" data-mobile-part="title-base">
                          {bot.name}
                        </span>
                        <span
                          data-mobile-slot="meta"
                          data-mobile-part="bot-status"
                          data-tone={bot.statusTone}
                        >
                          {bot.timestampLabel}
                        </span>
                      </div>
                      <div data-mobile-slot="body" data-mobile-part="body-tight truncate">
                        {bot.summary}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </section>
          ) : null}

          {data.rooms.length > 0 ? (
            <section aria-label={gt("Collaboration rooms")}>
              <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
                {gt("Collaboration rooms")}
              </div>
              <div data-mobile-part="col-gap-sm">
                {data.rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    data-mobile-part="room-row"
                    onClick={() => onOpenRoomChat(room.id)}
                  >
                    <div data-mobile-part="room-row-left">
                      <div data-mobile-part="room-avatars">
                        {room.memberAvatars.slice(0, 2).map((member, idx) => (
                          <div
                            key={`${room.id}-${member.name}`}
                            data-mobile-part="room-avatar-item"
                            data-avatar-index={idx}
                          >
                            <NeighborAvatar
                              name={member.name}
                              avatar={member.avatar}
                              variant="headshot"
                              size={30}
                              decorative
                            />
                          </div>
                        ))}
                      </div>
                      <div data-mobile-part="min-w-0">
                        <div data-mobile-slot="title" data-mobile-part="title-compact">
                          {room.name}
                        </div>
                        <div data-mobile-slot="meta" data-mobile-part="truncate">
                          {room.subtitle}
                        </div>
                      </div>
                    </div>
                    <CaretRight size={15} data-mobile-part="muted-icon" />
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <MobileUnframedBottomNav
          activeTab="bots"
          activeBot={currentBot}
          activeRoom={
            data.activeConversation?.kind === "room"
              ? {
                  name: data.activeConversation.title,
                  members: data.activeConversation.memberAvatars,
                }
              : null
          }
          hasPending={data.pendingCards.length > 0}
          onSelectTab={onSelectTab}
        />
      </main>
    </div>
  );
}
