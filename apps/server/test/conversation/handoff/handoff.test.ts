import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
  BindingId,
  Revision,
  SourceId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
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
import { mainMessageDigest } from "../../../src/source/reader/mainMessageSources.ts";
import {
  hasUnsafeHandoffReplay,
  persistHandoffIntentInTx,
  reserveHandoffDelivery,
  settleHandoffDelivery,
} from "../../../src/conversation/handoff/handoffEvidence.ts";
import { selectHandoffExchanges } from "../../../src/conversation/handoff/handoffSelection.ts";
import {
  prepareSegmentHandoffDelivery,
  selectSegmentHandoffInTx,
} from "../../../src/conversation/handoff/handoffService.ts";

it("bounds recent exchanges by total characters and message count in chronological order", () => {
  const candidates = Array.from({ length: 20 }, (_, index) => ({ index, text: "x".repeat(1_500) }));
  assert.deepEqual(
    selectHandoffExchanges(candidates).map(({ index }) => index),
    [7, 6, 5, 4, 3, 2, 1, 0],
  );
  assert.lengthOf(selectHandoffExchanges(candidates.map((item) => ({ ...item, text: "x" }))), 12);
});

it.effect.each([
  {
    name: "delivers an authorized fallback without marking the summary dropped",
    revokeAtDelivery: false,
  },
  { name: "drops the chosen fallback if a constituent is later revoked", revokeAtDelivery: true },
])("$name", ({ revokeAtDelivery }) =>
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
    const handoffId = yield* persistHandoffIntentInTx({
      conversationId: caller.conversationId,
      sourceBindingId: mainCaller.bindingId,
      targetBindingId: caller.bindingId,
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
    if (revokeAtDelivery) assert.notInclude(assembled.dynamicContext, "Mixed material");
    else assert.include(assembled.dynamicContext, "Mixed material 0");
    assert.notInclude(assembled.dynamicContext, "Mixed material 1");
    assert.include(assembled.dynamicContext, "Safe independent material.");
    yield* persistContextEvidence(runId, ExecutionSnapshotId.make("snapshot"), assembled.evidence);
    assert.isTrue(
      yield* reserveHandoffDelivery(
        caller.bindingId,
        runId,
        assembled.evidence.assemblyId,
        prepared.handoffs,
      ),
    );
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

it.effect(
  "propagates origin-binding project dependencies through bot_private compaction summaries and invalidates replay on revocation",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      const { assemble } = yield* ContextAssembler;
      yield* seedMainBot();
      yield* grantProject("grant-primary-dep");
      yield* grantProject("grant-project-b-dep", { projectId: projectB });

      const originBinding = {
        ...mainCaller,
        generation: 2,
        projectId: null,
        bindingId: BindingId.make("personal-origin"),
        threadId: ThreadId.make("personal-origin-thread"),
      } as const;
      yield* insertBinding(originBinding);
      const originCaller = yield* authorization.readLiveCallerByThread(originBinding.threadId);
      assert(originCaller !== undefined);

      const userPromptId = SourceId.make("personal-user-prompt");
      const userMessageId = MessageId.make("personal-user-msg");
      const userText = "Personal message on a binding that depends on Project B.";
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${userMessageId}, ${originBinding.threadId}, 'user', 0,
          '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z',
          ${JSON.stringify({ text: userText })}
        )
      `;
      yield* sql`
        INSERT INTO exodus_source_refs (
          source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id, author_kind,
          author_bot_id, revision, digest, publication_status, created_at
        ) VALUES (
          ${userPromptId}, 'bot_private', ${mainCaller.botId}, 'thread_message',
          ${originBinding.threadId}, ${userMessageId}, 'user', NULL, 1,
          ${mainMessageDigest(userText)}, 'committed', '2026-11-20T00:00:00.000Z'
        )
      `;
      const recordedOriginAccess = yield* authorization.authorizeProjectAccess(
        originCaller,
        projectB,
      );
      assert.equal(recordedOriginAccess.decision, "allow");
      const compactionId = CompactionId.make("compaction-personal-dep");
      yield* insertCompactionRecordInTx(sql, {
        compactionId,
        conversationId: mainCaller.conversationId,
        bindingId: originBinding.bindingId,
        threadId: originBinding.threadId,
        settledRunId: RunId.make("run-personal-dep"),
        providerThreadId: ProviderThreadId.make("pi-personal-dep"),
        sessionFile: null,
        piEntryId: "entry-personal-dep",
        firstKeptEntryId: null,
        summaryText: "Personal space summary derived from Project B.",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: userPromptId, revision: Revision.make(1) }],
        beforeTokenCount: 18_000,
        afterTokenCount: 2_000,
        createdAt: "2026-11-20T00:00:01.000Z",
      });

      const target = {
        ...mainCaller,
        generation: 3,
        projectId: null,
        bindingId: BindingId.make("main-binding-dep-target"),
        threadId: ThreadId.make("main-thread-dep-target"),
      } as const;
      yield* insertBinding(target);
      const caller = yield* authorization.readLiveCallerByThread(target.threadId);
      assert(caller !== undefined);

      const selection = yield* selectSegmentHandoffInTx({
        caller,
        source: originCaller,
        authorization,
        includeRecent: false,
        compactionId,
      });
      assert.equal(selection.compaction?.compactionId, compactionId);

      // Delivery while Project B is still active must propagate the dependency to target binding.
      yield* persistHandoffIntentInTx({
        conversationId: caller.conversationId,
        sourceBindingId: originBinding.bindingId,
        targetBindingId: caller.bindingId,
        reason: "restart_with_summary",
        selection,
        now: "2026-11-20T00:00:02.500Z",
      });
      const runId = RunId.make("first-run-dep");
      const admission = {
        snapshotId: ExecutionSnapshotId.make("snapshot-dep"),
        createdAt: "2026-11-20T00:00:03.000Z",
        explicitSources: [{ sourceId: userPromptId, revision: Revision.make(1) }],
      };
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json)
        VALUES (${admission.snapshotId}, ${JSON.stringify({
          ...admission,
          bindingId: target.bindingId,
          bindingGeneration: target.generation,
          t3ThreadId: target.threadId,
        })})
      `;
      const prepared = yield* prepareSegmentHandoffDelivery(caller, runId, admission);
      const explicit = prepared.references.find(
        ({ category }) => category === "explicit_reference",
      );
      assert(explicit !== undefined);
      assert.equal(explicit.text, userText);
      assert.isUndefined(explicit.handoffId);
      const assembled = yield* assemble({
        ...input,
        caller,
        references: prepared.references,
      });
      assert(assembled.kind === "prepared");
      assert.include(assembled.dynamicContext, "Personal space summary derived from Project B.");
      yield* persistContextEvidence(runId, admission.snapshotId, assembled.evidence);
      assert.isTrue(
        yield* reserveHandoffDelivery(
          caller.bindingId,
          runId,
          assembled.evidence.assemblyId,
          prepared.handoffs,
        ),
      );
      yield* settleHandoffDelivery(runId, prepared.handoffs);

      // Revoking Project B now invalidates BOTH origin and target bindings and marks replay unsafe.
      yield* revokeProject("revoke-project-b-dep", { projectId: projectB });
      const targetDepRows = yield* sql<{ readonly projectId: ProjectId }>`
        SELECT project_id AS projectId FROM exodus_binding_source_dependencies
        WHERE binding_id = ${target.bindingId}
      `;
      assert.deepEqual(targetDepRows, [{ projectId: projectB }]);
      assert.isTrue(yield* hasUnsafeHandoffReplay(target.bindingId));

      // A fresh valid target binding cannot preview or deliver the compacted summary after revocation.
      const freshTarget = {
        ...mainCaller,
        generation: 4,
        projectId: null,
        bindingId: BindingId.make("main-binding-dep-fresh"),
        threadId: ThreadId.make("main-thread-dep-fresh"),
      } as const;
      yield* insertBinding(freshTarget);
      const freshCaller = yield* authorization.readLiveCallerByThread(freshTarget.threadId);
      assert(freshCaller !== undefined);
      const lateAssembly = yield* assemble({
        ...input,
        caller: freshCaller,
        references: [explicit],
      });
      assert(lateAssembly.kind === "prepared");
      assert.isEmpty(lateAssembly.dynamicContext);
      assert.deepInclude(lateAssembly.evidence.excludedMaterials, {
        sourceId: userPromptId,
        revision: Revision.make(1),
        category: "explicit_reference",
        reason: "project_grant_revoked",
      });
      const lateDelivery = yield* prepareSegmentHandoffDelivery(freshCaller, runId, admission);
      assert.isEmpty(lateDelivery.references[0]?.text);
      const blocked = yield* selectSegmentHandoffInTx({
        caller: freshCaller,
        source: originCaller,
        authorization,
        includeRecent: false,
        compactionId,
      });
      assert.isNull(blocked.compaction);
      assert.equal(blocked.summaryDroppedReason, "project_grant_revoked");
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "surfaces distinct source_unavailable, source_unreadable, revision_mismatch, and digest_mismatch causes",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      yield* seedMainBot();
      yield* grantProject("grant-handoff-causes");
      const target = {
        ...mainCaller,
        generation: 2,
        bindingId: BindingId.make("handoff-causes-target"),
        threadId: ThreadId.make("handoff-causes-thread"),
      } as const;
      yield* insertBinding(target);
      const targetCaller = yield* authorization.readLiveCallerByThread(target.threadId);
      const originCaller = yield* authorization.readLiveCallerByThread(mainCaller.threadId);
      assert(targetCaller !== undefined && originCaller !== undefined);

      const now = "2026-11-20T00:00:05.000Z";
      const missingId = SourceId.make("handoff-missing");
      const unavailableBodyId = SourceId.make("handoff-no-body");
      const unreadableId = SourceId.make("handoff-unreadable");
      const revDriftId = SourceId.make("handoff-rev-drift");
      const digestDriftId = SourceId.make("handoff-digest-drift");

      for (const item of [
        {
          id: unavailableBodyId,
          msgId: "msg-missing-body",
          revision: 1,
          digest: mainMessageDigest("missing body"),
        },
        {
          id: unreadableId,
          msgId: "msg-unreadable-empty",
          revision: 1,
          digest: mainMessageDigest("empty"),
        },
        {
          id: revDriftId,
          msgId: "msg-rev-drift",
          revision: 2,
          digest: mainMessageDigest("revision two"),
        },
        {
          id: digestDriftId,
          msgId: "msg-digest-drift",
          revision: 1,
          digest: mainMessageDigest("original text"),
        },
      ]) {
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at, deleted_at
          ) VALUES (
            ${item.id}, 'bot_private', ${mainCaller.botId}, 'thread_message', ${mainCaller.threadId},
            ${item.msgId}, 'bot', ${mainCaller.botId}, ${item.revision}, ${item.digest},
            'committed', ${now}, NULL
          )
        `;
      }
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES
          ('msg-unreadable-empty', ${mainCaller.threadId}, NULL, NULL, 'assistant', 0, ${now}, ${now}, '{"text":""}'),
          ('msg-rev-drift', ${mainCaller.threadId}, NULL, NULL, 'assistant', 0, ${now}, ${now}, '{"text":"revision two"}'),
          ('msg-digest-drift', ${mainCaller.threadId}, NULL, NULL, 'assistant', 0, ${now}, ${now}, '{"text":"mutated text"}')
      `;

      const selection = yield* selectSegmentHandoffInTx({
        caller: targetCaller,
        source: originCaller,
        authorization,
        includeRecent: false,
        compactionId: null,
        explicitSources: [
          { sourceId: missingId, revision: Revision.make(1) },
          { sourceId: unavailableBodyId, revision: Revision.make(1) },
          { sourceId: unreadableId, revision: Revision.make(1) },
          { sourceId: revDriftId, revision: Revision.make(1) },
          { sourceId: digestDriftId, revision: Revision.make(1) },
        ],
      });

      assert.deepEqual(
        selection.excluded.map(({ source, reason }) => ({ sourceId: source.sourceId, reason })),
        [
          { sourceId: missingId, reason: "source_unavailable" },
          { sourceId: unavailableBodyId, reason: "source_unavailable" },
          { sourceId: unreadableId, reason: "source_unreadable" },
          { sourceId: revDriftId, reason: "revision_mismatch" },
          { sourceId: digestDriftId, reason: "digest_mismatch" },
        ],
      );

      // prepareSegmentHandoffDelivery preserves source_unreadable and source_unavailable on planned refs.
      const runId = RunId.make("run-handoff-causes");
      const snapshotId = ExecutionSnapshotId.make("snap-handoff-causes");
      yield* persistHandoffIntentInTx({
        conversationId: mainCaller.conversationId,
        sourceBindingId: originCaller.bindingId,
        targetBindingId: targetCaller.bindingId,
        reason: "restart_with_summary",
        selection: {
          compaction: null,
          summaryDroppedReason: null,
          excluded: [],
          plan: {
            constituentSources: [],
            references: [
              {
                sourceId: unavailableBodyId,
                revision: Revision.make(1),
                digest: mainMessageDigest("missing body"),
                category: "explicit_reference",
              },
              {
                sourceId: unreadableId,
                revision: Revision.make(1),
                digest: mainMessageDigest("empty"),
                category: "explicit_reference",
              },
            ],
          },
        },
        now,
      });
      yield* sql`
        INSERT INTO exodus_execution_snapshots (snapshot_id, snapshot_json) VALUES (
          ${snapshotId},
          ${JSON.stringify({
            snapshotId,
            bindingId: targetCaller.bindingId,
            bindingGeneration: targetCaller.generation,
            t3ThreadId: targetCaller.threadId,
            createdAt: "2026-11-20T00:00:06.000Z",
          })}
        )
      `;
      const delivered = yield* prepareSegmentHandoffDelivery(targetCaller, runId, {
        snapshotId,
        createdAt: "2026-11-20T00:00:06.000Z",
      });
      assert.deepEqual(
        delivered.handoffs[0]?.excluded.map(({ source, reason }) => ({
          sourceId: source.sourceId,
          reason,
        })),
        [
          { sourceId: unavailableBodyId, reason: "source_unavailable" },
          { sourceId: unreadableId, reason: "source_unreadable" },
        ],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "carries over a committed user message from an in-flight run during a mid-turn switch without leaking partial assistant output",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      yield* seedMainBot();
      yield* grantProject("grant-midturn");
      const target = {
        ...mainCaller,
        generation: 2,
        bindingId: BindingId.make("midturn-replacement"),
        threadId: ThreadId.make("midturn-replacement-thread"),
      } as const;
      yield* insertBinding(target);
      const caller = yield* authorization.readLiveCallerByThread(target.threadId);
      assert(caller !== undefined);

      const runningRunId = RunId.make("run-in-flight");
      const failedRunId = RunId.make("run-failed");
      const runningUserMsg = MessageId.make("msg-in-flight-user");
      const runningAssistantMsg = MessageId.make("msg-in-flight-assistant");
      const failedUserMsg = MessageId.make("msg-failed-user");
      const runningUserText = "Compare pi roam architecture with Exodus in the workspace.";
      const failedUserText = "This failed run prompt should not carry over.";
      const now = "2026-11-20T01:00:00.000Z";

      yield* sql`
        INSERT INTO exodus_runs (
          run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
        ) VALUES
          (${runningRunId}, ${mainCaller.threadId}, 1, 'pi', 'running', ${now}, NULL, '{}'),
          (${failedRunId}, ${mainCaller.threadId}, 2, 'pi', 'failed', ${now}, ${now}, '{}')
      `;
      yield* sql`
        INSERT INTO exodus_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES
          (${runningUserMsg}, ${mainCaller.threadId}, ${runningRunId}, NULL, 'user', 0, ${now}, ${now}, ${JSON.stringify({ text: runningUserText })}),
          (${runningAssistantMsg}, ${mainCaller.threadId}, ${runningRunId}, NULL, 'assistant', 0, ${now}, ${now}, ${JSON.stringify({ text: "Partial mid-turn reply" })}),
          (${failedUserMsg}, ${mainCaller.threadId}, ${failedRunId}, NULL, 'user', 0, ${now}, ${now}, ${JSON.stringify({ text: failedUserText })})
      `;
      for (const [msgId, text] of [
        [runningUserMsg, runningUserText],
        [failedUserMsg, failedUserText],
      ] as const) {
        yield* sql`
          INSERT INTO exodus_source_refs (
            source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
            author_kind, author_bot_id, revision, digest, publication_status, created_at
          ) VALUES (
            ${SourceId.make(`main-message:${msgId}`)}, 'project', ${mainCaller.projectId},
            'thread_message', ${mainCaller.threadId}, ${msgId},
            'user', NULL, 1, ${mainMessageDigest(text)}, 'committed', ${now}
          )
        `;
      }

      const selection = yield* selectSegmentHandoffInTx({
        caller,
        source: mainCaller,
        authorization,
        includeRecent: true,
        compactionId: null,
      });

      assert.deepEqual(
        selection.plan.references.map((ref) => ref.sourceId),
        [SourceId.make(`main-message:${runningUserMsg}`)],
      );
      assert.equal(selection.recentTurnCount, 1);
    }).pipe(Effect.provide(layer)),
);
