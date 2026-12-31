import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import {
  WriterTakeoverInput,
  WriterTakeoverStopError,
  WriterTakeoverUnavailableError,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../../../../src/platform/config/ServerConfig.ts";
import * as ServerEnvironment from "../../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as KnownWorkspaces from "../../../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ResourceWriterLease from "../../../../src/workspace/files/leases/resourceWriterLease.ts";

import { selfWritesSince } from "../../../../src/workspace/files/leases/selfWriteLog.ts";

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-be11")),
  getDescriptor: Effect.die("unused"),
});

const allowedRoots: string[] = [];

const knownWorkspaces = Layer.effect(
  KnownWorkspaces.KnownWorkspaces,
  Effect.gen(function* () {
    const path = yield* Path.Path;
    const fs = yield* FileSystem.FileSystem;
    return KnownWorkspaces.KnownWorkspaces.of({
      contains: () => Effect.succeed(false),
      assertContains: (cwd) =>
        Effect.gen(function* () {
          const real = yield* fs
            .realPath(path.resolve(cwd))
            .pipe(
              Effect.mapError((cause) => new KnownWorkspaces.UnknownWorkspaceError({ cwd, cause })),
            );
          const inside = allowedRoots.some(
            (root) => real === root || real.startsWith(`${root}${path.sep}`),
          );
          if (!inside) return yield* new KnownWorkspaces.UnknownWorkspaceError({ cwd });
        }),
    });
  }),
);

const files = WorkspaceFileSystem.layer.pipe(
  Layer.provide(knownWorkspaces),
  Layer.provide(WorkspacePaths.layer),
  Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
  Layer.provide(ServerConfig.ServerConfig.layerTest(process.cwd(), { prefix: "be11-lease-" })),
);

