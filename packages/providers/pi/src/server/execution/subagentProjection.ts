import { ProviderDriverKind, type ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2Subagent } from "@exodus/contracts/execution";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  piRecordField as recordField,
  piRecordNumber as recordNumber,
  piRecordString as recordString,
  type PiRpcRecord,
} from "../protocol/rpc.ts";
import {
  baseItemFields,
  contentText,
  providerRef,
  type PiTurnProjectionContext,
  type PiTurnProjectionTarget,
} from "./streamProjection.ts";

const PI_DRIVER_KIND = ProviderDriverKind.make("pi");
const PI_SUBAGENT_ASYNC_PREFIX = "PI_SUBAGENT_ASYNC_JSON:";
const decodePiJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export interface PiSubagentTurnState extends PiTurnProjectionTarget {
  readonly toolStartedAt: Map<string, DateTime.Utc>;
}

export interface PiTrackedAsyncSubagentRun {
  readonly turn: PiSubagentTurnState;
  readonly toolCallId: string;
  readonly emitted: Map<string, string>;
}

export interface PiAsyncSubagentState {
  readonly runs: Map<string, PiTrackedAsyncSubagentRun>;
  latestSnapshotRuns: ReadonlyArray<unknown>;
}

export function createPiAsyncSubagentState(): PiAsyncSubagentState {
  return {
    runs: new Map(),
    latestSnapshotRuns: [],
  };
}

export interface PiSubagentProjectionContext extends PiTurnProjectionContext {
  readonly instanceId: ProviderInstanceId;
  readonly asyncSubagents: PiAsyncSubagentState;
}

export interface PiSubagentTaskProjection {
  readonly agent: string;
  readonly task: string;
  readonly model: string | null;
  readonly status: OrchestrationV2Subagent["status"];
  readonly progress?: string | undefined;
  readonly result: string | null;
}

export function piAsyncSubagentStatus(
  state: string | undefined,
): OrchestrationV2Subagent["status"] | undefined {
  switch (state) {
    case "queued":
      return "pending";
    case "running":
      return "running";
    case "paused":
      return "waiting";
    case "complete":
    case "partial":
      return "completed";
    case "failed":
    case "rejected":
      return "failed";
    case "stopped":
      return "interrupted";
    default:
      return undefined;
  }
}

export function piSubagentOutput(result: unknown): string {
  const stopReason = recordString(result, "stopReason");
  const failed =
    (recordNumber(result, "exitCode") ?? 0) !== 0 ||
    stopReason === "error" ||
    stopReason === "aborted";
  if (failed) {
    const failure = recordString(result, "errorMessage") || recordString(result, "stderr");
    if (failure !== undefined && failure.length > 0) return failure;
  }
  const messages = recordField(result, "messages");
  if (!Array.isArray(messages)) return "";
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (recordString(message, "role") !== "assistant") continue;
    const text = contentText(recordField(message, "content"));
    if (text.length > 0) return text;
  }
  return "";
}

export function piSyncSubagentTask(
  result: unknown,
  completed: boolean,
): PiSubagentTaskProjection | null {
  const agent = recordString(result, "agent");
  const task = recordString(result, "task");
  if (agent === undefined || task === undefined) return null;
  const finished = completed || recordField(result, "finished") === true;
  const stopReason = recordString(result, "stopReason");
  const interrupted = finished && stopReason === "aborted";
  const failed =
    finished &&
    !interrupted &&
    ((recordNumber(result, "exitCode") ?? 0) !== 0 || stopReason === "error");
  const outputText = piSubagentOutput(result);
  return {
    agent,
    task,
    model: recordString(result, "model") ?? null,
    status: interrupted ? "interrupted" : failed ? "failed" : finished ? "completed" : "running",
    progress: !finished && outputText.length > 0 ? outputText.slice(0, 200) : undefined,
    result: finished && outputText.length > 0 ? outputText.slice(0, 10_000) : null,
  };
}

export function parsePiAsyncSubagentSnapshots(
  event: PiRpcRecord,
): ReadonlyArray<ReadonlyArray<unknown>> {
  const lines = recordField(event, "widgetLines");
  if (!Array.isArray(lines)) return [];
  const snapshots: Array<ReadonlyArray<unknown>> = [];
  for (const line of lines) {
    if (typeof line !== "string" || !line.startsWith(PI_SUBAGENT_ASYNC_PREFIX)) continue;
    const snapshot = Option.getOrUndefined(
      decodePiJson(line.slice(PI_SUBAGENT_ASYNC_PREFIX.length)),
    );
    const runs = recordField(snapshot, "runs");
    if (Array.isArray(runs)) snapshots.push(runs);
  }
  return snapshots;
}

