import {
  ArrowLeft,
  CaretRight,
  CaretUp,
  Check,
  CheckCircle,
  Clock,
  FileText,
  Wrench,
  X,
} from "@phosphor-icons/react";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { useGT } from "gt-react";

import { WorkLogBlock, WorkLogList, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import { ApprovalChoices } from "~/domains/interaction/approval/ApprovalPrompt";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { ProviderMark } from "~/ui/brand/ProviderMark";
import {
  MobileCompanionIslandBar,
  MobileDynamicComposer,
  MobilePureTextResourceBar,
  MobileUnframedBottomNav,
} from "../mobileComponents";
import type {
  MobileBotSummary,
  MobileOverlay,
  MobileTab,
  MobileWorkspaceViewData,
} from "../mobileState";

export interface MobileChatScreenProps {
  readonly data: MobileWorkspaceViewData;
  readonly activeBot: MobileBotSummary | null;
  readonly overlay: MobileOverlay;
  readonly composerDraft: string;
  readonly selectedArtifactIndex: number;
  readonly onSelectTab: (tab: MobileTab) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onSelectBot: (botId: string) => void;
  readonly onSelectArtifact: (index: number) => void;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
  readonly onApproveDecision: (requestId: string, decision: ProviderApprovalDecision) => void;
  readonly onSelectModel: (modelId: string, providerId: string) => void;
  readonly onSelectEffort: (effort: "off" | "low" | "medium" | "high") => void;
}

export function MobileChatScreen({
  data,
  activeBot,
  overlay,
  composerDraft,
  selectedArtifactIndex,
  onSelectTab,
  onOpenOverlay,
  onCloseOverlay,
  onSelectBot,
  onSelectArtifact,
  onChangeDraft,
  onSendMessage,
  onApproveDecision,
  onSelectModel,
  onSelectEffort,
}: MobileChatScreenProps) {
  const gt = useGT();
  const effortOptions: ReadonlyArray<{
    readonly id: "off" | "low" | "medium" | "high";
    readonly label: string;
    readonly hint: string;
  }> = [
    { id: "off", label: gt("关闭"), hint: gt("关闭 · 最快响应") },
    { id: "low", label: gt("低"), hint: gt("低 · 轻量推理") },
    { id: "medium", label: gt("中"), hint: gt("中 · 平衡质量与耗时") },
    { id: "high", label: gt("高"), hint: gt("高 · 深度推理") },
  ];

  const botName = activeBot?.name ?? "Exodus";
  const botAvatar = activeBot?.avatar ?? null;
  const botProject = activeBot?.projectName ?? data.activeProjectName;
  const pendingCount = data.pendingCards.length;
  const statusText =
    pendingCount > 0
      ? gt("待批 1/{count}", { count: pendingCount })
      : activeBot?.isRunning
        ? gt("运行中")
        : data.artifacts.length > 0
          ? gt("产物就绪")
          : gt("在线");

  // Screen 07: Full-screen Quiet Diff Stage (independent card per file, complete lines)
  if (overlay === "diff-stage") {
    const totalAdd = data.diffFiles.reduce((acc, f) => acc + f.additions, 0);
    const totalDel = data.diffFiles.reduce((acc, f) => acc + f.deletions, 0);

    return (
      <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen="07-diff-stage">
        <header
          style={{
            height: 54,
            padding: "0 14px",
            display: "grid",
            gridTemplateColumns: "48px 1fr 48px",
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            data-mobile-slot="glass-circle-btn"
            aria-label={gt("返回对话")}
            onClick={onCloseOverlay}
          >
            <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
              <ArrowLeft size={18} weight="regular" />
            </span>
          </button>
          <div style={{ textAlign: "center" }}>
            <div style={{ fontSize: 16, fontWeight: 600, color: "var(--ex-text)" }}>
              {gt("变更审阅 · {count} 份文件", { count: data.diffFiles.length })}
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ex-text-muted)" }}>
              {botName} · {botProject} · +{totalAdd} -{totalDel}
            </div>
          </div>
          <button
            type="button"
            data-mobile-slot="glass-circle-btn"
            aria-label={gt("查看产物")}
            onClick={() => onOpenOverlay("artifact-sheet")}
          >
            <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
              <CaretRight size={17} weight="regular" />
            </span>
          </button>
        </header>

        <main
          data-mobile-slot="scroll"
          style={{
            padding: "8px 12px 92px 12px",
            display: "flex",
            flexDirection: "column",
            gap: 12,
          }}
        >
          {data.diffFiles.length > 0 ? (
            <>
              {data.diffFiles.map((file) => (
                <section
                  key={file.path}
                  style={{
                    borderRadius: 16,
                    background: "#fdfcf8",
                    boxShadow:
                      "inset 0 0 0 1px rgba(24, 42, 32, 0.065), 0 4px 14px -8px rgba(19, 36, 27, 0.08)",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      padding: "10px 12px",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      fontFamily: "var(--ex-font-mono)",
                      fontSize: 13,
                      fontWeight: 600,
                      color: "var(--ex-text)",
                    }}
                  >
                    <span
                      style={{
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {file.path}
                    </span>
                    <span style={{ fontSize: 12.5, color: "var(--ex-accent)", flexShrink: 0 }}>
                      +{file.additions} -{file.deletions}
                    </span>
                  </div>
                  <div data-mobile-slot="diff-mono" style={{ paddingBottom: 8 }}>
                    {file.lines.map((line) => (
                      <div
                        key={`${file.path}-${line.ln}-${line.kind}-${line.text}`}
                        data-mobile-slot="diff-line"
                        data-diff-kind={line.kind}
                      >
                        <span data-mobile-slot="diff-ln">{line.ln}</span>
                        <span>{line.text}</span>
                      </div>
                    ))}
                  </div>
                </section>
              ))}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  padding: "2px 6px",
                  fontSize: 13,
                  color: "var(--ex-text-muted)",
                }}
              >
                <CheckCircle size={15} weight="fill" style={{ color: "var(--ex-accent)" }} />
                <span>{gt("{count} 份变更已就绪审阅", { count: data.diffFiles.length })}</span>
              </div>
            </>
          ) : (
            <div data-mobile-slot="paper-card" style={{ margin: "12px 4px" }}>
              <div data-mobile-slot="title" style={{ marginBottom: 4 }}>
                {gt("当前会话暂无待审阅的代码变更")}
              </div>
              <div data-mobile-slot="body" style={{ fontSize: 14.5 }}>
                {gt("当助手发起文件写入或工作区存在未提交改动时，Diff 将显示在此处。")}
              </div>
            </div>
          )}
        </main>

        <div
          data-mobile-slot="safe-bottom"
          style={{
            position: "absolute",
            right: 16,
            bottom: 12,
            zIndex: 25,
          }}
        >
          <button
            type="button"
            onClick={onCloseOverlay}
            style={{
              minHeight: 48,
              padding: "0 18px",
              borderRadius: 16,
              border: "none",
              background: "var(--ex-accent)",
              color: "var(--ex-action-fg)",
              fontSize: 14.5,
              fontWeight: 600,
              display: "inline-flex",
              alignItems: "center",
              gap: 8,
              boxShadow: "0 10px 26px -8px rgba(19, 36, 27, 0.28)",
              cursor: "pointer",
            }}
          >
            <ArrowLeft size={16} weight="bold" />
            {gt("返回审批此变更")}
          </button>
        </div>
      </div>
    );
  }

  const isTyping = composerDraft.trim().length > 0 || composerDraft.includes("\n");
  const currentModel = data.models.find((m) => m.isCurrent) ?? data.models[0] ?? null;
  const activeEffort =
    effortOptions.find((item) => item.id === data.reasoningEffort) ?? effortOptions[2]!;
  const activeArtifact = data.artifacts[selectedArtifactIndex] ?? data.artifacts[0] ?? null;

  const resourceSummary =
    data.artifacts.length > 0
      ? gt("{count} 份产物 · {title}", {
          count: data.artifacts.length,
          title: data.artifacts[0]?.title ?? "",
        })
      : data.diffFiles.length > 0
        ? gt("{count} 份变更 · {path}", {
            count: data.diffFiles.length,
            path: data.diffFiles[0]?.path ?? "",
          })
        : gt("当前会话产物与变更");

  const screenTag =
    overlay === "island-expanded"
      ? "04-companion-island-expanded"
      : overlay === "model-picker"
        ? "05-model-picker-sheet"
        : overlay === "artifact-sheet"
          ? "06-artifact-sheet"
          : isTyping
            ? "03-chat-composer-typing"
            : "02-chat-composer-idle";

  return (
    <div data-mobile-slot="screen" data-stage="paper" data-mobile-screen={screenTag}>
      <div
        aria-hidden={overlay === "island-expanded" || undefined}
        style={
          overlay === "island-expanded"
            ? { visibility: "hidden", pointerEvents: "none" }
            : undefined
        }
      >
        <MobileCompanionIslandBar
          botName={botName}
          botAvatar={botAvatar}
          statusText={statusText}
          statusDot
          leftIcon="back"
          rightIcon="settings"
          onLeftClick={() => onSelectTab("inbox")}
          onIslandClick={() => onOpenOverlay("island-expanded")}
          onRightClick={() => onOpenOverlay("model-picker")}
        />
      </div>

      <main
        data-mobile-slot="scroll"
        style={{
          padding: "4px 18px 8px 18px",
          display: "flex",
          flexDirection: "column",
          gap: 12,
        }}
      >
        {data.timelineItems.length === 0 ? (
          <div data-mobile-slot="paper-card" style={{ marginTop: 12 }}>
            <div data-mobile-slot="title" style={{ marginBottom: 4 }}>
              {gt("与 {botName} 开始对话", { botName })}
            </div>
            <div data-mobile-slot="body" style={{ fontSize: 14.5 }}>
              {gt("输入指令即可开始协作，文件变更与审批请求将在此时间线中呈现。")}
            </div>
          </div>
        ) : (
          data.timelineItems.map((item) => {
            if (item.kind === "user") {
              return (
                <div key={item.id} style={{ display: "flex", justifyContent: "flex-end" }}>
                  <div
                    style={{
                      maxWidth: "82%",
                      padding: "11px 15px",
                      borderRadius: "18px 18px 4px 18px",
                      background: "color-mix(in srgb, var(--ex-rail) 78%, var(--ex-reading-paper))",
                      fontSize: 16,
                      lineHeight: 1.58,
                      color: "var(--ex-text)",
                    }}
                  >
                    {item.text}
                  </div>
                </div>
              );
            }

            if (item.kind === "worklog" && item.workRows && item.workRows.length > 0) {
              return (
                <WorkLogBlock key={item.id} layout="standalone">
                  <WorkLogList>
                    {item.workRows.map((row) => (
                      <WorkLogRow
                        key={row.id}
                        icon={
                          row.icon === "wrench" ? (
                            <Wrench size={14} weight="regular" />
                          ) : row.icon === "check" ? (
                            <CheckCircle
                              size={14}
                              weight="fill"
                              style={{ color: "var(--ex-accent)" }}
                            />
                          ) : (
                            <Clock size={14} weight="regular" />
                          )
                        }
                        label={<span style={{ fontSize: 13, lineHeight: 1.42 }}>{row.label}</span>}
                      />
                    ))}
                  </WorkLogList>
                </WorkLogBlock>
              );
            }

            if (item.kind === "approval" && item.approval) {
              const req = item.approval;
              return (
                <div key={item.id} data-request-kind="approval">
                  <div data-slot="timeline-request-surface">
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <span data-slot="timeline-runtime-request-title">{req.title}</span>
                      <span
                        data-slot="timeline-runtime-request-app"
                        style={{
                          padding: "2px 8px",
                          borderRadius: 999,
                          background: "rgba(33, 99, 78, 0.1)",
                          color: "var(--ex-accent)",
                          fontWeight: 500,
                        }}
                      >
                        {req.badge}
                      </span>
                    </div>
                    <div data-slot="timeline-runtime-request-detail">
                      <div
                        data-slot="timeline-runtime-request-command"
                        style={{ fontFamily: "var(--ex-font-mono)" }}
                      >
                        {req.command}
                      </div>
                    </div>
                    <div data-slot="timeline-runtime-request-actions">
                      <ApprovalChoices
                        request={{
                          options: [
                            { decision: "acceptForSession", label: gt("本次会话允许") },
                            { decision: "decline", label: gt("拒绝") },
                            { decision: "accept", label: gt("允许并继续") },
                          ],
                        }}
                        disabled={!req.canApprove}
                        onChoose={(decision) => onApproveDecision(req.id, decision)}
                      />
                    </div>
                  </div>
                </div>
              );
            }

            return (
              <p
                key={item.id}
                style={{
                  margin: 0,
                  fontSize: 16,
                  lineHeight: 1.62,
                  color: "var(--ex-text)",
                }}
              >
                {item.text}
              </p>
            );
          })
        )}
      </main>

      <MobilePureTextResourceBar
        text={resourceSummary}
        expanded={overlay === "artifact-sheet"}
        onClick={() =>
          overlay === "artifact-sheet" ? onCloseOverlay() : onOpenOverlay("artifact-sheet")
        }
      />

      <MobileDynamicComposer
        value={composerDraft}
        placeholder={gt("回复 {botName}...", { botName })}
        onChange={onChangeDraft}
        onSend={onSendMessage}
      />

      <MobileUnframedBottomNav
        activeTab="chat"
        activeBot={activeBot}
        hasPending={data.pendingCards.length > 0}
        onSelectTab={onSelectTab}
      />

      {/* Screen 04: Expanded Companion Island — avatar straddles top edge outside, approval card remains visible below */}
      {overlay === "island-expanded" ? (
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
              <div
                style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 2 }}
              >
                <div style={{ fontSize: 17, fontWeight: 600, color: "var(--ex-text)" }}>
                  {botName}
                </div>
                <div
                  style={{
                    fontSize: 13,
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
                    <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ex-text)" }}>
                      {currentModel.name}
                    </div>
                    <div style={{ fontSize: 12.5, color: "var(--ex-text-muted)" }}>
                      {gt("推理强度：{effort} · 切换模型", { effort: activeEffort.label })}
                    </div>
                  </div>
                </div>
                <span
                  style={{
                    fontSize: 13.5,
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
                        fontSize: 14.5,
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
                      fontSize: 12.5,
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
                        fontSize: 14.5,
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
                  <span style={{ fontSize: 12.5, color: "var(--ex-text-muted)", flexShrink: 0 }}>
                    {task.statusLabel}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}

      {/* Screen 05: Model Picker Bottom Sheet */}
      {overlay === "model-picker" ? (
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
                <div style={{ fontSize: 18, fontWeight: 600, color: "var(--ex-text)" }}>
                  {gt("选择模型与推理强度")}
                </div>
                <div style={{ fontSize: 13, color: "var(--ex-text-muted)", marginTop: 2 }}>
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
                      <div style={{ fontSize: 15.5, fontWeight: 600, color: "var(--ex-text)" }}>
                        {model.name}{" "}
                        <span
                          style={{
                            fontSize: 12.5,
                            fontWeight: 500,
                            color: model.isCurrent ? "var(--ex-accent)" : "var(--ex-text-muted)",
                          }}
                        >
                          · {model.isCurrent ? gt("当前") : model.tag}
                        </span>
                      </div>
                      <div style={{ fontSize: 13, color: "var(--ex-text-muted)", marginTop: 2 }}>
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
              <span style={{ fontSize: 14, fontWeight: 600, color: "var(--ex-text)" }}>
                {gt("推理强度")}
              </span>
              <span style={{ fontSize: 13, fontWeight: 500, color: "var(--ex-accent)" }}>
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
                      fontSize: 14,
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
      ) : null}

      {/* Screen 06: Artifact Bottom Sheet */}
      {overlay === "artifact-sheet" ? (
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
                        fontSize: 13.5,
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
                  fontSize: 13.5,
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
                      fontSize: 18,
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
                        fontSize: 15,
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
                        fontSize: 15,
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
      ) : null}
    </div>
  );
}
