// @effect-diagnostics nodeBuiltinImport:off
import * as NodePath from "node:path";

import {
  type BotId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  type WriterLease,
  type WriterLeaseSnapshot,
  type WriterTakeoverInput,
  type WriterTakeoverResult,
  WriterTakeoverStopError,
  WriterTakeoverUnavailableError,
} from "@exodus/contracts/workspace";
import { normalizeProjectPathForComparison } from "@exodus/shared/path";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import type { VerifiedHumanPrincipal } from "../../../protocol/command/CommandDispatcher.ts";
import * as ServerEnvironment from "../../../platform/identity/ServerEnvironmentTag.ts";
import { ContentRevisionReadError, readContentRevision } from "../fs/fileContentRevision.ts";
import * as WorkspaceFileSystem from "../fs/WorkspaceFileSystem.ts";
import { noteSelfWrite } from "./selfWriteLog.ts";

export interface StopWriterRunTarget {
  readonly botId: BotId;
  readonly projectId: ProjectId;
  readonly workspaceCwd: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly expectedVersion: RunAttemptId;
}

export type StopWriterRun = (
  target: StopWriterRunTarget,
) => Effect.Effect<void, WriterTakeoverStopError>;

export interface FileToolPhase {
  readonly phase: "start" | "end";
  readonly toolName: string;
  readonly toolCallId: string;
  readonly succeeded?: boolean;
  readonly args: unknown;
  readonly cwd: string;
  readonly projectId: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}

const fileTools = new Set(["write", "edit"]);

interface HeldLease {
  readonly toolCallId: string;
  overlapped: boolean;
  readonly resourceKind: "workspace_file";
  readonly projectId: string;
  readonly relativePath: string;
  readonly cwd: string;
  readonly phase: string;
  readonly threadId: string;
  readonly runId: string;
  readonly attemptId: string;
}

const relativeProjectPath = (cwd: string, toolPath: string): string | null => {
  const root = NodePath.resolve(cwd);
  const absolute = NodePath.isAbsolute(toolPath)
    ? NodePath.resolve(toolPath)
    : NodePath.resolve(root, toolPath);
  const relative = NodePath.relative(root, absolute);
  if (
    relative === "" ||
    relative.startsWith(`..${NodePath.sep}`) ||
    relative === ".." ||
    NodePath.isAbsolute(relative)
  ) {
    return null;
  }
  return relative.split(NodePath.sep).join("/");
};

const toolPath = (args: unknown): string | undefined => {
  if (typeof args !== "object" || args === null) return undefined;
  const record = args as Record<string, unknown>;
  const path = record.path ?? record.file_path;
  return typeof path === "string" && path.length > 0 ? path : undefined;
};

const leaseKey = (environmentId: string, projectId: string, cwd: string, relativePath: string) =>
  `${environmentId}\0${projectId}\0${normalizeProjectPathForComparison(NodePath.resolve(cwd))}\0${relativePath}`;

type WriterAttempt = Pick<FileToolPhase, "threadId" | "runId" | "attemptId">;

const sameAttempt = (lease: HeldLease, attempt: WriterAttempt): boolean =>
  lease.threadId === attempt.threadId &&
  lease.runId === attempt.runId &&
  lease.attemptId === attempt.attemptId;

type AuthorizedStopWriterRun = (
  target: StopWriterRunTarget,
  principal: VerifiedHumanPrincipal,
) => ReturnType<StopWriterRun>;

let stopWriterRun: AuthorizedStopWriterRun | undefined;

export const setStopWriterRun = (stop: AuthorizedStopWriterRun | undefined): void => {
  stopWriterRun = stop;
};

export const currentStopWriterRun = (): AuthorizedStopWriterRun | undefined => stopWriterRun;

export class ResourceWriterLease extends Context.Service<
  ResourceWriterLease,
  {
    readonly snapshot: () => WriterLeaseSnapshot;
    readonly subscribe: () => Stream.Stream<WriterLeaseSnapshot>;
    readonly noteFileTool: (phase: FileToolPhase) => Effect.Effect<void>;
    readonly releaseAttempt: (attempt: WriterAttempt) => Effect.Effect<void>;
    readonly interrupt: (
      input: WriterTakeoverInput,
      stop: StopWriterRun | undefined,
    ) => Effect.Effect<
      WriterTakeoverResult,
      WriterTakeoverUnavailableError | WriterTakeoverStopError
    >;
  }
>()("@exodus/server/workspace/files/leases/resourceWriterLease") {}

