// @effect-diagnostics nodeBuiltinImport:off -- gate the Linux sandbox launch on bwrap availability.
import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import {
  BindingId,
  EntityVersion,
  PositiveInt,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  insertBot,
  insertConversation,
  mainCaller,
  operatorPrincipal,
  projectA,
  projectB,
} from "../../access/session/Authorization.testkit.ts";
import { admissionLayer, databaseLayer } from "../../execution/binding/Admission.testkit.ts";
import {
  insertMainBindingInTx,
  switchMainPointerInTx,
} from "../../../src/conversation/main/mainStore.ts";
import { makeWorkLocationCommands } from "../../../src/conversation/location/workLocationCommands.ts";
import { checkNativeToolWorkLocation } from "../../../src/workspace/location/nativeToolWorkLocation.ts";

import * as HostProcess from "@exodus/shared/HostProcess";
import { managedBwrapArgs } from "@exodus/shared/host/managedBwrap";
import * as ChildProcess from "effect/process/ChildProcess";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
const { conversationId } = mainCaller;
const version = EntityVersion.make(1);
const database = (path: string) => admissionLayer.pipe(Layer.provideMerge(databaseLayer(path)));

const seed = Effect.fn("WorkLocationTest.seed")(function* (root: string) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  yield* insertBot(botId);
  yield* insertConversation(conversationId, "main", botId, null);
  const commands = yield* makeWorkLocationCommands();
  const bindings = [];
  for (const [index, projectId] of [projectA, projectB].entries()) {
    const cwd = `${root}/${index}`;
    yield* fs.makeDirectory(cwd);
    yield* sql`INSERT INTO exodus_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at)
      VALUES (${projectId}, ${projectId}, ${cwd}, '[]', '2026-12-20', '2026-12-20')`;
    yield* sql`INSERT INTO exodus_bot_project_grants
      (bot_id, project_id, status, access, revision, created_at, updated_at)
      VALUES (${botId}, ${projectId}, 'active', 'work', 1, '2026-12-20', '2026-12-20')`;
    const inserted = yield* insertMainBindingInTx({
      bindingId: BindingId.make(`binding:${index}`),
      conversationId,
      botId,
      cwd,
      threadId: ThreadId.make(`thread:${index}`),
      generation: PositiveInt.make(index + 1),
      projectId,
      now: "2026-12-20T00:00:00.000Z",
    });
    bindings.push(inserted.binding);
  }
  const [a, b] = bindings;
  assert(a && b);
  yield* sql.withTransaction(switchMainPointerInTx(a, undefined, "2026-12-20"));
  const lock = {
    action: "set_lock",
    requestId: RequestId.make("lock"),
    conversationId,
    expectedVersion: version,
    bindingId: a.bindingId,
    bindingVersion: a.version,
    locked: true,
  } as const;
  const receipt = yield* commands(lock, operatorPrincipal);
  assert("outcome" in receipt && receipt.outcome.kind === "success");
  return { b, lock, commands };
});

it.live("binds a locked location confirmation to the requested PowerShell operation", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* Effect.gen(function* () {
      const { b, commands } = yield* seed(root);
      const runId = RunId.make("run:powershell");
      const target = {
        action: "execute",
        tool: "powershell",
        toolCallId: "ps-1",
        command: "Get-Location",
        cwd: b.cwd,
        runId,
        bindingId: b.bindingId,
        bindingVersion: b.version,
        environmentId: "local",
      } as const;
      const receipt = yield* commands(
        {
          action: "confirm",
          requestId: RequestId.make("ps-confirm"),
          conversationId,
          expectedVersion: 2,
          target,
        },
        operatorPrincipal,
      );
      assert("outcome" in receipt && receipt.outcome.kind === "success", JSON.stringify(receipt));
      const check = (tool: "bash" | "powershell", phase: "reserve" | "launch" | "confirm") =>
        checkNativeToolWorkLocation(
          { runId, bindingId: b.bindingId, bindingGeneration: b.generation },
          {
            tool,
            shell: { ...target, tool, phase, resourceId: "ps-resource" },
          },
        );
      assert(Result.isFailure(yield* Effect.result(check("bash", "reserve"))));
      yield* check("powershell", "reserve");
      yield* check("powershell", "launch");
      yield* check("powershell", "confirm");
      assert(Result.isFailure(yield* Effect.result(check("powershell", "reserve"))));
    }).pipe(Effect.provide(database(root + "/state.sqlite")));
  }).pipe(Effect.provide(NodeServices.layer)),
);

