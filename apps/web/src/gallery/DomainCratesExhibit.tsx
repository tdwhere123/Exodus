import { BotId, ConversationId, EnvironmentId, RunId } from "@exodus/contracts/protocol/identity";
import { DeviceHostId, DeviceId } from "@exodus/contracts/workspace";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { HtmlRenderFrame } from "~/domains/conversation/html-frame/HtmlRenderFrame";
import ChatMarkdown from "~/domains/conversation/markdown/blocks/ChatMarkdown";
import { ProposedPlanCard } from "~/domains/conversation/rows/ProposedPlanCard";
import { WorkLogBlock, WorkLogRow } from "~/domains/conversation/rows/WorkLog";
import { DeviceContainerView } from "~/domains/environment/device/DeviceContainerView";
import { PreviewContainerView } from "~/domains/environment/preview/PreviewContainerView";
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
import type { InteractionTarget } from "~/domains/interaction/target/interactionTargetTypes";
import { useConversationDraft } from "~/domains/interaction/target/useInteractionTarget";
import { Button } from "~/ui/primitives/button";

import type { ExhibitRenderContext } from "./galleryRegistry";

const DRAFT_TARGET: InteractionTarget = {
  conversationId: ConversationId.make("gallery-conversation"),
};
const BOT_ID = BotId.make("gallery-bot");
const ENVIRONMENT_ID = EnvironmentId.make("gallery-environment");
const RUN_ID = RunId.make("gallery-run");
const DEVICE_RESOURCE = {
  kind: "device",
  hostId: DeviceHostId.make("gallery-host"),
  deviceId: DeviceId.make("gallery-device"),
} as const;
const PREVIEW_RESOURCE = { kind: "preview", sessionId: "gallery-preview" } as const;
const SAMPLE_PATH = "src/preview.ts";
const CHANGED_FILES = [
  { path: SAMPLE_PATH, kind: "modified", additions: 12, deletions: 3 },
  { path: "docs/preview.md", kind: "added", additions: 4, deletions: 0 },
];
const FILE_TOTALS = { count: 2, additions: 16, deletions: 3 };

type Appearance = "light" | "dark";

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
      {state === "loading" ? (
        <div role="status">
          <T>Loading sample…</T>
        </div>
      ) : state === "empty" ? (
        <div>
          <T>No sample data.</T>
        </div>
      ) : state === "error" ? (
        <div role="alert">
          <T>Sample could not load.</T>
        </div>
      ) : (
        children
      )}
    </section>
  );
}

