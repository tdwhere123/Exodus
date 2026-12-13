import {
  selectActiveBots,
  selectAvailableSkillsForBot,
  selectBotArchiveImpactView,
  selectBotById,
  selectBotModelReadiness,
  selectDeletionJobProgress,
} from "@exodus/client-runtime/bot";
import {
  selectActiveRoomMembers,
  selectRoomById,
  selectRooms,
} from "@exodus/client-runtime/conversation";
import {
  isReasoningSelect,
  selectableProviderOptionChoices,
} from "@exodus/client-runtime/execution";
import { grantKey, type DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  AvailableSkillEntry,
  BotArchiveImpact,
  BotDeletionJobProgress,
  BotDeletionStepKind,
  PersonaBotDocuments,
  PersonaDocumentView,
  PersonaHistoryEntry,
  PersonaTriggerSource,
} from "@exodus/contracts/bot";
import { isManagedSkill } from "@exodus/shared/exodusSkills";
import { PI_DRIVER_KIND, type SkillId } from "@exodus/contracts/execution";
import type { ServerProvider, ServerProviderModel } from "@exodus/contracts/host";
import {
  defaultInstanceIdForDriver,
  type Bot,
  type BotId,
  type PiModelSelection,
  type ProjectId,
  type ProviderInstanceId,
  type RoomId,
} from "@exodus/contracts/protocol/identity";
import type { OrchestrationProjectShell } from "@exodus/contracts/workspace";
import type { SkillCatalogFreshness } from "@exodus/shared/exodusSkills";
import { msg } from "gt-react";
import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import { m } from "~/i18n/messages";
import type { BotSkillScope } from "./botSkillScope";
import type {
  BotConfigModalProps,
  BotCoordinatorRoomBlocker,
  BotLifecycleHandoverProps,
  ConfigOption,
  PersonaDocument,
  PersonaDocumentKind,
  PersonaHistoryItem,
  SkillConfigOption,
  SkillsSnapshot,
} from "./botConfigTypes";

export type ProjectSummaryInput = Pick<
  OrchestrationProjectShell,
  "id" | "title" | "workspaceRoot"
> & {
  readonly isScratch?: boolean;
};

export interface BotPersonaHistorySlice {
  readonly entries: ReadonlyArray<PersonaHistoryEntry>;
  readonly hasMore?: boolean;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly loadingRevisions?: Readonly<Record<string, boolean>>;
  readonly revisionErrors?: Readonly<Record<string, string>>;
}

export interface BotPersonaBundleInput {
  readonly documents: PersonaBotDocuments | null;
  readonly historyByKind?: Partial<Record<PersonaDocumentKind, BotPersonaHistorySlice>>;
  readonly onLoadMoreHistory?: (kind: PersonaDocumentKind) => void;
  readonly onInspectHistoryEntry?: (kind: PersonaDocumentKind, revision: string) => void;
}

export interface MapDomainBotToConfigViewInput {
  readonly domainState: DomainProjectionState;
  readonly botId: BotId;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projects: ReadonlyArray<ProjectSummaryInput>;
  readonly activeProjectId: ProjectId | null;
  readonly skillScope?: BotSkillScope | null;
  readonly personaDocs?: BotPersonaBundleInput | null;
  readonly archiveImpact?: BotArchiveImpact | null;
  readonly deletionProgress?: BotDeletionJobProgress | null;
  readonly archiveImpactStatus?: "idle" | "loading" | "error" | "ready";
  readonly archiveImpactError?: string | null;
}

export interface MappedBotConfigView {
  readonly bot: BotConfigModalProps["bot"];
  readonly models: readonly ConfigOption[];
  readonly efforts: readonly ConfigOption[];
  readonly projects: BotConfigModalProps["projects"];
  readonly globalSkills: SkillsSnapshot;
  readonly projectSkills: SkillsSnapshot;
  readonly persona: Record<PersonaDocumentKind, PersonaDocument>;
  readonly deletionImpact: string;
  readonly lifecycleBlockers: BotLifecycleHandoverProps;
}

