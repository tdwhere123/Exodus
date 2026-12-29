import { MessageId } from "@exodus/contracts/protocol/identity";
import type {
  AgentRuntimeAbortInput,
  AgentRuntimeForkInput,
  AgentRuntimeInteractionResponseInput,
  AgentRuntimeSession,
  AgentRuntimeSessionError,
  AgentRuntimeStartTurnInput,
  AgentRuntimeSteerInput,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { AgentRuntimeSetModelInput } from "@exodus/provider-core/server/runtimeModelContracts";
import type {
  AgentRuntimeCompactInput,
  AgentRuntimeCompactMaintenanceInput,
} from "@exodus/provider-core/server/maintenanceCompaction";
import type {
  AgentRuntimeReadTranscriptInput,
  AgentRuntimeTranscriptEntry,
} from "@exodus/provider-core/server/runtimeTranscript";

import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Stream from "effect/Stream";

import {
  compactRpcRecord,
  readPiIdleCompactionLeaf,
  runPiIdleCompaction,
  type PiIdleCompactionTracker,
} from "../execution/compaction.ts";
import { applySelection, getModelContextWindow } from "../execution/modelSelection.ts";
import { resolvePromptRecord } from "../execution/promptLifecycle.ts";
import { parsePiCompactCommand } from "../protocol/commands.ts";
import { encodePiExtensionUiResponse } from "../protocol/extensionUi.ts";
import { piRecordField as recordField, piRecordString as recordString } from "../protocol/rpc.ts";
import { readPiExecutionAdoption } from "./modelCapabilities.ts";
import {
  emitEvent,
  isSessionError,
  PI_REQUEST_TIMEOUT_MS,
  piSessionErr,
  sendPiPrompt,
  type ActiveTurnState,
  type PiRuntimeSessionCtx,
  type SteerReply,
} from "./runtimeEvents.ts";
import { piSessionTreeCursor, piForkBoundary } from "./sessionTree.ts";

const createActiveTurnState = (
  ctx: PiRuntimeSessionCtx,
  turnInput: AgentRuntimeStartTurnInput,
  startedAt: DateTime.Utc,
): ActiveTurnState => ({
  turnId: turnInput.turnId,
  cwd: ctx.openInput.cwd,
  startedAt,
  promptMayBeCommandOnly:
    turnInput.commandOnly === true || turnInput.prompt.trimStart().startsWith("/"),
  toolArgs: new Map(),
  toolNames: new Map(),
  commandOutputBytes: new Map(),
  contentBlocks: new Map(),
  nextContentIndex: 0,
  steerAssemblyIds: [],
  customFollowUpPrefixes: new Map(),
  latestCompactionAfterTokens: null,
  abortRequested: false,
  sawAgentActivity: false,
  activeCompaction: null,
  settled: false,
});

const dispatchTurnPrompt = Effect.fn("PiRuntime.dispatchTurnPrompt")(function* (
  ctx: PiRuntimeSessionCtx,
  turn: ActiveTurnState,
  turnInput: AgentRuntimeStartTurnInput,
): Effect.fn.Return<"started" | "queued", AgentRuntimeSessionError> {
  const compactCmd = parsePiCompactCommand(turnInput.prompt, turnInput.attachments);
  const record =
    compactCmd !== null
      ? compactRpcRecord(compactCmd, turnInput.contextAssembly)
      : yield* resolvePromptRecord(ctx.host, ctx.fileSystem, {
          text: turnInput.prompt,
          attachments: turnInput.attachments,
          contextAssembly: turnInput.contextAssembly,
        }).pipe(
          Effect.mapError((cause) =>
            piSessionErr("startTurn", "Failed to encode prompt attachments", cause),
          ),
        );
  // Stop can win while registering context or resolving attachments. Never enqueue
  // a cancelled turn after its abort has already reached the runtime.
  if (ctx.activeTurn !== turn || turn.abortRequested || turn.settled) {
    return yield* piSessionErr("startTurn", "Turn cancelled before dispatch");
  }
  if (compactCmd !== null) {
    turn.manualCompaction = "pending";
    yield* ctx.connection
      .send(record)
      .pipe(
        Effect.mapError((cause) =>
          piSessionErr("startTurn", "Failed to send compact command", cause),
        ),
      );
    return "started" as const;
  }
  if (
    ctx.compactionPrompts.hold({
      turnId: turn.turnId,
      kind: "turn_start",
      record,
      ...(turnInput.contextAssembly ? { assemblyId: turnInput.contextAssembly.assemblyId } : {}),
    })
  ) {
    return "queued" as const;
  }
  yield* sendPiPrompt(ctx, {
    turnId: turn.turnId,
    kind: "turn_start",
    record,
    ...(turnInput.contextAssembly ? { assemblyId: turnInput.contextAssembly.assemblyId } : {}),
  }).pipe(Effect.mapError((cause) => piSessionErr("startTurn", "Failed to send prompt", cause)));
  return "started" as const;
});

const piStartTurn = Effect.fn("PiRuntime.startTurn")(function* (
  ctx: PiRuntimeSessionCtx,
  turnInput: AgentRuntimeStartTurnInput,
) {
  if (ctx.idleMaintenance !== null) {
    return yield* piSessionErr("startTurn", "Cannot start a Pi turn during maintenance compaction");
  }
  if (ctx.activeTurn !== null && !ctx.activeTurn.settled) {
    return yield* piSessionErr("startTurn", "Pi session already has an active turn");
  }
  if (
    ctx.openInput.executionIdentity !== undefined &&
    (!turnInput.contextAssembly || ctx.permit === undefined)
  ) {
    return yield* piSessionErr("startTurn", "Protected Pi turns require assembled Run context");
  }
  const startedAt = yield* DateTime.now;
  const turn = createActiveTurnState(ctx, turnInput, startedAt);
  ctx.activeTurn = turn;
  return yield* Effect.gen(function* () {
    if (turnInput.modelSelection) {
      yield* applySelection(
        {
          request: (rec) => ctx.connection.request(rec, PI_REQUEST_TIMEOUT_MS),
          protocolError: (detail) => piSessionErr("setModel", detail),
          publishModel: (model) =>
            Effect.sync(() => {
              ctx.activeModelSlug = model;
            }),
        },
        ctx.selectionState,
        turnInput.modelSelection,
      ).pipe(
        Effect.mapError((cause) =>
          isSessionError(cause) ? cause : piSessionErr("startTurn", String(cause), cause),
        ),
      );
    }
    if (turnInput.contextAssembly && ctx.permit) {
      turn.deliveryId = yield* ctx.permit
        .armContext(turnInput.contextAssembly.stablePrefix, turnInput.contextAssembly.assemblyId)
        .pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) => Effect.fail(piSessionErr("startTurn", Cause.pretty(cause), cause)),
          ),
        );
      if (ctx.openInput.executionIdentity !== undefined && turn.deliveryId === undefined) {
        return yield* piSessionErr("startTurn", "Pi cannot register context for this Run");
      }
    }
    const disposition = yield* dispatchTurnPrompt(ctx, turn, turnInput);
    return {
      turnId: turn.turnId,
      startedAt,
      disposition,
      modelSelection: turnInput.modelSelection ?? ctx.openInput.modelSelection,
    };
  }).pipe(
    Effect.onExit((exit) =>
      Exit.isFailure(exit)
        ? Effect.gen(function* () {
            if (ctx.activeTurn === turn) ctx.activeTurn = null;
            if (turn.deliveryId && ctx.permit) {
              yield* ctx.permit.finishContext(turn.deliveryId).pipe(Effect.ignore);
            }
          })
        : Effect.void,
    ),
  );
});

