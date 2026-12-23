import { CheckCircle, Clock, Wrench } from "@phosphor-icons/react";
import { useState } from "react";
import type { ProviderApprovalDecision } from "@exodus/contracts/execution";
import { useGT } from "gt-react";

import { WorkLogBlock, WorkLogList, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import { ApprovalChoices } from "~/domains/interaction/approval/ApprovalPrompt";
import {
  MobileCompanionIslandBar,
  MobileDynamicComposer,
  MobilePureTextResourceBar,
  MobileUnframedBottomNav,
} from "../mobileComponents";
import {
  MobileArtifactSheet,
  MobileExpandedIslandOverlay,
  MobileModelPickerSheet,
} from "./MobileChatOverlays";
import { MobileDiffStageScreen } from "./MobileDiffStageScreen";
import type {
  MobileAutomationGrantOption,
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
  readonly onApproveDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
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
    return (
      <MobileDiffStageScreen
        data={data}
        botName={botName}
        botProject={botProject}
        onOpenOverlay={onOpenOverlay}
        onCloseOverlay={onCloseOverlay}
      />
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
            <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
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
                      fontSize: "var(--ex-text-title)",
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
                        label={
                          <span style={{ fontSize: "var(--ex-text-ui)", lineHeight: 1.42 }}>
                            {row.label}
                          </span>
                        }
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
                      {req.automationGrants !== undefined ? (
                        <MobileAutomationApprovalControls
                          requestId={req.id}
                          grants={req.automationGrants}
                          canDeny={req.canDeny ?? true}
                          onDecision={onApproveDecision}
                        />
                      ) : (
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
                      )}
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
                  fontSize: "var(--ex-text-title)",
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
        <MobileExpandedIslandOverlay
          data={data}
          botName={botName}
          botAvatar={botAvatar}
          botProject={botProject}
          statusText={statusText}
          currentModel={currentModel}
          activeEffortLabel={activeEffort.label}
          onSelectTab={onSelectTab}
          onOpenOverlay={onOpenOverlay}
          onCloseOverlay={onCloseOverlay}
          onSelectBot={onSelectBot}
        />
      ) : null}

      {overlay === "model-picker" ? (
        <MobileModelPickerSheet
          data={data}
          botName={botName}
          botProject={botProject}
          effortOptions={effortOptions}
          activeEffort={activeEffort}
          onCloseOverlay={onCloseOverlay}
          onSelectModel={onSelectModel}
          onSelectEffort={onSelectEffort}
        />
      ) : null}

      {overlay === "artifact-sheet" ? (
        <MobileArtifactSheet
          data={data}
          botName={botName}
          selectedArtifactIndex={selectedArtifactIndex}
          activeArtifact={activeArtifact}
          composerDraft={composerDraft}
          onSelectArtifact={onSelectArtifact}
          onOpenOverlay={onOpenOverlay}
          onCloseOverlay={onCloseOverlay}
          onChangeDraft={onChangeDraft}
          onSendMessage={onSendMessage}
        />
      ) : null}
    </div>
  );
}

function MobileAutomationApprovalControls({
  requestId,
  grants,
  canDeny,
  onDecision,
}: {
  readonly requestId: string;
  readonly grants: readonly MobileAutomationGrantOption[];
  readonly canDeny: boolean;
  readonly onDecision: (
    requestId: string,
    decision: ProviderApprovalDecision,
    selectedGrant?: MobileAutomationGrantOption,
  ) => void;
}) {
  const gt = useGT();
  const [selectedId, setSelectedId] = useState("");
  const grant =
    grants.length === 1 ? grants[0] : grants.find((candidate) => candidate.grantId === selectedId);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8, width: "100%" }}>
      {grants.length > 1 ? (
        <select
          aria-label={gt("自动化授权")}
          value={selectedId}
          onChange={(event) => setSelectedId(event.currentTarget.value)}
          style={{
            width: "100%",
            padding: "8px 10px",
            borderRadius: 10,
            border: "1px solid var(--ex-border)",
            background: "var(--ex-reading-paper)",
            color: "var(--ex-text)",
            fontSize: "var(--ex-text-ui)",
          }}
        >
          <option value="">{gt("选择自动化授权")}</option>
          {grants.map((candidate) => (
            <option key={candidate.grantId} value={candidate.grantId}>
              {candidate.grantId}
            </option>
          ))}
        </select>
      ) : null}
      {grants.length === 0 ? (
        <div style={{ fontSize: "var(--ex-text-ui)", color: "var(--ex-text-muted)" }}>
          {gt("需要自动化授权才能批准此提议")}
        </div>
      ) : null}
      <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", flexWrap: "wrap" }}>
        {canDeny ? (
          <button
            type="button"
            data-mobile-slot="text-action"
            onClick={() => onDecision(requestId, "decline")}
          >
            {gt("拒绝")}
          </button>
        ) : null}
        <button
          type="button"
          data-mobile-slot="text-action"
          data-primary="true"
          disabled={!grant}
          onClick={() => {
            if (grant) onDecision(requestId, "accept", grant);
          }}
        >
          {gt("允许并继续")}
        </button>
      </div>
    </div>
  );
}
