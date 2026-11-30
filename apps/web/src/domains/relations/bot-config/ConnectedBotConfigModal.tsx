import { Persona, selectBotById } from "@exodus/client-runtime/bot";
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
  type EnvironmentId,
} from "@exodus/contracts/protocol/identity";
import type * as Cause from "effect/Cause";
import { msg, T, useGT } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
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

const HISTORY_PAGE_LIMIT = 10;

export interface ConnectedBotConfigModalProps extends ModalControls {
  readonly environmentId: EnvironmentId | null;
  readonly botId: BotId | null;
  readonly initialSection?: BotConfigModalProps["initialSection"];
  readonly activeProjectId?: ProjectId | null;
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
  providers: providersOverride,
  projects: projectsOverride,
  automationsSlot,
  onUploadAvatar,
}: ConnectedBotConfigModalProps) {
  const gt = useGT();
  const domainProjection = useExodusDomainProjection(open ? environmentId : null);
  const providersByEnvironment = useEnvironmentProviders();
  const allProjects = useProjects();

  if (!open || environmentId === null || botId === null) return null;

  const bot = selectBotById(domainProjection.state, botId);
  if (bot === undefined) {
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

  const providers = providersOverride ?? providersByEnvironment.get(environmentId) ?? [];
  const envProjects =
    projectsOverride ??
    allProjects.filter((p) => p.environmentId === environmentId && p.isScratch !== true);
  const scratchIds = new Set(
    allProjects
      .filter((p) => p.environmentId === environmentId && p.isScratch === true)
      .map((p) => p.id),
  );
  const resolvedProjectId =
    activeProjectId !== undefined
      ? activeProjectId
      : (selectMainBindingForBot(domainProjection.state, botId, (id) => scratchIds.has(id))
          ?.projectId ?? null);

  return (
    <ConnectedBotConfigSession
      key={`${environmentId}:${botId}`}
      open={open}
      onOpenChange={onOpenChange}
      environmentId={environmentId}
      bot={bot}
      domainState={domainProjection.state}
      providers={providers}
      projects={envProjects}
      activeProjectId={resolvedProjectId}
      {...(initialSection === undefined ? {} : { initialSection })}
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
  readonly initialSection?: BotConfigModalProps["initialSection"];
  readonly automationsSlot?: ReactNode;
  readonly onUploadAvatar?: (file: File) => void;
}

function ConnectedBotConfigSession(props: SessionProps) {
  const { environmentId, bot, domainState, providers, projects, activeProjectId } = props;
  const dispatchCommand = useExodusDispatchCommand({ reportFailure: false });
  const runPersonaCurrent = useAtomCommand(exodusStreams.personaCurrent, { reportFailure: false });
  const runPersonaHistory = useAtomCommand(exodusStreams.personaHistory, { reportFailure: false });
  const runArchiveImpact = useAtomCommand(exodusStreams.lifecycleArchiveImpact, {
    reportFailure: false,
  });
  const runDeletionJob = useAtomCommand(exodusStreams.lifecycleDeletionJob, {
    reportFailure: false,
  });

  const [saveStatus, setSaveStatus] = useState<AutosaveState>("idle");
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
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
    envelope: CommandEnvelope,
    onSuccess?: (receipt: CommandReceipt) => void | Promise<void>,
  ): Promise<boolean> => {
    setSaveStatus("saving");
    setSaveError(undefined);
    const res = await dispatchCommand(environmentId, envelope);
    if (res._tag === "Failure") {
      setSaveStatus("error");
      setSaveError(formatBotConfigFailureCause(res.cause));
      return false;
    }
    const receipt = res.value;
    if (receipt.outcome.kind === "error") {
      setSaveStatus("error");
      setSaveError(formatCommandReceiptError(receipt.outcome.error));
      return false;
    }
    if (
      (receipt.command === "persona.revert" || receipt.command === "persona.reset") &&
      Persona.isPersonaWriteConflict(receipt.outcome.value)
    ) {
      setSaveStatus("error");
      setSaveError(m(msg("Persona changed concurrently. Refreshed to latest revision.")));
      await onSuccess?.(receipt);
      return false;
    }
    setSaveStatus("saved");
    setSaveError(undefined);
    await onSuccess?.(receipt);
    return true;
  };

  const runBuilt = (built: EnvelopeBuildResult) => {
    if (!built.ok) {
      setSaveStatus("error");
      setSaveError(built.error);
      return;
    }
    void runCmd(built.envelope);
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
      setSaveStatus("error");
      setSaveError(plan.error);
      return;
    }
    for (const coordEnv of plan.coordinatorEnvelopes) {
      if (!(await runCmd(coordEnv))) return;
    }
    await runCmd(plan.lifecycleEnvelope, (receipt) => {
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

  const view = mapDomainBotToConfigView({
    domainState,
    botId: bot.botId,
    providers,
    projects,
    activeProjectId,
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
      models={view.models}
      efforts={view.efforts}
      projects={view.projects}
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
        runBuilt(buildRenameBotEnvelope({ bot, name, requestId: newExodusRequestId() }))
      }
      onPickAvatar={(avatar) =>
        void runCmd(buildUpdateAvatarEnvelope({ bot, avatar, requestId: newExodusRequestId() }))
      }
      onUploadAvatar={
        props.onUploadAvatar ??
        ((file) => {
          const reader = new FileReader();
          reader.onload = () => {
            if (typeof reader.result === "string") {
              void runCmd(
                buildUpdateAvatarEnvelope({
                  bot,
                  avatar: reader.result,
                  requestId: newExodusRequestId(),
                }),
              );
            }
          };
          reader.onerror = () => {
            setSaveStatus("error");
            setSaveError(m(msg("Could not read the selected image file.")));
          };
          reader.readAsDataURL(file);
        })
      }
      onSelectModel={(modelOptionId) =>
        void runCmd(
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
          buildUpdateDefaultModelEnvelope({
            bot,
            defaultModel: { ...bot.defaultModel, effort },
            requestId: newExodusRequestId(),
          }),
        );
      }}
      onToggleProjectGrant={(projectId, granted) =>
        runBuilt(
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
          buildResetPersonaEnvelope({
            botId: bot.botId,
            kind,
            expectedRevision,
            requestId: newExodusRequestId(),
          }),
          () => refreshPersonaKind(kind),
        )
      }
      onArchiveBot={(handover) => void runHandover("archive", handover)}
      onRestoreBot={() =>
        void runCmd(buildRestoreBotEnvelope({ bot, requestId: newExodusRequestId() }))
      }
      onDeleteBot={(handover) => void runHandover("permanentDelete", handover)}
    />
  );
}
