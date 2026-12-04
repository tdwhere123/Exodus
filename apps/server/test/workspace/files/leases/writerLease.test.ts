import { expect, it } from "@effect/vitest";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../../../../src/platform/identity/ServerEnvironmentTag.ts";
import * as ResourceWriterLease from "../../../../src/workspace/files/leases/resourceWriterLease.ts";

const environment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
  getEnvironmentId: Effect.succeed(EnvironmentId.make("env-be11")),
  getDescriptor: Effect.die("unused"),
});

it.effect("stops only the leased run before releasing that file", () =>
  Effect.gen(function* () {
    const leases = yield* ResourceWriterLease.ResourceWriterLease;
    const projectId = ProjectId.make("project-be11");
    const threadId = ThreadId.make("thread-be11");
    yield* leases.noteFileTool({
      phase: "start",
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
        resource: {
          kind: "workspace_file",
          projectId,
          relativePath: "src/note.txt",
          cwd: "/workspace",
        },
      },
      (target) =>
        Effect.sync(() => {
          order.push(`${target.runId}:${leases.snapshot().leases.some((lease) => lease.runId === target.runId)}`);
        }),
    );
    expect(order).toEqual(["run-held:true"]);
    expect(stopped.released).toBe(true);
    expect(stopped.stoppedRunId).toBe(RunId.make("run-held"));
    expect(leases.snapshot().leases.map((lease) => lease.relativePath)).toEqual(["src/other.txt"]);
  }).pipe(Effect.provide(ResourceWriterLease.layer), Effect.provide(environment)),
);
