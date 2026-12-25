import { ArrowLeft, CaretRight, CaretUp } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ProviderMark } from "~/ui/brand/ProviderMark";
import type {
  MobileModelOption,
  MobileOverlay,
  MobileTab,
  MobileWorkspaceViewData,
} from "../mobileState";

export function MobileExpandedIslandOverlay({
  data,
  title,
  avatar,
  projectName,
  statusText,
  currentModel,
  activeEffortLabel,
  showModelCard = true,
  onSelectTab,
  onOpenOverlay,
  onCloseOverlay,
  onSelectBot,
  onSelectRoom,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly title: string;
  readonly avatar: string | null;
  readonly projectName: string | null;
  readonly statusText: string;
  readonly currentModel: MobileModelOption | null;
  readonly activeEffortLabel: string;
  readonly showModelCard?: boolean | undefined;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectRoom?: ((roomId: string) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div
      role="dialog"
      aria-label={gt("灵动岛详情")}
      data-mobile-part="backdrop-top"
      onClick={onCloseOverlay}
    >
      <div data-mobile-slot="island-expanded-card" onClick={(event) => event.stopPropagation()}>
        <div data-mobile-part="island-avatar-straddle">
          <div data-mobile-part="island-avatar-ring">
            <NeighborAvatar name={title} avatar={avatar} variant="headshot" size={54} decorative />
          </div>
        </div>

        <div data-mobile-part="island-header-grid">
          <button
            type="button"
            aria-label={gt("返回收件箱")}
            data-mobile-part="icon-action-btn"
            onClick={() => onSelectTab("inbox")}
          >
            <ArrowLeft size={18} />
          </button>
          <div data-mobile-part="island-title-col">
            <div data-mobile-part="island-title">{title}</div>
            <div data-mobile-part="island-status">
              <span data-mobile-part="dot-accent" />
              {projectName ? `${statusText} · ${projectName}` : statusText}
            </div>
          </div>
          <button
            type="button"
            aria-label={gt("收起灵动岛")}
            data-mobile-part="icon-action-btn"
            onClick={onCloseOverlay}
          >
            <CaretUp size={18} />
          </button>
        </div>

        {showModelCard && currentModel ? (
          <button
            type="button"
            data-mobile-part="island-model-btn"
            onClick={() => onOpenOverlay("model-picker")}
          >
            <div data-mobile-part="row-inline">
              <ProviderMark id={currentModel.providerMark} size={18} />
              <div>
                <div data-mobile-part="island-model-name">{currentModel.name}</div>
                <div data-mobile-part="island-model-sub">
                  {gt("本次会话 · 推理强度：{effort}", { effort: activeEffortLabel })}
                </div>
              </div>
            </div>
            <span data-mobile-part="island-switch-link">
              {gt("切换")} <CaretRight size={13} weight="bold" />
            </span>
          </button>
        ) : null}

        <div data-mobile-slot="kicker" data-mobile-part="kicker-mb">
          {gt("待审批队列 ({pending}) 与进行中 ({running})", {
            pending: data.pendingCards.length,
            running: data.runningTasks.length,
          })}
        </div>

        <div data-mobile-part="col-gap-xs">
          {data.pendingCards.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              data-mobile-part="island-queue-row"
              data-current={idx === 0}
              onClick={() => {
                if (item.roomId && onSelectRoom) onSelectRoom(item.roomId);
                else if (item.botId) onSelectBot(item.botId);
                else onCloseOverlay();
              }}
            >
              <div data-mobile-part="row-inline">
                <NeighborAvatar
                  name={item.botName}
                  avatar={item.botAvatar}
                  variant="headshot"
                  size={28}
                  decorative
                />
                <span data-mobile-part="island-queue-label">
                  {item.botName} · {item.title}
                </span>
              </div>
              <span data-mobile-part="island-queue-tag" data-current={idx === 0}>
                {idx === 0 ? gt("当前") : gt("待批")}
              </span>
            </button>
          ))}

          {data.runningTasks.map((task) => (
            <button
              key={task.id}
              type="button"
              data-mobile-part="island-queue-row"
              onClick={() => {
                if (task.botId) onSelectBot(task.botId);
                else onCloseOverlay();
              }}
            >
              <div data-mobile-part="row-inline">
                <NeighborAvatar
                  name={task.botName}
                  avatar={task.botAvatar}
                  variant="headshot"
                  size={28}
                  decorative
                />
                <span data-mobile-part="island-queue-label">
                  {task.botName} · {task.title}
                </span>
              </div>
              <span data-mobile-part="island-queue-tag">{task.statusLabel}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
