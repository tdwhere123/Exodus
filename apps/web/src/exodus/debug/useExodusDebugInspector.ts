/* oxlint-disable exodus/no-untranslated-copy -- dev-only debug hook surfaces developer diagnostic errors intentionally kept out of i18n catalogs */
import { useAtomValue } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { selectPhysicalResourceWaitSummary } from "@exodus/client-runtime/host";
import {
  emptyObservationProjectionState,
  foldObservationProjectionStream,
  type ObservationProjectionState,
} from "@exodus/client-runtime/observation";
import { selectMainBindingForBot } from "@exodus/client-runtime/conversation";
import { selectMainBot } from "@exodus/client-runtime/bot";
import type {
  EnvironmentId,
  ProjectId,
  Bot,
  BotId,
  RoomId,
} from "@exodus/contracts/protocol/identity";
import type { HostResourcesSnapshot, ResourceTelemetrySnapshot } from "@exodus/contracts/host";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EvidenceQueryRequest, EvidenceQueryResponse } from "@exodus/contracts/source";
import type {
  PersonaBotDocuments,
  PersonaDocumentKind,
  PersonaDocumentSelector,
  PersonaHistoryEntry,
} from "@exodus/contracts/bot";
import type { Room, SegmentRestartMode } from "@exodus/contracts/conversation";
import * as Option from "effect/Option";
import { AsyncResult, Atom } from "effect/reactivity";
import { useState } from "react";

import { useProjects, useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  buildDebugRuntimeTelemetry,
  buildForkDebugEnvelope,
  buildObservationHealthView,
  buildSegmentRestartDebugEnvelope,
  buildSegmentSwitchDebugEnvelope,
  buildStartWorkerDebugEnvelope,
  exodusDispatchCommand,
  exodusEvidenceQueryCommand,
  exodusHostResourcesAtom,
  exodusObservationSnapshotCommand,
  exodusObservationSubscriptionAtom,
  exodusPersonaCurrentCommand,
  exodusPersonaHistoryCommand,
  exodusProjectionSubscriptionAtom,
  exodusResourceTelemetryAtom,
  formatDebugFailureCause,
  formatTimestampMs,
  listBotsAndRooms,
  summarizeCommandReceipt,
} from "./exodusDebugClient";
import type {
  DebugActionsController,
  DebugCommandReceiptSummary,
  DebugEvidenceController,
  DebugInspectorStatus,
  DebugObservationController,
  DebugPersonaController,
  DebugRuntimeTelemetry,
  ExodusDebugInspectorController,
  TriggerForkInput,
  TriggerWorkerInput,
} from "./exodusDebugTypes";

const EMPTY_PROJECTION_ATOM = Atom.make(
  AsyncResult.initial<DomainProjectionState, never>(false),
).pipe(Atom.withLabel("web-exodus-debug-projection:empty"));

const EMPTY_OBSERVATION_ATOM = Atom.make(
  AsyncResult.initial<ObservationProjectionState, never>(false),
).pipe(Atom.withLabel("web-exodus-debug-observation:empty"));

const EMPTY_HOST_RESOURCES_ATOM = Atom.make(
  AsyncResult.initial<HostResourcesSnapshot, never>(false),
).pipe(Atom.withLabel("web-exodus-debug-host-resources:empty"));

const EMPTY_RESOURCE_TELEMETRY_ATOM = Atom.make(
  AsyncResult.initial<ResourceTelemetrySnapshot, never>(false),
).pipe(Atom.withLabel("web-exodus-debug-resource-telemetry:empty"));

interface ScopedValue<T> {
  readonly environmentId: EnvironmentId;
  readonly value: T;
}

interface ManualObservationSnapshot {
  readonly environmentId: EnvironmentId;
  readonly state: ObservationProjectionState;
  readonly refreshedAtMs: number;
  readonly refreshedAt: string | null;
}

