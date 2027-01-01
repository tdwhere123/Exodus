import { FileText } from "@phosphor-icons/react";
import { useGT } from "gt-react";
import { useState } from "react";
import { AuthFilesystemReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import { useEnvironmentScope } from "~/environments/access";
import { projectEnvironment } from "~/environments/workspace/projects";
import { useAtomCommand } from "~/rpc/atomHooks";
import { useExactDelivery } from "~/domains/files/explorer/FilesResourceView";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";

import { MobileDynamicComposer } from "../components/MobileComposerChrome";
import { MobileBottomSheetShell } from "../components/MobileMotion";
import type { MobileWorkspaceActions } from "../useMobileWorkspaceData";
import type {
  MobileArtifactItem,
  MobileComposerSendPhase,
  MobileWorkspaceViewData,
} from "../mobileState";

/** A source reference is not proof of retained delivery. Ask the real reader only on selection. */
function ExactArtifactText({
  data,
  artifact,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly artifact: MobileArtifactItem;
}) {
  const gt = useGT();
  const environmentId = data.environmentId ?? null;
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canReadConversation = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const read = useAtomCommand(projectEnvironment.workbenchDocuments, { reportFailure: false });
  const [open, setOpen] = useState(false);
  const allowed =
    environmentId !== null &&
    data.hostConnectionState === "connected" &&
    canRead &&
    canReadConversation;
  const delivery = useExactDelivery(
    open && allowed ? (artifact.sourceRef ?? null) : null,
    async (input) => {
      if (!allowed || environmentId === null || input.action !== "delivery") return null;
      const result = await read({ environmentId, input });
      return result._tag === "Success" ? result.value : null;
    },
  );
  if (!allowed || !artifact.sourceRef) return null;
  return (
    <section data-mobile-part="exact-artifact-text">
      <button
        type="button"
        data-mobile-slot="text-action"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        {gt("Check delivered version")}
      </button>
      {open &&
        (delivery === undefined ? (
          <p role="status">{gt("Loading…")}</p>
        ) : delivery === null ? (
          <p role="status">{gt("The original message revision is unavailable.")}</p>
        ) : (
          <>
            <p data-mobile-slot="meta" data-delivered-digest={delivery.digest}>
              {gt("Delivered text · {digest}", { digest: delivery.digest.slice(0, 12) })}
            </p>
            <pre className="whitespace-pre-wrap break-words" data-slot="delivered-text">
              {delivery.contents}
            </pre>
          </>
        ))}
    </section>
  );
}

export function MobileArtifactSheet({
  data,
  controls,
  targetName,
  activeArtifact,
  composerDraft,
  sendPhase,
  sendErrorReason,
  canSend,
  canRetryUnknown,
  onSelectArtifact,
  onOpenArtifactDiff,
  onCloseOverlay,
  onChangeDraft,
  onSendMessage,
  onRetryUnknown,
  onDismissRecovery,
}: {
  readonly data: MobileWorkspaceViewData;
  readonly controls?: MobileWorkspaceActions["composerControls"];
  readonly targetName: string;
  readonly activeArtifact: MobileArtifactItem | null;
  readonly composerDraft: string;
  readonly sendPhase?: MobileComposerSendPhase | undefined;
  readonly sendErrorReason?: string | null | undefined;
  readonly canSend?: boolean | undefined;
  readonly canRetryUnknown?: boolean | undefined;
  readonly onSelectArtifact: (artifactId: string) => void;
  readonly onOpenArtifactDiff: (artifact: MobileArtifactItem) => void;
  readonly onCloseOverlay: () => void;
  readonly onChangeDraft: (draft: string) => void;
  readonly onSendMessage: () => void;
  readonly onRetryUnknown?: (() => void) | undefined;
  readonly onDismissRecovery?: (() => void) | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  return (
    <MobileBottomSheetShell
      label={gt("Deliverable preview")}
      surfacePart={expanded ? "artifact-sheet-body artifact-sheet-full" : "artifact-sheet-body"}
      onClose={onCloseOverlay}
    >
      <div data-mobile-part="artifact-tabs-row">
        <div data-mobile-part="artifact-tabs">
          {data.artifacts.map((artifact) => {
            const selected = artifact.id === activeArtifact?.id;
            return (
              <button
                key={artifact.id}
                type="button"
                data-mobile-part="artifact-tab"
                data-selected={selected}
                onClick={() => onSelectArtifact(artifact.id)}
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
          disabled={!activeArtifact}
          aria-pressed={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? gt("Collapse") : gt("Fullscreen")}
        </button>
      </div>

      {data.artifactHistory && (
        <div
          className="flex flex-wrap items-center gap-2 px-3 py-1"
          data-mobile-slot="meta"
          aria-busy={
            data.artifactHistory.phase === "loading" ||
            data.artifactHistory.phase === "loading_more"
          }
        >
          <span>{gt("Loaded {count} artifacts", { count: data.artifacts.length })}</span>
          {data.artifactHistory.phase === "loading" && (
            <span role="status">{gt("Loading work results…")}</span>
          )}
          {data.artifactHistory.phase === "loading_more" && (
            <span role="status">{gt("Loading more work results…")}</span>
          )}
          {data.artifactHistory.phase === "error" && (
            <>
              <span role="status">{gt("Unable to load work results.")}</span>
              {data.artifactHistory.canRetry && (
                <button
                  type="button"
                  data-mobile-slot="text-action"
                  onClick={data.artifactHistory.retry}
                >
                  {gt("Retry")}
                </button>
              )}
            </>
          )}
          {data.artifactHistory.phase === "ready" && data.artifactHistory.hasMore && (
            <button
              type="button"
              data-mobile-slot="text-action"
              onClick={data.artifactHistory.loadMore}
            >
              {gt("Load more work results")}
            </button>
          )}
        </div>
      )}
      <div data-mobile-slot="scroll" data-mobile-part="artifact-scroll">
        {activeArtifact ? (
          <>
            <h2 data-mobile-part="artifact-heading">{activeArtifact.heading}</h2>
            {activeArtifact.sourceRef ? (
              <p
                data-mobile-slot="meta"
                data-source-id={activeArtifact.sourceRef.sourceId}
                data-source-revision={activeArtifact.sourceRef.revision}
              >
                {gt("Source {id} · revision {revision}", {
                  id: activeArtifact.sourceRef.sourceId,
                  revision: activeArtifact.sourceRef.revision,
                })}
              </p>
            ) : null}
            {activeArtifact.content &&
              activeArtifact.sourceTurnItemId &&
              activeArtifact.id.startsWith("file:") && (
                <p data-mobile-slot="meta">{gt("Recorded edit text, not the complete file.")}</p>
              )}
            {activeArtifact.sourceRef && !activeArtifact.content ? (
              <p data-mobile-slot="meta">
                {gt("This is a source summary, not the original file contents.")}
              </p>
            ) : null}
            {activeArtifact.sourceRef && (
              <ExactArtifactText
                key={JSON.stringify([
                  data.environmentId,
                  activeArtifact.sourceRef.sourceId,
                  activeArtifact.sourceRef.revision,
                ])}
                data={data}
                artifact={activeArtifact}
              />
            )}
            {activeArtifact.recordedDiff?.length ? (
              <button
                type="button"
                data-mobile-slot="text-action"
                onClick={() => onOpenArtifactDiff(activeArtifact)}
              >
                {gt("View this artifact's recorded changes")}
              </button>
            ) : null}
            {expanded && activeArtifact.content ? (
              <ChatMarkdown text={activeArtifact.content} cwd={undefined} />
            ) : (
              <>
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
            )}
          </>
        ) : (
          <div data-mobile-slot="body">
            {data.artifactHistory
              ? data.artifacts.length > 0
                ? gt("The selected artifact is not in the loaded results.")
                : gt("No artifact in the loaded results.")
              : gt("No previewable deliverables in this conversation.")}
          </div>
        )}
      </div>

      <MobileDynamicComposer
        key={controls?.scope}
        controls={controls}
        value={composerDraft}
        placeholder={gt("Ask {botName} for further revisions...", { botName: targetName })}
        sendPhase={sendPhase}
        sendErrorReason={sendErrorReason}
        canSend={canSend}
        canRetryUnknown={canRetryUnknown}
        onChange={onChangeDraft}
        onSend={onSendMessage}
        onRetryUnknown={onRetryUnknown}
        onDismissRecovery={onDismissRecovery}
      />
    </MobileBottomSheetShell>
  );
}