interface CatalogModelEntry {
  readonly optionId: string;
  readonly optionName: string;
  readonly instanceId: ProviderInstanceId;
  readonly model: ServerProviderModel;
}

const FALLBACK_EFFORTS: readonly ConfigOption[] = [
  { id: "off", name: msg("Off") },
  { id: "minimal", name: msg("Minimal") },
  { id: "low", name: msg("Low") },
  { id: "medium", name: msg("Medium") },
  { id: "high", name: msg("High") },
  { id: "xhigh", name: msg("Extra High") },
  { id: "max", name: msg("Max") },
];

const TRIGGER_LABELS: Record<PersonaTriggerSource, string> = {
  seed: msg("Cognitive seed"),
  user_edit: msg("User edit"),
  bot_self_agreement: msg("Agreed with you"),
  bot_self_habits: msg("Self update"),
  user_revert: msg("Reverted"),
  user_reset: msg("Reset"),
  product_release: msg("Product baseline"),
};

const STEP_LABELS: Record<BotDeletionStepKind, string> = {
  stop_active_runs: msg("Stopping active runs"),
  cleanup_observation_rules: msg("Cleaning up automation rules"),
  cleanup_rich_content: msg("Cleaning up rich content"),
  cleanup_persona: msg("Removing persona documents"),
  cleanup_private_sessions: msg("Cleaning up private sessions"),
  cleanup_attachments_and_avatar: msg("Removing attachments and portrait"),
  cleanup_execution_snapshots: msg("Removing execution snapshots"),
  finalize_tombstone: msg("Finalizing deletion"),
};

const isProviderReady = (p: ServerProvider): boolean =>
  p.driver === PI_DRIVER_KIND &&
  p.enabled &&
  p.installed &&
  p.availability !== "unavailable" &&
  p.status !== "error" &&
  p.status !== "disabled" &&
  p.auth.status !== "unauthenticated";

function resolveCatalogEntries(
  providers: ReadonlyArray<ServerProvider>,
  cwd?: string | null,
): CatalogModelEntry[] {
  const perProvider = providers.filter(isProviderReady).map((provider) => {
    const ws = cwd ? provider.workspaceSnapshots?.find((s) => s.cwd === cwd) : undefined;
    return { provider, models: ws?.models ?? provider.models };
  });
  const counts = new Map<string, number>();
  for (const { models } of perProvider) {
    for (const model of models) counts.set(model.slug, (counts.get(model.slug) ?? 0) + 1);
  }
  const entries: CatalogModelEntry[] = [];
  for (const { provider, models } of perProvider) {
    const label = provider.displayName ?? provider.instanceId;
    for (const model of models) {
      const dup = (counts.get(model.slug) ?? 0) > 1;
      entries.push({
        optionId: dup ? `${provider.instanceId}::${model.slug}` : model.slug,
        optionName: dup ? `${model.name} (${label})` : model.name,
        instanceId: provider.instanceId,
        model,
      });
    }
  }
  return entries;
}

function resolveModelEfforts(model: ServerProviderModel | undefined): readonly ConfigOption[] {
  if (!model) return [];
  const descriptors = model.capabilities?.optionDescriptors;
  if (!descriptors) {
    return FALLBACK_EFFORTS.map((effort) => ({ id: effort.id, name: m(effort.name) }));
  }
  const reasoning = descriptors.find(isReasoningSelect);
  return reasoning
    ? selectableProviderOptionChoices(reasoning).map((c) => ({ id: c.id, name: c.label }))
    : [];
}