interface EvidenceQueryState {
  readonly environmentId: EnvironmentId | null;
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly lastRequest: EvidenceQueryRequest | null;
  readonly result: EvidenceQueryResponse | null;
  readonly errorMessage: string | null;
}

interface PersonaQueryState {
  readonly environmentId: EnvironmentId | null;
  readonly status: "idle" | "loading" | "error" | "ready";
  readonly loadedBotId: BotId | null;
  readonly documents: PersonaBotDocuments | null;
  readonly historyByKind: Partial<Record<PersonaDocumentKind, ReadonlyArray<PersonaHistoryEntry>>>;
  readonly historyLoadingKind: PersonaDocumentKind | null;
  readonly errorMessage: string | null;
}

const INITIAL_EVIDENCE_STATE: EvidenceQueryState = {
  environmentId: null,
  status: "idle",
  lastRequest: null,
  result: null,
  errorMessage: null,
};

const INITIAL_PERSONA_STATE: PersonaQueryState = {
  environmentId: null,
  status: "idle",
  loadedBotId: null,
  documents: null,
  historyByKind: {},
  historyLoadingKind: null,
  errorMessage: null,
};

function asyncResultTimestamp(result: AsyncResult.AsyncResult<unknown, unknown>): number {
  if (result._tag === "Success") return result.timestamp;
  if (result._tag === "Failure") return Option.getOrNull(result.previousSuccess)?.timestamp ?? 0;
  return 0;
}

function resolveInspectorStatus(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectionResult: AsyncResult.AsyncResult<DomainProjectionState, unknown>;
  readonly botCount: number;
  readonly roomCount: number;
}): { readonly status: DebugInspectorStatus; readonly errorMessage: string | null } {
  if (input.environmentId === null) {
    return { status: "empty", errorMessage: null };
  }
  const value = AsyncResult.value(input.projectionResult);
  if (input.projectionResult._tag === "Initial") {
    return { status: "loading", errorMessage: null };
  }
  if (input.projectionResult._tag === "Failure" && Option.isNone(value)) {
    return { status: "error", errorMessage: formatDebugFailureCause(input.projectionResult.cause) };
  }
  if (input.botCount === 0 && input.roomCount === 0) {
    return { status: "empty", errorMessage: null };
  }
  return { status: "ready", errorMessage: null };
}

function resolveScopedContextIds(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projection: DomainProjectionState;
  readonly bots: ReadonlyArray<Bot>;
  readonly rooms: ReadonlyArray<Room>;
  readonly environmentProjectIds: ReadonlySet<ProjectId>;
  readonly scratchProjectIds: ReadonlySet<ProjectId>;
  readonly botOverride: ScopedValue<BotId | null> | null;
  readonly roomOverride: ScopedValue<RoomId | null> | null;
  readonly projectOverride: ScopedValue<ProjectId | null> | null;
}) {
  const defaultBotId = selectMainBot(input.projection)?.botId ?? input.bots[0]?.botId ?? null;
  const scopedBot =
    input.botOverride !== null && input.botOverride.environmentId === input.environmentId
      ? input.botOverride.value
      : null;
  const selectedBotId =
    scopedBot !== null && input.bots.some((bot) => bot.botId === scopedBot)
      ? scopedBot
      : defaultBotId;

  const scopedRoom =
    input.roomOverride !== null && input.roomOverride.environmentId === input.environmentId
      ? input.roomOverride.value
      : null;
  const selectedRoomId =
    scopedRoom !== null && input.rooms.some((room) => room.roomId === scopedRoom)
      ? scopedRoom
      : (input.rooms[0]?.roomId ?? null);

  const defaultProjectId =
    (selectedBotId === null
      ? null
      : selectMainBindingForBot(input.projection, selectedBotId, (id) =>
          input.scratchProjectIds.has(id),
        )?.projectId) ?? null;
  const hasProjectOverride =
    input.projectOverride !== null && input.projectOverride.environmentId === input.environmentId;
  const rawProjectOverride = hasProjectOverride ? input.projectOverride.value : undefined;
  const selectedProjectId =
    rawProjectOverride !== undefined
      ? rawProjectOverride !== null && !input.environmentProjectIds.has(rawProjectOverride)
        ? defaultProjectId
        : rawProjectOverride
      : defaultProjectId;

  return { selectedBotId, selectedRoomId, selectedProjectId };
}

