import { expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ApproveProjectGrantRequestCommand,
  type ProjectGrantRequest,
} from "@exodus/contracts/access";
import { SegmentSwitchProjectCommand, SegmentSwitchResult } from "@exodus/contracts/conversation";
import { BindingId, RequestId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { makeCommandDispatch } from "../../../src/composition/runtime/CommandDispatch.ts";
import { makeProjectGrantRequestDispatch } from "../../../src/composition/runtime/projectGrantRequestCommands.ts";
import { makeSegmentDispatch } from "../../../src/conversation/segment/segmentService.ts";
import * as Sqlite from "../../../src/platform/sqlite/Sqlite.ts";
import { admissionLayer } from "../../execution/binding/Admission.testkit.ts";
import {
  botId,
  grantProject,
  insertBinding,
  insertBot,
  insertConversation,
  layer,
  mainCaller,
  operatorPrincipal,
  projectB,
  revokeProject,
} from "../session/Authorization.testkit.ts";

const decodeSegmentSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);

it.effect.each(["moved", "replaced", "revoked", "different binding"] as const)(
  "requires a new Main switch decision when the requested project is %s",
  (change) =>
    Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertConversation(mainCaller.conversationId, "main", botId, null);
      const fs = yield* FileSystem.FileSystem;
      const sql = yield* SqlClient.SqlClient;
      const root = yield* fs.makeTempDirectoryScoped();
      const dispatch = yield* makeSegmentDispatch();
      const decide = yield* makeProjectGrantRequestDispatch();
      const folder = `${root}/target`;
      const other = `${root}/other`;
      yield* fs.makeDirectory(folder);
      const now = "2026-11-20T00:00:00.000Z";
      yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${projectB}, 'Main folder', ${folder}, '[]', ${now}, ${now})`;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id, project_id, status,revision,created_at,updated_at)
        VALUES (${botId},${projectB},'revoked',1,${now},${now})`;
      const request = Effect.fn("GrantRequestTest.switch")(function* (
        id: string,
        createNew: boolean,
      ) {
        const receipt = yield* dispatch({
          requestId: RequestId.make(id),
          command: SegmentSwitchProjectCommand,
          expectedVersion: null,
          payload: { botId, projectId: projectB, createNew },
        });
        if (receipt.outcome.kind !== "success") return yield* Effect.die(receipt.outcome);
        const result = decodeSegmentSwitch(receipt.outcome.value);
        if (result.kind !== "project_grant_pending") return yield* Effect.die(result);
        return result.request;
      });
      const approve = (id: string, pending: ProjectGrantRequest) =>
        decide({
          requestId: RequestId.make(id),
          command: ApproveProjectGrantRequestCommand,
          payload: { requestId: pending.requestId, expectedVersion: pending.version },
        });
      const first = yield* request("switch-before-change", false);
      if (change === "moved") {
        yield* fs.makeDirectory(other);
        yield* sql`UPDATE exodus_projects SET workspace_root = ${other} WHERE project_id = ${projectB}`;
      } else if (change === "replaced") {
        yield* fs.rename(folder, other);
        yield* fs.makeDirectory(folder);
      } else if (change === "revoked") {
        yield* grantProject("grant-during-switch", { projectId: projectB });
        yield* revokeProject("revoke-during-switch", { projectId: projectB, expectedVersion: 2 });
      } else {
        yield* insertBinding({
          bindingId: BindingId.make("other-directory"),
          conversationId: mainCaller.conversationId,
          botId,
          kind: "bot_main",
          projectId: projectB,
          threadId: ThreadId.make("other-directory-thread"),
        });
        yield* sql`UPDATE exodus_execution_bindings SET cwd = ${root} WHERE project_id = ${projectB}`;
      }
      const failed = yield* approve("approve-old-target", first);
      expect(failed.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      expect(yield* approve("approve-old-target", first)).toEqual(failed);
      expect(yield* sql`SELECT status FROM exodus_project_grant_requests`).toEqual([
        { status: "pending" },
      ]);
      expect(yield* sql`SELECT binding_id FROM exodus_current_bindings`).toEqual([]);
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE project_id=${projectB}`,
      ).toEqual([{ status: "revoked" }]);

      const fresh = yield* request("switch-after-change", change === "different binding");
      expect(fresh.requestId).not.toBe(first.requestId);
      const approved = yield* approve("approve-new-target", fresh);
      expect(approved.outcome.kind).toBe("success");
      expect(
        yield* sql`SELECT b.cwd FROM exodus_current_bindings c
        JOIN exodus_execution_bindings b ON b.binding_id = c.binding_id`,
      ).toEqual([{ cwd: change === "moved" ? other : folder }]);
    }).pipe(Effect.provide(layer.pipe(Layer.provideMerge(NodeServices.layer)))),
);

it.effect("Main approval replay and stale confirmation preserve revocation after reopen", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const folder = `${root}/target`;
    yield* fs.makeDirectory(folder);
    const open = () =>
      admissionLayer.pipe(Layer.provideMerge(Sqlite.layerFromPath(`${root}/state.sqlite`)));

    const { approval, receipt } = yield* Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertConversation(mainCaller.conversationId, "main", botId, null);
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-11-20T00:00:00.000Z";
      yield* sql`INSERT INTO exodus_projects (project_id,title,workspace_root,scripts_json,created_at,updated_at)
        VALUES (${projectB}, 'Main folder', ${folder}, '[]', ${now}, ${now})`;
      yield* sql`INSERT INTO exodus_bot_project_grants (bot_id, project_id, status,revision,created_at,updated_at)
        VALUES (${botId},${projectB},'revoked',1,${now},${now})`;
      const first = yield* makeCommandDispatch(operatorPrincipal);
      const second = yield* makeCommandDispatch(operatorPrincipal);
      const requested = yield* first({
        requestId: RequestId.make("request-switch"),
        command: SegmentSwitchProjectCommand,
        expectedVersion: null,
        payload: { botId, projectId: projectB },
      });
      if (requested.outcome.kind !== "success") return yield* Effect.die(requested.outcome);
      const pending = decodeSegmentSwitch(requested.outcome.value);
      if (pending.kind !== "project_grant_pending") return yield* Effect.die(pending);
      const approval = {
        requestId: RequestId.make("approve-in-second-window"),
        command: ApproveProjectGrantRequestCommand,
        payload: { requestId: pending.request.requestId, expectedVersion: pending.request.version },
      } as const;
      const receipt = yield* second(approval);
      expect(receipt.outcome.kind).toBe("success");
      const revoked = yield* revokeProject("revoke-switch", {
        projectId: projectB,
        expectedVersion: 2,
      });
      expect(revoked.outcome.kind).toBe("success");
      return { approval, receipt };
    }).pipe(Effect.provide(open()));

    yield* Effect.gen(function* () {
      const restored = yield* makeCommandDispatch(operatorPrincipal);
      expect(yield* restored(approval)).toEqual(receipt);
      const stale = yield* restored({
        ...approval,
        requestId: RequestId.make("approve-in-first-window"),
      });
      expect(stale.outcome).toEqual({ kind: "error", error: { _tag: "target_invalidated" } });
      const sql = yield* SqlClient.SqlClient;
      expect(
        yield* sql`SELECT status FROM exodus_bot_project_grants WHERE project_id = ${projectB}`,
      ).toEqual([{ status: "revoked" }]);
      expect(
        yield* sql`SELECT status, invalidation_reason FROM exodus_execution_bindings
          WHERE project_id = ${projectB}`,
      ).toEqual([{ status: "invalidated", invalidation_reason: "grant_revoked" }]);
    }).pipe(Effect.provide(open()));
  }).pipe(Effect.provide(NodeServices.layer)),
);
