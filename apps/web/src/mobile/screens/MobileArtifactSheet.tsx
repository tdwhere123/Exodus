import { FileText } from "@phosphor-icons/react";
import { useGT } from "gt-react";

import { MobileDynamicComposer } from "../components/MobileComposerChrome";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";
import type {
  MobileArtifactItem,
  MobileComposerSendPhase,
  MobileOverlay,
  MobileWorkspaceViewData,
} from "../mobileState";

export function MobileArtifactSheet({
  data,
  controls,
  targetName,
  selectedArtifactIndex,
  activeArtifact,
  composerDraft,
  sendPhase,
  sendErrorReason,
  canSend,
  canRetryUnknown,
  onSelectArtifact,
  onOpenOverlay,
  onCloseOverlay,
  onChangeDraft,
  onSendMessage,
  onRetryUnknown,
  onDismissRecovery,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly controls?: MobileWorkspaceActions["composerControls"];
  readonly targetName: string;
  readonly selectedArtifactIndex: number;
  readonly activeArtifact: MobileArtifactItem | null;
  readonly composerDraft: string;
  readonly sendPhase?: MobileComposerSendPhase | undefined;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend?: boolean | undefined;
  readonly canRetryUnknown?: boolean | undefined;
  readonly onSelectArtifact: (index: number) => void;
  readonly onOpenOverlay: (overlay: Exclude<MobileOverlay, null>) => void;
  readonly onCloseOverlay: () => void;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
  readonly onRetryUnknown?: (() => void) | undefined;
  readonly onDismissRecovery?: (() => void) | undefined;
}) {
  const gt = useGT();
  return (
    <div
      role="dialog"
      aria-label={gt("产物预览")}
      data-mobile-part="backdrop-bottom"
      onClick={onCloseOverlay}
    >
      <div
        data-mobile-slot="sheet-surface"
        data-mobile-part="artifact-sheet-body"
        onClick={(event) => event.stopPropagation()}
      >
        <div data-mobile-part="sheet-handle" />

        <div data-mobile-part="artifact-tabs-row">
          <div data-mobile-part="artifact-tabs">
            {data.artifacts.map((artifact, idx) => {
              const selected = idx === selectedArtifactIndex;
              return (
                <button
                  key={artifact.id}
                  type="button"
                  data-mobile-part="artifact-tab"
                  data-selected={selected}
                  onClick={() => onSelectArtifact(idx)}
                >
                  {selected ? <FileText size={14} /> : null}
                  {artifact.title}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            data-mobile-part="artifact-fullscreen-btn"
            onClick={() => onOpenOverlay("diff-stage")}
          >
            {gt("全屏")}
          </button>
        </div>

        <div data-mobile-slot="scroll" data-mobile-part="artifact-scroll">
          {activeArtifact ? (
            <>
              <h2 data-mobile-part="artifact-heading">{activeArtifact.heading}</h2>
              {activeArtifact.paragraphs.map((paragraph) => (
                <p key={paragraph} data-mobile-part="artifact-paragraph">
                  {paragraph}
                </p>
              ))}
              {activeArtifact.bullets.length > 0 ? (
                <ul data-mobile-part="artifact-bullets">
                  {activeArtifact.bullets.map((bullet) => (
                    <li key={bullet} data-mobile-part="artifact-bullet-item">
                      {bullet}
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
          key={controls?.scope}
          controls={controls}
          value={composerDraft}
          placeholder={gt("继续向 {botName} 补充修改...", { botName: targetName })}
          sendPhase={sendPhase}
          sendErrorReason={sendErrorReason}
          canSend={canSend}
          canRetryUnknown={canRetryUnknown}
          onChange={onChangeDraft}
          onSend={onSendMessage}
          onRetryUnknown={onRetryUnknown}
          onDismissRecovery={onDismissRecovery}
        />
      </div>
    </div>
  );
}