function useObservationInspector(
  environmentId: EnvironmentId | null,
  selectedBotId: BotId | null,
): DebugObservationController {
  const observationSubResult = useAtomValue(
    environmentId === null
      ? EMPTY_OBSERVATION_ATOM
      : exodusObservationSubscriptionAtom({ environmentId, input: {} }),
  );
  const runSnapshot = useAtomCommand(exodusObservationSnapshotCommand, { reportFailure: false });
  const [manual, setManual] = useState<ManualObservationSnapshot | null>(null);
  const [refreshError, setRefreshError] = useState<ScopedValue<string | null> | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const subTimestampMs = asyncResultTimestamp(observationSubResult);
  const subState = AsyncResult.getOrElse(observationSubResult, () => null);
  const activeManual =
    manual !== null &&
    manual.environmentId === environmentId &&
    manual.refreshedAtMs >= subTimestampMs
      ? manual
      : null;

  const status: DebugObservationController["status"] =
    environmentId === null
      ? "ready"
      : activeManual === null && observationSubResult._tag === "Initial"
        ? "loading"
        : activeManual === null &&
            observationSubResult._tag === "Failure" &&
            subState === null
          ? "error"
          : "ready";

  const scopedError =
    refreshError !== null && refreshError.environmentId === environmentId
      ? refreshError.value
      : null;
  const errorMessage =
    scopedError ??
    (status === "error" && observationSubResult._tag === "Failure"
      ? formatDebugFailureCause(observationSubResult.cause)
      : null);

  const refresh = async () => {
    if (environmentId === null) return;
    setRefreshing(true);
    setRefreshError({ environmentId, value: null });
    const result = await runSnapshot({
      environmentId,
      input: selectedBotId === null ? {} : { botId: selectedBotId },
    });
    setRefreshing(false);
    if (result._tag === "Failure") {
      setRefreshError({ environmentId, value: formatDebugFailureCause(result.cause) });
      return;
    }
    const folded = foldObservationProjectionStream(
      [{ kind: "snapshot", snapshot: result.value }],
      emptyObservationProjectionState,
    );
    setManual({
      environmentId,
      state: folded,
      refreshedAtMs: result.timestamp,
      refreshedAt: formatTimestampMs(result.timestamp),
    });
  };

  return {
    status,
    errorMessage,
    refreshing,
    health: buildObservationHealthView(
      activeManual?.state ?? subState ?? emptyObservationProjectionState,
      activeManual?.refreshedAt ?? formatTimestampMs(subTimestampMs),
    ),
    refresh,
  };
}