const emitSubagent =
  /* Provider events include streaming subagent updates; avoid a span for each update. */
  Effect.fnUntraced(function* (
    ctx: PiSubagentProjectionContext,
    turn: PiSubagentTurnState,
    toolCallId: string,
    taskKey: string,
    task: PiSubagentTaskProjection,
  ) {
    const emittedAt = yield* DateTime.now;
    const parentNodeId = ctx.derive.nodeFromProviderItem({
      driver: PI_DRIVER_KIND,
      nativeItemId: toolCallId,
    });
    const nativeTaskId = `${toolCallId}:subagent:${taskKey}`;
    const subagentId = ctx.derive.nodeFromProviderItem({
      driver: PI_DRIVER_KIND,
      nativeItemId: nativeTaskId,
    });
    const startedAt = turn.toolStartedAt.get(nativeTaskId) ?? emittedAt;
    turn.toolStartedAt.set(nativeTaskId, startedAt);
    const finished =
      task.status !== "running" && task.status !== "pending" && task.status !== "waiting";
    const progress = task.progress === undefined ? {} : { progress: task.progress };
    yield* ctx.emit({
      type: "subagent.updated",
      driver: PI_DRIVER_KIND,
      subagent: {
        id: subagentId,
        threadId: turn.turnInput.threadId,
        runId: turn.turnInput.runId,
        parentNodeId,
        origin: "provider_native",
        createdBy: "agent",
        driver: PI_DRIVER_KIND,
        providerInstanceId: ctx.instanceId,
        providerThreadId: turn.turnInput.providerThread.id,
        childThreadId: null,
        nativeTaskRef: providerRef(nativeTaskId),
        prompt: task.task,
        title: task.agent,
        model: task.model,
        status: task.status,
        ...progress,
        result: task.result,
        startedAt,
        completedAt: finished ? emittedAt : null,
        updatedAt: emittedAt,
      },
    });
    yield* ctx.emit({
      type: "turn_item.updated",
      driver: PI_DRIVER_KIND,
      turnItem: {
        ...baseItemFields(ctx.derive, turn, nativeTaskId, startedAt, emittedAt),
        status: task.status,
        title: task.agent,
        completedAt: finished ? emittedAt : null,
        type: "subagent",
        subagentId,
        origin: "provider_native",
        driver: PI_DRIVER_KIND,
        providerInstanceId: ctx.instanceId,
        childThreadId: null,
        prompt: task.task,
        ...progress,
        result: task.result,
      },
    });
  });

const updateAsyncRun =
  /* Widget snapshots arrive frequently from Pi; avoid a span for each snapshot. */
  Effect.fnUntraced(function* (
    ctx: PiSubagentProjectionContext,
    runId: string,
    tracked: PiTrackedAsyncSubagentRun,
    run: unknown,
  ) {
    const children = recordField(run, "children");
    let childrenSettled = true;
    for (const child of Array.isArray(children) ? children : []) {
      const id = recordString(child, "id");
      const agent = recordString(child, "agent");
      const status = piAsyncSubagentStatus(recordString(child, "state"));
      if (recordString(child, "kind") !== "step" || id === undefined) continue;
      if (agent === undefined || status === undefined) continue;
      if (status === "running" || status === "pending") childrenSettled = false;
      const model = recordString(child, "model") ?? null;
      const key = `${status}:${model}`;
      if (tracked.emitted.get(id) === key) continue;
      tracked.emitted.set(id, key);
      yield* emitSubagent(ctx, tracked.turn, tracked.toolCallId, id, {
        agent,
        task: "",
        model,
        status,
        result: null,
      });
    }
    const runStatus = piAsyncSubagentStatus(recordString(run, "state"));
    if (runStatus === undefined || runStatus === "running" || runStatus === "pending") return;
    // pi-subagents can settle the run one snapshot before its last step.
    if (!childrenSettled) return;
    ctx.asyncSubagents.runs.delete(runId);
    const providerTurnId = tracked.turn.providerTurn.id;
    for (const other of ctx.asyncSubagents.runs.values()) {
      if (other.turn.providerTurn.id === providerTurnId) return;
    }
    yield* ctx.emit({
      type: "background_work.updated",
      driver: PI_DRIVER_KIND,
      providerTurnId,
      pending: false,
    });
  });

export const emitSubagentTasks =
  /* Tool execution updates arrive per event; avoid a span for each step update. */
  Effect.fnUntraced(function* (
    ctx: PiSubagentProjectionContext,
    turn: PiSubagentTurnState,
    toolCallId: string,
    resultRecord: unknown,
    completed: boolean,
  ) {
    const details = recordField(resultRecord, "details");
    const results = recordField(details, "results");
    if (!Array.isArray(results)) return;
    let emitted = false;
    for (const [index, result] of results.entries()) {
      const projected = piSyncSubagentTask(result, completed);
      if (projected === null) continue;
      emitted = true;
      yield* emitSubagent(
        ctx,
        turn,
        toolCallId,
        `${recordNumber(result, "step") ?? index}`,
        projected,
      );
    }
    // Async launches return no results; their members arrive in the subagent-async widget.
    const asyncId = recordString(details, "asyncId");
    if (!emitted && asyncId !== undefined && !ctx.asyncSubagents.runs.has(asyncId)) {
      const tracked: PiTrackedAsyncSubagentRun = { turn, toolCallId, emitted: new Map() };
      ctx.asyncSubagents.runs.set(asyncId, tracked);
      // Keeps the run ingesting after the coordinator's turn ends, until the run settles.
      yield* ctx.emit({
        type: "background_work.updated",
        driver: PI_DRIVER_KIND,
        providerTurnId: turn.providerTurn.id,
        pending: true,
      });
      const run = ctx.asyncSubagents.latestSnapshotRuns.find(
        (candidate) => recordString(candidate, "id") === asyncId,
      );
      if (run !== undefined) yield* updateAsyncRun(ctx, asyncId, tracked, run);
    }
  });

export const updateAsyncSubagents =
  /* Widget snapshots arrive frequently from Pi; avoid a span for each snapshot. */
  Effect.fnUntraced(function* (ctx: PiSubagentProjectionContext, event: PiRpcRecord) {
    for (const runs of parsePiAsyncSubagentSnapshots(event)) {
      ctx.asyncSubagents.latestSnapshotRuns = runs;
      for (const run of runs) {
        const runId = recordString(run, "id");
        const tracked = runId === undefined ? undefined : ctx.asyncSubagents.runs.get(runId);
        if (runId === undefined || tracked === undefined) continue;
        yield* updateAsyncRun(ctx, runId, tracked, run);
      }
    }
  });