const piSteerTurn = Effect.fn("PiRuntime.steer")(function* (
  ctx: PiRuntimeSessionCtx,
  steerInput: AgentRuntimeSteerInput,
) {
  const turn = ctx.activeTurn;
  if (!turn || turn.settled || turn.abortRequested || steerInput.turnId !== turn.turnId) {
    return yield* piSessionErr("steer", "The requested Pi turn is no longer active.");
  }
  // Starting compact would abort a running prompt. In the opposite direction, normal
  // steers are held by the existing queue until compaction finishes.
  if (parsePiCompactCommand(steerInput.prompt, steerInput.attachments)) {
    return yield* piSessionErr("steer", "Context compaction requires a separate turn.");
  }
  if (steerInput.contextAssembly && ctx.permit?.registerSteerContext && turn.deliveryId) {
    const registered = yield* ctx.permit
      .registerSteerContext(turn.deliveryId, steerInput.contextAssembly.assemblyId)
      .pipe(
        Effect.catchCauseIf(
          (cause) => !Cause.hasInterruptsOnly(cause),
          (cause) => Effect.fail(piSessionErr("steer", Cause.pretty(cause), cause)),
        ),
      );
    if (!registered) {
      return yield* piSessionErr("steer", "Pi cannot register steer context for this Run");
    }
    turn.steerAssemblyIds.push(steerInput.contextAssembly.assemblyId);
  } else if (ctx.openInput.executionIdentity !== undefined) {
    return yield* piSessionErr("steer", "Pi cannot register steer context for this Run");
  }
  const record = yield* resolvePromptRecord(ctx.host, ctx.fileSystem, {
    text: steerInput.prompt,
    attachments: steerInput.attachments,
    contextAssembly: steerInput.contextAssembly,
    includeAssemblyId: true,
  }).pipe(
    Effect.mapError((cause) => piSessionErr("steer", "Failed to prepare steer prompt", cause)),
  );
  // Attachment reads and permit registration can outlive the addressed turn.
  if (ctx.activeTurn !== turn || turn.settled || turn.abortRequested) {
    return yield* piSessionErr("steer", "The requested Pi turn ended during prompt preparation.");
  }
  const prompt = {
    turnId: turn.turnId,
    kind: "steer" as const,
    record: { ...record, streamingBehavior: steerInput.mode },
    messageId: steerInput.messageId,
    ...(steerInput.contextAssembly ? { assemblyId: steerInput.contextAssembly.assemblyId } : {}),
  };
  if (ctx.compactionPrompts.hold(prompt)) return { status: "queued" as const };
  // Extension commands can open an interaction before returning a native response.
  const steerReply: SteerReply | undefined = steerInput.prompt.trimStart().startsWith("/")
    ? undefined
    : Deferred.makeUnsafe();
  yield* sendPiPrompt(ctx, {
    ...prompt,
    ...(steerReply ? { steerReply } : {}),
  }).pipe(Effect.mapError((cause) => piSessionErr("steer", "Failed to send steer", cause)));
  if (steerReply === undefined) return { status: "unknown" as const };
  const status = yield* Deferred.await(steerReply).pipe(
    Effect.timeoutOrElse({
      duration: PI_REQUEST_TIMEOUT_MS,
      // No response is not a rejection; a late native receipt may still reconcile the queue.
      orElse: () => Effect.succeed("unknown" as const),
    }),
  );
  return { status };
});

