import { ArrowLeft, CaretRight, CheckCircle } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import type { MobileArtifactItem, MobileOverlay, MobileWorkspaceViewData } from "../mobileState";

export function MobileDiffStageScreen({
  data,
  botName,
  botProject,
  artifact,
  selectedArtifactOnly = false,
  onOpenOverlay,
  onCloseOverlay,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly botName: string;
  readonly botProject: string | null;
  readonly artifact?: MobileArtifactItem | null | undefined;
  readonly selectedArtifactOnly?: boolean | undefined;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
}) {
  const gt = useGT();
  const files = selectedArtifactOnly ? (artifact?.recordedDiff ?? []) : data.diffFiles;
  const totalAdd = files.reduce((acc, f) => acc + f.additions, 0);
  const totalDel = files.reduce((acc, f) => acc + f.deletions, 0);
  const subtitleParts = [botName, botProject, `+${totalAdd} -${totalDel}`].filter(Boolean);

  return (
    <div
      data-mobile-slot="screen"
      data-stage="paper"
      data-mobile-screen="07-diff-stage"
      data-artifact-id={artifact?.id}
      data-source-turn-item={artifact?.sourceTurnItemId}
    >
      <header data-mobile-part="header">
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("Back to conversation")}
          onClick={onCloseOverlay}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <ArrowLeft size={18} weight="regular" />
          </span>
        </button>
        <div data-mobile-part="header-title-stack">
          <div data-mobile-part="header-title">
            {gt("Review changes · Files: {count}", { count: files.length })}
          </div>
          <div data-mobile-part="header-subtitle">{subtitleParts.join(" · ")}</div>
        </div>
        <button
          type="button"
          data-mobile-slot="glass-circle-btn"
          aria-label={gt("View deliverables")}
          onClick={() => onOpenOverlay("artifact-sheet")}
        >
          <span data-mobile-slot="glass-circle-inner" data-slot="glass-icon-circle">
            <CaretRight size={17} weight="regular" />
          </span>
        </button>
      </header>

      <main data-mobile-slot="scroll" data-mobile-part="diff-scroll">
        {files.length > 0 ? (
          <>
            {files.map((file) => (
              <section key={file.path} data-mobile-part="diff-card">
                <div data-mobile-part="diff-card-header">
                  <span data-mobile-part="truncate">{file.path}</span>
                  <span data-mobile-part="diff-stats">
                    +{file.additions} -{file.deletions}
                  </span>
                </div>
                <div data-mobile-slot="diff-mono">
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
            <div data-mobile-part="diff-ready-row">
              <CheckCircle size={15} weight="fill" data-mobile-part="accent-icon" />
              <span>{gt("Changes ready for review: {count}", { count: files.length })}</span>
            </div>
          </>
        ) : (
          <div data-mobile-slot="paper-card" data-mobile-part="diff-empty-card">
            <div data-mobile-slot="title" data-mobile-part="mb-sm">
              {selectedArtifactOnly
                ? gt("The selected recorded change is unavailable.")
                : gt("No code changes to review in this conversation")}
            </div>
            <div data-mobile-slot="body" data-mobile-part="body-compact">
              {!selectedArtifactOnly &&
                gt(
                  "Diffs appear here when an assistant requests a file write or the workspace has uncommitted changes.",
                )}
            </div>
          </div>
        )}
      </main>

      <div data-mobile-slot="safe-bottom" data-mobile-part="diff-fab-wrap">
        <button type="button" data-mobile-part="diff-fab" onClick={onCloseOverlay}>
          <ArrowLeft size={16} weight="bold" />
          {gt("Back to conversation")}
        </button>
      </div>
    </div>
  );
}