export function resolveDefaultModelSelection(input: {
  readonly bot: Pick<Bot, "defaultModel">;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly modelOptionId: string | null;
  readonly effortId?: string | null;
  readonly cwd?: string | null;
}): PiModelSelection | null {
  if (input.modelOptionId === null) return null;
  const entries = resolveCatalogEntries(input.providers, input.cwd);
  const matched =
    entries.find((e) => e.optionId === input.modelOptionId) ??
    entries.find(
      (e) =>
        e.model.slug === input.modelOptionId &&
        (!input.bot.defaultModel || e.instanceId === input.bot.defaultModel.instanceId),
    ) ??
    entries.find((e) => e.model.slug === input.modelOptionId);

  const instanceId =
    matched?.instanceId ??
    input.bot.defaultModel?.instanceId ??
    input.providers.find((p) => p.driver === PI_DRIVER_KIND)?.instanceId ??
    defaultInstanceIdForDriver(PI_DRIVER_KIND);
  const model = matched?.model.slug ?? input.modelOptionId;
  const chosen =
    input.effortId !== undefined ? input.effortId : (input.bot.defaultModel?.effort ?? null);
  const effort = chosen !== null && chosen.trim().toLowerCase() === "default" ? null : chosen;
  return { instanceId, model, effort };
}

interface ProjectSkillOverrides {
  readonly byId: ReadonlyMap<SkillId, string>;
  readonly byName: ReadonlyMap<string, string>;
}

function mapSkillEntry(
  entry: AvailableSkillEntry,
  projectOverrides?: ProjectSkillOverrides,
): SkillConfigOption {
  const description = entry.shortDescription ?? entry.description;
  const shadowedByName = entry.shadowedBy
    ? (projectOverrides?.byId.get(entry.shadowedBy.skillId) ?? entry.shadowedBy.name)
    : entry.scope === "pi_global"
      ? projectOverrides?.byName.get(entry.name.toLowerCase())
      : undefined;
  return {
    id: entry.skillId,
    name: entry.displayName ?? entry.name,
    enabled: entry.enabled,
    ...(isManagedSkill(entry.skillId)
      ? { managed: true, shadowedByNative: entry.shadowedBy?.scope === "pi_global" }
      : {}),
    ...(description ? { description } : {}),
    ...(shadowedByName ? { shadowedByName } : {}),
    ...(entry.providerEnabled ? {} : { providerEnabled: false }),
  };
}

function mapSkillCatalog(
  modelSelection: PiModelSelection | null,
  providers: ReadonlyArray<ServerProvider>,
  provider: ServerProvider | undefined,
  freshness: SkillCatalogFreshness,
  entries: ReadonlyArray<AvailableSkillEntry>,
  staleNote: string,
  projectOverrides?: ProjectSkillOverrides,
): SkillsSnapshot {
  if (!modelSelection)
    return { state: "unavailable", reason: m(msg("Choose a default model to view skills.")) };
  if (!provider) {
    return providers.length === 0
      ? { state: "loading" }
      : { state: "unavailable", reason: m(msg("Selected provider is unavailable.")) };
  }
  const mapEntries = () => entries.map((entry) => mapSkillEntry(entry, projectOverrides));
  switch (freshness) {
    case "unloaded":
      return { state: "loading" };
    case "load_failed":
      return {
        state: "unavailable",
        reason:
          provider.unavailableReason ??
          provider.message ??
          m(msg("Skills directory is unavailable.")),
      };
    case "valid_empty":
      return { state: "empty" };
    case "stale":
      return { state: "stale", skills: mapEntries(), note: staleNote };
    case "fresh":
      return entries.length === 0 ? { state: "empty" } : { state: "ready", skills: mapEntries() };
  }
}