function useCommandDispatchInspector(input: {
  readonly environmentId: EnvironmentId | null;
  readonly selectedBotId: BotId | null;
  readonly selectedProjectId: ProjectId | null;
  readonly telemetry: DebugRuntimeTelemetry;
  readonly lastReceipt: DebugCommandReceiptSummary | null;
  readonly onReceipt: (environmentId: EnvironmentId, summary: DebugCommandReceiptSummary) => void;
}): DebugActionsController {
  const { environmentId, selectedBotId, selectedProjectId, telemetry } = input;
  const runDispatch = useAtomCommand(exodusDispatchCommand, { reportFailure: false });
  const [busyCommand, setBusyCommand] = useState<string | null>(null);
  const [errorState, setErrorState] = useState<ScopedValue<string | null> | null>(null);

  const executeDispatch = async (envelope: CommandEnvelope) => {
    if (environmentId === null) return;
    setBusyCommand(envelope.command);
    setErrorState({ environmentId, value: null });
    const result = await runDispatch({ environmentId, input: envelope });
    setBusyCommand(null);
    if (result._tag === "Failure") {
      setErrorState({ environmentId, value: formatDebugFailureCause(result.cause) });
      return;
    }
    const summary = summarizeCommandReceipt(result.value);
    input.onReceipt(environmentId, summary);
    if (summary.outcomeKind === "error") {
      setErrorState({ environmentId, value: summary.summary });
    }
  };

  const triggerWorker = async (worker: TriggerWorkerInput) => {
    if (environmentId === null || selectedBotId === null || telemetry.mainBinding === null) {
      if (environmentId !== null) {
        setErrorState({
          environmentId,
          value: "Selected bot requires an active Main binding before starting a worker.",
        });
      }
      return;
    }
    const built = buildStartWorkerDebugEnvelope({
      botId: selectedBotId,
      originConversationId: telemetry.mainBinding.conversationId,
      originBindingId: telemetry.mainBinding.bindingId,
      projectId: selectedProjectId,
      worker,
    });
    if (!built.ok) {
      setErrorState({ environmentId, value: built.error });
      return;
    }
    await executeDispatch(built.envelope);
  };

  const triggerFork = async (fork: TriggerForkInput) => {
    if (environmentId === null || telemetry.mainBinding === null) {
      if (environmentId !== null) {
        setErrorState({
          environmentId,
          value: "Selected bot requires an active Main binding before creating a fork.",
        });
      }
      return;
    }
    const built = buildForkDebugEnvelope({
      originConversationId: telemetry.mainBinding.conversationId,
      originBindingId: telemetry.mainBinding.bindingId,
      targetProjectId: selectedProjectId,
      fork,
    });
    if (!built.ok) {
      setErrorState({ environmentId, value: built.error });
      return;
    }
    await executeDispatch(built.envelope);
  };

  const triggerSegmentSwitch = async (createNew = false) => {
    if (environmentId === null || selectedBotId === null) return;
    const envelope = buildSegmentSwitchDebugEnvelope({
      botId: selectedBotId,
      projectId: selectedProjectId,
      expectedVersion: telemetry.currentSegment?.currentBinding.version ?? null,
      createNew,
    });
    await executeDispatch(envelope);
  };

  const triggerSegmentRestart = async (mode: SegmentRestartMode) => {
    if (environmentId === null || selectedBotId === null || telemetry.currentSegment === null) {
      return;
    }
    const envelope = buildSegmentRestartDebugEnvelope({
      botId: selectedBotId,
      mode,
      expectedVersion: telemetry.currentSegment.currentBinding.version,
    });
    await executeDispatch(envelope);
  };

  return {
    busyCommand,
    lastReceipt: input.lastReceipt,
    lastError:
      errorState !== null && errorState.environmentId === environmentId ? errorState.value : null,
    canStartWorker:
      environmentId !== null && selectedBotId !== null && telemetry.mainBinding !== null,
    canCreateFork:
      environmentId !== null && selectedBotId !== null && telemetry.mainBinding !== null,
    canSwitchSegment: environmentId !== null && selectedBotId !== null,
    canRestartSegment:
      environmentId !== null && selectedBotId !== null && telemetry.currentSegment !== null,
    triggerWorker,
    triggerFork,
    triggerSegmentSwitch,
    triggerSegmentRestart,
  };
}