// Exercise the location gate and real sandbox payload. Pi's cgroup bootstrap and
// HTTP resource admission are separate from this policy boundary.
it.live.skipIf(
  HostProcess.Platform.defaultValue() !== "linux" || !NodeFS.existsSync("/usr/bin/bwrap"),
)("runs one exact confirmed shell in the other project and rejects stale approvals", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
    yield* Effect.gen(function* () {
      const { b, lock, commands } = yield* seed(root);
      const sql = yield* SqlClient.SqlClient;
      const spawner = yield* ChildProcessSpawner;
      const runId = RunId.make("run:confirmed");
      const execution = { runId, bindingId: b.bindingId, bindingGeneration: b.generation };
      const shell = {
        cwd: b.cwd,
        toolCallId: "tool-1",
        command: 'read -r gate && test "$gate" = go && printf x >> marker && pwd\n',
      };
      const approve = Effect.fn("ShellTest.approve")(function* (
        id: string,
        expectedVersion: number,
      ) {
        const receipt = yield* commands(
          {
            action: "confirm",
            requestId: RequestId.make(id),
            conversationId,
            expectedVersion,
            target: {
              ...shell,
              runId,
              bindingId: b.bindingId,
              bindingVersion: b.version,
              environmentId: "local",
              action: "execute",
            },
          },
          operatorPrincipal,
        );
        assert("outcome" in receipt && receipt.outcome.kind === "success", JSON.stringify(receipt));
      });
      const check = (
        phase: "reserve" | "launch" | "confirm" | "renew",
        resourceId: string,
        input = shell,
        actor = execution,
      ) =>
        checkNativeToolWorkLocation(actor, {
          tool: "bash",
          shell: { ...input, phase, resourceId },
        });
      let spawns = 0;
      const launch = Effect.fn("ShellTest.launch")(function* (input = shell, actor = execution) {
        const id = "process-" + (spawns + 1);
        yield* check("reserve", id, input, actor);
        yield* check("launch", id, input, actor);
        yield* check("confirm", id, input, actor);
        spawns++;
        return yield* spawner.spawn(
          ChildProcess.make(
            "/usr/bin/bwrap",
            [...managedBwrapArgs, "--", "/bin/bash", "-c", input.command],
            { cwd: input.cwd, env: { HOME: root, PATH: "/usr/bin:/bin" }, extendEnv: false },
          ),
        );
      });
      const denied = Effect.fn("ShellTest.denied")(function* (input = shell, actor = execution) {
        const before = spawns;
        const result = yield* Effect.result(launch(input, actor));
        assert(Result.isFailure(result));
        assert.equal(result.failure._tag, "permission_denied");
        assert.equal(spawns, before);
      });
      yield* denied();
      yield* approve("first", 2);
      yield* fs.makeDirectory(b.cwd + "/nested");
      yield* denied({ ...shell, cwd: b.cwd + "/nested" });
      yield* denied({ ...shell, command: shell.command.trim() });
      yield* denied({ ...shell, toolCallId: "tool-2" });
      const other = { ...execution, runId: RunId.make("run:other") };
      yield* denied(shell, other);
      assert.deepEqual(yield* fs.readDirectory(b.cwd), ["nested"]);
      const child = yield* launch();
      assert(yield* child.isRunning);
      yield* check("renew", "process-1");
      assert(Result.isFailure(yield* Effect.result(check("renew", "process-2"))));
      assert(Result.isFailure(yield* Effect.result(check("renew", "process-1", shell, other))));
      yield* Stream.run(Stream.encodeText(Stream.make("go\n")), child.stdin);
      assert.equal(yield* child.stdout.pipe(Stream.decodeText(), Stream.mkString), b.cwd + "\n");
      assert.equal(yield* child.exitCode, 0);
      yield* approve("first", 2);
      yield* denied();
      shell.toolCallId = "tool-relock";
      yield* approve("before-relock", 2);
      for (const [expectedVersion, locked] of [
        [2, false],
        [3, true],
      ] as const) {
        const receipt = yield* commands(
          {
            ...lock,
            expectedVersion,
            locked,
            requestId: RequestId.make("lock-" + expectedVersion),
          },
          operatorPrincipal,
        );
        assert("outcome" in receipt && receipt.outcome.kind === "success");
      }
      yield* denied();
      yield* approve("before-revoke", 4);
      yield* check("reserve", "pending");
      yield* sql`UPDATE exodus_bot_project_grants SET status='revoked' WHERE project_id=${projectB}`;
      assert(Result.isFailure(yield* Effect.result(check("launch", "pending"))));
      yield* denied();
      yield* sql`UPDATE exodus_bot_project_grants SET status='active', revision=revision+1 WHERE project_id=${projectB}`;
      yield* denied();
      assert.equal(spawns, 1);
      assert.equal(yield* fs.readFileString(b.cwd + "/marker"), "x");
    }).pipe(Effect.provide(database(root + "/state.sqlite")));
  }).pipe(Effect.provide(NodeServices.layer)),
);