function formatShortTimestamp(iso: string | null): string {
  if (!iso) return m(msg("Not written yet"));
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed)
    ? iso
    : new Date(parsed).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function mapPersonaDocument(
  kind: PersonaDocumentKind,
  view: PersonaDocumentView | undefined,
  bundle: BotPersonaBundleInput | null | undefined,
): PersonaDocument {
  const slice = bundle?.historyByKind?.[kind];
  const history: PersonaHistoryItem[] = (slice?.entries ?? []).map((entry) => {
    const id = String(entry.revision);
    const err = slice?.revisionErrors?.[id];
    return {
      id,
      label: `v${entry.revision} · ${m(TRIGGER_LABELS[entry.triggerSource])} · ${formatShortTimestamp(entry.createdAt)}`,
      ...(entry.content !== undefined ? { content: entry.content } : {}),
      ...(slice?.loadingRevisions?.[id] ? { contentLoading: true } : {}),
      ...(err ? { contentError: err } : {}),
    };
  });
  return {
    body: view?.content ?? "",
    revision: view?.revision != null ? String(view.revision) : "0",
    updatedLabel: formatShortTimestamp(view?.updatedAt ?? null),
    hasPrevious: view !== undefined && view.previousRevision !== null,
    history,
    ...(slice?.hasMore !== undefined ? { hasMoreHistory: slice.hasMore } : {}),
    ...(slice?.loading !== undefined ? { loadingHistory: slice.loading } : {}),
    ...(slice?.error ? { historyError: slice.error } : {}),
    ...(bundle?.onLoadMoreHistory
      ? { onLoadMoreHistory: () => bundle.onLoadMoreHistory?.(kind) }
      : {}),
    ...(bundle?.onInspectHistoryEntry
      ? { onInspectHistoryEntry: (rev: string) => bundle.onInspectHistoryEntry?.(kind, rev) }
      : {}),
  };
}

export function formatDeletionStepLabel(stepKind: string | null): string {
  const label = stepKind ? STEP_LABELS[stepKind as BotDeletionStepKind] : undefined;
  return m(label ?? msg("Preparing deletion cleanup"));
}

function buildCoordinatorRoomBlocker(
  domainState: DomainProjectionState,
  botId: BotId,
  roomId: RoomId,
): BotCoordinatorRoomBlocker {
  const candidates: ConfigOption[] = [];
  for (const mbr of selectActiveRoomMembers(domainState, roomId)) {
    if (mbr.botId === botId) continue;
    const candidate = selectBotById(domainState, mbr.botId);
    if (candidate?.lifecycle === "active")
      candidates.push({ id: candidate.botId, name: candidate.name });
  }
  return {
    roomId,
    roomName: selectRoomById(domainState, roomId)?.name ?? roomId,
    candidateSuccessorBots: candidates,
  };
}

function mapDeletionProgress(dp: BotDeletionJobProgress | null | undefined) {
  if (!dp) return null;
  const v = selectDeletionJobProgress(dp.job, dp.steps);
  return {
    status: v.job.status,
    percentComplete: v.percentComplete,
    completedSteps: v.completedSteps,
    totalSteps: v.totalSteps,
    currentStep: v.currentStep,
    isRetryable: v.isRetryable,
    canResume: v.canResume,
    lastError: v.job.lastError,
  };
}