function useEvidenceInspector(environmentId: EnvironmentId | null): DebugEvidenceController {
  const runEvidenceQuery = useAtomCommand(exodusEvidenceQueryCommand, { reportFailure: false });
  const [state, setState] = useState<EvidenceQueryState>(INITIAL_EVIDENCE_STATE);

  const query = async (request: EvidenceQueryRequest) => {
    if (environmentId === null) return;
    setState({
      environmentId,
      status: "loading",
      lastRequest: request,
      result: null,
      errorMessage: null,
    });
    const result = await runEvidenceQuery({ environmentId, input: request });
    if (result._tag === "Failure") {
      setState({
        environmentId,
        status: "error",
        lastRequest: request,
        result: null,
        errorMessage: formatDebugFailureCause(result.cause),
      });
      return;
    }
    setState({
      environmentId,
      status: "ready",
      lastRequest: request,
      result: result.value,
      errorMessage: null,
    });
  };

  const scoped = state.environmentId === environmentId ? state : INITIAL_EVIDENCE_STATE;
  return {
    status: scoped.status,
    lastRequest: scoped.lastRequest,
    result: scoped.result,
    errorMessage: scoped.errorMessage,
    query,
  };
}

function usePersonaInspector(environmentId: EnvironmentId | null): DebugPersonaController {
  const runPersonaCurrent = useAtomCommand(exodusPersonaCurrentCommand, { reportFailure: false });
  const runPersonaHistory = useAtomCommand(exodusPersonaHistoryCommand, { reportFailure: false });
  const [state, setState] = useState<PersonaQueryState>(INITIAL_PERSONA_STATE);

  const refreshCurrent = async (botId: BotId) => {
    if (environmentId === null) return;
    const preserveHistory =
      state.environmentId === environmentId && state.loadedBotId === botId
        ? state.historyByKind
        : {};
    setState({
      environmentId,
      status: "loading",
      loadedBotId: botId,
      documents: null,
      historyByKind: preserveHistory,
      historyLoadingKind: null,
      errorMessage: null,
    });
    const result = await runPersonaCurrent({ environmentId, input: { botId } });
    if (result._tag === "Failure") {
      setState({
        environmentId,
        status: "error",
        loadedBotId: botId,
        documents: null,
        historyByKind: preserveHistory,
        historyLoadingKind: null,
        errorMessage: formatDebugFailureCause(result.cause),
      });
      return;
    }
    const documents = "publicBaseline" in result.value ? result.value : null;
    setState({
      environmentId,
      status: documents === null ? "error" : "ready",
      loadedBotId: botId,
      documents,
      historyByKind: preserveHistory,
      historyLoadingKind: null,
      errorMessage: documents === null ? "Expected full bot persona document bundle." : null,
    });
  };

  const loadHistory = async (selector: PersonaDocumentSelector) => {
    if (environmentId === null) return;
    const base = state.environmentId === environmentId ? state : INITIAL_PERSONA_STATE;
    setState({
      ...base,
      environmentId,
      historyLoadingKind: selector.kind,
      errorMessage: null,
    });
    const result = await runPersonaHistory({ environmentId, input: { selector } });
    if (result._tag === "Failure") {
      setState((current) => ({
        ...current,
        environmentId,
        historyLoadingKind: null,
        errorMessage: formatDebugFailureCause(result.cause),
      }));
      return;
    }
    setState((current) => ({
      ...current,
      environmentId,
      historyLoadingKind: null,
      historyByKind: {
        ...current.historyByKind,
        [selector.kind]: result.value.entries,
      },
    }));
  };

  const scoped = state.environmentId === environmentId ? state : INITIAL_PERSONA_STATE;
  return {
    status: scoped.status,
    loadedBotId: scoped.loadedBotId,
    documents: scoped.documents,
    historyByKind: scoped.historyByKind,
    historyLoadingKind: scoped.historyLoadingKind,
    errorMessage: scoped.errorMessage,
    refreshCurrent,
    loadHistory,
  };
}