const make = Effect.gen(function* () {
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const environmentId = yield* environment.getEnvironmentId;
  const held = new Map<string, Set<HeldLease>>();
  const visible = (calls: Set<HeldLease>) => [...calls].at(-1);
  const changes = yield* PubSub.unbounded<WriterLeaseSnapshot>();

  const toSnapshot = (lease: HeldLease): WriterLease => ({
    resourceKind: "workspace_file",
    projectId: ProjectId.make(lease.projectId),
    relativePath: lease.relativePath,
    workspaceCwd: NodePath.resolve(lease.cwd),
    phase: lease.phase,
    threadId: ThreadId.make(lease.threadId),
    runId: RunId.make(lease.runId),
    attemptId: RunAttemptId.make(lease.attemptId),
    writerKind: "bot",
  });

  const snapshot = (): WriterLeaseSnapshot => ({
    leases: [...held.values()].flatMap((calls) => {
      const owner = visible(calls);
      return owner ? [toSnapshot(owner)] : [];
    }),
  });

  const publishEffect = () => PubSub.publish(changes, snapshot());

  const noteFileTool = Effect.fn("ResourceWriterLease.noteFileTool")(function* (
    phase: FileToolPhase,
  ) {
    // Lease identity is project-scoped. A personal scratch write is not a project writer.
    if (!phase.projectId.trim() || !fileTools.has(phase.toolName)) return;
    const rawPath = toolPath(phase.args);
    if (rawPath === undefined) return;
    const relativePath = relativeProjectPath(phase.cwd, rawPath);
    if (relativePath === null) return;
    const key = leaseKey(environmentId, phase.projectId, phase.cwd, relativePath);
    const calls = held.get(key);
    const matching =
      calls &&
      [...calls].find((call) => call.toolCallId === phase.toolCallId && sameAttempt(call, phase));
    if (phase.phase === "start") {
      if (matching) return;
      const active = calls ?? new Set<HeldLease>();
      for (const prior of active) prior.overlapped = true;
      active.add({
        toolCallId: phase.toolCallId,
        overlapped: active.size > 0,
        resourceKind: "workspace_file",
        projectId: phase.projectId,
        relativePath,
        cwd: phase.cwd,
        phase: phase.toolName,
        threadId: phase.threadId,
        runId: phase.runId,
        attemptId: phase.attemptId,
      });
      held.set(key, active);
      yield* publishEffect();
      return;
    }
    const call = matching;
    if (!calls || !call || call.phase !== phase.toolName) return;
    // Native Pi writes in a different process. Only a successful, uncontested
    // completion can attribute the sampled bytes; settlement may run while reading.
    if (phase.succeeded === true && !call.overlapped) {
      const revision = Option.getOrUndefined(
        yield* Effect.tryPromise({
          try: () => readContentRevision(NodePath.resolve(phase.cwd, relativePath)),
          catch: (cause) => new ContentRevisionReadError({ cause }),
        }).pipe(Effect.option),
      );
      const atMs = yield* Clock.currentTimeMillis;
      if (revision && !call.overlapped && calls.has(call)) {
        noteSelfWrite({ cwd: phase.cwd, relativePath, ...revision, origin: "bot", atMs });
      }
    }
    if (!calls.delete(call)) return;
    if (calls.size === 0) held.delete(key);
    yield* publishEffect();
  });

  const interrupt = Effect.fn("ResourceWriterLease.interrupt")(function* (
    input: WriterTakeoverInput,
    stop: StopWriterRun | undefined,
  ) {
    if (input.resource.kind === "managed_document") {
      return { released: false } satisfies WriterTakeoverResult;
    }
    const { projectId, cwd: requestedCwd, relativePath: requestedPath } = input.resource;
    const relative = NodePath.isAbsolute(requestedPath)
      ? null
      : relativeProjectPath(requestedCwd, requestedPath);
    const key =
      relative === null ? null : leaseKey(environmentId, projectId, requestedCwd, relative);
    const calls = key === null ? undefined : held.get(key);
    const lease = calls && visible(calls);
    let stoppedRunId: RunId | undefined;
    if (lease !== undefined) {
      // Compare the visible owner and capture the exact stop target without yielding.
      if (!sameAttempt(lease, input.expectedWriter)) return { released: false };
      if (stop === undefined) {
        return yield* new WriterTakeoverUnavailableError({
          message: "Stopping the writer run is not available in this process.",
        });
      }
      yield* stop({
        botId: input.botId,
        projectId: ProjectId.make(lease.projectId),
        workspaceCwd: lease.cwd,
        threadId: ThreadId.make(lease.threadId),
        runId: RunId.make(lease.runId),
        expectedVersion: RunAttemptId.make(lease.attemptId),
      });
      stoppedRunId = RunId.make(lease.runId);
      const current = key === null ? undefined : held.get(key);
      if (key !== null && current) {
        for (const call of current) {
          if (sameAttempt(call, lease)) current.delete(call);
        }
        if (current.size === 0) held.delete(key);
        yield* publishEffect();
      }
    }
    const cwd = lease?.cwd ?? input.resource.cwd;
    const relativePath = lease?.relativePath ?? input.resource.relativePath;
    const contained = yield* files.containWriteTarget({ cwd, relativePath }).pipe(Effect.option);
    if (lease === undefined && Option.isNone(contained)) {
      return yield* new WriterTakeoverUnavailableError({
        message: "The file is outside the workspace.",
      });
    }
    const sampled = Option.isNone(contained)
      ? Option.none()
      : yield* Effect.tryPromise({
          try: () => readContentRevision(contained.value.realTargetPath),
          catch: (cause) => new ContentRevisionReadError({ cause }),
        }).pipe(Effect.option);
    // A successor can arrive while checking containment or sampling the file.
    if (lease !== undefined && key !== null && held.has(key)) {
      return yield* new WriterTakeoverStopError({
        message: "A different writer now owns this file.",
      });
    }
    const revision = Option.getOrUndefined(sampled);
    return {
      released: lease !== undefined,
      ...(stoppedRunId === undefined ? {} : { stoppedRunId }),
      ...(Option.isSome(sampled) ? { exists: revision !== undefined } : {}),
      ...(revision === undefined ? {} : { revision }),
    } satisfies WriterTakeoverResult;
  });

  const releaseAttempt = Effect.fn("ResourceWriterLease.releaseAttempt")(function* (
    attempt: WriterAttempt,
  ) {
    let changed = false;
    for (const [key, calls] of held) {
      for (const call of calls) {
        if (sameAttempt(call, attempt)) changed = calls.delete(call) || changed;
      }
      if (calls.size === 0) held.delete(key);
    }
    if (changed) yield* publishEffect();
  });

  const subscribe = () =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(Stream.make(snapshot()), Stream.fromSubscription(subscription));
      }),
    ).pipe(Stream.scoped);

  return ResourceWriterLease.of({ snapshot, subscribe, noteFileTool, releaseAttempt, interrupt });
});

export const layer = Layer.effect(ResourceWriterLease, make);
