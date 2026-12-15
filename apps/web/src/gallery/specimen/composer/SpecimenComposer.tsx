import {
  BotId,
  ConversationId,
  ProjectId,
  ProviderInstanceId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { ReactNode } from "react";
import { useEffect, useEffectEvent, useLayoutEffect, useState } from "react";

import { ExodusComposer } from "~/domains/interaction/composer/ExodusComposer";
import type {
  ComposerModelSummary,
  ComposerTargetBinding,
} from "~/domains/interaction/composer/composerTypes";
import type { ConversationQueueState } from "~/domains/interaction/queue/queueTypes";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { X } from "~/ui/icons";
import type { ComposerBannerStackItem } from "~/ui/surfaces/ComposerBanner";

import { pick, type SpecimenLocale } from "../i18n/localizedCopy";
import { type SpecimenContext } from "../specimenData";
import { PROJECT_FILE_PATHS } from "../workbench/projectFiles";
import {
  type EffortLevelId,
  resolveEffectiveEffort,
  resolveModelBySlug,
  type SpecimenModelEntry,
  type SpecimenModelStore,
} from "./modelCatalog";

const COMPOSER_HINT = {
  zh: "和 {name} 说点什么… @ 提及邻居或文件",
  en: "Message {name}… @ mention a neighbor or file",
} as const;

const SPECIMEN_SLASH_COMMANDS = [
  { command: "new", label: "/new" },
  { command: "fork", label: "/fork" },
  { command: "model", label: "/model" },
  { command: "plan", label: "/plan" },
] as const;

function sortCuratedModels(
  models: readonly SpecimenModelEntry[],
  favoriteSet: ReadonlySet<string>,
): readonly SpecimenModelEntry[] {
  return [
    ...models.filter((entry) => favoriteSet.has(entry.slug)),
    ...models.filter((entry) => !favoriteSet.has(entry.slug)),
  ];
}

export function buildSpecimenModelSummary(
  models: Pick<
    SpecimenModelStore,
    | "catalog"
    | "activeSlug"
    | "favoriteSlugs"
    | "hiddenSlugs"
    | "providerConnected"
    | "effortId"
    | "effortDisplay"
  >,
  locale: SpecimenLocale,
): ComposerModelSummary {
  const favoriteSet = new Set(models.favoriteSlugs);
  const hiddenSet = new Set(models.hiddenSlugs);
  const activeModel = resolveModelBySlug(models.catalog, models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, models.effortId);

  const enabledCatalog = models.catalog.filter(
    (entry) =>
      entry.slug === activeModel.slug ||
      ((entry.isCustom || !hiddenSet.has(entry.slug)) &&
        models.providerConnected[entry.subProvider]),
  );
  const orderedModels = sortCuratedModels(enabledCatalog, favoriteSet);

  const toEffortOptions = (entry: SpecimenModelEntry) =>
    entry.effortLevels.map((level) => ({
      id: level.id,
      label: pick(level.name, locale),
    }));

  return {
    selection: {
      instanceId: ProviderInstanceId.make(activeModel.subProvider),
      model: activeModel.slug,
      effort: activeEffort?.id ?? null,
    },
    modelLabel: activeModel.name,
    effortLevels: toEffortOptions(activeModel),
    effortDisplay: models.effortDisplay,
    options: orderedModels.map((entry) => ({
      instanceId: ProviderInstanceId.make(entry.subProvider),
      model: entry.slug,
      label: entry.name,
      effortLevels: toEffortOptions(entry),
    })),
  };
}

function buildComposerTarget({
  context,
  conversationId,
  recipientName,
  scope,
}: {
  readonly context: SpecimenContext;
  readonly conversationId: ConversationId;
  readonly recipientName: string;
  readonly scope: "main" | "fork" | "room";
}): ComposerTargetBinding {
  const project = context.conversationProject;
  const projectId = project ? ProjectId.make(project.id) : null;
  const projectName = project?.name ?? null;

  if (scope === "room" && context.directory.room) {
    const room = context.directory.room;
    const activeMemberBotIds = room.members.map((member) => BotId.make(member.id));
    const coordinatorBotId = room.coordinatorId ? BotId.make(room.coordinatorId) : null;
    const explicitRecipientBotIds = (context.activity.recipients[room.id] ?? []).map((id) =>
      BotId.make(id),
    );
    const recipientBotIds =
      explicitRecipientBotIds.length > 0
        ? explicitRecipientBotIds
        : coordinatorBotId !== null
          ? [coordinatorBotId]
          : [];
    return {
      kind: "room",
      conversationId,
      roomId: RoomId.make(room.id),
      targetLabel: room.displayName,
      projectName,
      projectId,
      activeMemberBotIds,
      coordinatorBotId,
      explicitRecipientBotIds,
      recipientBotIds,
    };
  }

  const botId = BotId.make(context.directory.activeId);
  if (scope === "fork") {
    return {
      kind: "fork",
      conversationId,
      forkConversationId: conversationId,
      botId,
      targetLabel: recipientName,
      projectName,
      projectId,
    };
  }

  return {
    kind: "main",
    conversationId,
    botId,
    targetLabel: recipientName,
    projectName,
    projectId,
  };
}

function extractEnvelopeText(envelope: unknown): string {
  if (typeof envelope !== "object" || envelope === null || !("payload" in envelope)) return "";
  const payload = (envelope as { readonly payload?: unknown }).payload;
  if (typeof payload !== "object" || payload === null || !("text" in payload)) return "";
  const text = (payload as { readonly text?: unknown }).text;
  return typeof text === "string" ? text.trim() : "";
}

/**
 * Pure in-memory fixture adapter mounting the real production `ExodusComposer`.
 */
export function SpecimenComposer({
  context,
  recipientName,
  recipientBar,
  extraBanners,
  scope = "main",
  onSend,
  onResume,
}: {
  readonly context: SpecimenContext;
  readonly recipientName: string;
  readonly recipientBar?: ReactNode;
  readonly extraBanners?: readonly ComposerBannerStackItem[];
  readonly scope?: "main" | "fork" | "room";
  readonly onResume?: () => void;
  readonly onSend?: (text: string) => void;
}) {
  const { locale } = context;
  const conversationId = ConversationId.make(`specimen:${context.draftKey}`);
  const externalDraft = context.drafts[context.draftKey] ?? "";
  const references = context.activity.references[context.draftKey] ?? [];
  const roomRecipientsKey =
    scope === "room" && context.directory.room
      ? (context.activity.recipients[context.directory.room.id] ?? []).join("\0")
      : null;

  const [store] = useState(() => createInteractionTargetStore({ storage: null }));

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs external specimen draft updates (e.g. automation setup draft insertion) into the in-memory InteractionTargetStore
  useLayoutEffect(() => {
    const current = store.getDraft(conversationId)?.text ?? "";
    if (current !== externalDraft) {
      store.setDraftText(conversationId, externalDraft);
    }
  }, [conversationId, externalDraft, store]);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- syncs Room recipient fixture toggles into the in-memory InteractionTargetStore draft so Room send validation matches
  useLayoutEffect(() => {
    if (roomRecipientsKey === null) return;
    const desired = roomRecipientsKey.length === 0 ? [] : roomRecipientsKey.split("\0");
    const current = store.getDraft(conversationId)?.roomRecipientBotIds ?? [];
    const same =
      current.length === desired.length && current.every((id, index) => id === desired[index]);
    if (!same) {
      store.setDraftRoomRecipientBotIds(
        conversationId,
        desired.map((id) => BotId.make(id)),
      );
    }
  }, [conversationId, roomRecipientsKey, store]);

  const syncStoreDraftToContext = useEffectEvent(() => {
    const nextText = store.getDraft(conversationId)?.text ?? "";
    if (nextText !== externalDraft) {
      context.setDraft(context.draftKey, nextText);
    }
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- mirrors in-memory composer edits back to SpecimenContext.drafts so switching conversations preserves drafts
  useEffect(() => store.subscribe(syncStoreDraftToContext), [store]);

  const target = buildComposerTarget({ context, conversationId, recipientName, scope });
  const activeModel = resolveModelBySlug(context.models.catalog, context.models.activeSlug);
  const activeEffort = resolveEffectiveEffort(activeModel, context.models.effortId);
  const modelSummary = buildSpecimenModelSummary(context.models, locale);

  const queueScope: ConversationQueueState["scope"] =
    target.kind === "fork"
      ? { kind: "fork", forkConversationId: target.forkConversationId }
      : target.kind === "room"
        ? {
            kind: "room_member",
            roomId: target.roomId,
            botId: target.recipientBotIds[0] ?? BotId.make(""),
          }
        : { kind: "main", botId: target.botId };

  const queueState: ConversationQueueState = {
    scope: queueScope,
    loadState: { status: "ready" },
    activeRun: null,
    queuedItems: [],
    pausedQueue: context.queuePaused
      ? { isPaused: true, pauseVersion: 1, heldCount: 2 }
      : { isPaused: false, pauseVersion: 1, heldCount: 0 },
    resourceWait: null,
  };

  const referenceBanners: readonly ComposerBannerStackItem[] =
    references.length > 0
      ? [
          {
            id: "specimen-references",
            content: (
              <div className="flex flex-wrap gap-1.5 pb-1.5">
                {references.map((label) => (
                  <button
                    key={label}
                    type="button"
                    data-slot="composer-selection-chip"
                    aria-label={pick({ zh: "移除引用 ", en: "Remove reference " }, locale) + label}
                    onClick={() => context.activity.removeReference(context.draftKey, label)}
                  >
                    <span data-slot="composer-chip-text">{label}</span>
                    <X size={11} aria-hidden="true" className="shrink-0" />
                  </button>
                ))}
              </div>
            ),
          },
        ]
      : [];

  const mentionBots = context.directory.bots
    .filter((bot) => bot.lifecycle !== "archived")
    .map((bot) => ({
      botId: BotId.make(bot.id),
      name: bot.displayName,
      avatar: bot.portraitSrc ?? null,
      lifecycle: "active" as const,
      isMain: bot.id === "mira",
    }));

  const mentionPaths = context.conversationProject ? PROJECT_FILE_PATHS : [];

  const placeholder = pick(COMPOSER_HINT, locale).replace("{name}", recipientName);

  return (
    <div
      data-sp="composer"
      data-testid="specimen-composer"
      className="w-full max-w-[740px] transition-[transform,max-width] duration-(--ex-duration-panel) ease-(--ex-ease-smooth) motion-reduce:transition-none"
    >
      <ExodusComposer
        target={target}
        store={store}
        queueState={queueState}
        showTargetStrip={false}
        modelSummary={modelSummary}
        effortDisplay={context.models.effortDisplay}
        topSlot={recipientBar}
        extraBanners={[...(extraBanners ?? []), ...referenceBanners]}
        mentionBots={mentionBots}
        mentionPaths={mentionPaths}
        slashCommands={SPECIMEN_SLASH_COMMANDS}
        placeholder={placeholder}
        onAttachFiles={() => {}}
        onUpdateModel={(nextSelection) => {
          if (nextSelection === null) return;
          if (nextSelection.model !== activeModel.slug) {
            context.models.onSelectModel(nextSelection.model);
          } else if (nextSelection.effort !== (activeEffort?.id ?? null)) {
            context.models.onSelectEffort(nextSelection.effort as EffortLevelId | null);
          }
        }}
        onDispatchQueueAction={async (action) => {
          const command =
            "command" in action && typeof action.command === "string" ? action.command : "";
          if (command.includes("resume")) {
            onResume?.();
            context.onQueuePausedChange(false);
          } else if (command.includes("clear")) {
            context.onQueuePausedChange(false);
          }
          return { kind: "success" as const };
        }}
        onDispatchEnvelope={async (envelope) => {
          const text = extractEnvelopeText(envelope);
          if (text) {
            onSend?.(text);
          }
          for (const ref of references) {
            context.activity.removeReference(context.draftKey, ref);
          }
          context.setDraft(context.draftKey, "");
          return { kind: "accepted_running" as const, accepted: true as const };
        }}
      />
    </div>
  );
}
