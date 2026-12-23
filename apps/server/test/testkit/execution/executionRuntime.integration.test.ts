import { InternalCommandWrites } from "../../../src/execution/kernel/writeAuthority.ts";
// @effect-diagnostics globalFetchInEffect:off nodeBuiltinImport:off - verify the real loopback permit and pinned artifact.
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  ProjectId,
  ProviderSessionId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { EXECUTION_BOOTSTRAP_PATH } from "@exodus/provider-core/server/mcpSession";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerConfig from "../../../src/platform/config/ServerConfig.ts";
import * as ProviderSessionManager from "../../../src/execution/sessions/ProviderSessionManager.ts";
import * as ManagedProjectFolders from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import { mainCaller, seedMainBot, threadId } from "../../access/session/Authorization.testkit.ts";
import * as SourceAuthorization from "../../../src/access/disclosure/SourceAuthorization.ts";
import { executionDispatchSelection } from "../../../src/execution/binding/executionStart.ts";
import { seedExecutionRun } from "../access/executionHttpTestkit.ts";
import {
  makePiTestHarness,
  piTestServices,
  requirePinnedPiExecutable,
} from "../pi/piTestHarness.ts";

import { productionPiLayer } from "./executionRuntime.testkit.ts";

requirePinnedPiExecutable(NodeFS.existsSync);

it.live("opens a managed scratch Run and issues its permit from the production runtime", () =>
  Effect.gen(function* () {
    const pi = yield* makePiTestHarness({ replies: [] });
    yield* Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const cwd = ManagedProjectFolders.scratchFolderRoot(config.baseDir, path);
      yield* fs.makeDirectory(cwd, { recursive: true });
      const projectId = ProjectId.make("managed-scratch-project");
      const projects = yield* ProjectService.ProjectService;
      yield* projects.bootstrap({
        commandId: CommandId.make("create-scratch"),
        projectId,
        workspaceRoot: cwd,
        title: "Scratch",
        allowManagedScratchRoot: true,
      });
      yield* seedMainBot();
      const caller = { ...mainCaller, projectId: null };
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${caller.bindingId}`;
      const orchestrator = yield* InternalCommandWrites;
      const selection = { instanceId: pi.instanceId, model: pi.model, effort: "high" } as const;
      const modelSelection = executionDispatchSelection(selection);
      yield* orchestrator({
        type: "thread.create",
        commandId: CommandId.make("create-scratch-thread"),
        threadId,
        projectId,
        title: "Scratch",
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        createdBy: "user",
        creationSource: "web",
      });
      const runId = RunId.make("managed-scratch-run");
      yield* seedExecutionRun({ caller, runId, ordinal: 1, cwd, modelSelection: selection });
      const identity = { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation };
      const credential = { threadId, providerInstanceId: pi.instanceId, execution: identity };
      const authorization = yield* SourceAuthorization.SourceAuthorization;
      expect(yield* authorization.authorizeExecution(credential)).toEqual({
        decision: "allow",
        subject: "exodus",
      });
      expect(
        yield* authorization.authorizeThreadOrProjectTool(
          threadId,
          { threadId, projectId },
          credential,
        ),
      ).toEqual({ decision: "allow", subject: "exodus" });
      const manager = yield* ProviderSessionManager.ProviderSessionManagerV2;
      yield* manager.open({
        threadId,
        providerSessionId: ProviderSessionId.make("managed-scratch-session"),
        modelSelection,
        runtimePolicy: { cwd, runtimeMode: "full-access", interactionMode: "default" },
        execution: { identity, projectId: null, allowedToolIds: [], skills: [] },
      });
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      const barrier = (yield* sessions.read(threadId))?.execution;
      if (barrier === undefined) return yield* Effect.die("Expected a Run permit credential.");
      const permit = () =>
        Effect.promise(() =>
          fetch(new URL(EXECUTION_BOOTSTRAP_PATH, barrier.barrierEndpoint), {
            method: "POST",
            headers: { authorization: `Bearer ${barrier.barrierToken}` },
          }),
        );
      expect((yield* permit()).status).toBe(204);
      yield* sql`UPDATE exodus_execution_bindings SET generation = generation + 1 WHERE binding_id = ${caller.bindingId}`;
      expect((yield* permit()).status).toBe(403);
    }).pipe(Effect.provide(productionPiLayer(pi)));
  }).pipe(Effect.provide(piTestServices)),
);
