import { BotId, ConversationId, EnvironmentId, RunId } from "@exodus/contracts/protocol/identity";
import type { JSONContent } from "@tiptap/core";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import { WorkLogBlock, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import { AttachmentFilePreview } from "~/domains/files/preview-core/AttachmentFilePreview";
import { DiffPanel } from "~/domains/git/core/DiffPanel";
import type { DiffPanelContent } from "~/domains/git/core/diffPanelProps";
import { DiffStatLabel } from "~/domains/git/core/diff/DiffStatLabel";
import { diffFileTreeEntries } from "~/domains/git/core/diff/navigation/diffFileTree.logic";
import {
  buildFileDiffEntries,
  getRenderablePatch,
  resolveDiffThemeName,
  resolveFileDiffPath,
} from "~/lib/diffRendering";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { ChangedFilesCard } from "~/domains/git/core/diff/ChangedFilesTree";
import { FileTagChipContent } from "~/domains/interaction/controls/FileTagChip";
import { VoiceInputPill, VoiceWaveform } from "~/domains/interaction/controls/VoiceInputPill";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "~/domains/interaction/editor/ComposerPromptEditorTiptap";
import { serializeBotMention } from "~/domains/interaction/editor/doc/botMention";
import {
  createInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { useConversationDraft } from "~/domains/interaction/target/useInteractionTarget";
import { Button } from "~/ui/primitives/button";

import { DomainEnvironmentExhibit } from "./DomainEnvironmentExhibit";
import type { ExhibitRenderContext } from "./galleryRegistry";

const BOT_ID = BotId.make("gallery-bot");
const REVIEWER_ID = BotId.make("gallery-reviewer");
const ENVIRONMENT_ID = EnvironmentId.make("gallery-environment");
const RUN_ID = RunId.make("gallery-run");
const SAMPLE_PATH = "src/preview.ts";
const CHANGED_FILES = [
  { path: SAMPLE_PATH, kind: "modified", additions: 12, deletions: 3 },
  { path: "docs/preview.md", kind: "added", additions: 4, deletions: 0 },
];
const FILE_TOTALS = { count: 2, additions: 16, deletions: 3 };

type Appearance = "light" | "dark";
type ExhibitState = ExhibitRenderContext["state"];

const PREVIEW_TEXT = "export const preview = true;";
const PREVIEW_PATCH = `diff --git a/src/preview.ts b/src/preview.ts
--- a/src/preview.ts
+++ b/src/preview.ts
@@ -1 +1 @@
-export const preview = false;
+${PREVIEW_TEXT}
`;
const parsedPatch = getRenderablePatch(PREVIEW_PATCH, "gallery-preview");
const patchFiles = parsedPatch?.kind === "files" ? parsedPatch.files : [];
const previewTree = diffFileTreeEntries(patchFiles);
const previewFiles = buildFileDiffEntries(patchFiles);
const previewFile = new Blob(["## Preview notes\n\nReady for review."], { type: "text/markdown" });
const emptyPreviewFile = new Blob([], { type: "text/markdown" });
const pendingPreview = () => new Promise<null>(() => {});
const unavailablePreview = async () => {
  throw new Error("Preview file could not be read.");
};

function Crate({
  title,
  state,
  children,
  name,
}: {
  readonly title: string;
  readonly state: ExhibitRenderContext["state"];
  readonly children: ReactNode;
  readonly name: string;
}) {
  return (
    <section data-ex-domain-crate="" data-testid={`domain-crate-${name}`} data-state={state}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

function ConversationSample({
  appearance,
  state,
}: {
  readonly appearance: Appearance;
  readonly state: ExhibitState;
}) {
  const gt = useGT();
  const [checked, setChecked] = useState(false);
  const markdown = [
    `- [${checked ? "x" : " "}] ${gt("Review the preview")}`,
    "",
    `| ${gt("File")} | ${gt("Status")} |`,
    "| --- | --- |",
    `| \`${SAMPLE_PATH}\` | ${gt("Ready")} |`,
    "",
    "```ts",
    PREVIEW_TEXT,
    "```",
  ].join("\n");
  const ready = state === "normal" || state === "interactive";
  const step =
    state === "loading"
      ? gt("Preparing preview")
      : state === "error"
        ? gt("Preview generation failed")
        : state === "empty"
          ? gt("No recorded steps")
          : gt("Preview prepared");
  const title = gt("Preview document");
  const frameSource = `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><p>${title}</p>`,
  )}`;
  return (
    <>
      <ChatMarkdown
        text={ready ? markdown : state === "empty" ? "" : `**${step}**`}
        isStreaming={state === "loading"}
        cwd={undefined}
        theme={appearance}
        onTaskListChange={
          state === "interactive" ? ({ checked }) => setChecked(checked) : undefined
        }
      />
      <WorkLogBlock>
        <WorkLogRow label={step} />
      </WorkLogBlock>
      <ProposedPlanCard
        planMarkdown={state === "empty" ? "" : `- ${ready ? gt("Review the preview") : step}`}
        environmentId={ENVIRONMENT_ID}
        cwd={undefined}
        workspaceRoot={undefined}
        canWriteFiles={false}
      />
      <HtmlRenderFrame
        key={title}
        htmlRender={{ attachmentId: "gallery-preview", title, height: 95 }}
        src={ready ? frameSource : null}
        failed={state === "error"}
      />
    </>
  );
}

function DraftEditor({
  store,
  conversationId,
  label,
  state,
}: {
  readonly state: ExhibitState;
  readonly store: InteractionTargetStore;
  readonly conversationId: ConversationId;
  readonly label: string;
}) {
  const gt = useGT();
  const draft = useConversationDraft(conversationId, store);
  const [cursor, setCursor] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  const disabled = state === "loading" || state === "error";
  return (
    <div data-ex-domain-draft="" aria-busy={state === "loading"}>
      <ComposerPromptEditorTiptap
        ariaLabel={label}
        value={draft?.text ?? ""}
        richDoc={draft?.richDoc as JSONContent | undefined}
        cursor={cursor}
        richTextEnabled
        disabled={disabled}
        skills={[]}
        placeholder={
          state === "loading"
            ? gt("Loading draft…")
            : state === "error"
              ? gt("Draft unavailable")
              : label
        }
        editorRef={editorRef}
        onPaste={() => {}}
        onChange={(_text, nextCursor) => setCursor(nextCursor)}
        onRichDocChange={(text, richDoc) => store.setDraftText(conversationId, text, richDoc)}
      />
      <Button
        size="sm"
        variant="outline"
        disabled={disabled}
        onClick={() =>
          editorRef.current?.insertBotMention({ botId: REVIEWER_ID, label: gt("Reviewer") })
        }
      >
        <T>Insert Bot mention</T>
      </Button>
    </div>
  );
}

function createSampleDraftStorage() {
  const records = new Map<string, string>();
  return {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  };
}

function InteractionSample({
  state,
  locale,
  storage,
}: {
  readonly state: ExhibitState;
  readonly locale: ExhibitRenderContext["locale"];
  readonly storage: ReturnType<typeof createSampleDraftStorage>;
}) {
  const gt = useGT();
  const conversationId = ConversationId.make(`gallery-draft:${locale}:${state}`);
  const [store] = useState(() => {
    const draftStore = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    draftStore.setExplicitTarget({ conversationId }, "user-select");
    const ready = state === "normal" || state === "interactive";
    if (ready && !draftStore.getDraft(conversationId)) {
      draftStore.setDraftText(
        conversationId,
        serializeBotMention({ botId: BOT_ID, label: gt("Bot") }),
      );
    }
    return draftStore;
  });
  const [voiceActive, setVoiceActive] = useState(false);
  return (
    <>
      <DraftEditor
        state={state}
        store={store}
        conversationId={conversationId}
        label={gt("Primary draft")}
      />
      <DraftEditor
        state={state}
        store={store}
        conversationId={conversationId}
        label={gt("Mirrored draft")}
      />
      <div data-ex-gallery-action-row="">
        <span data-ex-domain-file="">
          <FileTagChipContent label={SAMPLE_PATH} />
        </span>
        <VoiceInputPill size="compact">
          <Button
            size="xs"
            variant="ghost"
            disabled={state === "loading" || state === "error"}
            aria-pressed={voiceActive}
            onClick={() => setVoiceActive(!voiceActive)}
          >
            <T>Simulate voice input</T>
          </Button>
          <VoiceWaveform level={voiceActive ? 0.75 : 0} />
        </VoiceInputPill>
      </div>
    </>
  );
}

function WorkspaceSample({
  appearance,
  state,
}: {
  readonly appearance: Appearance;
  readonly state: ExhibitState;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(state === "interactive");
  const [selected, setSelected] = useState<string | undefined>();
  const [collapsed, setCollapsed] = useState(false);
  const ready = state === "normal" || state === "interactive";
  const content: DiffPanelContent = ready
    ? {
        kind: "diff",
        codeView: {
          codeViewKey: "preview-diff",
          sectionId: "preview",
          sectionTitle: gt("Preview changes"),
          className: "h-full min-h-0 overflow-auto",
          files: previewFiles.map((file) => ({
            ...file,
            filePath: resolveFileDiffPath(file.fileDiff),
            collapsed,
          })),
          pendingFiles: [],
          options: {
            diffStyle: "unified",
            theme: resolveDiffThemeName(appearance),
            themeType: appearance,
          },
          renderHeaderFilenameSuffix: () => null,
          renderHeaderPrefix: () => null,
          onFileCollapsedChange: (_key, value) => setCollapsed(value),
        },
        fileTree: {
          resolvedTheme: appearance,
          entries: previewTree,
          selectedPath: selected ?? null,
          ariaLabel: gt("Preview change files"),
          onSelectFile: setSelected,
        },
        onOpenFile: setSelected,
        onToggleFile: () => setCollapsed(!collapsed),
      }
    : {
        kind: state,
        message:
          state === "loading"
            ? gt("Loading changes...")
            : state === "error"
              ? gt("Preview changes could not be loaded.")
              : gt("No net changes in this selection."),
      };
  const load = state === "loading" ? pendingPreview : state === "error" ? unavailablePreview : null;
  return (
    <>
      <div data-ex-domain-surface="">
        <DiffPanel
          scope={<span>{gt("Preview changes")}</span>}
          displayControls={ready && <DiffStatLabel additions={1} deletions={1} />}
          content={content}
        />
      </div>
      <div data-ex-domain-surface="">
        <AttachmentFilePreview
          name="preview.md"
          mimeType="text/markdown"
          sizeBytes={ready ? previewFile.size : 0}
          file={ready ? previewFile : state === "empty" ? emptyPreviewFile : null}
          source={load ? { load, download: load } : undefined}
          renderMarkdown={({ text, className }) => (
            <ChatMarkdown text={text} cwd={undefined} theme={appearance} className={className} />
          )}
          renderDocumentFrame={() => null}
          renderExpandedImage={() => null}
          renderMermaid={() => null}
        />
      </div>
      <ChangedFilesCard
        runId={RUN_ID}
        files={ready ? CHANGED_FILES : []}
        totals={ready ? FILE_TOTALS : { count: 0, additions: 0, deletions: 0 }}
        allDirectoriesExpanded={expanded}
        resolvedTheme={appearance}
        onToggleAllDirectories={() => setExpanded(!expanded)}
        onOpenTurnDiff={(_run, path) => setSelected(path)}
      />
      <div data-ex-domain-file="">
        <WorkspaceEntryIcon path={selected ?? SAMPLE_PATH} theme={appearance} />
        <span>{selected ?? SAMPLE_PATH}</span>
      </div>
    </>
  );
}

export default function DomainCratesExhibit({ state, theme, locale }: ExhibitRenderContext) {
  const gt = useGT();
  const appearance = theme === "dark" ? "dark" : "light";
  const [draftStorage] = useState(createSampleDraftStorage);
  return (
    <div data-ex-domain-crates="">
      <Crate name="conversation" title={gt("Conversation")} state={state}>
        <ConversationSample key={state} appearance={appearance} state={state} />
      </Crate>
      <Crate name="interaction" title={gt("Interaction")} state={state}>
        <InteractionSample
          key={`${locale}:${state}`}
          state={state}
          locale={locale}
          storage={draftStorage}
        />
      </Crate>
      <Crate name="workspace" title={gt("Git and files")} state={state}>
        <WorkspaceSample key={state} appearance={appearance} state={state} />
      </Crate>
      <Crate name="environment" title={gt("Environment")} state={state}>
        <DomainEnvironmentExhibit key={state} state={state} />
      </Crate>
    </div>
  );
}