const piAbortTurn = Effect.fn("PiRuntime.abort")(function* (
  ctx: PiRuntimeSessionCtx,
  abortInput?: AgentRuntimeAbortInput,
) {
  const turn = ctx.activeTurn;
  if (turn === null || turn.settled) {
    if (abortInput?.reason === "shutdown") {
      yield* ctx.connection.terminate.pipe(Effect.ignore);
    }
    return { status: "unknown" as const };
  }
  if (abortInput?.turnId !== undefined && abortInput.turnId !== turn.turnId) {
    return { status: "unknown" as const };
  }
  turn.abortRequested = true;
  const nativeClear = yield* ctx.steerQueue.clear(
    ctx.connection,
    abortInput?.commandId ?? turn.turnId,
  );
  const { native, clearedAssemblyIds } = yield* ctx.compactionPrompts.clear(
    turn.turnId,
    nativeClear,
    (assemblyId) =>
      assemblyId !== undefined && turn.deliveryId !== undefined && ctx.permit?.finishSteerContext
        ? ctx.permit.finishSteerContext(turn.deliveryId, assemblyId).pipe(Effect.ignore)
        : Effect.void,
  );
  for (const clearedId of clearedAssemblyIds) {
    const idx = clearedId === undefined ? -1 : turn.steerAssemblyIds.indexOf(clearedId);
    if (idx >= 0) turn.steerAssemblyIds.splice(idx, 1);
  }
  // Pi abort has no turn ID. While clear_queue or permit cleanup was in flight,
  // this turn could have settled and its successor could already be running.
  if (ctx.activeTurn === turn && !turn.settled) {
    const abort = ctx.connection.send({ type: "abort" });
    yield* abortInput?.reason === "shutdown" ||
    turn.activeCompaction !== null ||
    ctx.compactionPrompts.compacting
      ? abort.pipe(Effect.ignore)
      : abort.pipe(
          Effect.mapError((cause) => piSessionErr("abort", "Failed to send abort", cause)),
        );
  }
  return native.status === "cleared"
    ? {
        status: "cleared" as const,
        unreadMessageIds: native.unreadMessageIds.map((id) => MessageId.make(id)),
      }
    : { status: "unknown" as const };
});

