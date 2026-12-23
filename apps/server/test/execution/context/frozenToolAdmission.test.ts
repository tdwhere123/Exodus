import { expect, it } from "@effect/vitest";
import { ExecutionSnapshotId, ToolId } from "@exodus/contracts/execution";
import { ProviderInstanceId, RunId } from "@exodus/contracts/protocol/identity";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { resolveWorkerCeiling } from "../../../src/execution/context/frozenToolAdmission.ts";
import {
  botId,
  grantProject,
  mainCaller,
  projectA,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";

const makeWorkerPayload = (allowedToolIds?: ReadonlyArray<ToolId>): StartWorkerPayload => ({
  origin: {
    conversationId: mainCaller.conversationId,
    bindingId: mainCaller.bindingId,
    messageId: null,
    initiator: { kind: "bot", botId },
    audience: { kind: "bot_private", botId },
  },
  responsibleBotId: botId,
  projectId: projectA,
  goal: "Inspect repository",
  completionCondition: "Summarize findings",
  prompt: "Read files and report",
  ...(allowedToolIds === undefined ? {} : { allowedToolIds }),
});

it.live(
  "intersects Worker tools with a narrowed parent Run ceiling even when payload omits allowedToolIds",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("worker-ceiling-narrow");
      const sql = yield* SqlClient.SqlClient;
      const runId = RunId.make("run:narrow-parent");
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      const narrowedParentTools = [
        ToolId.make("read"),
        ToolId.make("grep"),
        ToolId.make("mcp__exodus__tool_search"),
        ToolId.make("mcp__exodus__exodus_submit_output"),
      ];
      yield* sql`
      UPDATE exodus_execution_snapshots
      SET snapshot_json = json_set(snapshot_json, '$.allowedToolIds', json(${JSON.stringify(narrowedParentTools)}))
      WHERE run_id = ${runId}
    `;

      const sender = { caller: mainCaller, runId };

      // Without payload.allowedToolIds: Worker must still be intersected with parent ceiling
      const withoutRequested = yield* resolveWorkerCeiling(makeWorkerPayload(), sender);
      expect(withoutRequested.allowedToolIds).toContain(ToolId.make("read"));
      expect(withoutRequested.allowedToolIds).toContain(ToolId.make("grep"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("bash"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("edit"));

      // Negative check: explicitly requesting a tool outside parent ceiling must still be stripped
      const withDisallowedRequested = yield* resolveWorkerCeiling(
        makeWorkerPayload([ToolId.make("read"), ToolId.make("bash"), ToolId.make("write")]),
        sender,
      );
      expect(withDisallowedRequested.allowedToolIds).toEqual([ToolId.make("read")]);
      expect(ExecutionSnapshotId.make("snap-ok")).toBeDefined();
    }).pipe(Effect.provide(layer)),
);
