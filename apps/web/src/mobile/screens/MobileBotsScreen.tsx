import { CaretRight } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { MobileCompanionIslandBar, MobileUnframedBottomNav } from "../mobileComponents";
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
  const statusText =
    collaboratingNames.length > 0
      ? gt("{names} 正在协作", { names: collaboratingNames.join("、") })
      : gt("{count} 位助手在岗", { count: data.bots.length });

  return (
    <div data-mobile-slot="screen" data-stage="desk-wash" data-mobile-screen="08-bots-directory">
      <MobileCompanionIslandBar
        botName={gt("Bot 名录")}
        botAvatar={currentBot?.avatar ?? null}
        clusterBots={data.bots}
        statusText={statusText}
        statusDot
        leftIcon="menu"
        rightIcon="plus"
        onLeftClick={onOpenMenu}
        onIslandClick={() => {
          if (currentBot) onOpenBotChat(currentBot.id);
        }}
        onRightClick={() => {
          if (currentBot) onOpenBotChat(currentBot.id);
        }}
      />

      <main
        data-mobile-slot="paper-stage"
        style={{
          flex: 1,
          minHeight: 0,
          margin: "2px 8px 0 8px",
          borderRadius: "26px 26px 0 0",
          display: "flex",
          flexDirection: "column",
          overflow: "hidden",
        }}
      >
        <div
          data-mobile-slot="scroll"
          style={{
            padding: "16px 18px 10px 18px",
            display: "flex",
            flexDirection: "column",
            gap: 18,
          }}
        >
          {currentBot ? (
            <section aria-label={gt("当前对话")}>
              <div data-mobile-slot="kicker" style={{ padding: "0 2px 10px 2px" }}>
                {gt("当前对话")}
              </div>
              <button
                type="button"
                data-mobile-slot="approval-paper"
                onClick={() => onOpenBotChat(currentBot.id)}
                style={{
                  width: "100%",
                  border: "none",
                  padding: "14px 16px",
                  display: "flex",
                  alignItems: "center",
                  gap: 13,
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <NeighborAvatar
                  name={currentBot.name}
                  avatar={currentBot.avatar}
                  variant="headshot"
                  size={44}
                  decorative
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <span data-mobile-slot="title">{currentBot.name}</span>
                    <span
                      style={{
                        fontSize: "var(--ex-text-ui)",
                        fontWeight: 500,
                        color:
                          currentBot.statusTone === "accent"
                            ? "var(--ex-accent)"
                            : "var(--ex-text-muted)",
                      }}
                    >
                      {currentBot.statusLabel}
                    </span>
                  </div>
                  <div
                    data-mobile-slot="body"
                    style={{
                      fontSize: "var(--ex-text-body)",
                      marginTop: 2,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {currentBot.summary}
                  </div>
                  <div data-mobile-slot="meta" style={{ marginTop: 3 }}>
                    {currentBot.modelLabel} · {currentBot.timestampLabel}
                  </div>
                </div>
              </button>
            </section>
          ) : null}

          <section aria-label={gt("其他 Bot")}>
            <div data-mobile-slot="kicker" style={{ padding: "0 2px 6px 2px" }}>
              {gt("其他 Bot")}
            </div>
            {otherBots.length > 0 ? (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {otherBots.map((bot) => (
                  <button
                    key={bot.id}
                    type="button"
                    onClick={() => onOpenBotChat(bot.id)}
                    style={{
                      width: "100%",
                      minHeight: 62,
                      padding: "8px 4px",
                      border: "none",
                      background: "transparent",
                      display: "flex",
                      alignItems: "center",
                      gap: 12,
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <NeighborAvatar
                      name={bot.name}
                      avatar={bot.avatar}
                      variant="headshot"
                      size={40}
                      decorative
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "space-between",
                          gap: 8,
                        }}
                      >
                        <span data-mobile-slot="title" style={{ fontSize: "var(--ex-text-title)" }}>
                          {bot.name}
                        </span>
                        <span
                          data-mobile-slot="meta"
                          style={{
                            color:
                              bot.statusTone === "accent"
                                ? "var(--ex-accent)"
                                : "var(--ex-text-muted)",
                          }}
                        >
                          {bot.timestampLabel}
                        </span>
                      </div>
                      <div
                        data-mobile-slot="body"
                        style={{
                          fontSize: "calc(var(--ex-text-body) - 0.5px)",
                          overflow: "hidden",
                          textOverflow: "ellipsis",
                          whiteSpace: "nowrap",
                        }}
                      >
                        {bot.summary}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div data-mobile-slot="meta" style={{ padding: "6px 2px" }}>
                {gt("当前工作区暂无其他助手。")}
              </div>
            )}
          </section>

          {data.rooms.length > 0 ? (
            <section aria-label={gt("协作房间")}>
              <div data-mobile-slot="kicker" style={{ padding: "0 2px 8px 2px" }}>
                {gt("协作房间")}
              </div>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {data.rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => onOpenRoomChat(room.id)}
                    style={{
                      width: "100%",
                      minHeight: 62,
                      padding: "10px 14px",
                      borderRadius: 18,
                      border: "none",
                      background: "color-mix(in srgb, var(--ex-rail) 45%, var(--ex-reading-paper))",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", flexShrink: 0 }}>
                        {room.memberAvatars.slice(0, 2).map((member, idx) => (
                          <div
                            key={`${room.id}-${member.name}`}
                            style={{ marginLeft: idx === 0 ? 0 : -10 }}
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
                      <div style={{ minWidth: 0 }}>
                        <div
                          data-mobile-slot="title"
                          style={{ fontSize: "calc(var(--ex-text-title) - 0.5px)" }}
                        >
                          {room.name}
                        </div>
                        <div data-mobile-slot="meta">{room.subtitle}</div>
                      </div>
                    </div>
                    <CaretRight
                      size={15}
                      style={{ color: "var(--ex-text-muted)", flexShrink: 0 }}
                    />
                  </button>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <MobileUnframedBottomNav
          activeTab="bots"
          activeBot={currentBot}
          hasPending={data.pendingCards.length > 0}
          onSelectTab={onSelectTab}
        />
      </main>
    </div>
  );
}
