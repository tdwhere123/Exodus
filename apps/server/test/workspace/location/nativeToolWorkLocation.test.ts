import { assert, it } from "@effect/vitest";
import { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";

import { checkNativeToolWorkLocation } from "../../../src/workspace/location/nativeToolWorkLocation.ts";
import {
  grantProject,
  mainCaller,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";
import { makeExecutionHttp, seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";

const execution = {
  runId: RunId.make("run:native-location"),
  bindingId: mainCaller.bindingId,
  bindingGeneration: mainCaller.generation,
};

// @effect-diagnostics globalFetchInEffect:off -- real loopback execution credential boundary.
it.live(
  "enforces the lock at the authenticated native permit endpoint before resource admission",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const root = yield* fs.realPath(yield* fs.makeTempDirectoryScoped());
      yield* seedMainBot();
      yield* grantProject("native-permit-location", { access: "work" });
      yield* sql`UPDATE exodus_execution_bindings SET cwd=${root}
      WHERE binding_id=${execution.bindingId}`;
      const instanceId = ProviderInstanceId.make("pi");
      yield* seedExecutionRun({
        runId: execution.runId,
        ordinal: 1,
        cwd: root,
        allowedToolIds: ["read", "write", "edit", "bash", "powershell", "custom-tool"],
        modelSelection: { instanceId, model: "local/fixture", effort: "off" },
      });
      const http = yield* makeExecutionHttp(Layer.empty);
      const { config } = yield* http.issue(execution.runId, instanceId);
      const credential = config.execution!;
      const delivery = yield* credential.armContext!("prefix", "native-location-assembly");
      const caller = (yield* http.registry.resolveBarrier!(credential.barrierToken))!.thread;
      yield* http.registry.acknowledgeExecutionContext!(caller, delivery!);
      const request = (body: object) =>
        Effect.promise(() =>
          fetch(credential.barrierEndpoint, {
            method: "POST",
            headers: {
              authorization: "Bearer " + credential.barrierToken,
              "content-type": "application/json",
            },
            body: JSON.stringify({ phase: "resource", ...body }),
          }),
        );
      const path = yield* Path.Path;
      const locked = path.join(root, "locked");
      yield* fs.makeDirectory(locked);
      const write = { action: "filesystem", tool: "write", path: path.join(locked, "note") };
      const sibling = { ...write, path: path.join(root, "note") };
      const outside = { ...write, path: path.join(root + "-outside", "note") };
      assert.equal((yield* request(write)).status, 200);
      assert.equal((yield* request(outside)).status, 403);
      yield* sql`UPDATE exodus_work_location_policies
      SET version=2,locked=1,environment_id='local',canonical_cwd=${locked}
      WHERE conversation_id=${mainCaller.conversationId}`;
      assert.equal((yield* request(write)).status, 200);
      assert.equal((yield* request(sibling)).status, 403);
      assert.equal((yield* request({ action: "filesystem", tool: "read" })).status, 200);
      assert.equal((yield* request({ action: "filesystem", tool: "custom-tool" })).status, 403);
      assert.equal((yield* request({ ...write, confirmed: true })).status, 403);
      assert.equal(
        (yield* request({
          action: "reserve",
          cwd: root,
          operationId: "12345678-1234-4234-8234-123456789abc",
        })).status,
        403,
      );
      assert.equal(
        (yield* request({
          action: "reserve",
          cwd: root,
          operationId: "22345678-1234-4234-8234-123456789abc",
          shell: { tool: "powershell", toolCallId: "ps-locked", command: "Get-Location" },
        })).status,
        403,
      );
      yield* sql`UPDATE exodus_work_location_policies
      SET version=3,locked=0,environment_id=NULL,canonical_cwd=NULL
      WHERE conversation_id=${mainCaller.conversationId}`;
      assert.equal((yield* request(sibling)).status, 200);
      assert.equal((yield* request(outside)).status, 403);
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "checks live locks and grants for native effects while preserving reads and unlocked execution",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const root = yield* fs.makeTempDirectoryScoped();
      yield* fs.makeDirectory(`${root}/locked`);
      yield* fs.makeDirectory(`${root}/outside`);
      yield* fs.makeDirectory(`${root}/locked-sibling`);
      yield* fs.symlink(`${root}/outside`, `${root}/locked/alias`);
      yield* seedMainBot();
      yield* grantProject("native-location", { access: "work" });
      yield* sql`UPDATE exodus_execution_bindings SET cwd=${root}
      WHERE binding_id=${execution.bindingId}`;
      // Unlocked paths do not acquire the locked mode's local canonicalization requirements.
      yield* checkNativeToolWorkLocation(execution, { tool: "bash" });
      yield* checkNativeToolWorkLocation(execution, { tool: "powershell" });
      yield* checkNativeToolWorkLocation(execution, {
        tool: "write",
        path: "/unavailable/unlocked",
      });
      // Mismatched shell tool identity fails closed even when unlocked.
      for (const mismatched of [
        {
          tool: "powershell",
          shell: {
            tool: "bash" as const,
            phase: "reserve" as const,
            resourceId: "r-1",
            toolCallId: "c-1",
            command: "Get-Location",
            cwd: root,
          },
        },
        {
          tool: "bash",
          shell: {
            tool: "powershell" as const,
            phase: "reserve" as const,
            resourceId: "r-2",
            toolCallId: "c-2",
            command: "pwd",
            cwd: root,
          },
        },
        {
          tool: "powershell",
          shell: {
            phase: "reserve" as const,
            resourceId: "r-3",
            toolCallId: "c-3",
            command: "Get-Location",
            cwd: root,
          },
        },
        {
          tool: "write",
          shell: {
            tool: "powershell" as const,
            phase: "reserve" as const,
            resourceId: "r-4",
            toolCallId: "c-4",
            command: "Get-Location",
            cwd: root,
          },
        },
      ]) {
        assert(
          Result.isFailure(
            yield* Effect.result(checkNativeToolWorkLocation(execution, mismatched)),
          ),
        );
      }
      yield* sql`UPDATE exodus_work_location_policies
      SET version=2,locked=1,environment_id='local',canonical_cwd=${`${root}/locked`}
      WHERE conversation_id=${mainCaller.conversationId}`;
      const scoped = { tool: "write", path: `${root}/locked/note` };
      yield* checkNativeToolWorkLocation(execution, scoped);
      yield* checkNativeToolWorkLocation(execution, { ...scoped, tool: "edit" });
      for (const operation of [
        { tool: "write", path: `${root}/outside/note` },
        { tool: "write", path: `${root}/locked-sibling/note` },
        { tool: "write", path: `${root}/locked/alias/note` },
        { tool: "write" },
        { tool: "bash", path: `${root}/locked` },
        { tool: "powershell", path: `${root}/locked` },
        { tool: "custom-tool", path: `${root}/locked` },
      ]) {
        assert(
          Result.isFailure(yield* Effect.result(checkNativeToolWorkLocation(execution, operation))),
        );
      }
      yield* checkNativeToolWorkLocation(execution, { tool: "read", path: `${root}/outside/note` });
      yield* sql`UPDATE exodus_bot_project_grants SET status='revoked'
      WHERE bot_id=${mainCaller.botId} AND project_id=${mainCaller.projectId}`;
      assert(
        Result.isFailure(yield* Effect.result(checkNativeToolWorkLocation(execution, scoped))),
      );
      yield* sql`DELETE FROM exodus_work_location_policies
      WHERE conversation_id=${mainCaller.conversationId}`;
      assert(
        Result.isFailure(yield* Effect.result(checkNativeToolWorkLocation(execution, scoped))),
      );
    }).pipe(Effect.provide(layer)),
);

it.effect("refuses stale binding generations and nonlocal locked targets", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const sql = yield* SqlClient.SqlClient;
    const root = yield* fs.makeTempDirectoryScoped();
    yield* seedMainBot();
    yield* grantProject("native-location-remote", { access: "work" });
    yield* sql`UPDATE exodus_execution_bindings SET cwd=${root}
      WHERE binding_id=${execution.bindingId}`;
    yield* sql`UPDATE exodus_work_location_policies
      SET version=2,locked=1,environment_id='remote',canonical_cwd=${root}
      WHERE conversation_id=${mainCaller.conversationId}`;
    const operation = { tool: "write", path: `${root}/note` };
    assert(
      Result.isFailure(yield* Effect.result(checkNativeToolWorkLocation(execution, operation))),
    );
    assert(
      Result.isFailure(
        yield* Effect.result(
          checkNativeToolWorkLocation(
            {
              ...execution,
              bindingGeneration: execution.bindingGeneration + 1,
            },
            operation,
          ),
        ),
      ),
    );
  }).pipe(Effect.provide(layer)),
);
