import { DEFAULT_GENERAL } from "~/domains/settings/settingsTypes";
import {
  BotId,
  ConversationId,
  EnvironmentId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { createContext, useContext, useId, useState, type ReactNode } from "react";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import { createDefaultQueueState } from "~/domains/interaction/composer/composerSendState";
import {
  createInteractionTargetStore,
  type InteractionTargetStore,
} from "~/domains/interaction/target/interactionTargetStore";
import { buildSpecimenModelSummary } from "../specimen/composer/SpecimenComposer";
import {
  type EffortLevelId,
  type EffortDisplayMode,
  type SpecimenModelStore,
} from "../specimen/composer/modelCatalog";
import { useGalleryModelCatalog } from "../specimen/composer/useGalleryModelCatalog";
import { pick, type SpecimenLocale } from "../specimen/i18n/localizedCopy";
import type { LabClock } from "./labClock";
import type { useLabScript } from "./streaming/WorkReplay";
import { revealedLength } from "./streaming/streamingScript";

export function labTarget(id: string, name: string) {
  return {
    kind: "main",
    conversationId: ConversationId.make("lab:" + id),
    botId: BotId.make(id),
    targetLabel: name,
    projectName: "Exodus",
    projectId: ProjectId.make("lab:exodus"),
  } as const;
}
export const target = labTarget("mira", "Mira");
export type LabTarget =
  | typeof target
  | (Omit<typeof target, "kind"> & {
      readonly kind: "fork";
      readonly forkConversationId: ConversationId;
    });
export const environmentId = EnvironmentId.make("lab");

interface ReplayTurn {
  readonly prompt: string;
  readonly reply: string;
  readonly complete: boolean;
}

interface ConversationFixture {
  owner: LabTarget;
  playback?: {
    clock: LabClock;
    script: ReturnType<typeof useLabScript>;
    introduction?: { portraitSrc: string; modelId: string };
  };
}

interface ReplayState {
  turns: readonly ReplayTurn[];
  compact: boolean;
  resolvedRun: number | null;
  activeSlug: string;
  effortId: EffortLevelId | null;
}

// Tabs, document panels and profiles for the same conversation share a single replay.
export function useConversationFixtures(
  store: InteractionTargetStore,
  fixtures: ConversationFixture[],
  catalog: ReturnType<typeof useGalleryModelCatalog>,
  effortDisplay: EffortDisplayMode,
  setEffortDisplay: (mode: EffortDisplayMode) => void,
) {
  const [states, setStates] = useState<Record<string, ReplayState>>({});
  const prefix = useId();
  return fixtures.map(({ owner, playback }) => {
    const id = owner.conversationId;
    const state: ReplayState = states[id] ?? {
      activeSlug: playback?.introduction?.modelId ?? catalog.catalog[0]!.slug,
      effortId: "medium",
      turns: [],
      compact: false,
      resolvedRun: null,
    };
    function update(changes: (current: ReplayState) => Partial<ReplayState>) {
      setStates((previous) => {
        const current = previous[id] ?? state;
        return { ...previous, [id]: { ...current, ...changes(current) } };
      });
    }
    const models: SpecimenModelStore = {
      ...catalog,
      activeSlug: state.activeSlug,
      effortId: state.effortId,
      effortDisplay,
      onSelectModel: (slug) => {
        const chosen = catalog.catalog.find((entry) => entry.slug === slug);
        if (!chosen) return;
        update((current) => ({
          activeSlug: slug,
          effortId: current.activeSlug === slug ? current.effortId : null,
        }));
      },
      onSelectEffort: (effortId) => update(() => ({ effortId })),
    };
    return {
      target: owner,
      playback,
      firstMeeting: state.turns.length === 0 ? playback?.introduction : undefined,
      sessionId: prefix + ":" + id,
      store,
      turns: state.turns,
      setTurns: (apply: (turns: readonly ReplayTurn[]) => readonly ReplayTurn[]) =>
        update((current) => ({ turns: apply(current.turns) })),
      compact: state.compact,
      setCompact: (compact: boolean) => update(() => ({ compact })),
      models,
      setEffortDisplay,
      resolvedRun: state.resolvedRun,
      setResolvedRun: (resolvedRun: number) => update(() => ({ resolvedRun })),
    };
  });
}
export const ConversationContext = createContext<
  ReturnType<typeof useConversationFixtures>[number] | null
>(null);

export function LabComposerScope({ children }: { readonly children: ReactNode }) {
  const [store] = useState(() => createInteractionTargetStore({ storage: null }));
  const catalog = useGalleryModelCatalog();
  const [effortDisplay, setEffortDisplay] = useState<EffortDisplayMode>("dots");
  const [main] = useConversationFixtures(
    store,
    [{ owner: target }],
    catalog,
    effortDisplay,
    setEffortDisplay,
  );
  return <ConversationContext value={main!}>{children}</ConversationContext>;
}

export const LabPreferences = createContext(DEFAULT_GENERAL);

export function useLabConversation() {
  const fixture = useContext(ConversationContext);
  if (!fixture) throw new Error("Missing lab composer scope");
  return fixture;
}

export function LabComposer({
  inPanel = false,
  clock,
  script,
  locale,
  leftToolbarSlot,
}: {
  readonly inPanel?: boolean;
  readonly clock: LabClock;
  readonly script: ReturnType<typeof useLabScript>;
  readonly locale: SpecimenLocale;
  readonly leftToolbarSlot?: ReactNode;
}) {
  const { store, models, setTurns, target, playback } = useLabConversation();
  const { sendShortcut } = useContext(LabPreferences);
  const modelSummary = buildSpecimenModelSummary(models, locale);
  return (
    <ExodusComposer
      sendShortcut={sendShortcut}
      target={target}
      store={store}
      environmentId={environmentId}
      attachmentUploadTarget={{ environmentId, upload: async (file) => file.id }}
      queueState={createDefaultQueueState(target, null, { status: "ready" })}
      showTargetStrip={false}
      leftToolbarSlot={leftToolbarSlot}
      modelSummary={modelSummary}
      effortDisplay={models.effortDisplay}
      placeholder={pick(
        target.kind === "fork"
          ? { zh: "在分支里接着聊…", en: "Continue in this branch…" }
          : inPanel
            ? { zh: "发送消息", en: "Message" }
            : { zh: "试发一条消息，查看示例回复…", en: "Send a message to replay a sample reply…" },
        locale,
      )}
      onUpdateModel={(next) => {
        if (next === null) return;
        if (next.model !== models.activeSlug) models.onSelectModel(next.model);
        else models.onSelectEffort(next.effort as EffortLevelId | null);
      }}
      onDispatchEnvelope={async () => {
        // The real composer owns validation and draft clearing. The lab never dispatches an RPC.
        const draft = store.getDraft(target.conversationId);
        const prompt = [...(draft?.attachments?.map((file) => file.name) ?? []), draft?.text]
          .filter(Boolean)
          .join("\n");
        const end = revealedLength(script.schedule, clock.getSnapshot().timeMs);
        const reply = { reply: script.reply.slice(0, end), complete: end === script.reply.length };
        setTurns((previous) => [
          ...(previous.length
            ? previous.map((turn, i) => (i === previous.length - 1 ? { ...turn, ...reply } : turn))
            : playback?.introduction || !script.prompt
              ? []
              : [{ prompt: script.prompt, ...reply }]),
          { prompt, reply: "", complete: false },
        ]);

        clock.restart();
        return { kind: "accepted_running", accepted: true };
      }}
    />
  );
}
