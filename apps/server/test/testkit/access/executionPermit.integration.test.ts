// @effect-diagnostics globalFetchInEffect:off - exercise the loopback HTTP routes.
// @effect-diagnostics nodeBuiltinImport:off - FileSystem cannot create a FIFO.
import * as NodeChildProcess from "node:child_process";
import { reconcileProjectOperations } from "../../../src/access/project-grants/projectOperationObserver.ts";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import { makeProjectGrantRequestDispatch } from "../../../src/composition/runtime/projectGrantRequestCommands.ts";
import {
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import {
  BindingId,
  ConversationId,
  EntityVersion,
  ProjectGrantRequestId,
  RequestId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import { projectA, projectB } from "../../access/session/Authorization.testkit.ts";
import { expect, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import { RevokeBotProjectCommand } from "@exodus/contracts/access";
import {
  EXECUTION_BOOTSTRAP_PATH,
  EXECUTION_CONTEXT_ACK_PATH,
  EXECUTION_CONTEXT_PATH,
  type McpProviderSessionConfig,
} from "@exodus/provider-core/server/mcpSession";
import * as Deferred from "effect/Deferred";
import { uuidV4Unsafe } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";

import { CommandHandlers } from "../../../src/composition/runtime/CommandDispatch.ts";
import {
  botId,
  caller as makeCaller,
  grantProject,
  insertBinding,
  insertBot,
  insertConversation,
  revokeProject,
  seedMainBot,
  mainCaller,
  seedWorker,
  workerCaller,
  seedRoomMember,
  roomCaller,
} from "../../access/session/Authorization.testkit.ts";
import {
  persistContextEvidence,
  readContextEvidence,
} from "../../../src/execution/context/contextEvidence.ts";
import { rejectedTurnEvidence } from "../../../src/execution/context/turnContext.ts";
import { makeExecutionHttp, seedExecutionRun } from "./executionHttpTestkit.ts";
import { layer } from "../persona/personaRuntime.testkit.ts";

function postContext(config: McpProviderSessionConfig, path: string, body?: string) {
  return Effect.promise(() =>
    fetch(new URL(path, config.endpoint), {
      method: "POST",
      headers: {
        authorization: config.authorizationHeader,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body }),
    }),
  );
}

const setup = Effect.fn("ExecutionPermitFixture.setup")(function* (
  beforePermitDecision?: Effect.Effect<void>,
  cwd = "/workspace",
  caller = mainCaller,
  allowedToolIds: readonly string[] = ["read", "write", "edit", "bash"],
) {
  yield* seedMainBot();
  if (caller.kind === "ephemeral_worker") yield* seedWorker();
  if (caller.kind === "room_member") yield* seedRoomMember();
  yield* grantProject("permit-lifecycle");
  const runId = RunId.make("run:permit-lifecycle");
  const instanceId = ProviderInstanceId.make("pi");
  const snapshot = yield* seedExecutionRun({
    runId,
    ordinal: 1,
    caller,
    cwd,
    allowedToolIds,
    modelSelection: { instanceId, model: "local/fixture", effort: "off" },
  });
  const http = yield* makeExecutionHttp(
    Layer.empty,
    beforePermitDecision === undefined ? {} : { beforePermitDecision: () => beforePermitDecision },
  );
  const { config } = yield* http.issue(runId, instanceId, caller);
  const execution = config.execution!;
  const permit = (
    url: string | URL = execution.barrierEndpoint,
    body = JSON.stringify({ phase: "send", assemblyIds: [] }),
  ) =>
    Effect.promise(() =>
      fetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${execution.barrierToken}`,
          "content-type": "application/json",
        },
        body,
      }),
    );
  const prepare = (assemblyId: string) =>
    persistContextEvidence(runId, snapshot.snapshotId, {
      ...rejectedTurnEvidence(snapshot.personaVersionRefs),
      status: "prepared",
      assemblyId,
    });
  return { config, execution, permit, prepare, read: readContextEvidence(runId) };
});

const acknowledge = (config: McpProviderSessionConfig, deliveryId: string | undefined) =>
  postContext(config, EXECUTION_CONTEXT_ACK_PATH, JSON.stringify({ deliveryId }));

it.live("requires an active acknowledged delivery for every outbound permit", () =>
  Effect.gen(function* () {
    const { config, execution, permit } = yield* setup();
    expect(
      (yield* permit(new URL(EXECUTION_BOOTSTRAP_PATH, execution.barrierEndpoint))).status,
    ).toBe(204);
    expect((yield* permit()).status).toBe(403);
    const deliveryId = yield* execution.armContext!("frozen prefix", "active-assembly");
    expect((yield* permit()).status).toBe(403);
    const response = yield* postContext(config, EXECUTION_CONTEXT_PATH);
    expect(response.status).toBe(200);
    expect(yield* Effect.promise(() => response.json())).toEqual({
      deliveryId,
      stablePrefix: "frozen prefix",
    });
    const ack = () => acknowledge(config, deliveryId);
    expect((yield* ack()).status).toBe(204);
    expect((yield* permit()).status).toBe(204);
    yield* execution.finishContext!(deliveryId!);
    expect((yield* postContext(config, EXECUTION_CONTEXT_PATH)).status).toBe(403);
    expect((yield* ack()).status).toBe(403);
    expect((yield* permit()).status).toBe(403);
  }).pipe(Effect.provide(layer)),
);

it.live("serializes a permit behind an uncommitted project revocation", () =>
  Effect.gen(function* () {
    const atDecision = yield* Deferred.make<void>();
    const revokedInTransaction = yield* Deferred.make<void>();
    const commit = yield* Deferred.make<void>();
    const { config, execution, permit, prepare, read } = yield* setup(
      Deferred.succeed(atDecision, undefined).pipe(Effect.asVoid),
    );
    yield* prepare("active-assembly");
    const deliveryId = yield* execution.armContext!("frozen prefix", "active-assembly");
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    const handlers = new Map(yield* CommandHandlers);
    const revoke = handlers.get(RevokeBotProjectCommand)!;
    handlers.set(RevokeBotProjectCommand, (envelope) =>
      revoke(envelope).pipe(
        Effect.tap(() =>
          Deferred.succeed(revokedInTransaction, undefined).pipe(
            Effect.andThen(Deferred.await(commit)),
          ),
        ),
      ),
    );
    const revocation = yield* revokeProject("revoke-before-permit-decision").pipe(
      Effect.provideService(CommandHandlers, handlers),
      Effect.forkScoped,
    );
    yield* Deferred.await(revokedInTransaction).pipe(Effect.timeout("5 seconds"));
    const response = yield* permit().pipe(Effect.forkScoped);
    yield* Deferred.await(atDecision).pipe(Effect.timeout("5 seconds"));
    yield* Deferred.succeed(commit, undefined);
    expect((yield* Fiber.join(revocation)).outcome.kind).toBe("success");
    expect((yield* Fiber.join(response)).status).toBe(403);
    expect(yield* read).toMatchObject([{ assemblyId: "active-assembly", status: "prepared" }]);
  }).pipe(Effect.provide(layer)),
);

it.live("settles only named assemblies from the active Run delivery", () =>
  Effect.gen(function* () {
    const { config, execution, permit, prepare, read } = yield* setup();
    yield* prepare("turn-assembly");
    yield* prepare("held-steer");
    const otherAssemblyId = uuidV4Unsafe();
    yield* prepare(otherAssemblyId);
    const deliveryId = (yield* execution.armContext!("frozen prefix", "turn-assembly"))!;
    expect(yield* execution.registerSteerContext!(deliveryId, "held-steer")).toBe(true);
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    expect(
      (yield* permit(
        execution.barrierEndpoint,
        JSON.stringify({
          phase: "send",
          assemblyIds: [otherAssemblyId],
        }),
      )).status,
    ).toBe(204);
    yield* execution.finishContext!(deliveryId);
    expect((yield* read).map(({ status }) => status)).toEqual([
      "submitted",
      "prepared",
      "prepared",
    ]);
    yield* execution.finishSteerContext!(deliveryId, "held-steer");
    expect((yield* read).map(({ status }) => status)).toEqual(["submitted", "unknown", "prepared"]);
  }).pipe(Effect.provide(layer)),
);

it.live("rejects invalid permit bodies before settling an acknowledged delivery", () =>
  Effect.gen(function* () {
    const { config, execution, permit, prepare, read } = yield* setup();
    yield* prepare("turn-assembly");
    const deliveryId = yield* execution.armContext!("frozen prefix", "turn-assembly");
    expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
    const id = uuidV4Unsafe();
    for (const body of [
      "{",
      JSON.stringify({ phase: "authorize", assemblyIds: [id] }),
      JSON.stringify({ phase: "send", assemblyIds: ["invalid"] }),
      JSON.stringify({ phase: "send", assemblyIds: Array.from({ length: 1025 }, () => id) }),
      `{"phase":"authorize"}${" ".repeat(65_536)}`,
    ]) {
      expect((yield* permit(execution.barrierEndpoint, body)).status).toBe(403);
    }
    expect(yield* read).toMatchObject([{ status: "prepared" }]);
  }).pipe(Effect.provide(layer)),
);

it.live(
  "checks native filesystem access on every call and denies a read-only shell reservation",
  () =>
    Effect.gen(function* () {
      const { config, execution, permit } = yield* setup();
      const deliveryId = yield* execution.armContext!("prefix", "project-access");
      yield* postContext(config, EXECUTION_CONTEXT_PATH);
      yield* acknowledge(config, deliveryId);
      const check = (tool: string) =>
        permit(undefined, JSON.stringify({ phase: "resource", action: "filesystem", tool }));
      expect((yield* check("read")).status).toBe(200);
      expect((yield* check("edit")).status).toBe(403);
      expect(
        (yield* permit(
          undefined,
          JSON.stringify({
            phase: "resource",
            action: "reserve",
            operationId: uuidV4Unsafe(),
            cwd: "/workspace",
          }),
        )).status,
      ).toBe(403);
      yield* grantProject("permit-upgrade", { access: "work", expectedVersion: 1 });
      expect((yield* check("edit")).status).toBe(200);
      expect((yield* check("write")).status).toBe(200);
      expect((yield* check("grep")).status).toBe(403);
      yield* grantProject("permit-downgrade", { access: "read", expectedVersion: 2 });
      expect((yield* check("edit")).status).toBe(403);
      yield* revokeProject("permit-revoke", { expectedVersion: 3 });
      expect((yield* check("read")).status).toBe(403);
    }).pipe(Effect.provide(layer)),
);

it.live.each([mainCaller, roomCaller, workerCaller])(
  "$kind parks the original file operation and never sends a message",
  (caller) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const cwd = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const other = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      const home = yield* fs.makeTempDirectoryScoped();
      yield* Effect.gen(function* () {
        const { config, execution, permit } = yield* setup(undefined, cwd, caller);
        const deliveryId = yield* execution.armContext!("frozen prefix", "active-assembly");
        expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
        const sql = yield* SqlClient.SqlClient;
        const now = "2026-12-01T00:00:00.000Z";
        for (const [id, root] of [
          [projectA, cwd],
          [projectB, other],
        ] as const) {
          yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
          VALUES (${id},'permit',${root},'[]',${now},${now})`;
        }
        const decide = yield* makeProjectGrantRequestDispatch();
        const call = (operation: object, extra: object = {}) =>
          permit(
            undefined,
            JSON.stringify({ phase: "resource", action: "project", operation, ...extra }),
          );
        const path = yield* Path.Path;
        const parent = path.join(cwd, "子目录 A");
        const op = {
          id: uuidV4Unsafe(),
          tool: "write",
          path: path.join(parent, "file.txt"),
          summary: "file contents",
        };
        expect(
          (yield* call({ ...op, tool: "read", path: path.join(other, "readme") })).status,
        ).toBe(caller.kind === "bot_main" ? 200 : 403);
        const blocked = yield* call(op);
        expect(blocked.status).toBe(202);
        const result = (yield* Effect.promise(() => blocked.json())) as { requestId: string };
        const waiting = { ...op, requestId: result.requestId };
        expect((yield* call(waiting)).status).toBe(202);
        const approve = {
          requestId: RequestId.make("approve-once"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: ProjectGrantRequestId.make(result.requestId),
            expectedVersion: EntityVersion.make(1),
            access: "work",
            once: true,
          },
        } as const;
        const approved = yield* decide(approve);
        expect(approved.outcome.kind).toBe("success");
        expect(yield* decide(approve)).toEqual(approved);
        expect((yield* call(waiting)).status).toBe(200);
        const write = (target: string) =>
          call(waiting, { action: "filesystem", tool: "write", path: target });
        expect((yield* write(op.path)).status).toBe(200);
        expect((yield* write(parent)).status).toBe(403);
        expect((yield* write(path.dirname(cwd))).status).toBe(403);
        expect((yield* write(path.join(cwd, "子目录"))).status).toBe(403);
        if (symlinksSupported) {
          yield* fs.symlink(other, parent);
          expect((yield* write(op.path)).status).toBe(403);
          expect((yield* call(waiting)).status).toBe(403);
          yield* fs.remove(parent);
        }
        for (const tool of ["write", "edit"]) {
          expect((yield* call({ ...op, id: uuidV4Unsafe(), tool, path: cwd })).status).toBe(403);
        }
        expect((yield* call({ ...waiting, summary: "changed" })).status).toBe(403);
        expect((yield* call({ ...waiting, id: uuidV4Unsafe() })).status).toBe(403);
        expect((yield* call({ ...waiting, path: path.join(other, "file.txt") })).status).toBe(403);
        expect(yield* sql`SELECT access FROM exodus_bot_project_grants`).toEqual([
          { access: "read" },
        ]);
        const second = { ...op, id: uuidV4Unsafe() };
        const again = yield* call(second);
        expect(again.status).toBe(202);
        const rejected = (yield* Effect.promise(() => again.json())) as { requestId: string };
        yield* decide({
          command: RejectProjectGrantRequestCommand,
          requestId: RequestId.make("deny"),
          payload: {
            requestId: ProjectGrantRequestId.make(rejected.requestId),
            expectedVersion: EntityVersion.make(1),
          },
        });
        expect((yield* call({ ...second, requestId: rejected.requestId })).status).toBe(403);
        const grant = yield* grantProject("permit-persistent-work", {
          access: "work",
          expectedVersion: 1,
        });
        expect(grant.outcome.kind).toBe("success");
        const previousRequests =
          yield* sql`SELECT request_id FROM exodus_project_grant_requests ORDER BY request_id`;
        for (const name of ["next.txt", "another.txt"]) {
          const next = { ...op, id: uuidV4Unsafe(), path: path.join(parent, name) };
          expect((yield* call(next)).status).toBe(200);
          expect(
            (yield* call(next, { action: "filesystem", tool: "write", path: next.path })).status,
          ).toBe(200);
        }
        expect(
          yield* sql`SELECT request_id FROM exodus_project_grant_requests ORDER BY request_id`,
        ).toEqual(previousRequests);
        const downgrade = yield* grantProject("permit-back-to-read", {
          access: "read",
          expectedVersion: 2,
        });
        expect(downgrade.outcome.kind).toBe("success");
        const stopped = yield* call({ ...op, id: uuidV4Unsafe() });
        expect(stopped.status).toBe(202);
        const stale = (yield* Effect.promise(() => stopped.json())) as { requestId: string };
        yield* reconcileProjectOperations();
        expect(
          yield* sql`SELECT status FROM exodus_project_grant_requests WHERE request_id=${stale.requestId}`,
        ).toEqual([{ status: "pending" }]);
        yield* sql`UPDATE exodus_runs SET status='interrupted' WHERE run_id='run:permit-lifecycle'`;
        yield* reconcileProjectOperations();
        expect(
          yield* sql`SELECT status FROM exodus_project_grant_requests WHERE request_id=${stale.requestId}`,
        ).toEqual([{ status: "cancelled" }]);
        expect(yield* sql`SELECT * FROM exodus_messages`).toEqual([]);
      }).pipe(Effect.provide(ServerConfig.layerTest(home, home)));
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.live(
  "admits read and ls on spaces/Chinese project paths while blocking link escapes, unsafe objects, revocation, and read-only Worker escapes",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-read-ls-bound-" });
      const cwd = path.join(root, "工作 项目");
      const nestedDir = path.join(cwd, "中文 目录");
      const readableFile = path.join(nestedDir, "说明 文档.txt");
      const outsideDir = path.join(root, "外部 机密");
      const outsideFile = path.join(outsideDir, "secret.txt");
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-read-ls-home-" });
      yield* fs.makeDirectory(nestedDir, { recursive: true });
      yield* fs.makeDirectory(outsideDir, { recursive: true });
      yield* fs.writeFileString(readableFile, "hello");
      yield* fs.writeFileString(outsideFile, "secret");

      const escapeLink = path.join(cwd, "escape.txt");
      const danglingLink = path.join(cwd, "dangling.txt");
      if (symlinksSupported) {
        yield* fs.symlink(outsideFile, escapeLink);
        yield* fs.symlink(path.join(outsideDir, "missing.txt"), danglingLink);
      }

      const realCwd = yield* fs.realPath(cwd);
      const realNestedDir = yield* fs.realPath(nestedDir);
      const realReadableFile = yield* fs.realPath(readableFile);
      const realOutsideFile = yield* fs.realPath(outsideFile);
      const realEscapeLink = path.join(realCwd, "escape.txt");
      const realDanglingLink = path.join(realCwd, "dangling.txt");
      const fifoPath = path.join(realCwd, "named-pipe");
      const hasFifo = (yield* HostProcess.Platform) !== "win32";
      if (hasFifo)
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve, reject) =>
              NodeChildProcess.execFile("mkfifo", [fifoPath], (error) =>
                error ? reject(error) : resolve(),
              ),
            ),
        );

      yield* Effect.gen(function* () {
        const { config, execution, permit } = yield* setup(undefined, realCwd, workerCaller, [
          "read",
          "ls",
          "grep",
          "find",
        ]);
        const deliveryId = yield* execution.armContext!("frozen prefix", "worker-read-ls");
        expect((yield* acknowledge(config, deliveryId)).status).toBe(204);
        const sql = yield* SqlClient.SqlClient;
        const now = "2026-12-01T00:00:00.000Z";
        yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
          VALUES (${projectA},'bound',${realCwd},'[]',${now},${now}),
                 (${projectB},'outside',${yield* fs.realPath(outsideDir)},'[]',${now},${now})`;

        const fsCheck = (tool: string, targetPath?: string) =>
          permit(
            undefined,
            JSON.stringify({
              phase: "resource",
              action: "filesystem",
              tool,
              ...(targetPath === undefined ? {} : { path: targetPath }),
            }),
          );
        const projectCheck = (tool: string, targetPath: string) =>
          permit(
            undefined,
            JSON.stringify({
              phase: "resource",
              action: "project",
              operation: { id: uuidV4Unsafe(), tool, path: targetPath },
            }),
          );

        // Read-only Worker can read and ls spaces/Chinese paths inside its granted project.
        expect((yield* fsCheck("read", realReadableFile)).status).toBe(200);
        expect((yield* fsCheck("ls", realNestedDir)).status).toBe(200);
        expect((yield* projectCheck("read", realReadableFile)).status).toBe(200);
        expect((yield* projectCheck("ls", realNestedDir)).status).toBe(200);
        for (const tool of ["grep", "find"]) {
          expect((yield* fsCheck(tool, realNestedDir)).status).toBe(200);
          expect((yield* projectCheck(tool, realNestedDir)).status).toBe(200);
          expect((yield* fsCheck(tool, realOutsideFile)).status).toBe(403);
          expect((yield* projectCheck(tool, realOutsideFile)).status).toBe(403);
          if (symlinksSupported) expect((yield* fsCheck(tool, realEscapeLink)).status).toBe(403);
        }

        // Read-only Worker cannot write/edit/bash, cannot escape to another project, and cannot touch unsafe objects.
        expect((yield* fsCheck("write", realReadableFile)).status).toBe(403);
        expect((yield* fsCheck("bash")).status).toBe(403);
        expect((yield* projectCheck("read", realOutsideFile)).status).toBe(403);
        expect((yield* fsCheck("read", realOutsideFile)).status).toBe(403);
        if (hasFifo) {
          expect((yield* fsCheck("read", fifoPath)).status).toBe(403);
          expect((yield* projectCheck("read", fifoPath)).status).toBe(403);
        }
        expect((yield* projectCheck("read", "\\\\server\\share\\file.txt")).status).toBe(403);
        if (symlinksSupported) {
          expect((yield* fsCheck("read", realEscapeLink)).status).toBe(403);
          expect((yield* projectCheck("read", realEscapeLink)).status).toBe(403);
          expect((yield* fsCheck("read", realDanglingLink)).status).toBe(403);
          expect((yield* projectCheck("read", realDanglingLink)).status).toBe(403);
        }

        // Revoking the project immediately blocks read and ls.
        yield* revokeProject("revoke-worker-read-ls", { expectedVersion: 1 });
        expect((yield* fsCheck("read", realReadableFile)).status).toBe(403);
        expect((yield* fsCheck("ls", realNestedDir)).status).toBe(403);
        expect((yield* fsCheck("grep", realNestedDir)).status).toBe(403);
        expect((yield* fsCheck("find", realNestedDir)).status).toBe(403);
        expect((yield* fsCheck("read")).status).toBe(403);
      }).pipe(Effect.provide(ServerConfig.layerTest(home, home)));
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.live(
  "allows projectless scratch read/ls, denies unapproved absolute personal paths, and rejects system or escaping links",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-read-ls-projectless-" });
      const scratchDir = path.join(root, "scratch");
      const registeredDir = path.join(root, "已授权 项目");
      const registeredFile = path.join(registeredDir, "笔记.md");
      const unregisteredDir = path.join(root, "用户 目录", "中文 资料");
      const unregisteredFile = path.join(unregisteredDir, "说明.txt");
      const outsideDir = path.join(root, "未授权 外部");
      const outsideFile = path.join(outsideDir, "secret.txt");
      const home = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-read-ls-pl-home-" });
      yield* fs.makeDirectory(scratchDir, { recursive: true });
      yield* fs.makeDirectory(registeredDir, { recursive: true });
      yield* fs.makeDirectory(unregisteredDir, { recursive: true });
      yield* fs.makeDirectory(outsideDir, { recursive: true });
      yield* fs.writeFileString(registeredFile, "granted");
      yield* fs.writeFileString(unregisteredFile, "pending");
      yield* fs.writeFileString(outsideFile, "secret");

      const realScratch = yield* fs.realPath(scratchDir);
      const realRegistered = yield* fs.realPath(registeredDir);
      const realRegisteredFile = yield* fs.realPath(registeredFile);
      const realUnregistered = yield* fs.realPath(unregisteredDir);
      const realUnregisteredFile = yield* fs.realPath(unregisteredFile);
      const escapeInRegistered = path.join(realRegistered, "escape-outside.txt");
      const escapeInUnregistered = path.join(realUnregistered, "escape-outside.txt");
      if (symlinksSupported) {
        yield* fs.symlink(yield* fs.realPath(outsideFile), escapeInRegistered);
        yield* fs.symlink(yield* fs.realPath(outsideFile), escapeInUnregistered);
      }

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const now = "2026-12-01T00:00:00.000Z";
        const projectlessCaller = makeCaller({
          bindingId: BindingId.make("binding:projectless-main"),
          conversationId: ConversationId.make("conversation:projectless-main"),
          botId,
          kind: "bot_main",
          projectId: null,
          threadId: ThreadId.make("thread:projectless-main"),
        });
        yield* insertBot(botId);
        yield* insertConversation(projectlessCaller.conversationId, "main", botId, null);
        yield* insertBinding({
          bindingId: projectlessCaller.bindingId,
          conversationId: projectlessCaller.conversationId,
          botId,
          kind: "bot_main",
          projectId: null,
          threadId: projectlessCaller.threadId,
        });
        const instanceId = ProviderInstanceId.make("pi");
        yield* sql`
          INSERT INTO exodus_threads (thread_id, payload_json) VALUES (
            ${projectlessCaller.threadId}, json_object(
              'id', ${projectlessCaller.threadId},
              'projectId', NULL,
              'title', 'Projectless Main',
              'providerInstanceId', ${instanceId},
              'runtimeMode', 'full-access',
              'interactionMode', 'default',
              'createdAt', ${now},
              'updatedAt', ${now}
            )
          )
        `;
        yield* sql`INSERT INTO exodus_projects(project_id,title,workspace_root,scripts_json,created_at,updated_at)
          VALUES (${projectB},'granted-unicode',${realRegistered},'[]',${now},${now})`;

        const runId = RunId.make("run:projectless-read-ls");
        yield* seedExecutionRun({
          runId,
          ordinal: 1,
          caller: projectlessCaller,
          cwd: realScratch,
          allowedToolIds: ["read", "ls", "write", "edit"],
          modelSelection: { instanceId, model: "local/fixture", effort: "off" },
        });
        const http = yield* makeExecutionHttp(Layer.empty);
        const { config } = yield* http.issue(runId, instanceId, projectlessCaller);
        const execution = config.execution!;
        const deliveryId = yield* execution.armContext!("frozen prefix", "projectless-read-ls");
        expect((yield* acknowledge(config, deliveryId)).status).toBe(204);

        const post = (body: object) =>
          Effect.promise(() =>
            fetch(execution.barrierEndpoint, {
              method: "POST",
              headers: {
                authorization: `Bearer ${execution.barrierToken}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ phase: "resource", ...body }),
            }),
          );

        // Scratch is part of this run. It cannot be registered as a new project through a tool call.
        expect((yield* post({ action: "filesystem", tool: "ls" })).status).toBe(200);
        expect((yield* post({ action: "filesystem", tool: "read" })).status).toBe(200);
        expect((yield* post({ action: "filesystem", tool: "ls", path: realScratch })).status).toBe(
          200,
        );
        expect(
          (yield* post({
            action: "project",
            operation: { id: uuidV4Unsafe(), tool: "ls", path: realScratch },
          })).status,
        ).toBe(403);

        // Registered & granted project is readable/listable by absolute path.
        const grantedOp = { id: uuidV4Unsafe(), tool: "read", path: realRegisteredFile };
        expect((yield* post({ action: "project", operation: grantedOp })).status).toBe(200);
        expect(
          (yield* post({
            action: "filesystem",
            tool: "read",
            operation: grantedOp,
            path: realRegisteredFile,
          })).status,
        ).toBe(200);
        expect(
          (yield* post({
            action: "project",
            operation: { id: uuidV4Unsafe(), tool: "ls", path: realRegistered },
          })).status,
        ).toBe(200);

        // System directories, protected dirs, UNC paths, and escaping symlinks are denied without creating requests.
        const hostPlatform = yield* HostProcess.Platform;
        const systemDir =
          hostPlatform === "win32" ? "C:\\Windows" : hostPlatform === "darwin" ? "/System" : "/etc";
        for (const badPath of [
          systemDir,
          path.join(systemDir, "hosts"),
          home,
          "\\\\server\\share\\notes.txt",
          ...(symlinksSupported ? [escapeInRegistered, escapeInUnregistered] : []),
        ]) {
          expect(
            (yield* post({
              action: "project",
              operation: { id: uuidV4Unsafe(), tool: "read", path: badPath },
            })).status,
          ).toBe(403);
        }
        expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);

        // An unapproved personal read never creates a project or a pending project grant.
        const unapprovedOp = { id: uuidV4Unsafe(), tool: "read", path: realUnregisteredFile };
        expect((yield* post({ action: "project", operation: unapprovedOp })).status).toBe(403);
        expect(
          (yield* post({
            action: "filesystem",
            tool: "read",
            operation: unapprovedOp,
            path: realUnregisteredFile,
          })).status,
        ).toBe(403);
        expect((yield* post({ action: "project", operation: unapprovedOp })).status).toBe(403);
        expect(yield* sql`SELECT request_id FROM exodus_project_grant_requests`).toEqual([]);

        // Revoking the registered project blocks subsequent read/ls immediately.
        yield* grantProject("seed-projectB-grant", { projectId: projectB, access: "read" });
        yield* revokeProject("revoke-projectB-grant", {
          projectId: projectB,
          expectedVersion: 1,
        });
        expect(
          (yield* post({
            action: "filesystem",
            tool: "read",
            operation: grantedOp,
            path: realRegisteredFile,
          })).status,
        ).toBe(403);
      }).pipe(Effect.provide(ServerConfig.layerTest(home, home)));
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);
