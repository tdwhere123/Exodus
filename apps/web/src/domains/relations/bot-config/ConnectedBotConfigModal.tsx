import { makeSetMainBotEnvelope, Persona, selectBotById } from "@exodus/client-runtime/bot";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import type { EnvironmentProject } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type {
  BotArchiveImpact,
  BotDeletionJobProgress,
  PersonaBotDocuments,
  PersonaHistoryEntry,
  PersonaHistoryQueryResponse,
} from "@exodus/contracts/bot";
import { SkillId } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { CommandEnvelope, CommandReceipt } from "@exodus/contracts/protocol/command";
import {
  ProjectId,
  Revision,
  type Bot,
  type BotId,
  type ConversationId,
  type EnvironmentId,
  type ProviderInstanceId,
} from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import { msg, T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import { useProviderSkillCatalogs } from "~/state/server";
import { m } from "~/i18n/messages";
import { useProjects } from "~/state/entities";
import { useEnvironmentProviders } from "~/state/environments";
import {
  exodusStreams,
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/state/exodus";
import { useAtomCommand } from "~/state/use-atom-command";
import type { AutosaveState } from "~/ui/form/AutosaveStatus";
import { Spinner } from "~/ui/layout/spinner";
import { BotConfigModal } from "./BotConfigModal";
import { RelationDialog } from "./CreateBotModal";
import { resolveBotSkillScope, type BotSkillScope } from "./botSkillScope";
import {
  mapDomainBotToConfigView,
  resolveDefaultModelSelection,
  type BotPersonaHistorySlice,
} from "./botConfigAdapter";
import {
  buildArchiveWithHandoverEnvelopes,
  buildPermanentDeleteWithHandoverEnvelopes,
  buildRenameBotEnvelope,
  buildResetPersonaEnvelope,
  buildRestoreBotEnvelope,
  buildResumeDeletionCleanupEnvelope,
  buildRevertPersonaEnvelope,
  buildToggleProjectGrantEnvelope,
  buildToggleSkillEnvelope,
  buildUpdateAvatarEnvelope,
  buildUpdateDefaultModelEnvelope,
  formatBotConfigFailureCause,
  formatCommandReceiptError,
  parsePersonaRevision,
  type EnvelopeBuildResult,
} from "./botConfigCommands";
import type {
  BotConfigModalProps,
  BotLifecycleHandoverSelection,
  ModalControls,
  PersonaDocumentKind,
} from "./botConfigTypes";
import { useBotVoiceSettings } from "./voice/useBotVoiceSettings";

export { formatBotConfigFailureCause, formatCommandReceiptError };

const HISTORY_PAGE_LIMIT = 10;

export interface ConnectedBotConfigModalProps extends ModalControls {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly initialSection?: BotConfigModalProps["initialSection"];
  readonly activeProjectId?: ProjectId | null;
  readonly skillForkId?: ConversationId | undefined;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly projects?: ReadonlyArray<EnvironmentProject>;
  readonly automationsSlot?: ReactNode;
  readonly onUploadAvatar?: (file: File) => void;
}

interface PersonaHistoryState extends BotPersonaHistorySlice {
  readonly nextBeforeRevision?: Revision;
}

interface PersonaSessionState {
  readonly loading: boolean;
  readonly error: string | null;
  readonly documents: PersonaBotDocuments | null;
  readonly historyByKind: Partial<Record<PersonaDocumentKind, PersonaHistoryState>>;
}

interface LifecycleFetchState {
  readonly forLifecycle: Bot["lifecycle"] | null;
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly archiveImpact: BotArchiveImpact | null;
  readonly deletionProgress: BotDeletionJobProgress | null;
  readonly error: string | null;
}

function mergeHistoryEntries(
  existing: ReadonlyArray<PersonaHistoryEntry>,
  incoming: ReadonlyArray<PersonaHistoryEntry>,
): ReadonlyArray<PersonaHistoryEntry> {
  const cachedContent = new Map<number, string>();
  const byRevision = new Map<number, PersonaHistoryEntry>();
  for (const entry of existing) {
    byRevision.set(entry.revision, entry);
    if (entry.content !== undefined) cachedContent.set(entry.revision, entry.content);
  }
  for (const entry of incoming) {
    const content = cachedContent.get(entry.revision);
    byRevision.set(
      entry.revision,
      entry.content === undefined && content !== undefined ? { ...entry, content } : entry,
    );
  }
  return [...byRevision.values()].sort((a, b) => b.revision - a.revision);
}

type AtomCommandOutcome<A> =
  | { readonly _tag: "Success"; readonly value: A }
  | { readonly _tag: "Failure"; readonly cause: Cause.Cause<unknown> };

function applyHistoryPageResult(
  previous: PersonaHistoryState | undefined,
  result: AtomCommandOutcome<PersonaHistoryQueryResponse>,
): PersonaHistoryState {
  const kept = {
    ...(previous?.loadingRevisions ? { loadingRevisions: previous.loadingRevisions } : {}),
    ...(previous?.revisionErrors ? { revisionErrors: previous.revisionErrors } : {}),
  };
  if (result._tag === "Failure") {
    return {
      ...kept,
      entries: previous?.entries ?? [],
      hasMore: previous?.hasMore ?? false,
      loading: false,
      error: formatBotConfigFailureCause(result.cause),
      ...(previous?.nextBeforeRevision === undefined
        ? {}
        : { nextBeforeRevision: previous.nextBeforeRevision }),
    };
  }
  return {
    ...kept,
    entries: mergeHistoryEntries(previous?.entries ?? [], result.value.entries),
    hasMore: result.value.hasMore ?? false,
    loading: false,
    error: null,
    ...(result.value.nextBeforeRevision === undefined
      ? {}
      : { nextBeforeRevision: result.value.nextBeforeRevision }),
  };
}

function applyInspectResult(
  previous: PersonaHistoryState | undefined,
  revision: Revision,
  revisionRaw: string,
  result: AtomCommandOutcome<PersonaHistoryQueryResponse>,
): PersonaHistoryState {
  const base = previous ?? { entries: [] };
  const loadingRevisions = { ...base.loadingRevisions };
  delete loadingRevisions[revisionRaw];
  const revisionErrors = { ...base.revisionErrors };
  if (result._tag === "Failure") {
    revisionErrors[revisionRaw] = formatBotConfigFailureCause(result.cause);
    return { ...base, loadingRevisions, revisionErrors };
  }
  const matched = result.value.entries.find((entry) => entry.revision === revision);
  if (matched === undefined) revisionErrors[revisionRaw] = m(msg("Revision content unavailable."));
  else delete revisionErrors[revisionRaw];
  return {
    ...base,
    entries: matched === undefined ? base.entries : mergeHistoryEntries(base.entries, [matched]),
    loadingRevisions,
    revisionErrors,
  };
}

export function ConnectedBotConfigModal({
  open,
  onOpenChange,
  environmentId,
  botId,
  initialSection,
  activeProjectId,
  skillForkId,
  providers: providersOverride,
  projects: projectsOverride,
  automationsSlot,
  onUploadAvatar,
}: ConnectedBotConfigModalProps) {
  const gt = useGT();
  const [retainedTarget, setRetainedTarget] = useState<{
    readonly environmentId: EnvironmentId;
    readonly botId: BotId;
    readonly initialSection?: BotConfigModalProps["initialSection"];
    readonly skillForkId?: ConversationId | undefined;
  } | null>(null);

  if (
    open &&
    environmentId !== null &&
    botId !== null &&
    (retainedTarget?.environmentId !== environmentId ||
      retainedTarget?.botId !== botId ||
      retainedTarget?.initialSection !== initialSection ||
      retainedTarget?.skillForkId !== skillForkId)
  ) {
    setRetainedTarget({
      environmentId,
      botId,
      skillForkId,
      ...(initialSection === undefined ? {} : { initialSection }),
    });
  }

  const effectiveEnvId = open ? environmentId : (retainedTarget?.environmentId ?? null);
  const effectiveBotId = open ? botId : (retainedTarget?.botId ?? null);
  const effectiveInitialSection = open ? initialSection : retainedTarget?.initialSection;
  const effectiveSkillForkId = open ? skillForkId : retainedTarget?.skillForkId;

  const domainProjection = useExodusDomainProjection(effectiveEnvId);
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();

  if (effectiveEnvId === null || effectiveBotId === null) return null;

  const bot = selectBotById(domainProjection.state, effectiveBotId);
  if (bot === undefined) {
    if (!open) return null;
    const isLoading = domainProjection.status === "loading" || domainProjection.status === "idle";
    return (
      <RelationDialog open={open} onOpenChange={onOpenChange} wide heading={gt("Bot settings")}>
        <div data-relation="relation-body">
          {isLoading ? (
            <div data-relation="skills-loading" aria-busy="true">
              <Spinner size="xs" tone="muted" />
              <span data-relation="relation-note">
                <T>Loading Bot…</T>
              </span>
            </div>
          ) : (
            <p data-relation="relation-note">
              <T>Bot was not found.</T>
            </p>
          )}
        </div>
      </RelationDialog>
    );
  }

  const providers = providersOverride ?? providersByEnvironment.get(effectiveEnvId) ?? [];
  const envProjects =
    projectsOverride ??
    allProjects.filter((p) => p.environmentId === effectiveEnvId && p.isScratch !== true);
  const scratchIds = new Set(
    allProjects
      .filter((p) => p.environmentId === effectiveEnvId && p.isScratch === true)
      .map((p) => p.id),
  );
  const resolvedProjectId =
    activeProjectId !== undefined
      ? activeProjectId
      : (selectMainBindingForBot(domainProjection.state, effectiveBotId, (id) => scratchIds.has(id))
          ?.projectId ?? null);

  return (
    <ConnectedBotConfigSession
      key={`${effectiveEnvId}:${effectiveBotId}`}
      open={open}
      onOpenChange={onOpenChange}
      environmentId={effectiveEnvId}
      bot={bot}
      domainState={domainProjection.state}
      providers={providers}
      projects={envProjects}
      activeProjectId={resolvedProjectId}
      skillScope={resolveBotSkillScope({
        state: domainProjection.state,
        bot,
        mainProjectId: resolvedProjectId,
        forkId: effectiveSkillForkId,
        isScratch: (id) => scratchIds.has(id),
      })}
      {...(effectiveInitialSection === undefined
        ? {}
        : { initialSection: effectiveInitialSection })}
      {...(automationsSlot === undefined ? {} : { automationsSlot })}
      {...(onUploadAvatar === undefined ? {} : { onUploadAvatar })}
    />
  );
}

interface SessionProps extends ModalControls {
  readonly environmentId: EnvironmentId;
  readonly bot: Bot;
  readonly domainState: DomainProjectionState;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly activeProjectId: ProjectId | null;
  readonly skillScope: BotSkillScope | null;
  readonly initialSection?: BotConfigModalProps["initialSection"];
  readonly automationsSlot?: ReactNode;
  readonly onUploadAvatar?: (file: File) => void;
}

type SaveFeedback =
  | { readonly status: "saving"; readonly requestId: CommandEnvelope["requestId"] }
  | { readonly status: "saved" }
  | { readonly status: "error"; readonly error: string };

function SkillCatalogRefresh({
  environmentId,
  cwd,
  instanceId,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly instanceId: ProviderInstanceId;
}) {
  // Settings may be the first view to ask the provider for this directory.
  useProviderSkillCatalogs(environmentId, cwd, [instanceId]);
  return null;
}

function ConnectedBotConfigSession(props: SessionProps) {
  const { environmentId, bot, domainState, providers, projects, activeProjectId, skillScope } =
    props;
  const skillCwd = projects.find(
    (project) => project.id === skillScope?.projectId && project.isScratch !== true,
  )?.workspaceRoot;
  const skillInstanceId = skillScope?.modelSelection?.instanceId;
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const runPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const runPersonaHistory = useAtomCommand(exodusStreams.personaHistory, { reportFailure: false });
  const runArchiveImpact = useAtomCommand(exodusStreams.lifecycleArchiveImpact, {
    reportFailure: false,
  });
  const runDeletionJob = useAtomCommand(exodusStreams.lifecycleDeletionJob, {
    reportFailure: false,
  });

  const [saveFeedback, setSaveFeedback] = useState<Record<string, SaveFeedback>>({});
  const [personaState, setPersonaState] = useState<PersonaSessionState>({
    loading: true,
    error: null,
    documents: null,
    historyByKind: {},
  });
  const [lifecycleFetch, setLifecycleFetch] = useState<LifecycleFetchState>({
    forLifecycle: null,
    status: bot.lifecycle === "active" ? "loading" : "idle",
    archiveImpact: null,
    deletionProgress: null,
    error: null,
  });
  const [mainSuccessorId, setMainSuccessorId] = useState<string | null>(null);
  const [roomSuccessors, setRoomSuccessors] = useState<Record<string, string | null>>({});

  const updateHistorySlice = (
    kind: PersonaDocumentKind,
    updater: (prev: PersonaHistoryState | undefined) => PersonaHistoryState,
  ) =>
    setPersonaState((cur) => ({
      ...cur,
      historyByKind: { ...cur.historyByKind, [kind]: updater(cur.historyByKind[kind]) },
    }));

  const fetchHistory = (
    kind: PersonaDocumentKind,
    opts?: {
      beforeRevision?: Revision;
      limit?: number;
      includeContent?: boolean;
      signal?: AbortSignal;
    },
  ) =>
    runPersonaHistory(
      {
        environmentId,
        input: {
          selector: { kind, botId: bot.botId },
          limit: opts?.limit ?? HISTORY_PAGE_LIMIT,
          includeContent: opts?.includeContent ?? false,
          ...(opts?.beforeRevision === undefined ? {} : { beforeRevision: opts.beforeRevision }),
        },
      },
      opts?.signal ? { signal: opts.signal } : undefined,
    );

  const loadInitialPersona = useEffectEvent((signal: AbortSignal) => {
    void Promise.all([
      runPersonaCurrent({ environmentId, input: { botId: bot.botId } }, { signal }),
      fetchHistory("self_agreement", { signal }),
      fetchHistory("self_habits", { signal }),
    ]).then(([currentRes, agreementRes, habitsRes]) => {
      if (signal.aborted) return;
      setPersonaState((cur) => ({
        loading: false,
        error:
          currentRes._tag === "Failure"
            ? formatBotConfigFailureCause(currentRes.cause)
            : !("publicBaseline" in currentRes.value)
              ? m(msg("Expected full Bot persona documents."))
              : null,
        documents:
          currentRes._tag === "Success" && "publicBaseline" in currentRes.value
            ? currentRes.value
            : cur.documents,
        historyByKind: {
          self_agreement: applyHistoryPageResult(cur.historyByKind.self_agreement, agreementRes),
          self_habits: applyHistoryPageResult(cur.historyByKind.self_habits, habitsRes),
        },
      }));
    });
  });

  const loadLifecycle = useEffectEvent((lifecycle: Bot["lifecycle"], signal: AbortSignal) => {
    if (lifecycle === "active") {
      void runArchiveImpact({ environmentId, input: { botId: bot.botId } }, { signal }).then(
        (res) => {
          if (signal.aborted) return;
          setLifecycleFetch(
            res._tag === "Failure"
              ? {
                  forLifecycle: lifecycle,
                  status: "error",
                  archiveImpact: null,
                  deletionProgress: null,
                  error: formatBotConfigFailureCause(res.cause),
                }
              : {
                  forLifecycle: lifecycle,
                  status: "ready",
                  archiveImpact: res.value,
                  deletionProgress: null,
                  error: null,
                },
          );
        },
      );
    } else if (lifecycle === "deleting" || lifecycle === "deleted") {
      void runDeletionJob({ environmentId, input: { botId: bot.botId } }, { signal }).then(
        (res) => {
          if (signal.aborted) return;
          setLifecycleFetch(
            res._tag === "Failure"
              ? {
                  forLifecycle: lifecycle,
                  status: "idle",
                  archiveImpact: null,
                  deletionProgress: null,
                  error: formatBotConfigFailureCause(res.cause),
                }
              : {
                  forLifecycle: lifecycle,
                  status: "ready",
                  archiveImpact: null,
                  deletionProgress: res.value.progress,
                  error: null,
                },
          );
        },
      );
    }
  });

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- fetches persona RPC snapshots once per open modal session and aborts on close
  useEffect(() => {
    const controller = new AbortController();
    loadInitialPersona(controller.signal);
    return () => controller.abort();
  }, []);

  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- loads archive impact or deletion job progress for the Bot's current lifecycle while open
  useEffect(() => {
    const controller = new AbortController();
    loadLifecycle(bot.lifecycle, controller.signal);
    return () => controller.abort();
  }, [bot.lifecycle]);

  const refreshPersonaKind = async (kind: PersonaDocumentKind) => {
    const [currentRes, historyRes] = await Promise.all([
      runPersonaCurrent({ environmentId, input: { botId: bot.botId } }),
      fetchHistory(kind),
    ]);
    setPersonaState((cur) => ({
      ...cur,
      documents:
        currentRes._tag === "Success" && "publicBaseline" in currentRes.value
          ? currentRes.value
          : cur.documents,
      historyByKind: {
        ...cur.historyByKind,
        [kind]: applyHistoryPageResult(cur.historyByKind[kind], historyRes),
      },
    }));
  };

  const handleLoadMoreHistory = async (kind: PersonaDocumentKind) => {
    const slice = personaState.historyByKind[kind];
    if (!slice?.nextBeforeRevision || slice.loading) return;
    updateHistorySlice(kind, (prev) => ({
      ...(prev ?? { entries: [] }),
      loading: true,
      error: null,
    }));
    const res = await fetchHistory(kind, { beforeRevision: slice.nextBeforeRevision });
    updateHistorySlice(kind, (prev) => applyHistoryPageResult(prev, res));
  };

  const handleInspectHistoryEntry = async (kind: PersonaDocumentKind, revisionRaw: string) => {
    const revision = parsePersonaRevision(revisionRaw);
    if (revision === null) return;
    updateHistorySlice(kind, (prev) => ({
      ...(prev ?? { entries: [] }),
      loadingRevisions: { ...prev?.loadingRevisions, [revisionRaw]: true },
    }));
    const res = await fetchHistory(kind, {
      beforeRevision: Revision.make(revision + 1),
      limit: 1,
      includeContent: true,
    });
    updateHistorySlice(kind, (prev) => applyInspectResult(prev, revision, revisionRaw, res));
  };

  const runCmd = async (
    field: string,
    envelope: CommandEnvelope,
    onSuccess?: (receipt: CommandReceipt) => void | Promise<void>,
  ): Promise<boolean> => {
    const { requestId } = envelope;
    setSaveFeedback((current) => ({ ...current, [field]: { status: "saving", requestId } }));
    const settle = (feedback: SaveFeedback) =>
      setSaveFeedback((current) => {
        const prior = current[field];
        return prior?.status === "saving" && prior.requestId === requestId
          ? { ...current, [field]: feedback }
          : current;
      });
    const res = await dispatchCommand(environmentId, envelope);
    if (res._tag === "Failure") {
      settle({ status: "error", error: formatBotConfigFailureCause(res.cause) });
      return false;
    }
    const receipt = res.value;
    if (receipt.outcome.kind === "error") {
      settle({ status: "error", error: formatCommandReceiptError(receipt.outcome.error) });
      return false;
    }
    if (
      (receipt.command === "persona.revert" || receipt.command === "persona.reset") &&
      Persona.isPersonaWriteConflict(receipt.outcome.value)
    ) {
      settle({
        status: "error",
        error: m(msg("Persona changed concurrently. Refreshed to latest revision.")),
      });
      await onSuccess?.(receipt);
      return false;
    }
    settle({ status: "saved" });
    await onSuccess?.(receipt);
    return true;
  };

  const voiceSettings = useBotVoiceSettings(
    environmentId,
    bot,
    props.open,
    saveFeedback.voiceProfile?.status === "saving",
    runCmd,
  );

  const setSaveFailure = (field: string, error: string) =>
    setSaveFeedback((current) => ({ ...current, [field]: { status: "error", error } }));

  const runBuilt = (field: string, built: EnvelopeBuildResult) => {
    if (!built.ok) {
      setSaveFailure(field, built.error);
      return;
    }
    void runCmd(field, built.envelope);
  };

  const lifecycleSameState = lifecycleFetch.forLifecycle === bot.lifecycle;
  const archiveImpact = lifecycleSameState ? lifecycleFetch.archiveImpact : null;
  const deletionProgress = lifecycleSameState ? lifecycleFetch.deletionProgress : null;
  const impactStatus = lifecycleSameState
    ? lifecycleFetch.status
    : bot.lifecycle === "active"
      ? "loading"
      : "idle";
  const impactError = lifecycleSameState ? lifecycleFetch.error : null;

  const runHandover = async (
    mode: "archive" | "permanentDelete",
    handover?: BotLifecycleHandoverSelection,
  ) => {
    const input = {
      domainState,
      botId: bot.botId,
      archiveImpact,
      successorMainBotId: handover?.successorMainBotId ?? mainSuccessorId,
      roomCoordinatorSuccessors: handover?.roomCoordinatorSuccessors ?? roomSuccessors,
      createRequestId: newExodusRequestId,
    };
    const plan =
      mode === "archive"
        ? buildArchiveWithHandoverEnvelopes(input)
        : buildPermanentDeleteWithHandoverEnvelopes(input);
    if (!plan.ok) {
      setSaveFailure("lifecycle", plan.error);
      return;
    }
    for (const coordEnv of plan.coordinatorEnvelopes) {
      if (!(await runCmd("lifecycle", coordEnv))) return;
    }
    await runCmd("lifecycle", plan.lifecycleEnvelope, (receipt) => {
      if (receipt.command === "bot.permanentDelete" && receipt.outcome.kind === "success") {
        setLifecycleFetch({
          forLifecycle: receipt.outcome.value.job.status === "completed" ? "deleted" : "deleting",
          status: "ready",
          archiveImpact: null,
          deletionProgress: receipt.outcome.value,
          error: null,
        });
      }
    });
  };

  const feedback = Object.values(saveFeedback);
  const saveError = feedback.find((entry) => entry.status === "error")?.error;
  const saveStatus: AutosaveState =
    saveError !== undefined
      ? "error"
      : feedback.some((entry) => entry.status === "saving")
        ? "saving"
        : feedback.length > 0
          ? "saved"
          : "idle";

  const view = mapDomainBotToConfigView({
    domainState,
    botId: bot.botId,
    providers,
    projects,
    activeProjectId,
    skillScope,
    personaDocs: {
      documents: personaState.documents,
      historyByKind: personaState.historyByKind,
      onLoadMoreHistory: (kind) => void handleLoadMoreHistory(kind),
      onInspectHistoryEntry: (kind, revision) => void handleInspectHistoryEntry(kind, revision),
    },
    archiveImpact,
    deletionProgress,
    archiveImpactStatus: impactStatus,
    archiveImpactError: impactError,
  });
  if (view === null) return null;

  const cwd =
    activeProjectId === null
      ? null
      : (projects.find((p) => p.id === activeProjectId)?.workspaceRoot ?? null);

  return (
    <BotConfigModal
      open={props.open}
      onOpenChange={props.onOpenChange}
      {...(props.initialSection === undefined ? {} : { initialSection: props.initialSection })}
      {...(props.automationsSlot === undefined ? {} : { automationsSlot: props.automationsSlot })}
      bot={view.bot}
      voiceSettings={voiceSettings}
      models={view.models}
      efforts={view.efforts}
      projects={view.projects}
      skillCatalogRefresh={
        props.open && skillCwd && skillInstanceId ? (
          <SkillCatalogRefresh
            environmentId={environmentId}
            cwd={skillCwd}
            instanceId={skillInstanceId}
          />
        ) : null
      }
      globalSkills={view.globalSkills}
      projectSkills={view.projectSkills}
      persona={view.persona}
      personaLoading={personaState.loading}
      personaError={personaState.error}
      saveStatus={saveStatus}
      {...(saveError === undefined ? {} : { saveError })}
      deletionImpact={view.deletionImpact}
      lifecycleBlockers={{
        ...view.lifecycleBlockers,
        selectedMainSuccessorId: mainSuccessorId,
        onSelectMainSuccessor: setMainSuccessorId,
        selectedRoomSuccessors: roomSuccessors,
        onSelectRoomSuccessor: (roomId, id) =>
          setRoomSuccessors((prev) => ({ ...prev, [roomId]: id })),
        onResumeDeletionCleanup: () =>
          void runCmd(
            "lifecycle",
            buildResumeDeletionCleanupEnvelope({
              botId: bot.botId,
              ...(deletionProgress ? { jobId: deletionProgress.job.jobId } : {}),
              requestId: newExodusRequestId(),
            }),
            (receipt) => {
              if (
                receipt.command === "bot.resumeDeletionCleanup" &&
                receipt.outcome.kind === "success"
              ) {
                setLifecycleFetch({
                  forLifecycle: bot.lifecycle,
                  status: "ready",
                  archiveImpact: null,
                  deletionProgress: receipt.outcome.value,
                  error: null,
                });
              }
            },
          ),
      }}
      onNameChange={(name) =>
        runBuilt("name", buildRenameBotEnvelope({ bot, name, requestId: newExodusRequestId() }))
      }
      onPickAvatar={(avatar) =>
        void runCmd(
          "avatar",
          buildUpdateAvatarEnvelope({ bot, avatar, requestId: newExodusRequestId() }),
        )
      }
      onUploadAvatar={
        props.onUploadAvatar ??
        ((file) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") {
              void runCmd(
                "avatar",
                buildUpdateAvatarEnvelope({
                  bot,
                  avatar: reader.result,
                  requestId: newExodusRequestId(),
                }),
              );
            }
          };
          reader.onerror = () => {
            setSaveFailure("avatar", m(msg("Could not read the selected image file.")));
          };
          reader.readAsDataURL(file);
        })
      }
      onSelectModel={(modelOptionId) =>
        void runCmd(
          "defaultModel",
          buildUpdateDefaultModelEnvelope({
            bot,
            defaultModel: resolveDefaultModelSelection({ bot, providers, modelOptionId, cwd }),
            requestId: newExodusRequestId(),
          }),
        )
      }
      onSelectEffort={(effort) => {
        if (bot.defaultModel === null) return;
        void runCmd(
          "defaultModel",
          buildUpdateDefaultModelEnvelope({
            bot,
            defaultModel: { ...bot.defaultModel, effort },
            requestId: newExodusRequestId(),
          }),
        );
      }}
      onToggleProjectGrant={(projectId, granted) =>
        runBuilt(
          `project:${projectId}`,
          buildToggleProjectGrantEnvelope({
            domainState,
            botId: bot.botId,
            projectId: ProjectId.make(projectId),
            granted,
            requestId: newExodusRequestId(),
          }),
        )
      }
      onToggleSkill={(skillId, enabled) =>
        void runCmd(
          `skill:${skillId}`,
          buildToggleSkillEnvelope({
            domainState,
            botId: bot.botId,
            skillId: SkillId.make(skillId),
            enabled,
            requestId: newExodusRequestId(),
          }),
        )
      }
      onRevertPersona={(kind, expectedRevision) =>
        void runCmd(
          `persona:${kind}`,
          buildRevertPersonaEnvelope({
            botId: bot.botId,
            kind,
            expectedRevision,
            requestId: newExodusRequestId(),
          }),
          () => refreshPersonaKind(kind),
        )
      }
      onResetPersona={(kind, expectedRevision) =>
        void runCmd(
          `persona:${kind}`,
          buildResetPersonaEnvelope({
            botId: bot.botId,
            kind,
            expectedRevision,
            requestId: newExodusRequestId(),
          }),
          () => refreshPersonaKind(kind),
        )
      }
      {...(bot.lifecycle === "active" && !bot.isMain
        ? {
            onSetMainBot: () =>
              void runCmd(
                "lifecycle",
                makeSetMainBotEnvelope({
                  requestId: newExodusRequestId(),
                  expectedVersion: bot.version,
                  botId: bot.botId,
                }),
              ),
          }
        : {})}
      onArchiveBot={(handover) => void runHandover("archive", handover)}
      onRestoreBot={() =>
        void runCmd("lifecycle", buildRestoreBotEnvelope({ bot, requestId: newExodusRequestId() }))
      }
      onDeleteBot={(handover) => void runHandover("permanentDelete", handover)}
    />
  );
}