const leaseLayer = ResourceWriterLease.layer.pipe(
  Layer.provideMerge(files),
  Layer.provide(environment),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const isTakeover = Schema.is(WriterTakeoverInput);
const decodeTakeover = Schema.decodeUnknownSync(WriterTakeoverInput);
const observedWriter = {
  threadId: ThreadId.make("thread-be11"),
  runId: RunId.make("run-held"),
  attemptId: RunAttemptId.make("attempt-held"),
};

it.effect("never records a personal scratch write as a project writer", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    for (const toolName of ["write", "edit"]) {
      const scratch = {
        ...observedWriter,
        toolName,
        toolCallId: "scratch-" + toolName,
        args: { path: "note.txt" },
        cwd: "/scratch/owned",
        projectId: "",
      };
      yield* leases.noteFileTool({ ...scratch, phase: "start" });
      expect(leases.snapshot()).toEqual({ leases: [] });
      yield* leases.noteFileTool({ ...scratch, phase: "end", succeeded: true });
      expect(leases.snapshot()).toEqual({ leases: [] });
    }
    yield* leases.releaseAttempt(observedWriter);
    expect(leases.snapshot()).toEqual({ leases: [] });
    const project = {
      ...observedWriter,
      toolName: "write",
      toolCallId: "project-write",
      args: { path: "note.txt" },
      cwd: "/workspace",
      projectId: ProjectId.make("project-be11"),
    };
    yield* leases.noteFileTool({ ...project, phase: "start" });
    expect(leases.snapshot().leases).toMatchObject([{ projectId: project.projectId }]);
    yield* leases.noteFileTool({ ...project, phase: "end", succeeded: false });
    expect(leases.snapshot()).toEqual({ leases: [] });
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect(
  "requires the displayed writer and never redirects a stale takeover to its successor",
  () =>
    Effect.gen(function* () {
      const leases = yield* ResourceWriterLease.ResourceWriterLease;
      const resource = {
        kind: "workspace_file",
        projectId: ProjectId.make("project-be11"),
        cwd: "/workspace",
        relativePath: "note.txt",
      } as const;
      const unbound = { botId: BotId.make("bot-be11"), resource };
      expect(isTakeover(unbound)).toBe(false);
      const request = decodeTakeover({
        ...unbound,
        expectedWriter: observedWriter,
      });
      const start = {
        ...observedWriter,
        phase: "start",
        toolName: "write",
        toolCallId: "file-call",
        args: { path: resource.relativePath },
        cwd: resource.cwd,
        projectId: resource.projectId,
      } as const;
      yield* leases.noteFileTool(start);
      for (const successor of [
        { ...start, runId: RunId.make("next-run") },
        { ...start, attemptId: RunAttemptId.make("next-attempt") },
        { ...start, threadId: ThreadId.make("next-thread") },
      ]) {
        yield* leases.noteFileTool(successor);
        const before = leases.snapshot();
        const outcome = yield* leases.interrupt(request, () =>
          Effect.die("stale takeover dispatched a stop"),
        );
        expect(outcome).toEqual({ released: false });
        expect(leases.snapshot()).toEqual(before);
        yield* leases.releaseAttempt(successor);
      }
      expect(leases.snapshot().leases).toMatchObject([observedWriter]);
    }).pipe(Effect.provide(leaseLayer)),
);

it.effect("stops only the leased run before releasing that file", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const projectId = ProjectId.make("project-be11");
    const threadId = ThreadId.make("thread-be11");
    yield* leases.noteFileTool({
      phase: "start",
      toolCallId: "file-call",
      toolName: "write",
      args: { path: "src/note.txt" },
      cwd: "/workspace",
      projectId,
      threadId,
      runId: RunId.make("run-held"),
      attemptId: RunAttemptId.make("attempt-held"),
    });
    yield* leases.noteFileTool({
      phase: "start",
      toolCallId: "file-call",
      toolName: "edit",
      args: { path: "src/other.txt" },
      cwd: "/workspace",
      projectId,
      threadId,
      runId: RunId.make("run-other"),
      attemptId: RunAttemptId.make("attempt-other"),
    });
    const order: string[] = [];
    const stopped = yield* leases.interrupt(
      {
        botId: BotId.make("bot-be11"),
        expectedWriter: observedWriter,
        resource: {
          kind: "workspace_file",
          projectId,
          relativePath: "src/note.txt",
          cwd: "/workspace",
        },
      },
      (target) =>
        Effect.sync(() => {
          expect(target).toEqual({
            botId: BotId.make("bot-be11"),
            projectId,
            workspaceCwd: "/workspace",
            threadId,
            runId: RunId.make("run-held"),
            expectedVersion: RunAttemptId.make("attempt-held"),
          });
          order.push(
            `${target.runId}:${leases.snapshot().leases.some((lease) => lease.runId === target.runId)}`,
          );
        }),
    );
    expect(order).toEqual(["run-held:true"]);
    expect(stopped.released).toBe(true);
    expect(stopped.stoppedRunId).toBe(RunId.make("run-held"));
    expect(leases.snapshot().leases.map((lease) => lease.relativePath)).toEqual(["src/other.txt"]);
    expect(stopped.exists).toBeUndefined();
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect("keeps the lease when stopping the writer run fails", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const projectId = ProjectId.make("project-be11");
    yield* leases.noteFileTool({
      phase: "start",
      toolCallId: "file-call",
      toolName: "write",
      args: { path: "src/note.txt" },
      cwd: "/workspace",
      projectId,
      threadId: ThreadId.make("thread-be11"),
      runId: RunId.make("run-held"),
      attemptId: RunAttemptId.make("attempt-held"),
    });
    const failed = yield* leases
      .interrupt(
        {
          botId: BotId.make("bot-be11"),
          expectedWriter: observedWriter,
          resource: {
            kind: "workspace_file",
            projectId,
            relativePath: "src/note.txt",
            cwd: "/workspace",
          },
        },
        () =>
          Effect.fail(
            new WriterTakeoverStopError({ message: "The writer run could not be stopped." }),
          ),
      )
      .pipe(Effect.flip);
    expect(failed).toBeInstanceOf(WriterTakeoverStopError);
    expect(leases.snapshot().leases.map((lease) => lease.runId)).toEqual([RunId.make("run-held")]);
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect.each(["stop", "revision check"] as const)(
  "keeps a successor that arrives during the %s",
  (phase) =>
    Effect.gen(function* () {
      const leases = yield* ResourceWriterLease.ResourceWriterLease;
      const workspace = yield* WorkspaceFileSystem.WorkspaceFileSystem;
      const projectId = ProjectId.make("project-writer-replacement");
      const file = {
        kind: "workspace_file",
        projectId,
        cwd: "/workspace",
        relativePath: "note.txt",
      } as const;
      const firstWriter = {
        phase: "start",
        toolCallId: "file-call",
        toolName: "write",
        cwd: file.cwd,
        args: { path: file.relativePath },
        projectId,
        threadId: ThreadId.make("writer-original"),
        runId: RunId.make("run-original"),
        attemptId: RunAttemptId.make("attempt-original"),
      } as const;
      const replacement = {
        ...firstWriter,
        threadId: ThreadId.make("writer-replacement"),
        runId: RunId.make("run-replacement"),
        attemptId: RunAttemptId.make("attempt-replacement"),
      };
      yield* leases.noteFileTool(firstWriter);
      if (phase === "revision check") {
        const contain = workspace.containWriteTarget;
        const check = vi
          .spyOn(workspace, "containWriteTarget")
          .mockImplementationOnce((input) =>
            leases.noteFileTool(replacement).pipe(Effect.andThen(contain(input))),
          );
        yield* Effect.addFinalizer(() => Effect.sync(() => check.mockRestore()));
      }
      const failure = yield* leases
        .interrupt(
          { botId: BotId.make("bot-be11"), resource: file, expectedWriter: firstWriter },
          () => (phase === "stop" ? leases.noteFileTool(replacement) : Effect.void),
        )
        .pipe(Effect.flip);
      expect(failure).toBeInstanceOf(WriterTakeoverStopError);
      expect(leases.snapshot().leases).toMatchObject([{ runId: replacement.runId }]);
    }).pipe(Effect.provide(leaseLayer)),
);

it.effect("a takeover with no lease rejects an escaping path without a file oracle", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "be11-lease-" });
    const cwd = path.join(root, "workspace");
    yield* fs.makeDirectory(cwd);
    allowedRoots.push(yield* fs.realPath(cwd));
    yield* fs.writeFileString(path.join(cwd, "note.txt"), "inside\n");
    const outside = path.resolve(cwd, "..", "secret.txt");
    yield* fs.writeFileString(outside, "secret\n");
    const projectId = ProjectId.make("project-be11");
    const probe = (relativePath: string) =>
      leases
        .interrupt(
          {
            botId: BotId.make("bot-be11"),
            expectedWriter: observedWriter,
            resource: { kind: "workspace_file", projectId, relativePath, cwd },
          },
          () => Effect.die("no lease should not stop a run"),
        )
        .pipe(Effect.flip);
    const missing = yield* probe(path.resolve(cwd, "..", "missing-secret.txt"));
    const present = yield* probe("../secret.txt");
    expect(missing).toBeInstanceOf(WriterTakeoverUnavailableError);
    expect(present).toBeInstanceOf(WriterTakeoverUnavailableError);
    expect(missing.message).toBe(present.message);
    expect(missing.message).not.toContain("secret");
    expect(yield* fs.readFileString(outside)).toBe("secret\n");
    const read = yield* leases.interrupt(
      {
        botId: BotId.make("bot-be11"),
        expectedWriter: observedWriter,
        resource: {
          kind: "workspace_file",
          projectId,
          relativePath: "note.txt",
          cwd,
        },
      },
      () => Effect.die("no lease should not stop a run"),
    );
    expect(read.released).toBe(false);
    expect(read.exists).toBe(true);
    expect(read.revision?.digest).toMatch(/^[a-f0-9]{64}$/);
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect("keeps same-named files in two checkouts independent", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const primary = yield* fs.makeTempDirectoryScoped({ prefix: "be11-primary-" });
    const alternate = yield* fs.makeTempDirectoryScoped({ prefix: "be11-alternate-" });
    for (const cwd of [primary, alternate]) {
      allowedRoots.push(yield* fs.realPath(cwd));
      yield* fs.writeFileString(
        path.join(cwd, "note.txt"),
        cwd === primary ? "primary" : "alternate",
      );
    }
    const projectId = ProjectId.make("project-be11");
    const threadId = ThreadId.make("thread-be11");
    const first = {
      phase: "start" as const,
      toolCallId: "file-call",
      toolName: "write",
      args: { path: "note.txt" },
      cwd: primary,
      projectId,
      threadId,
      runId: RunId.make("primary-run"),
      attemptId: RunAttemptId.make("primary-attempt"),
    };
    const second = {
      ...first,
      cwd: alternate,
      runId: RunId.make("alternate-run"),
      attemptId: RunAttemptId.make("alternate-attempt"),
    };
    yield* leases.noteFileTool(first);
    yield* leases.noteFileTool(second);
    expect(leases.snapshot().leases.map((lease) => lease.runId)).toEqual([
      first.runId,
      second.runId,
    ]);
    const stopped: RunId[] = [];
    const outcome = yield* leases.interrupt(
      {
        botId: BotId.make("bot-be11"),
        expectedWriter: first,
        resource: { kind: "workspace_file", projectId, cwd: primary, relativePath: "note.txt" },
      },
      (target) =>
        Effect.sync(() => {
          stopped.push(target.runId);
        }),
    );
    expect(stopped).toEqual([first.runId]);
    expect(outcome.stoppedRunId).toBe(first.runId);
    expect(leases.snapshot().leases.map((lease) => lease.runId)).toEqual([second.runId]);
    yield* leases.noteFileTool({ ...second, phase: "end" });
    expect(leases.snapshot().leases).toEqual([]);
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect("clears only the finished attempt when the tool end was not delivered", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const first = {
      phase: "start" as const,
      toolCallId: "file-call",
      toolName: "write",
      args: { path: "first.txt" },
      cwd: "/workspace",
      projectId: ProjectId.make("project-be11"),
      threadId: ThreadId.make("thread-be11"),
      runId: RunId.make("run-retried"),
      attemptId: RunAttemptId.make("attempt-old"),
    };
    const second = {
      ...first,
      args: { path: "second.txt" },
      attemptId: RunAttemptId.make("attempt-new"),
    };
    yield* leases.noteFileTool(first);
    yield* leases.noteFileTool(second);
    yield* leases.releaseAttempt(first);
    expect(leases.snapshot().leases.map((lease) => lease.relativePath)).toEqual(["second.txt"]);
    yield* leases.releaseAttempt(first);
    expect(leases.snapshot().leases.map((lease) => lease.attemptId)).toEqual([second.attemptId]);
    yield* leases.releaseAttempt(second);
    expect(leases.snapshot().leases).toEqual([]);
  }).pipe(Effect.provide(leaseLayer)),
);

it.effect("keeps overlapping calls visible and only records a successful, uncontested writer", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "writer-calls-" });
    const relativePath = "notes.txt";
    yield* fs.writeFileString(path.join(cwd, relativePath), "updated notes");
    const first = {
      phase: "start" as const,
      toolName: "edit",
      toolCallId: "first",
      args: { path: relativePath },
      cwd,
      projectId: "p",
      threadId: "t",
      runId: "r",
      attemptId: "a",
    };
    const second = { ...first, toolCallId: "second" };
    const finish = (call: typeof first, succeeded = true) =>
      leases.noteFileTool({ ...call, phase: "end", succeeded });
    const receipts = () =>
      selfWritesSince(0).filter((item) => item.cwd === cwd && item.relativePath === relativePath);
    yield* leases.noteFileTool(first);
    yield* leases.noteFileTool(second);
    yield* finish(second);
    yield* finish(second);
    expect(leases.snapshot().leases).toHaveLength(1);
    yield* finish(first);
    yield* leases.noteFileTool(first);
    yield* finish(first, false);
    yield* leases.noteFileTool(first);
    yield* leases.releaseAttempt(first);
    yield* finish(first);
    expect(leases.snapshot().leases).toHaveLength(0);
    expect(receipts()).toHaveLength(0);
    yield* leases.noteFileTool(first);
    yield* finish(first);
    yield* finish(first);
    expect(receipts()).toHaveLength(1);
    expect(receipts()[0]).toMatchObject({ origin: "bot", byteSize: 13 });
  }).pipe(Effect.provide(leaseLayer)),
);