const piRespondToInteractionOp = Effect.fn("PiRuntime.respondToInteraction")(function* (
  ctx: PiRuntimeSessionCtx,
  respInput: AgentRuntimeInteractionResponseInput,
) {
  const pending = ctx.pendingInteractions.get(respInput.requestId);
  if (!pending) return;
  ctx.pendingInteractions.delete(respInput.requestId);
  const answers =
    respInput.answers ??
    (respInput.text !== undefined ? { [pending.questionId]: respInput.text } : undefined);
  const encoded = encodePiExtensionUiResponse(pending, respInput.decision, answers);
  if (encoded.customAnswerFollowUp && ctx.activeTurn) {
    ctx.activeTurn.customFollowUpPrefixes.set(encoded.customAnswerFollowUp.titlePrefix, {
      requestId: respInput.requestId,
      value: encoded.customAnswerFollowUp.value,
    });
  }
  yield* ctx.connection
    .send(encoded.record)
    .pipe(
      Effect.mapError((cause) =>
        piSessionErr("respondToInteraction", "Failed to send UI response", cause),
      ),
    );
  yield* emitEvent(ctx, {
    type: "interaction.resolved",
    requestId: respInput.requestId,
    turnId: ctx.activeTurn?.turnId,
    timestamp: yield* DateTime.now,
    origin: "response",
    status: respInput.cancelled ? "cancelled" : "responded",
  });
});

const piIdleCompactOp = Effect.fn("PiRuntime.idleCompact")(function* (
  ctx: PiRuntimeSessionCtx,
  idle: AgentRuntimeCompactMaintenanceInput,
) {
  if (
    ctx.activeTurn !== null ||
    ctx.idleMaintenance !== null ||
    ctx.nativeSessionFile !== idle.sessionId ||
    ctx.openInput.executionIdentity?.runId !== idle.settledRunId
  ) {
    return {
      summary: null,
      tokensBefore: null,
      firstKeptEntryId: null,
      empty: true,
      outcome: { status: "skipped" as const, reason: "The Pi session is no longer idle." },
    };
  }
  const leafId = yield* readPiIdleCompactionLeaf(
    (command) => ctx.connection.request(command, 2_000),
    idle.sessionId,
  );
  if (leafId === undefined) {
    return {
      summary: null,
      tokensBefore: null,
      firstKeptEntryId: null,
      empty: true,
      outcome: { status: "skipped" as const, reason: "Pi context is not eligible for compaction." },
    };
  }
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  if (ctx.activeTurn !== null || ctx.idleMaintenance !== null || nowMs >= idle.startDeadlineMs) {
    return {
      summary: null,
      tokensBefore: null,
      firstKeptEntryId: null,
      empty: true,
      outcome: { status: "skipped" as const, reason: "The idle window has closed." },
    };
  }
  const tracker: PiIdleCompactionTracker = { started: false };
  ctx.idleMaintenance = tracker;
  const outcome = yield* runPiIdleCompaction({
    sessionFile: idle.sessionId,
    previousLeafId: leafId,
    settledRunId: idle.settledRunId,
    operationId: idle.operationId,
    startDeadlineMs: idle.startDeadlineMs,
    tracker,
    request: (command) => ctx.connection.request(command, 60_000),
    retireConnection: ctx.connection.terminate,
  }).pipe(
    Effect.provideService(FileSystem.FileSystem, ctx.fileSystem),
    Effect.ensuring(
      Effect.sync(() => {
        if (ctx.idleMaintenance === tracker) ctx.idleMaintenance = null;
      }),
    ),
  );
  return {
    summary: outcome.status === "completed" ? outcome.summaryText : null,
    tokensBefore: outcome.status === "completed" ? outcome.beforeTokenCount : null,
    firstKeptEntryId: outcome.status === "completed" ? outcome.firstKeptEntryId : null,
    empty: outcome.status !== "completed",
    outcome,
  };
});