function resolveLifecycleBlockers(input: {
  readonly domainState: DomainProjectionState;
  readonly bot: Bot;
  readonly archiveImpact?: BotArchiveImpact | null | undefined;
  readonly deletionProgress?: BotDeletionJobProgress | null | undefined;
  readonly archiveImpactStatus?: "idle" | "loading" | "error" | "ready";
  readonly archiveImpactError?: string | null;
}): BotLifecycleHandoverProps {
  const { domainState, bot } = input;
  const base = {
    loadingImpact: input.archiveImpactStatus === "loading",
    impactError: input.archiveImpactError ?? null,
    deletionProgress: mapDeletionProgress(input.deletionProgress),
  };

  if (input.archiveImpact != null) {
    const view = selectBotArchiveImpactView(input.archiveImpact);
    return {
      ...base,
      canArchive: view.canArchive,
      isSoleActiveBot: view.isSoleActiveBot,
      returnsToOnboarding: view.returnsToOnboarding,
      requiresMainSuccessor: view.requiresMainSuccessor,
      candidateSuccessorBots: view.candidateSuccessorBotIds.map((id) => ({
        id,
        name: selectBotById(domainState, id)?.name ?? id,
      })),
      coordinatorRooms: view.coordinatorRoomIds.map((rId) =>
        buildCoordinatorRoomBlocker(domainState, bot.botId, rId),
      ),
      activeWorkItemCount: view.activeWorkItemIds.length,
      pendingRoomDeliveryCount: view.pendingRoomDeliveries.length,
      activeObservationRuleCount: view.activeObservationRuleIds.length,
      exclusiveSubscriptionCount: view.exclusiveSubscriptionIds.length,
    };
  }

  const others = selectActiveBots(domainState).filter((c) => c.botId !== bot.botId);
  const isSoleActiveBot = bot.lifecycle === "active" && others.length === 0;
  const requiresMainSuccessor = bot.lifecycle === "active" && bot.isMain && others.length > 0;
  const coordinatorRooms = selectRooms(domainState)
    .filter((r) => r.coordinatorBotId === bot.botId)
    .map((r) => buildCoordinatorRoomBlocker(domainState, bot.botId, r.roomId));

  return {
    ...base,
    canArchive:
      bot.lifecycle === "active" && !requiresMainSuccessor && coordinatorRooms.length === 0,
    isSoleActiveBot,
    returnsToOnboarding: bot.lifecycle === "active" && bot.isMain && isSoleActiveBot,
    requiresMainSuccessor,
    candidateSuccessorBots: others.map((c) => ({ id: c.botId, name: c.name })),
    coordinatorRooms,
  };
}

function buildDeletionImpactSummary(bot: Bot, blockers: BotLifecycleHandoverProps): string {
  if (bot.lifecycle === "deleting")
    return m(msg("Deletion barrier is active while cleanup finishes."));
  if (bot.lifecycle === "deleted") return m(msg("This Bot has been permanently deleted."));
  if (blockers.returnsToOnboarding) {
    return m(
      msg(
        "Permanently deletes this Bot and its persona history. Since no other active Bot remains, Exodus will return to initial onboarding.",
      ),
    );
  }
  return m(
    msg(
      "Permanently deletes this Bot, cancels its active work, revokes project access, and removes its persona documents.",
    ),
  );
}

