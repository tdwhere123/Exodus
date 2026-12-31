import { CaretRight } from "@phosphor-icons/react";
import { useGT } from "gt-react";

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
  readonly onOpenBotChat: (botId: string) => void;
  readonly onOpenRoomChat: (roomId: string) => void;
}

export function MobileBotsScreen({
  data,
  activeBot,
  onSelectTab,
  onOpenMenu,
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
  const statusText = !isHostConnected
    ? data.hostStatusLabel
    : collaboratingNames.length > 0
      ? gt("{names} 正在协作", { names: collaboratingNames.join("、") })
      : gt("{count} 位助手在岗", { count: data.bots.length });

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="08-bots-directory">
      <MobileCompanionIslandBar
        botName={gt("Bot 名录")}
        botAvatar={currentBot?.avatar ?? null}
        clusterBots={data.bots}
        statusText={statusText}
        statusDot={isHostConnected}
        leftIcon="menu"
        onLeftClick={onOpenMenu}
        onIslandClick={currentBot ? () => onOpenBotChat(currentBot.id) : undefined}
      />

      <main data-mobile-slot="paper-stage" data-mobile-part="stage-sheet">
        <div data-mobile-slot="scroll" data-mobile-part="bots-scroll">
          {currentBot ? (
            <section aria-label={gt("当前对话")}>
              <div data-mobile-slot="kicker" data-mobile-part="kicker-pad">
                {gt("当前对话")}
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

          <section aria-label={gt("其他 Bot")}>
            <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-sm">
              {gt("其他 Bot")}
            </div>
            {otherBots.length > 0 ? (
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
            ) : (
              <div data-mobile-slot="meta" data-mobile-part="bots-empty">
                {!isHostConnected && data.bots.length === 0
                  ? hostConnectionState === "unpaired"
                    ? gt("尚未配对主主机，请先前往「设置 → 设备与连接」完成配对。")
                    : hostConnectionState === "connecting"
                      ? gt("正在连接主主机，稍候同步助手列表…")
                      : gt("主主机当前离线，恢复连接后将同步助手列表。")
                  : data.bots.length === 0
                    ? gt(
                        "No assistants on this host. Create a Bot on desktop, or switch hosts in Settings → Devices & connection.",
                      )
                    : gt("当前工作区暂无其他助手。")}
              </div>
            )}
          </section>

          {data.rooms.length > 0 ? (
            <section aria-label={gt("协作房间")}>
              <div data-mobile-slot="kicker" data-mobile-part="kicker-pad-md">
                {gt("协作房间")}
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