const piCompactOp = Effect.fn("PiRuntime.compact")(function* (
  ctx: PiRuntimeSessionCtx,
  compactInput?: AgentRuntimeCompactInput,
) {
  if (compactInput?.idleMaintenance)
    return yield* piIdleCompactOp(ctx, compactInput.idleMaintenance);
  const data = yield* ctx.connection
    .request(
      compactInput?.instructions
        ? { type: "compact", customInstructions: compactInput.instructions }
        : { type: "compact" },
      60_000,
    )
    .pipe(Effect.mapError((cause) => piSessionErr("compact", "Pi compact failed", cause)));
  return {
    summary: recordString(data, "summary") ?? null,
    tokensBefore:
      typeof (data as Record<string, unknown> | undefined)?.["tokensBefore"] === "number"
        ? ((data as Record<string, unknown>)["tokensBefore"] as number)
        : null,
    firstKeptEntryId: recordString(data, "firstKeptEntryId") ?? null,
    empty: data === undefined,
  };
});

const piForkSessionOp = Effect.fn("PiRuntime.forkSession")(function* (
  ctx: PiRuntimeSessionCtx,
  forkInput: AgentRuntimeForkInput,
) {
  if ("sourceProviderThread" in forkInput) {
    const { sourceProviderThread, providerTurnId, expectedForkCut: expected } = forkInput;
    const sessionFile = sourceProviderThread.nativeThreadRef?.nativeId;
    const providerThreadTurns = (forkInput.sourceProviderTurns ?? []).filter(
      (turn) => turn.providerThreadId === sourceProviderThread.id,
    );
    const target = providerThreadTurns.find((turn) => turn.id === providerTurnId);
    if (!sessionFile || (providerTurnId !== undefined && !target)) {
      return yield* piSessionErr("forkSession", "The native fork source or target is unavailable.");
    }
    const boundary = piForkBoundary({
      target: target ? { type: "provider_turn", providerTurn: target } : { type: "thread_start" },
      providerThreadTurns,
      sessionFile,
    });
    if (
      forkInput.strictNativeFork &&
      (!expected ||
        expected.sessionFile !== sessionFile ||
        boundary.type !== "entry" ||
        boundary.entryId !== expected.entryId)
    ) {
      return yield* piSessionErr("forkSession", "The pinned native fork boundary changed.");
    }
    const childSession = yield* ctx
      .forkSessionIntoCwd(
        sessionFile,
        boundary,
        sourceProviderThread.createdAt,
        forkInput.strictNativeFork === true,
      )
      .pipe(
        Effect.mapError((cause) =>
          isSessionError(cause) ? cause : piSessionErr("forkSession", "Pi fork failed", cause),
        ),
      );
    return {
      sessionId: childSession,
      ...(boundary.type === "entry" ? { forkEntryId: boundary.entryId } : {}),
      cancelled: false,
    };
  }
  const res = forkInput.entryId
    ? yield* ctx.connection
        .request({ type: "fork", entryId: forkInput.entryId }, PI_REQUEST_TIMEOUT_MS)
        .pipe(Effect.mapError((cause) => piSessionErr("forkSession", "Pi fork failed", cause)))
    : yield* ctx.connection
        .request({ type: "clone" }, PI_REQUEST_TIMEOUT_MS)
        .pipe(Effect.mapError((cause) => piSessionErr("forkSession", "Pi clone failed", cause)));
  const state = yield* ctx.connection
    .request({ type: "get_state" }, PI_REQUEST_TIMEOUT_MS)
    .pipe(Effect.orElseSucceed(() => undefined));
  const newSession =
    recordString(state, "sessionFile") ?? ctx.nativeSessionFile ?? ctx.openInput.sessionId;
  ctx.nativeSessionFile = newSession;
  const entriesData = yield* ctx.connection
    .request({ type: "get_entries" }, PI_REQUEST_TIMEOUT_MS)
    .pipe(Effect.orElseSucceed(() => undefined));
  ctx.treeCursor.current = piSessionTreeCursor(entriesData);
  return {
    sessionId: newSession,
    ...(forkInput.entryId ? { forkEntryId: forkInput.entryId } : {}),
    cancelled: recordField(res, "cancelled") === true,
  };
});

