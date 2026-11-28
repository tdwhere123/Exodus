import { T } from "gt-react";

import { cn } from "~/ui/cn";

import { DiffCodeView } from "./diff/DiffCodeView";
import { DiffPanelLoadingState } from "./diff/DiffPanelLoadingState";
import { DiffFileTree } from "./diff/navigation/DiffFileTree";
import { getDiffHeaderClickAction } from "./diff/navigation/diffHeaderClick";
import type { DiffPanelContent, DiffPanelProps } from "./diffPanelProps";

function DiffContent({ content }: { content: DiffPanelContent }) {
  if (content.kind === "loading") return <DiffPanelLoadingState label={content.message} />;
  if (content.kind === "empty" || content.kind === "error") {
    return (
      <p
        role={content.kind === "error" ? "alert" : undefined}
        className={cn(
          "m-auto p-3 text-center text-xs",
          content.kind === "error" ? "text-(--ex-error)" : "text-(color:--ex-text-muted)",
        )}
      >
        {content.message}
      </p>
    );
  }
  if (content.kind === "diff") {
    const tree = content.fileTree ? <DiffFileTree {...content.fileTree} /> : null;
    return (
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div
          className="min-h-0 min-w-0 flex-1"
          onClickCapture={(event) => {
            const action = getDiffHeaderClickAction(event.nativeEvent);
            if (action?.type === "open") content.onOpenFile?.(action.filePath);
            if (action?.type === "toggle") content.onToggleFile?.(action.fileKey);
          }}
          onContextMenuCapture={(event) => {
            const title = event.nativeEvent
              .composedPath()
              .find(
                (node): node is HTMLElement =>
                  node instanceof HTMLElement && node.hasAttribute("data-title"),
              );
            const path = title?.textContent?.trim();
            if (path && content.onFileContextMenu) {
              event.preventDefault();
              content.onFileContextMenu(path, event);
            }
          }}
        >
          {content.renderCodeView ? (
            content.renderCodeView(content.codeView)
          ) : (
            <DiffCodeView key={content.codeView.codeViewKey} {...content.codeView} />
          )}
        </div>
        {tree && (content.renderFileTree?.(tree) ?? tree)}
      </div>
    );
  }

  const codeClass = cn(
    "overflow-auto font-mono text-2xs",
    content.wordWrap && "whitespace-pre-wrap wrap-break-word",
  );
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-auto p-3 text-xs">
      {content.kind === "raw" ? (
        <>
          <p className="text-(color:--ex-text-muted)">{content.reason}</p>
          <pre className={codeClass}>{content.text}</pre>
        </>
      ) : (
        <>
          <p className="text-(color:--ex-text-muted)">
            <T>The provider recorded file content without a diff.</T>
          </p>
          {content.files.map(({ label, text }) => (
            <div key={label}>
              <p className="text-(color:--ex-text-muted)">{label}</p>
              <pre className={codeClass}>{text || <T>Empty content.</T>}</pre>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function DiffPanel({
  scope,
  displayControls,
  content,
  notices,
  renderShell,
}: DiffPanelProps) {
  const header = (
    <>
      {scope}
      {displayControls}
    </>
  );
  const body = (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-(--ex-canvas)">
      {notices?.map((notice) => (
        <p
          key={notice}
          className="shrink-0 border-b border-(--ex-border) bg-(--ex-surface-subtle) px-3 py-1.5 text-2xs text-(color:--ex-text-muted)"
        >
          {notice}
        </p>
      ))}
      <DiffContent content={content} />
    </div>
  );
  return renderShell ? (
    renderShell(header, body)
  ) : (
    <div className="flex h-full min-w-0 flex-col bg-(--ex-canvas)">
      <div className="@container/diff-header flex h-10 shrink-0 items-center gap-2 border-b border-(--ex-border) px-3">
        {header}
      </div>
      {body}
    </div>
  );
}
