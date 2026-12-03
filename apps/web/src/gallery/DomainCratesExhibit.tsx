import type { SecretRequestItem } from "@exodus/client-runtime/access";
import type { LinkableMachine, LinkRequestItem } from "@exodus/client-runtime/host/connection";
import {
  BotId,
  ConversationId,
  EnvironmentId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import type { JSONContent } from "@tiptap/core";
import * as DateTime from "effect/DateTime";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { TurnChangeCapsule } from "~/domains/conversation/handoff/TurnChangeCapsule";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import { WorkLogBlock, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import { TimelineLinkRequestCard } from "~/domains/conversation/timeline/requests/TimelineLinkRequestCard";
import { TimelineSecretRequestCard } from "~/domains/conversation/timeline/requests/TimelineSecretRequestCard";
import { AttachmentFilePreview } from "~/domains/files/preview-core/AttachmentFilePreview";
import { WorkspaceEntryIcon } from "~/domains/files/preview-core/WorkspaceEntryIcon";
import { DiffSurface } from "~/domains/git/diff-surface/DiffSurface";
import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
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
const GALLERY_THREAD_ID = ThreadId.make("gallery-thread");
const GALLERY_RUN_ID = RunId.make("gallery-run");
const GALLERY_TIMESTAMP = DateTime.makeUnsafe("2026-01-01T10:00:00.000Z");
const SAMPLE_PATH = "src/preview.ts";
const CHANGED_FILES = [
  { path: SAMPLE_PATH, additions: 12, deletions: 3 },
  { path: "docs/preview.md", additions: 4, deletions: 0 },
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
const PREVIEW_DIFF_FILES: ReadonlyArray<DiffSurfaceFile> = [
  {
    id: SAMPLE_PATH,
    path: SAMPLE_PATH,
    status: "modified",
    additions: 1,
    deletions: 1,
    patch: PREVIEW_PATCH,
  },
];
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

function sampleTurnItemBase(id: string, ordinal: number, waiting: boolean) {
  return {
    id: TurnItemId.make(id),
    threadId: GALLERY_THREAD_ID,
    runId: GALLERY_RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal,
    status: waiting ? ("waiting" as const) : ("completed" as const),
    title: null,
    startedAt: GALLERY_TIMESTAMP,
    completedAt: waiting ? null : GALLERY_TIMESTAMP,
    updatedAt: GALLERY_TIMESTAMP,
  };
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
  const [secretStatus, setSecretStatus] = useState<"pending" | "saved" | "declined">("pending");
  const [linkStatus, setLinkStatus] = useState<"pending" | "linked" | "declined">("pending");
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
  const effectiveSecretStatus: SecretRequestItem["secretStatus"] =
    state === "normal"
      ? "saved"
      : state === "empty"
        ? "cancelled"
        : state === "interactive"
          ? secretStatus
          : "pending";
  const secretItem: SecretRequestItem = {
    ...sampleTurnItemBase("gallery-secret", 1, effectiveSecretStatus === "pending"),
    type: "secret_request",
    label: gt("Webhook signing secret"),
    reason: gt("Verify webhook signatures during local replay."),
    url: "https://dashboard.stripe.com/webhooks",
    secretStatus: effectiveSecretStatus,
  };
  const machineLabel = gt("Studio laptop");
  const machines: ReadonlyArray<LinkableMachine> = [
    {
      environmentId: EnvironmentId.make("gallery-macbook"),
      label: machineLabel,
      machine: "laptop",
      connected: true,
      connectOnly: false,
      linked: false,
      urls: ["https://macbook.tailnet.ts.net"],
    },
  ];
  const effectiveLinkStatus: LinkRequestItem["linkStatus"] =
    state === "normal"
      ? "linked"
      : state === "error"
        ? "failed"
        : state === "interactive"
          ? linkStatus
          : "pending";
  const linkItem: LinkRequestItem = {
    ...sampleTurnItemBase("gallery-link", 2, effectiveLinkStatus === "pending"),
    type: "link_request",
    reason: gt("Run integration checks on a paired machine."),
    hint: "laptop",
    linkStatus: effectiveLinkStatus,
    ...(effectiveLinkStatus === "linked"
      ? {
          linkedLabel: machineLabel,
          linkedAccess: "approval-required" as const,
        }
      : effectiveLinkStatus === "failed"
        ? {
            failure: gt("Pairing code expired."),
          }
        : {}),
  };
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
      <TimelineSecretRequestCard
        item={secretItem}
        visibility={state === "loading" ? "inherited" : "local"}
        initialError={state === "error" ? gt("Unable to save secret. Try again.") : null}
        onAnswer={
          state === "interactive"
            ? (reply) => {
                setSecretStatus(reply.type === "decline" ? "declined" : "saved");
                return { ok: true };
              }
            : state === "error"
              ? () => ({ ok: false, failure: undefined })
              : undefined
        }
      />
      <TimelineLinkRequestCard
        item={linkItem}
        visibility={state === "loading" ? "inherited" : "local"}
        linkedEnvironmentsOffered={state !== "empty"}
        machines={machines}
        onMintPairingCode={
          state === "interactive"
            ? async () => ({ ok: true, credential: "gallery-pairing-code" })
            : undefined
        }
        onAnswer={
          state === "interactive"
            ? (input) => {
                setLinkStatus("decline" in input && input.decline ? "declined" : "linked");
                return { ok: true };
              }
            : undefined
        }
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
        variant="secondary"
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
  const [selected, setSelected] = useState<string | undefined>();
  const ready = state === "normal" || state === "interactive";
  const load = state === "loading" ? pendingPreview : state === "error" ? unavailablePreview : null;
  return (
    <>
      <div data-ex-domain-surface="">
        <DiffSurface
          navigation="rail"
          appearance={appearance}
          files={ready ? PREVIEW_DIFF_FILES : []}
          loading={state === "loading"}
          error={state === "error" ? gt("Preview changes could not be loaded.") : null}
          emptyDescription={gt("No net changes in this selection.")}
          selectedFileId={selected}
          onSelectFile={setSelected}
          onOpenFile={(file) => setSelected(file.path)}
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
      <TurnChangeCapsule
        fileCount={ready ? FILE_TOTALS.count : 0}
        additions={FILE_TOTALS.additions}
        deletions={FILE_TOTALS.deletions}
        files={ready ? CHANGED_FILES : []}
        onOpenDiff={(path) => {
          if (path) setSelected(path);
        }}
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