const piReadTranscriptOp = Effect.fn("PiRuntime.readTranscript")(function* (
  ctx: PiRuntimeSessionCtx,
  readInput?: AgentRuntimeReadTranscriptInput,
) {
  const includeEntries = readInput?.includeEntries !== false;
  const [state, entriesData] = yield* Effect.all([
    ctx.connection.request({ type: "get_state" }, PI_REQUEST_TIMEOUT_MS),
    includeEntries
      ? ctx.connection.request(
          readInput?.sinceEntryId
            ? { type: "get_entries", since: readInput.sinceEntryId }
            : { type: "get_entries" },
          PI_REQUEST_TIMEOUT_MS,
        )
      : Effect.succeed(undefined),
  ]).pipe(
    Effect.mapError((cause) =>
      piSessionErr("readTranscript", "Failed to read Pi transcript", cause),
    ),
  );
  const rawEntries = includeEntries
    ? Array.isArray(recordField(entriesData, "entries"))
      ? (recordField(entriesData, "entries") as Array<unknown>)
      : []
    : undefined;
  const entries: Array<AgentRuntimeTranscriptEntry> | undefined = rawEntries?.flatMap((entry) => {
    const id = recordString(entry, "id");
    const type = recordString(entry, "type");
    if (!id || !type) return [];
    return [
      {
        id,
        parentId: recordString(entry, "parentId") ?? null,
        type,
        ...(recordString(entry, "timestamp")
          ? { timestamp: recordString(entry, "timestamp") }
          : {}),
      },
    ];
  });
  const model = recordField(state, "model");
  const activeModel =
    recordString(model, "provider") && recordString(model, "id")
      ? `${recordString(model, "provider")}/${recordString(model, "id")}`
      : undefined;
  const adoption = readInput?.includeSkills
    ? yield* readPiExecutionAdoption(Effect.void, (rec) =>
        ctx.connection.request(rec, PI_REQUEST_TIMEOUT_MS),
      ).pipe(
        Effect.mapError((cause) =>
          isSessionError(cause)
            ? cause
            : piSessionErr("readTranscript", "Failed to read Pi skills", cause),
        ),
      )
    : undefined;
  const location = recordField(state, "exodusExecutionLocation");
  const host = recordString(location, "host");
  const cwd = recordString(location, "cwd");
  return {
    ...(adoption && host?.trim() && cwd?.trim() ? { executionLocation: { host, cwd } } : {}),
    sessionId: recordString(state, "sessionFile") ?? ctx.nativeSessionFile ?? undefined,
    leafId: includeEntries ? (recordString(entriesData, "leafId") ?? null) : undefined,
    ...(adoption
      ? { activeModel: adoption.model, thinkingLevel: adoption.effort, skills: adoption.skills }
      : {
          ...(activeModel ? { activeModel } : {}),
          ...(recordString(state, "thinkingLevel")
            ? { thinkingLevel: recordString(state, "thinkingLevel") }
            : {}),
        }),
    entries,
  };
});

const piSetModelOp = Effect.fn("PiRuntime.setModel")(function* (
  ctx: PiRuntimeSessionCtx,
  selInput: AgentRuntimeSetModelInput,
) {
  yield* applySelection(
    {
      request: (rec) => ctx.connection.request(rec, PI_REQUEST_TIMEOUT_MS),
      protocolError: (detail) => piSessionErr("setModel", detail),
      publishModel: (model) =>
        Effect.sync(() => {
          ctx.activeModelSlug = model;
        }),
    },
    ctx.selectionState,
    selInput.modelSelection,
  ).pipe(
    Effect.mapError((cause) =>
      isSessionError(cause) ? cause : piSessionErr("setModel", String(cause), cause),
    ),
  );
  return {
    modelSlug: ctx.activeModelSlug,
    ...(ctx.selectionState.appliedThinking
      ? { thinkingLevel: ctx.selectionState.appliedThinking }
      : {}),
    ...(ctx.selectionState.contextWindow
      ? { contextWindow: ctx.selectionState.contextWindow }
      : {}),
  };
});

export function createPiSessionOps(ctx: PiRuntimeSessionCtx): AgentRuntimeSession {
  return {
    sessionId: ctx.openInput.sessionId,
    nativeSessionId: Effect.sync(() => ctx.nativeSessionFile ?? ctx.nativeSessionId),
    events: Stream.fromQueue(ctx.events),
    startTurn: (input) => piStartTurn(ctx, input),
    steer: (input) => piSteerTurn(ctx, input),
    abort: (input) => piAbortTurn(ctx, input),
    respondToInteraction: (input) => piRespondToInteractionOp(ctx, input),
    compact: (input) => piCompactOp(ctx, input),
    forkSession: (input) => piForkSessionOp(ctx, input),
    readTranscript: (input) => piReadTranscriptOp(ctx, input),
    setModel: (input) => piSetModelOp(ctx, input),
    getModelContextWindow: (selInput) => getModelContextWindow(ctx.selectionState, selInput.model),
  };
}