export function mapDomainBotToConfigView(
  input: MapDomainBotToConfigViewInput,
): MappedBotConfigView | null {
  const { domainState, botId, providers, projects, activeProjectId, personaDocs } = input;
  const bot = selectBotById(domainState, botId);
  if (!bot) return null;

  const activeProject =
    activeProjectId === null
      ? null
      : (projects.find((p) => p.id === activeProjectId && p.isScratch !== true) ?? null);
  const activeCwd = activeProject?.workspaceRoot ?? null;
  const catalog = resolveCatalogEntries(providers, activeCwd);
  const matched = bot.defaultModel
    ? catalog.find(
        (e) =>
          e.instanceId === bot.defaultModel?.instanceId && e.model.slug === bot.defaultModel.model,
      )
    : undefined;
  const readiness = selectBotModelReadiness(bot, providers, {
    ...(activeCwd ? { cwd: activeCwd } : {}),
    ...(domainState.botReadiness[bot.botId] === undefined
      ? {}
      : { fallbackReadiness: domainState.botReadiness[bot.botId] }),
  });
  const portrait = resolveNeighborPortrait(bot.avatar, "headshot");
  const skillScope =
    input.skillScope === undefined
      ? { projectId: activeProjectId, modelSelection: bot.defaultModel }
      : input.skillScope;
  const skillProject = projects.find(
    (project) => project.id === skillScope?.projectId && project.isScratch !== true,
  );
  const skillModel = skillScope?.modelSelection ?? null;
  const provider = skillModel
    ? providers.find((p) => p.instanceId === skillModel.instanceId)
    : undefined;

  const globalAvail = selectAvailableSkillsForBot({
    state: domainState,
    botId: bot.botId,
    providers,
    projectId: null,
    modelSelection: skillModel,
  });
  const projectAvail = skillProject
    ? selectAvailableSkillsForBot({
        state: domainState,
        botId: bot.botId,
        providers,
        projectId: skillProject.id,
        cwd: skillProject.workspaceRoot,
        modelSelection: skillModel,
      })
    : null;
  const shadow = new Map<SkillId, AvailableSkillEntry>();
  const projectById = new Map<SkillId, string>();
  const projectByName = new Map<string, string>();
  for (const e of projectAvail?.entries ?? []) {
    if (e.scope === "pi_global") shadow.set(e.skillId, e);
    else if (e.scope === "project") {
      const label = e.displayName ?? e.name;
      projectById.set(e.skillId, label);
      if (e.providerEnabled) projectByName.set(e.name.toLowerCase(), label);
    }
  }

  const globalSkills: SkillsSnapshot =
    skillScope === null
      ? { state: "loading" }
      : mapSkillCatalog(
          skillModel,
          providers,
          provider,
          globalAvail.freshness,
          globalAvail.entries
            .filter((e) => e.scope === "pi_global")
            .map((e) => shadow.get(e.skillId) ?? e),
          m(msg("Global skills list is out of date and refreshing.")),
          { byId: projectById, byName: projectByName },
        );
  const projectSkills: SkillsSnapshot =
    skillScope === null || (skillScope.projectId !== null && !skillProject)
      ? { state: "loading" }
      : projectAvail
        ? mapSkillCatalog(
            skillModel,
            providers,
            provider,
            projectAvail.freshness,
            projectAvail.entries.filter((e) => e.scope === "project"),
            m(msg("Project skills snapshot is stale and refreshing.")),
          )
        : { state: "unavailable", reason: m(msg("No active project selected.")) };

  const docs = personaDocs?.documents;
  const lifecycleBlockers = resolveLifecycleBlockers({
    domainState,
    bot,
    archiveImpact: input.archiveImpact,
    deletionProgress: input.deletionProgress,
    ...(input.archiveImpactStatus === undefined
      ? {}
      : { archiveImpactStatus: input.archiveImpactStatus }),
    ...(input.archiveImpactError === undefined
      ? {}
      : { archiveImpactError: input.archiveImpactError }),
  });

  return {
    bot: {
      id: bot.botId,
      displayName: bot.name,
      avatarId: portrait.catalogId,
      ...(portrait.src ? { portraitSrc: portrait.src } : {}),
      ...(portrait.opticalCenter ? { opticalCenter: portrait.opticalCenter } : {}),
      modelId: bot.defaultModel ? (matched?.optionId ?? bot.defaultModel.model) : null,
      effortId: bot.defaultModel?.effort ?? null,
      modelReady: readiness.status === "ready",
      archived: bot.lifecycle === "archived",
      isMain: bot.isMain,
      lifecycle: bot.lifecycle,
    },
    models: catalog.map((e) => ({ id: e.optionId, name: e.optionName })),
    efforts: resolveModelEfforts(matched?.model),
    projects: projects
      .filter((p) => p.isScratch !== true)
      .map((p) => ({
        id: p.id,
        name: p.title,
        pathHint: p.workspaceRoot,
        granted: domainState.grants[grantKey(bot.botId, p.id)]?.status === "active",
      })),
    globalSkills,
    projectSkills,
    persona: {
      self_agreement: mapPersonaDocument("self_agreement", docs?.selfAgreement, personaDocs),
      self_habits: mapPersonaDocument("self_habits", docs?.selfHabits, personaDocs),
    },
    deletionImpact: buildDeletionImpactSummary(bot, lifecycleBlockers),
    lifecycleBlockers,
  };
}