export function useExodusDebugInspector(): ExodusDebugInspectorController {
  const environmentId = usePrimaryEnvironmentId();
  const allProjects = useProjects();
  const threadShells = useThreadShells(environmentId !== null);
  const projectionResult = useAtomValue(
    environmentId === null
      ? EMPTY_PROJECTION_ATOM
      : exodusProjectionSubscriptionAtom({ environmentId, input: {} }),
  );
  const hostResourcesResult = useAtomValue(
    environmentId === null
      ? EMPTY_HOST_RESOURCES_ATOM
      : exodusHostResourcesAtom({ environmentId, input: {} }),
  );
  const resourceTelemetryResult = useAtomValue(
    environmentId === null
      ? EMPTY_RESOURCE_TELEMETRY_ATOM
      : exodusResourceTelemetryAtom({ environmentId, input: {} }),
  );

  const [botOverride, setBotOverride] = useState<ScopedValue<BotId | null> | null>(null);
  const [roomOverride, setRoomOverride] = useState<ScopedValue<RoomId | null> | null>(null);
  const [projectOverride, setProjectOverride] = useState<ScopedValue<ProjectId | null> | null>(
    null,
  );
  const [receiptState, setReceiptState] =
    useState<ScopedValue<DebugCommandReceiptSummary> | null>(null);

  const projection = AsyncResult.getOrElse(projectionResult, () => emptyDomainProjectionState);
  const physicalResource = selectPhysicalResourceWaitSummary(
    AsyncResult.getOrElse(hostResourcesResult, () => null),
    AsyncResult.getOrElse(resourceTelemetryResult, () => null),
  );
  const { bots, rooms } = listBotsAndRooms(projection);
  const environmentProjects = allProjects.filter(
    (project) => project.environmentId === environmentId && project.isScratch !== true,
  );
  const environmentProjectIds = new Set(environmentProjects.map((project) => project.id));
  const scratchProjectIds = new Set(
    allProjects
      .filter((project) => project.environmentId === environmentId && project.isScratch === true)
      .map((project) => project.id),
  );

  const { selectedBotId, selectedRoomId, selectedProjectId } = resolveScopedContextIds({
    environmentId,
    projection,
    bots,
    rooms,
    environmentProjectIds,
    scratchProjectIds,
    botOverride,
    roomOverride,
    projectOverride,
  });

  const lastReceipt =
    receiptState !== null && receiptState.environmentId === environmentId
      ? receiptState.value
      : null;
  const telemetry = buildDebugRuntimeTelemetry({
    projection,
    selectedBotId,
    selectedRoomId,
    selectedProjectId,
    scratchProjectIds,
    threadShells:
      environmentId === null
        ? []
        : threadShells.filter((shell) => shell.environmentId === environmentId),
    lastReceipt,
  });

  const statusMeta = resolveInspectorStatus({
    environmentId,
    projectionResult,
    botCount: bots.length,
    roomCount: rooms.length,
  });

  const observation = useObservationInspector(environmentId, selectedBotId);
  const actions = useCommandDispatchInspector({
    environmentId,
    selectedBotId,
    selectedProjectId,
    telemetry,
    lastReceipt,
    onReceipt: (envId, summary) => setReceiptState({ environmentId: envId, value: summary }),
  });
  const evidence = useEvidenceInspector(environmentId);
  const persona = usePersonaInspector(environmentId);

  return {
    status: statusMeta.status,
    errorMessage: statusMeta.errorMessage,
    environmentId,
    projectionCursorLabel:
      projection.cursor === null
        ? null
        : `${projection.cursor.streamId}#${projection.cursor.sequence}`,
    bots,
    selectedBotId,
    onSelectBotId: (botId) => {
      if (environmentId === null) return;
      setBotOverride({ environmentId, value: botId });
      setProjectOverride(null);
    },
    rooms,
    selectedRoomId,
    onSelectRoomId: (roomId) => {
      if (environmentId === null) return;
      setRoomOverride({ environmentId, value: roomId });
    },
    projects: environmentProjects.map((project) => ({
      id: project.id,
      title: project.title,
      workspaceRoot: project.workspaceRoot,
    })),
    selectedProjectId,
    onSelectProjectId: (projectId) => {
      if (environmentId === null) return;
      setProjectOverride({ environmentId, value: projectId });
    },
    telemetry,
    physicalResource,
    observation,
    actions,
    evidence,
    persona,
  };
}
