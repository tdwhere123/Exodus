import { ArrowLeft, CaretRight, CaretUp, Check, FileText, X } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ProviderMark } from "~/ui/brand/ProviderMark";
import { MobileDynamicComposer } from "../mobileComponents";
import type {
  MobileArtifactItem,
  MobileModelOption,
  MobileOverlay,
  MobileTab,
  MobileWorkspaceViewData,
} from "../mobileState";

export function MobileExpandedIslandOverlay({
  data,
  botName,
  botAvatar,
  botProject,
  statusText,
  currentModel,
  activeEffortLabel,
  onSelectTab,
  onOpenOverlay,
  onCloseOverlay,
  onSelectBot,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly botName: string;
  readonly botAvatar: string | null;
  readonly botProject: string;
  readonly statusText: string;
  readonly currentModel: MobileModelOption | null;
  readonly activeEffortLabel: string;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onSelectBot: (botId: string) => void;
}) {
  const gt = useGT();
  const activeEffort = { label: activeEffortLabel };
  return (
    <div
      role="dialog"
      aria-label={gt("灵动岛详情")}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 30,
        background: "rgba(19, 36, 27, 0.24)",
        display: "flex",
        flexDirection: "column",
        paddingTop: "max(env(safe-area-inset-top, 0px), 12px)",
      }}
      onClick={onCloseOverlay}
    >
      <div data-mobile-slot="island-expanded-card" onClick={(event) => event.stopPropagation()}>
        {/* Avatar straddling the top edge OUTSIDE the card */}
        <div
          style={{
            display: "flex",
            justifyContent: "center",
            marginTop: -44,
            marginBottom: 4,
          }}
        >
          <div
            style={{
              borderRadius: 999,
              padding: 3,
              background: "#fdfcf7",
              boxShadow: "0 4px 12px rgba(19, 36, 27, 0.12)",
            }}
          >
            <NeighborAvatar
              name={botName}
              avatar={botAvatar}
              variant="headshot"
              size={54}
              decorative
            />
          </div>
        </div>

        <div
          style={{
            display: "grid",
            gridTemplateColumns: "48px 1fr 48px",
            alignItems: "center",
            marginBottom: 12,
          }}
        >
          <button
            type="button"
            aria-label={gt("返回收件箱")}
            onClick={() => onSelectTab("inbox")}
            style={{
              width: 48,
              height: 48,
              border: "none",
              background: "transparent",
              color: "var(--ex-text)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <ArrowLeft size={18} />
          </button>
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}>
            <div
              style={{
                fontSize: "calc(var(--ex-text-title) + 1px)",
                fontWeight: 600,
                color: "var(--ex-text)",
              }}
            >
              {botName}
            </div>
            <div
              style={{
                fontSize: "var(--ex-text-ui)",
                color: "var(--ex-accent)",
                display: "inline-flex",
                alignItems: "center",
                gap: 5,
              }}
            >
              <span
                style={{
                  width: 6,
                  height: 6,
                  borderRadius: 999,
                  background: "var(--ex-accent)",
                }}
              />
              {statusText} · {botProject}
            </div>
          </div>
          <button
            type="button"
            aria-label={gt("收起灵动岛")}
            onClick={onCloseOverlay}
            style={{
              width: 48,
              height: 48,
              border: "none",
              background: "transparent",
              color: "var(--ex-text)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <CaretUp size={18} />
          </button>
        </div>

        {currentModel ? (
          <button
            type="button"
            onClick={() => onOpenOverlay("model-picker")}
            style={{
              width: "100%",
              padding: "11px 14px",
              borderRadius: 16,
              border: "none",
              background: "color-mix(in srgb, var(--ex-rail) 60%, var(--ex-reading-paper))",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              textAlign: "left",
              cursor: "pointer",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <ProviderMark id={currentModel.providerMark} size={18} />
              <div>
                <div
                  style={{
                    fontSize: "calc(var(--ex-text-body) + 0.5px)",
                    fontWeight: 600,
                    color: "var(--ex-text)",
                  }}
                >
                  {currentModel.name}
                </div>
                <div
                  style={{
                    fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                    color: "var(--ex-text-muted)",
                  }}
                >
                  {gt("推理强度：{effort} · 切换模型", { effort: activeEffort.label })}
                </div>
              </div>
            </div>
            <span
              style={{
                fontSize: "calc(var(--ex-text-ui) + 0.5px)",
                fontWeight: 600,
                color: "var(--ex-accent)",
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
              }}
            >
              {gt("切换")} <CaretRight size={13} weight="bold" />
            </span>
          </button>
        ) : null}

        <div data-mobile-slot="kicker" style={{ marginBottom: 6 }}>
          {gt("待审批队列 ({pending}) 与进行中 ({running})", {
            pending: data.pendingCards.length,
            running: data.runningTasks.length,
          })}
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 2 }}>
          {data.pendingCards.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                if (item.botId) onSelectBot(item.botId);
                else onCloseOverlay();
              }}
              style={{
                width: "100%",
                minHeight: 44,
                padding: "6px 10px",
                borderRadius: 14,
                border: "none",
                background:
                  idx === 0
                    ? "color-mix(in srgb, var(--ex-rail) 65%, var(--ex-reading-paper))"
                    : "transparent",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <NeighborAvatar
                  name={item.botName}
                  avatar={item.botAvatar}
                  variant="headshot"
                  size={28}
                  decorative
                />
                <span
                  style={{
                    fontSize: "var(--ex-text-body)",
                    fontWeight: 500,
                    color: "var(--ex-text)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {item.botName} · {item.title}
                </span>
              </div>
              <span
                style={{
                  fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                  fontWeight: 500,
                  color: idx === 0 ? "var(--ex-accent)" : "var(--ex-text-muted)",
                  flexShrink: 0,
                }}
              >
                {idx === 0 ? gt("当前") : gt("待批")}
              </span>
            </button>
          ))}

          {data.runningTasks.map((task) => (
            <button
              key={task.id}
              type="button"
              onClick={() => {
                if (task.botId) onSelectBot(task.botId);
                else onCloseOverlay();
              }}
              style={{
                width: "100%",
                minHeight: 44,
                padding: "6px 10px",
                borderRadius: 14,
                border: "none",
                background: "transparent",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 10,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                <NeighborAvatar
                  name={task.botName}
                  avatar={task.botAvatar}
                  variant="headshot"
                  size={28}
                  decorative
                />
                <span
                  style={{
                    fontSize: "var(--ex-text-body)",
                    fontWeight: 500,
                    color: "var(--ex-text)",
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    whiteSpace: "nowrap",
                  }}
                >
                  {task.botName} · {task.title}
                </span>
              </div>
              <span
                style={{
                  fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                  color: "var(--ex-text-muted)",
                  flexShrink: 0,
                }}
              >
                {task.statusLabel}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function MobileModelPickerSheet({
  data,
  botName,
  botProject,
  effortOptions,
  activeEffort,
  onCloseOverlay,
  onSelectModel,
  onSelectEffort,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly botName: string;
  readonly botProject: string;
  readonly effortOptions: ReadonlyArray<{
    readonly id: "off" | "low" | "medium" | "high";
    readonly label: string;
    readonly hint: string;
  }>;
  readonly activeEffort: {
    readonly id: "off" | "low" | "medium" | "high";
    readonly label: string;
    readonly hint: string;
  };
  readonly onCloseOverlay: () => void;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort: (effort: "off" | "low" | "medium" | "high") => void;
}) {
  const gt = useGT();
  return (
    <div
      role="dialog"
      aria-label={gt("选择模型与推理强度")}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 30,
        background: "rgba(19, 36, 27, 0.26)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
      }}
      onClick={onCloseOverlay}
    >
      <div
        data-mobile-slot="sheet-surface"
        style={{
          padding: "10px 18px max(env(safe-area-inset-bottom, 0px), 20px) 18px",
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          style={{
            width: 38,
            height: 4,
            borderRadius: 999,
            background: "rgba(24, 42, 32, 0.16)",
            margin: "0 auto 14px auto",
          }}
        />
        <div
          style={{
            display: "flex",
            alignItems: "flex-start",
            justifyContent: "space-between",
            marginBottom: 14,
          }}
        >
          <div>
            <div
              style={{
                fontSize: "calc(var(--ex-text-title) + 2px)",
                fontWeight: 600,
                color: "var(--ex-text)",
              }}
            >
              {gt("选择模型与推理强度")}
            </div>
            <div
              style={{ fontSize: "var(--ex-text-ui)", color: "var(--ex-text-muted)", marginTop: 2 }}
            >
              {gt("仅作用于当前助手 {botName}（{project}）", {
                botName,
                project: botProject,
              })}
            </div>
          </div>
          <button
            type="button"
            aria-label={gt("关闭模型选择")}
            onClick={onCloseOverlay}
            style={{
              width: 48,
              height: 48,
              margin: "-8px -10px 0 0",
              border: "none",
              background: "transparent",
              color: "var(--ex-text-muted)",
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
            }}
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16 }}>
          {data.models.map((model) => (
            <button
              key={`${model.providerId}:${model.id}`}
              type="button"
              onClick={() => onSelectModel(model.id, model.providerId)}
              style={{
                width: "100%",
                padding: "12px 14px",
                borderRadius: 16,
                border: "none",
                background: model.isCurrent
                  ? "color-mix(in srgb, var(--ex-accent) 11%, var(--ex-reading-paper))"
                  : "color-mix(in srgb, var(--ex-rail) 42%, var(--ex-reading-paper))",
                display: "flex",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                textAlign: "left",
                cursor: "pointer",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
                <ProviderMark id={model.providerMark} size={20} />
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: "calc(var(--ex-text-title) - 0.5px)",
                      fontWeight: 600,
                      color: "var(--ex-text)",
                    }}
                  >
                    {model.name}{" "}
                    <span
                      style={{
                        fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                        fontWeight: 500,
                        color: model.isCurrent ? "var(--ex-accent)" : "var(--ex-text-muted)",
                      }}
                    >
                      · {model.isCurrent ? gt("当前") : model.tag}
                    </span>
                  </div>
                  <div
                    style={{
                      fontSize: "var(--ex-text-ui)",
                      color: "var(--ex-text-muted)",
                      marginTop: 2,
                    }}
                  >
                    {model.description}
                  </div>
                </div>
              </div>
              {model.isCurrent ? (
                <Check
                  size={18}
                  weight="bold"
                  style={{ color: "var(--ex-accent)", flexShrink: 0 }}
                />
              ) : null}
            </button>
          ))}
        </div>

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 8,
          }}
        >
          <span
            style={{
              fontSize: "calc(var(--ex-text-body) - 0.5px)",
              fontWeight: 600,
              color: "var(--ex-text)",
            }}
          >
            {gt("推理强度")}
          </span>
          <span
            style={{ fontSize: "var(--ex-text-ui)", fontWeight: 500, color: "var(--ex-accent)" }}
          >
            {activeEffort.hint}
          </span>
        </div>
        <div
          role="radiogroup"
          aria-label={gt("推理强度")}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(4, 1fr)",
            gap: 4,
            padding: 4,
            borderRadius: 14,
            background: "color-mix(in srgb, var(--ex-rail) 65%, var(--ex-reading-paper))",
          }}
        >
          {effortOptions.map((option) => {
            const selected = option.id === data.reasoningEffort;
            return (
              <button
                key={option.id}
                type="button"
                role="radio"
                aria-checked={selected}
                onClick={() => onSelectEffort(option.id)}
                style={{
                  minHeight: 40,
                  borderRadius: 10,
                  border: "none",
                  background: selected ? "#ffffff" : "transparent",
                  color: selected ? "var(--ex-accent)" : "var(--ex-text-muted)",
                  fontSize: "calc(var(--ex-text-body) - 0.5px)",
                  fontWeight: selected ? 600 : 500,
                  cursor: "pointer",
                }}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export function MobileArtifactSheet({
  data,
  botName,
  selectedArtifactIndex,
  activeArtifact,
  composerDraft,
  onSelectArtifact,
  onOpenOverlay,
  onCloseOverlay,
  onChangeDraft,
  onSendMessage,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly botName: string;
  readonly selectedArtifactIndex: number;
  readonly activeArtifact: MobileArtifactItem | null;
  readonly composerDraft: string;
  readonly onSelectArtifact: (index: number) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
}) {
  const gt = useGT();
  return (
    <div
      role="dialog"
      aria-label={gt("产物预览")}
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 30,
        background: "rgba(19, 36, 27, 0.14)",
        display: "flex",
        flexDirection: "column",
        justifyContent: "flex-end",
      }}
      onClick={onCloseOverlay}
    >
      <div
        data-mobile-slot="sheet-surface"
        style={{
          height: "70%",
          display: "flex",
          flexDirection: "column",
          padding: "10px 18px max(env(safe-area-inset-bottom, 0px), 10px) 18px",
        }}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          style={{
            width: 38,
            height: 4,
            borderRadius: 999,
            background: "rgba(24, 42, 32, 0.16)",
            margin: "0 auto 12px auto",
            flexShrink: 0,
          }}
        />

        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 8,
            marginBottom: 14,
            flexShrink: 0,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, overflowX: "auto" }}>
            {data.artifacts.map((artifact, idx) => {
              const selected = idx === selectedArtifactIndex;
              return (
                <button
                  key={artifact.id}
                  type="button"
                  onClick={() => onSelectArtifact(idx)}
                  style={{
                    minHeight: 36,
                    padding: "0 12px",
                    borderRadius: 999,
                    border: "none",
                    background: selected
                      ? "color-mix(in srgb, var(--ex-accent) 13%, var(--ex-reading-paper))"
                      : "transparent",
                    color: selected ? "var(--ex-accent)" : "var(--ex-text-muted)",
                    fontSize: "calc(var(--ex-text-ui) + 0.5px)",
                    fontWeight: selected ? 600 : 500,
                    display: "inline-flex",
                    alignItems: "center",
                    gap: 6,
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                  }}
                >
                  {selected ? <FileText size={14} /> : null}
                  {artifact.title}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            onClick={() => onOpenOverlay("diff-stage")}
            style={{
              minHeight: 40,
              padding: "0 8px",
              border: "none",
              background: "transparent",
              color: "var(--ex-accent)",
              fontSize: "calc(var(--ex-text-ui) + 0.5px)",
              fontWeight: 600,
              flexShrink: 0,
              cursor: "pointer",
            }}
          >
            {gt("全屏")}
          </button>
        </div>

        <div data-mobile-slot="scroll" style={{ paddingBottom: 10 }}>
          {activeArtifact ? (
            <>
              <h2
                style={{
                  margin: "0 0 10px 0",
                  fontSize: "calc(var(--ex-text-title) + 2px)",
                  fontWeight: 600,
                  color: "var(--ex-text)",
                }}
              >
                {activeArtifact.heading}
              </h2>
              {activeArtifact.paragraphs.map((p) => (
                <p
                  key={p}
                  style={{
                    margin: "0 0 10px 0",
                    fontSize: "calc(var(--ex-text-body) + 0.5px)",
                    lineHeight: 1.62,
                    color: "var(--ex-text)",
                  }}
                >
                  {p}
                </p>
              ))}
              {activeArtifact.bullets.length > 0 ? (
                <ul
                  style={{
                    margin: "0 0 12px 0",
                    paddingLeft: 18,
                    fontSize: "calc(var(--ex-text-body) + 0.5px)",
                    lineHeight: 1.62,
                    color: "var(--ex-text)",
                  }}
                >
                  {activeArtifact.bullets.map((b) => (
                    <li key={b} style={{ marginBottom: 6 }}>
                      {b}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : (
            <div data-mobile-slot="body">{gt("当前会话暂无可预览的产物文件。")}</div>
          )}
        </div>

        <MobileDynamicComposer
          value={composerDraft}
          placeholder={gt("继续向 {botName} 补充修改...", { botName })}
          onChange={onChangeDraft}
          onSend={onSendMessage}
        />
      </div>
    </div>
  );
}
