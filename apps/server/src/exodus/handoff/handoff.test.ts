import { assert, it } from "@effect/vitest";
import { ProviderThreadId, RunId, ThreadId } from "@exodus/contracts";
import { BindingId, CompactionId, ExecutionSnapshotId } from "@exodus/contracts/exodus";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  grantProject,
  insertBinding,
  mainCaller,
  projectB,
  revokeProject,
  seedMainBot,
} from "../authorization/Authorization.testkit.ts";
import { SourceAuthorization } from "../authorization/SourceAuthorization.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../chapters/chapterStore.ts";
import { ContextAssembler } from "../context/ContextAssembler.ts";
import {
  input,
  layer,
  persistProjectSource,
  projectSource,
} from "../context/ContextAssembler.testkit.ts";
import { persistContextEvidence } from "../context/contextEvidence.ts";
import {
  persistHandoffIntentInTx,
  reserveHandoffDelivery,
  settleHandoffDelivery,
} from "./handoffEvidence.ts";
import { selectHandoffExchanges } from "./handoffSelection.ts";
import { prepareSegmentHandoffDelivery, selectSegmentHandoffInTx } from "./handoffService.ts";

it("bounds recent exchanges by total characters and message count in chronological order", () => {
  const candidates = Array.from({ length: 20 }, (_, index) => ({ index, text: "x".repeat(1_500) }));
  assert.deepEqual(
    selectHandoffExchanges(candidates).map(({ index }) => index),
    [7, 6, 5, 4, 3, 2, 1, 0],
  );
  assert.lengthOf(selectHandoffExchanges(candidates.map((item) => ({ ...item, text: "x" }))), 12);
});

it.effect(
  "selects the newest fully authorized compaction and records constituent revocation at delivery",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      const { assemble } = yield* ContextAssembler;
      yield* seedMainBot();
      yield* grantProject("grant-primary");
      yield* grantProject("grant-compacted", { projectId: projectB });
      const target = {
        ...mainCaller,
        generation: 2,
        bindingId: BindingId.make("replacement"),
        threadId: ThreadId.make("replacement-thread"),
      } as const;
      yield* insertBinding(target);
      const caller = yield* authorization.readLiveCallerByThread(target.threadId);
      assert(caller !== undefined);

      const safe = projectSource("safe");
      const revoked = projectSource("later-revoked", projectB);
      const deleted = projectSource("already-deleted");
      for (const source of [safe, revoked, deleted]) yield* persistProjectSource(source);
      yield* sql`UPDATE exodus_source_refs SET deleted_at = created_at WHERE source_id = ${deleted.sourceId}`;
      for (const [index, source] of [revoked, deleted].entries()) {
        yield* insertCompactionRecordInTx(sql, {
          compactionId: CompactionId.make(`compaction-${index}`),
          conversationId: mainCaller.conversationId,
          bindingId: mainCaller.bindingId,
          threadId: mainCaller.threadId,
          settledRunId: null,
          providerThreadId: ProviderThreadId.make("provider-thread"),
          sessionFile: "/fixture/session",
          piEntryId: `pi-entry-${index}`,
          firstKeptEntryId: null,
          summaryText: `Mixed material ${index}`,
          coveredRunOrdinalFrom: 1,
          coveredRunOrdinalTo: 2,
          constituentSources: [safe, source],
          beforeTokenCount: 2_000,
          afterTokenCount: 200,
          createdAt: `2026-11-20T00:00:0${index}.000Z`,
        });
      }

      const selection = yield* selectSegmentHandoffInTx({
        caller,
        source: mainCaller,
        authorization,
        includeRecent: false,
      });
      assert.equal(selection.compaction?.compactionId, "compaction-0");
      assert.equal(selection.summaryDroppedReason, "deleted");
      assert.equal(selection.excluded[0]?.source.sourceId, deleted.sourceId);
      const queuedAdmission = {
        snapshotId: ExecutionSnapshotId.make("pre-switch-snapshot"),
        createdAt: "2026-11-20T00:00:02.000Z",
      };
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
        VALUES (${queuedAdmission.snapshotId}, ${JSON.stringify({
          ...queuedAdmission,
          bindingId: target.bindingId,
          bindingGeneration: target.generation,
          t3ThreadId: target.threadId,
        })})
      `;
      yield* persistHandoffIntentInTx({
        conversationId: caller.conversationId,
        sourceBindingId: mainCaller.bindingId,
        targetBindingId: caller.bindingId,
        reason: "restart_with_summary",
        selection,
        now: "2026-11-20T00:00:02.000Z",
      });
      const olderRun = yield* prepareSegmentHandoffDelivery(
        caller,
        RunId.make("queued"),
        queuedAdmission,
      );
      assert.deepEqual(olderRun, { references: [], handoffs: [] });
      yield* revokeProject("revoke-compacted", { projectId: projectB });
      assert.isDefined(yield* authorization.readLiveCallerByThread(target.threadId));

      const runId = RunId.make("first-run");
      const admission = {
        snapshotId: ExecutionSnapshotId.make("snapshot"),
        createdAt: "2026-11-20T00:00:03.000Z",
      };
      const prepared = yield* prepareSegmentHandoffDelivery(caller, runId, admission);
      const assembled = yield* assemble({
        ...input,
        caller,
        references: [
          ...prepared.references,
          {
            category: "explicit_reference",
            text: "Safe independent material.",
            source: safe,
          },
        ],
      });
      assert(assembled.kind === "prepared");
      assert.notInclude(assembled.dynamicContext, "Mixed material");
      assert.include(assembled.dynamicContext, "Safe independent material.");
      yield* persistContextEvidence(
        runId,
        ExecutionSnapshotId.make("snapshot"),
        assembled.evidence,
      );
      assert.isTrue(
        yield* reserveHandoffDelivery(
          caller.bindingId,
          runId,
          assembled.evidence.assemblyId,
          prepared.handoffs,
        ),
      );
      yield* settleHandoffDelivery(runId, prepared.handoffs);

      const [stored] = yield* readHandoffEvidenceByBinding(sql, target.bindingId);
      assert.equal(stored?.targetRunId, runId);
      assert.equal(stored?.summaryDroppedReason, "project_grant_revoked");
      assert.isTrue(stored?.droppedMixedSummary);
      assert.isNotNull(stored?.deliveredAt);
      assert.includeDeepMembers(
        [...(stored?.excludedSources ?? [])],
        [
          {
            source: { sourceId: revoked.sourceId, revision: revoked.revision },
            reason: "project_grant_revoked",
          },
        ],
      );
      const retry = yield* prepareSegmentHandoffDelivery(caller, runId, admission);
      assert.lengthOf(retry.references, 1);
      const next = yield* prepareSegmentHandoffDelivery(
        caller,
        RunId.make("another-run"),
        admission,
      );
      assert.lengthOf(next.references, 0);
    }).pipe(Effect.provide(layer)),
);
