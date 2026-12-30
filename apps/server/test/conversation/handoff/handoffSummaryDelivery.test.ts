import { assert, it } from "@effect/vitest";
import { ProviderThreadId, RunId, ThreadId, BindingId } from "@exodus/contracts/protocol/identity";
import { CompactionId } from "@exodus/contracts/conversation";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  grantProject,
  insertBinding,
  mainCaller,
  projectB,
  revokeProject,
  seedMainBot,
} from "../../access/session/Authorization.testkit.ts";
import { SourceAuthorization } from "../../../src/access/disclosure/SourceAuthorization.ts";
import {
  insertCompactionRecordInTx,
  readHandoffEvidenceByBinding,
} from "../../../src/conversation/chapter/chapterStore.ts";
import { ContextAssembler } from "../../../src/execution/context/ContextAssembler.ts";
import {
  input,
  layer,
  persistProjectSource,
  projectSource,
} from "../../execution/context/ContextAssembler.testkit.ts";
import {
  persistContextEvidence,
  settlePreparedContextEvidence,
} from "../../../src/execution/context/contextEvidence.ts";
import { readTimelineHandoffDetailsInTx } from "../../../src/conversation/handoff/timelineHandoffDetails.ts";
import {
  persistHandoffIntentInTx,
  reserveHandoffDelivery,
  settleHandoffDelivery,
} from "../../../src/conversation/handoff/handoffEvidence.ts";
import {
  prepareSegmentHandoffDelivery,
  selectSegmentHandoffInTx,
} from "../../../src/conversation/handoff/handoffService.ts";

