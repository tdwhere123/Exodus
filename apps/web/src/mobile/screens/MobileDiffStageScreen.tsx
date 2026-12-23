import { ArrowLeft, CaretRight, CheckCircle } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import type { MobileOverlay, MobileWorkspaceViewData } from "../mobileState";

export function MobileDiffStageScreen({
  data,
  botName,
  botProject,
  onOpenOverlay,
  onCloseOverlay,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly botName: string;
  readonly botProject: string;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
}) {
  const gt = useGT();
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
          <div
            style={{ fontSize: "var(--ex-text-title)", fontWeight: 600, color: "var(--ex-text)" }}
          >
            {gt("变更审阅 · {count} 份文件", { count: data.diffFiles.length })}
          </div>
          <div
            style={{
              fontSize: "calc(var(--ex-text-caption) + 0.5px)",
              color: "var(--ex-text-muted)",
            }}
          >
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
                    fontSize: "var(--ex-text-ui)",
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
                  <span
                    style={{
                      fontSize: "calc(var(--ex-text-caption) + 0.5px)",
                      color: "var(--ex-accent)",
                      flexShrink: 0,
                    }}
                  >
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
                fontSize: "var(--ex-text-ui)",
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
            <div data-mobile-slot="body" style={{ fontSize: "var(--ex-text-body)" }}>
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
            fontSize: "var(--ex-text-body)",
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