function ConversationSample({ appearance }: { readonly appearance: Appearance }) {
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
    "export const preview = true;",
    "```",
  ].join("\n");
  const title = gt("Preview document");
  const frameSource = `data:text/html;charset=utf-8,${encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'"><p>${title}</p>`,
  )}`;
  return (
    <>
      <ChatMarkdown
        text={markdown}
        cwd={undefined}
        theme={appearance}
        onTaskListChange={({ checked }) => setChecked(checked)}
      />
      <WorkLogBlock>
        <WorkLogRow label={<T>Preview prepared</T>} />
      </WorkLogBlock>
      <ProposedPlanCard
        planMarkdown={`- ${gt("Review the preview")}`}
        environmentId={ENVIRONMENT_ID}
        cwd={undefined}
        workspaceRoot={undefined}
        canWriteFiles={false}
      />
      <HtmlRenderFrame
        key={title}
        htmlRender={{ attachmentId: "gallery-preview", title, height: 95 }}
        src={frameSource}
      />
    </>
  );
}

function DraftEditor({
  store,
  label,
}: {
  readonly store: InteractionTargetStore;
  readonly label: string;
}) {
  const gt = useGT();
  const { conversationId } = DRAFT_TARGET;
  const draft = useConversationDraft(conversationId, store);
  const [cursor, setCursor] = useState(0);
  const editorRef = useRef<ComposerPromptEditorHandle>(null);
  return (
    <div data-ex-domain-draft="">
      <ComposerPromptEditorTiptap
        ariaLabel={label}
        value={draft?.text ?? ""}
        cursor={cursor}
        richTextEnabled
        disabled={false}
        skills={[]}
        placeholder={label}
        editorRef={editorRef}
        onPaste={() => {}}
        onChange={(text, nextCursor, _expandedCursor, _adjacent, _context, textChanged) => {
          setCursor(nextCursor);
          if (textChanged) store.setDraftText(conversationId, text);
        }}
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => editorRef.current?.insertBotMention({ botId: BOT_ID, label: gt("Bot") })}
      >
        <T>Insert Bot mention</T>
      </Button>
    </div>
  );
}

function InteractionSample() {
  const gt = useGT();
  const [store] = useState(() => {
    const draftStore = createInteractionTargetStore({ storage: null });
    draftStore.setExplicitTarget(DRAFT_TARGET, "user-select");
    draftStore.setDraftText(
      DRAFT_TARGET.conversationId,
      serializeBotMention({ botId: BOT_ID, label: gt("Bot") }),
    );
    return draftStore;
  });
  const [voiceActive, setVoiceActive] = useState(false);
  return (
    <>
      <DraftEditor store={store} label={gt("Primary draft")} />
      <DraftEditor store={store} label={gt("Mirrored draft")} />
      <div data-ex-gallery-action-row="">
        <span data-ex-domain-file="">
          <FileTagChipContent label={SAMPLE_PATH} />
        </span>
        <VoiceInputPill size="compact">
          <Button
            size="xs"
            variant="ghost"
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
  interactive,
}: {
  readonly appearance: Appearance;
  readonly interactive: boolean;
}) {
  const [expanded, setExpanded] = useState(interactive);
  const [selected, setSelected] = useState<string | undefined>();
  return (
    <>
      <ChangedFilesCard
        runId={RUN_ID}
        files={CHANGED_FILES}
        totals={FILE_TOTALS}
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

function EnvironmentSample() {
  const [previewVisible, setPreviewVisible] = useState(true);
  const [deviceState, setDeviceState] = useState<"docked" | "floating" | "off">("docked");
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        aria-pressed={previewVisible}
        onClick={() => setPreviewVisible(!previewVisible)}
      >
        <T>Toggle browser preview</T>
      </Button>
      <PreviewContainerView
        resource={PREVIEW_RESOURCE}
        visible={previewVisible}
        adapter={{
          kind: "stream",
          renderStream: (_resource, visible) => (
            <div role="status">
              {visible ? <T>Browser preview connected</T> : <T>Browser preview hidden</T>}
            </div>
          ),
        }}
      />
      {deviceState === "off" ? (
        <Button size="sm" variant="outline" onClick={() => setDeviceState("docked")}>
          <T>Restart sample device</T>
        </Button>
      ) : (
        <DeviceContainerView
          resource={DEVICE_RESOURCE}
          visible
          onClose={() => setDeviceState("off")}
          onPowerOff={() => setDeviceState("off")}
          onFloat={() => setDeviceState(deviceState === "floating" ? "docked" : "floating")}
          adapter={{
            renderWorkspace: ({ onFloat, onPowerOff }) => (
              <div data-ex-gallery-action-row="">
                <Button size="sm" variant="outline" onClick={onFloat}>
                  {deviceState === "floating" ? (
                    <T>Dock sample device</T>
                  ) : (
                    <T>Float sample device</T>
                  )}
                </Button>
                <Button size="sm" variant="outline" onClick={onPowerOff}>
                  <T>Power off sample device</T>
                </Button>
              </div>
            ),
          }}
        />
      )}
    </>
  );
}

export default function DomainCratesExhibit({ state, theme, locale }: ExhibitRenderContext) {
  const gt = useGT();
  const appearance = theme === "dark" ? "dark" : "light";
  return (
    <div data-ex-domain-crates="">
      <Crate name="conversation" title={gt("Conversation")} state={state}>
        <ConversationSample appearance={appearance} />
      </Crate>
      <Crate name="interaction" title={gt("Interaction")} state={state}>
        <InteractionSample key={locale} />
      </Crate>
      <Crate name="workspace" title={gt("Git and files")} state={state}>
        <WorkspaceSample
          key={state}
          appearance={appearance}
          interactive={state === "interactive"}
        />
      </Crate>
      <Crate name="environment" title={gt("Environment")} state={state}>
        <EnvironmentSample />
      </Crate>
    </div>
  );
}