it.effect.each([
  {
    name: "delivers an authorized fallback without marking the summary dropped",
    revokeAtDelivery: false,
  },
  { name: "drops the chosen fallback if a constituent is later revoked", revokeAtDelivery: true },
  {
    name: "only the pinned admission receives the summary when a later run starts first",
    revokeAtDelivery: false,
    pinned: true,
  },
])("$name", ({ revokeAtDelivery, pinned }) =>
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
    assert.isNull(selection.summaryDroppedReason);
    assert.equal(selection.excluded[0]?.source.sourceId, deleted.sourceId);
    const onlyRejected = yield* selectSegmentHandoffInTx({
      caller,
      source: mainCaller,
      authorization,
      includeRecent: false,
      compactionId: CompactionId.make("compaction-1"),
    });
    assert.isNull(onlyRejected.compaction);
    assert.equal(onlyRejected.summaryDroppedReason, "deleted");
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
    const runId = RunId.make("first-run");
    const admission = {
      snapshotId: ExecutionSnapshotId.make("snapshot"),
      createdAt: queuedAdmission.createdAt,
    };
    const associate = (snapshotId: ExecutionSnapshotId, id: RunId) => sql`
      INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json, run_id)
      VALUES (${snapshotId}, ${JSON.stringify({
        snapshotId,
        createdAt: admission.createdAt,
        bindingId: target.bindingId,
        bindingGeneration: target.generation,
        t3ThreadId: target.threadId,
      })}, ${id})
    `;
    if (pinned) yield* associate(admission.snapshotId, runId);
    const handoffId = yield* persistHandoffIntentInTx({
      conversationId: caller.conversationId,
      sourceBindingId: mainCaller.bindingId,
      targetBindingId: caller.bindingId,
      ...(pinned && { targetSnapshotId: admission.snapshotId }),
      reason: "restart_with_summary",
      selection,
      now: "2026-11-20T00:00:02.000Z",
    });
    const transition = {
      metadata: { handoffId },
      conversationId: caller.conversationId,
      bindingId: caller.bindingId,
      threadId: caller.threadId,
    };
    const view = (target = transition) =>
      readTimelineHandoffDetailsInTx(sql, target, [], authorization);
    assert.equal((yield* view()).status, "pending");
    assert.equal(
      (yield* view({ ...transition, bindingId: mainCaller.bindingId })).status,
      "unavailable",
    );
    const olderRun = yield* prepareSegmentHandoffDelivery(
      caller,
      RunId.make("queued"),
      queuedAdmission,
    );
    assert.deepEqual(olderRun, { references: [], handoffs: [] });
    if (revokeAtDelivery) yield* revokeProject("revoke-compacted", { projectId: projectB });
    assert.isDefined(yield* authorization.readLiveCallerByThread(target.threadId));

    const laterRunId = RunId.make("later-run");
    const later = { ...admission, snapshotId: ExecutionSnapshotId.make("later-snapshot") };
    if (pinned) {
      yield* associate(later.snapshotId, laterRunId);
      for (const candidate of [later, admission]) {
        assert.deepEqual(yield* prepareSegmentHandoffDelivery(caller, laterRunId, candidate), {
          references: [],
          handoffs: [],
        });
      }
    }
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
    if (revokeAtDelivery) assert.notInclude(assembled.dynamicContext, "Mixed material");
    else assert.include(assembled.dynamicContext, "Mixed material 0");
    assert.notInclude(assembled.dynamicContext, "Mixed material 1");
    assert.include(assembled.dynamicContext, "Safe independent material.");
    if (pinned) {
      yield* persistContextEvidence(laterRunId, later.snapshotId, assembled.evidence);
      assert.isFalse(
        yield* reserveHandoffDelivery(
          caller.bindingId,
          laterRunId,
          assembled.evidence.assemblyId,
          prepared.handoffs,
        ),
      );
    }
    yield* persistContextEvidence(runId, admission.snapshotId, assembled.evidence);
    assert.isTrue(
      yield* reserveHandoffDelivery(
        caller.bindingId,
        runId,
        assembled.evidence.assemblyId,
        prepared.handoffs,
      ),
    );
    if (pinned) {
      const retry = yield* prepareSegmentHandoffDelivery(caller, runId, admission);
      assert.deepEqual(retry.references, prepared.references);
      assert.isTrue(
        yield* reserveHandoffDelivery(
          caller.bindingId,
          runId,
          assembled.evidence.assemblyId,
          retry.handoffs,
        ),
      );
    }
    yield* settleHandoffDelivery(runId, prepared.handoffs);
    assert.equal(
      (yield* view()).status,
      "unavailable",
      "do not display merely prepared model input",
    );
    yield* settlePreparedContextEvidence(runId, "submitted", [assembled.evidence.assemblyId]);
    const deliveredDetail = yield* view();
    assert.equal(deliveredDetail.status, "delivered");
    // This fixture is backed by project file refs, not visible conversation messages.
    assert.isNull(deliveredDetail.summary);
    assert.isTrue(deliveredDetail.hasOmissions);

    const [stored] = yield* readHandoffEvidenceByBinding(sql, target.bindingId);
    assert.equal(stored?.targetRunId, runId);
    assert.equal(stored?.compactionId, "compaction-0");
    assert.equal(stored?.summaryDroppedReason, revokeAtDelivery ? "project_grant_revoked" : null);
    assert.equal(stored?.droppedMixedSummary, revokeAtDelivery);
    assert.isNotNull(stored?.deliveredAt);
    assert.includeDeepMembers(
      [...(stored?.excludedSources ?? [])],
      [
        {
          source: { sourceId: deleted.sourceId, revision: deleted.revision },
          reason: "deleted",
        },
        ...(revokeAtDelivery
          ? [
              {
                source: { sourceId: revoked.sourceId, revision: revoked.revision },
                reason: "project_grant_revoked",
              },
            ]
          : []),
      ],
    );
    const retry = yield* prepareSegmentHandoffDelivery(caller, runId, admission);
    assert.lengthOf(retry.references, 1);
    const next = yield* prepareSegmentHandoffDelivery(caller, RunId.make("another-run"), admission);
    assert.lengthOf(next.references, 0);
  }).pipe(Effect.provide(layer)),
);
