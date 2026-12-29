import { assert, it } from "@effect/vitest";
import {
  ConversationId,
  MessageId,
  ProviderThreadId,
  RunId,
  ThreadId,
  BindingId,
  Revision,
  SourceId,
  type ProjectId,
} from "@exodus/contracts/protocol/identity";
import { CompactionId, type CompactionRecord } from "@exodus/contracts/conversation";
import { ExecutionSnapshotId } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  grantProject,
  insertBinding,
  insertConversation,
  mainCaller,
  projectA,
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
          digest: mainMessageDigest(""),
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
                digest: mainMessageDigest(""),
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

const insertMatter = Effect.fn("HandoffTest.insertMatter")(function* (
  matterId: string,
  title: string,
  now: string,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_matters (matter_id, version, status, draft_json, updated_at)
    VALUES (
      ${matterId},
      1,
      'active',
      ${JSON.stringify({
        text: { title, goal: title, decisions: "", progress: "", next: "", questions: [] },
        sources: [],
        documentIds: [],
      })},
      ${now}
    )
  `;
});

const insertBindingWithMatter = Effect.fn("HandoffTest.insertBindingWithMatter")(function* (input: {
  readonly bindingId: BindingId;
  readonly conversationId: ConversationId;
  readonly botId: typeof mainCaller.botId;
  readonly kind: "bot_main" | "bot_fork";
  readonly generation: number;
  readonly projectId: ProjectId | null;
  readonly matterId: string | null;
  readonly threadId: ThreadId;
  readonly now: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id, matter_id, cwd,
      thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${input.bindingId}, ${input.conversationId}, ${input.botId}, ${input.kind},
      ${input.generation}, ${input.projectId}, ${input.matterId}, '/workspace',
      ${input.threadId}, 'valid', 1, ${input.now}, ${input.now}
    )
  `;
});

const insertCompletedExchange = Effect.fn("HandoffTest.insertCompletedExchange")(function* (input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly runId: RunId;
  readonly ordinal: number;
  readonly userMessageId: MessageId;
  readonly userText: string;
  readonly assistantMessageId?: MessageId;
  readonly assistantText?: string;
  readonly timestamp: string;
  readonly assistantTimestamp?: string;
}) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO exodus_runs (
      run_id, thread_id, ordinal, provider, status, requested_at, completed_at, payload_json
    ) VALUES (
      ${input.runId}, ${input.threadId}, ${input.ordinal}, 'pi', 'completed',
      ${input.timestamp}, ${input.assistantTimestamp ?? input.timestamp}, '{}'
    )
  `;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${input.userMessageId}, ${input.threadId}, ${input.runId}, NULL, 'user', 0,
      ${input.timestamp}, ${input.timestamp}, ${JSON.stringify({ text: input.userText })}
    )
  `;
  const userSourceId = SourceId.make(`main-message:${input.userMessageId}`);
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${userSourceId},
      ${input.projectId === null ? "bot_private" : "project"},
      ${input.projectId ?? mainCaller.botId},
      'thread_message', ${input.threadId}, ${input.userMessageId},
      'user', NULL, 1, ${mainMessageDigest(input.userText)}, 'committed', ${input.timestamp}
    )
  `;
  if (input.assistantMessageId !== undefined && input.assistantText !== undefined) {
    const replyTimestamp = input.assistantTimestamp ?? input.timestamp;
    yield* sql`
      INSERT INTO exodus_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${input.assistantMessageId}, ${input.threadId}, ${input.runId}, NULL, 'assistant', 0,
        ${replyTimestamp}, ${replyTimestamp}, ${JSON.stringify({ text: input.assistantText })}
      )
    `;
  }
  return userSourceId;
});

it.effect(
  "scopes Main automatic handoff exchanges and compactions to the target binding's matter before sorting, limiting, and disclosure",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      const { assemble } = yield* ContextAssembler;
      const seedTime = "2026-11-20T02:00:00.000Z";
      const afterCutoff = "2026-11-20T02:00:00.000Z";

      yield* seedMainBot();
      yield* grantProject("grant-matter-scope");
      yield* insertMatter("matter:alpha", "Matter Alpha", seedTime);
      yield* insertMatter("matter:beta", "Matter Beta", seedTime);

      const dailyTarget = {
        bindingId: BindingId.make("binding:daily-target"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 2,
        projectId: projectA,
        matterId: null,
        threadId: ThreadId.make("thread:daily-target"),
        now: seedTime,
      };
      const matterASource = {
        bindingId: BindingId.make("binding:matter-a-source"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 3,
        projectId: projectA,
        matterId: "matter:alpha",
        threadId: ThreadId.make("thread:matter-a-source"),
        now: seedTime,
      };
      const matterATarget = {
        bindingId: BindingId.make("binding:matter-a-target"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 4,
        projectId: projectA,
        matterId: "matter:alpha",
        threadId: ThreadId.make("thread:matter-a-target"),
        now: seedTime,
      };
      const matterBSource = {
        bindingId: BindingId.make("binding:matter-b-source"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 5,
        projectId: projectA,
        matterId: "matter:beta",
        threadId: ThreadId.make("thread:matter-b-source"),
        now: seedTime,
      };
      for (const binding of [dailyTarget, matterASource, matterATarget, matterBSource]) {
        yield* insertBindingWithMatter(binding);
      }

      const dailyTargetCaller = yield* authorization.readLiveCallerByThread(dailyTarget.threadId);
      const matterASourceCaller = yield* authorization.readLiveCallerByThread(
        matterASource.threadId,
      );
      const matterATargetCaller = yield* authorization.readLiveCallerByThread(
        matterATarget.threadId,
      );
      const matterBSourceCaller = yield* authorization.readLiveCallerByThread(
        matterBSource.threadId,
      );
      assert(
        dailyTargetCaller !== undefined &&
          matterASourceCaller !== undefined &&
          matterATargetCaller !== undefined &&
          matterBSourceCaller !== undefined,
      );

      // Daily (NULL matter) history on mainCaller.
      const dailyAssistantMsg = MessageId.make("msg-daily-assistant-1");
      const dailyUserSource1 = yield* insertCompletedExchange({
        threadId: mainCaller.threadId,
        projectId: projectA,
        runId: RunId.make("run-daily-1"),
        ordinal: 1,
        userMessageId: MessageId.make("msg-daily-user-1"),
        userText: "DAILY_ONLY_USER_FACT",
        assistantMessageId: dailyAssistantMsg,
        assistantText: "DAILY_ONLY_ASSISTANT_FACT",
        timestamp: "2026-11-20T02:01:00.000Z",
        assistantTimestamp: "2026-11-20T02:01:05.000Z",
      });
      const compactionDaily = CompactionId.make("compaction-daily-scope");
      yield* insertCompactionRecordInTx(sql, {
        compactionId: compactionDaily,
        conversationId: mainCaller.conversationId,
        bindingId: mainCaller.bindingId,
        threadId: mainCaller.threadId,
        settledRunId: RunId.make("run-daily-1"),
        providerThreadId: ProviderThreadId.make("pi-daily-scope"),
        sessionFile: null,
        piEntryId: "pi-entry-daily",
        firstKeptEntryId: null,
        summaryText: "DAILY_ONLY_SUMMARY_MARKER",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: dailyUserSource1, revision: Revision.make(1) }],
        beforeTokenCount: 4_000,
        afterTokenCount: 400,
        createdAt: "2026-11-20T02:01:30.000Z",
      });
      const dailyRecentUserSource = yield* insertCompletedExchange({
        threadId: mainCaller.threadId,
        projectId: projectA,
        runId: RunId.make("run-daily-2"),
        ordinal: 2,
        userMessageId: MessageId.make("msg-daily-user-2"),
        userText: "DAILY_AFTER_COMPACTION_FACT",
        timestamp: "2026-11-20T02:02:00.000Z",
      });

      // Matter A history on matterASource (same Bot, same conversation, same granted projectA).
      const matterAUserSource1 = yield* insertCompletedExchange({
        threadId: matterASource.threadId,
        projectId: projectA,
        runId: RunId.make("run-matter-a-1"),
        ordinal: 1,
        userMessageId: MessageId.make("msg-matter-a-user-1"),
        userText: "MATTER_A_USER_FACT",
        assistantMessageId: MessageId.make("msg-matter-a-assistant-1"),
        assistantText: "MATTER_A_ASSISTANT_FACT",
        timestamp: "2026-11-20T02:03:00.000Z",
        assistantTimestamp: "2026-11-20T02:03:05.000Z",
      });
      const compactionMatterA = CompactionId.make("compaction-matter-a-scope");
      yield* insertCompactionRecordInTx(sql, {
        compactionId: compactionMatterA,
        conversationId: mainCaller.conversationId,
        bindingId: matterASource.bindingId,
        threadId: matterASource.threadId,
        settledRunId: RunId.make("run-matter-a-1"),
        providerThreadId: ProviderThreadId.make("pi-matter-a-scope"),
        sessionFile: null,
        piEntryId: "pi-entry-matter-a",
        firstKeptEntryId: null,
        summaryText: "MATTER_A_SUMMARY_MARKER",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: matterAUserSource1, revision: Revision.make(1) }],
        beforeTokenCount: 4_000,
        afterTokenCount: 400,
        createdAt: "2026-11-20T02:03:30.000Z",
      });
      const matterARecentAssistantMsg = MessageId.make("msg-matter-a-assistant-2");
      const matterARecentUserSource = yield* insertCompletedExchange({
        threadId: matterASource.threadId,
        projectId: projectA,
        runId: RunId.make("run-matter-a-2"),
        ordinal: 2,
        userMessageId: MessageId.make("msg-matter-a-user-2"),
        userText: "MATTER_A_RECENT_FACT",
        assistantMessageId: matterARecentAssistantMsg,
        assistantText: "MATTER_A_RECENT_REPLY",
        timestamp: "2026-11-20T02:04:00.000Z",
        assistantTimestamp: "2026-11-20T02:04:05.000Z",
      });

      // Matter B has 52 newer exchanges (> MAX_HANDOFF_EXCHANGES * 4) and a newer compaction,
      // all on the same Bot, same Main conversation, and same granted projectA.
      let matterBExplicitUserSource: SourceId | undefined;
      let matterBLatestAssistantMsg: MessageId | undefined;
      for (let index = 0; index < 52; index++) {
        const second = String(index).padStart(2, "0");
        const assistantMsg = MessageId.make(`msg-matter-b-assistant-${index}`);
        const userSource = yield* insertCompletedExchange({
          threadId: matterBSource.threadId,
          projectId: projectA,
          runId: RunId.make(`run-matter-b-${index}`),
          ordinal: index + 1,
          userMessageId: MessageId.make(`msg-matter-b-user-${index}`),
          userText: `MATTER_B_ONLY_USER_FACT_${index}`,
          assistantMessageId: assistantMsg,
          assistantText: `MATTER_B_ONLY_ASSISTANT_FACT_${index}`,
          timestamp: `2026-11-20T02:10:${second}.000Z`,
          assistantTimestamp: `2026-11-20T02:10:${second}.500Z`,
        });
        matterBExplicitUserSource = userSource;
        matterBLatestAssistantMsg = assistantMsg;
      }
      assert(matterBExplicitUserSource !== undefined && matterBLatestAssistantMsg !== undefined);
      const compactionMatterB = CompactionId.make("compaction-matter-b-scope");
      yield* insertCompactionRecordInTx(sql, {
        compactionId: compactionMatterB,
        conversationId: mainCaller.conversationId,
        bindingId: matterBSource.bindingId,
        threadId: matterBSource.threadId,
        settledRunId: RunId.make("run-matter-b-51"),
        providerThreadId: ProviderThreadId.make("pi-matter-b-scope"),
        sessionFile: null,
        piEntryId: "pi-entry-matter-b",
        firstKeptEntryId: null,
        summaryText: "MATTER_B_SUMMARY_MARKER",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 52,
        constituentSources: [{ sourceId: matterBExplicitUserSource, revision: Revision.make(1) }],
        beforeTokenCount: 6_000,
        afterTokenCount: 500,
        createdAt: "2026-11-20T02:11:00.000Z",
      });

      // 1. Matter A recovery with `after` must ignore Matter B's 52 newer turns and Daily,
      // proving scoping happens before ORDER BY, LIMIT, and disclosure.
      const matterARecovery = yield* selectSegmentHandoffInTx({
        caller: matterATargetCaller,
        source: matterBSourceCaller,
        authorization,
        after: afterCutoff,
        includeRecent: true,
      });
      assert.equal(matterARecovery.compaction?.compactionId, compactionMatterA);
      assert.deepEqual(
        matterARecovery.plan.references.map((ref) => ref.sourceId),
        [matterARecentUserSource, SourceId.make(`main-reply:${matterARecentAssistantMsg}`)],
      );
      assert.isEmpty(matterARecovery.excluded);
      assert.isNull(matterARecovery.summaryDroppedReason);
      assert.equal(matterARecovery.recentTurnCount, 1);

      // Neither Matter B nor Daily assistant messages were materialized as handoff source refs.
      const [leakedMatterBReply] = yield* sql`
        SELECT source_id FROM exodus_source_refs
        WHERE source_id = ${SourceId.make(`main-reply:${matterBLatestAssistantMsg}`)}
      `;
      const [leakedDailyReply] = yield* sql`
        SELECT source_id FROM exodus_source_refs
        WHERE source_id = ${SourceId.make(`main-reply:${dailyAssistantMsg}`)}
      `;
      assert.isUndefined(leakedMatterBReply);
      assert.isUndefined(leakedDailyReply);

      // End-to-end delivery of Matter A's same-matter handoff reaches ContextAssembler cleanly.
      const handoffNow = "2026-11-20T02:12:00.000Z";
      yield* persistHandoffIntentInTx({
        conversationId: matterATargetCaller.conversationId,
        sourceBindingId: matterARecovery.compaction?.bindingId ?? matterASourceCaller.bindingId,
        targetBindingId: matterATargetCaller.bindingId,
        reason: "project_switch_resume",
        selection: matterARecovery,
        now: handoffNow,
      });
      const runA = RunId.make("run-matter-a-delivery");
      const admissionA = {
        snapshotId: ExecutionSnapshotId.make("snap-matter-a-delivery"),
        createdAt: "2026-11-20T02:12:01.000Z",
      };
      const preparedA = yield* prepareSegmentHandoffDelivery(matterATargetCaller, runA, admissionA);
      const assembledA = yield* assemble({
        ...input,
        caller: matterATargetCaller,
        references: preparedA.references,
      });
      assert(assembledA.kind === "prepared");
      assert.include(assembledA.dynamicContext, "MATTER_A_SUMMARY_MARKER");
      assert.include(assembledA.dynamicContext, "MATTER_A_RECENT_FACT");
      assert.include(assembledA.dynamicContext, "MATTER_A_RECENT_REPLY");
      assert.notInclude(assembledA.dynamicContext, "MATTER_B_");
      assert.notInclude(assembledA.dynamicContext, "DAILY_ONLY_");
      assert.notInclude(assembledA.dynamicContext, "DAILY_AFTER_");

      // 2. Cross-matter source binding without `after` leaks neither compaction nor exchanges.
      const crossSourceFromB = yield* selectSegmentHandoffInTx({
        caller: matterATargetCaller,
        source: matterBSourceCaller,
        authorization,
        includeRecent: true,
      });
      assert.isNull(crossSourceFromB.compaction);
      assert.isEmpty(crossSourceFromB.plan.constituentSources);
      assert.isEmpty(crossSourceFromB.plan.references);
      assert.isEmpty(crossSourceFromB.excluded);
      assert.equal(crossSourceFromB.recentTurnCount, 0);

      const crossSourceFromDaily = yield* selectSegmentHandoffInTx({
        caller: matterATargetCaller,
        source: mainCaller,
        authorization,
        includeRecent: true,
      });
      assert.isNull(crossSourceFromDaily.compaction);
      assert.isEmpty(crossSourceFromDaily.plan.references);
      assert.equal(crossSourceFromDaily.recentTurnCount, 0);

      // 3. Explicitly specifying an old compaction from another matter or Daily is blocked.
      const blockedCompactionInputs: ReadonlyArray<Parameters<typeof selectSegmentHandoffInTx>[0]> =
        [
          {
            caller: matterATargetCaller,
            source: matterBSourceCaller,
            authorization,
            includeRecent: false,
            compactionId: compactionMatterB,
          },
          {
            caller: matterATargetCaller,
            source: matterASourceCaller,
            authorization,
            after: afterCutoff,
            includeRecent: false,
            compactionId: compactionMatterB,
          },
          {
            caller: matterATargetCaller,
            source: mainCaller,
            authorization,
            includeRecent: false,
            compactionId: compactionDaily,
          },
          {
            caller: dailyTargetCaller,
            source: matterASourceCaller,
            authorization,
            after: afterCutoff,
            includeRecent: false,
            compactionId: compactionMatterA,
          },
        ];
      for (const blockedInput of blockedCompactionInputs) {
        const blocked = yield* selectSegmentHandoffInTx(blockedInput);
        assert.isNull(blocked.compaction);
        assert.isEmpty(blocked.plan.constituentSources);
        assert.isEmpty(blocked.excluded);
      }

      // 4. Daily (NULL matter) recovers its own compaction and recent exchanges while excluding Matter A/B.
      const dailyRecovery = yield* selectSegmentHandoffInTx({
        caller: dailyTargetCaller,
        source: matterBSourceCaller,
        authorization,
        after: afterCutoff,
        includeRecent: true,
      });
      assert.equal(dailyRecovery.compaction?.compactionId, compactionDaily);
      assert.deepEqual(
        dailyRecovery.plan.references.map((ref) => ref.sourceId),
        [dailyRecentUserSource],
      );
      assert.isEmpty(dailyRecovery.excluded);

      const dailyCrossSource = yield* selectSegmentHandoffInTx({
        caller: dailyTargetCaller,
        source: matterASourceCaller,
        authorization,
        includeRecent: true,
      });
      assert.isNull(dailyCrossSource.compaction);
      assert.isEmpty(dailyCrossSource.plan.references);

      // 5. Missing real binding for Main does not fall back to NULL (Daily).
      const missingBindingCaller = {
        ...mainCaller,
        generation: 99,
        bindingId: BindingId.make("binding:missing-main"),
        threadId: ThreadId.make("thread:missing-main"),
      } as const;
      const missingSelection = yield* selectSegmentHandoffInTx({
        caller: missingBindingCaller,
        source: mainCaller,
        authorization,
        after: afterCutoff,
        includeRecent: true,
      });
      assert.isNull(missingSelection.compaction);
      assert.isEmpty(missingSelection.plan.references);
      assert.equal(missingSelection.recentTurnCount, 0);

      // 6. Explicit user reference to a Matter B source still follows original disclosure rules
      // while Matter B's automatic exchanges and compaction stay excluded.
      const explicitCrossMatter = yield* selectSegmentHandoffInTx({
        caller: matterATargetCaller,
        source: matterBSourceCaller,
        authorization,
        includeRecent: true,
        explicitSources: [{ sourceId: matterBExplicitUserSource, revision: Revision.make(1) }],
      });
      assert.isNull(explicitCrossMatter.compaction);
      assert.equal(explicitCrossMatter.recentTurnCount, 0);
      assert.deepEqual(
        explicitCrossMatter.plan.references.map(({ sourceId, category }) => ({
          sourceId,
          category,
        })),
        [{ sourceId: matterBExplicitUserSource, category: "explicit_reference" }],
      );

      const explicitDelivery = yield* prepareSegmentHandoffDelivery(
        matterATargetCaller,
        RunId.make("run-matter-a-explicit-ref"),
        {
          snapshotId: ExecutionSnapshotId.make("snap-matter-a-explicit-ref"),
          createdAt: "2026-11-20T02:13:00.000Z",
          explicitSources: [{ sourceId: matterBExplicitUserSource, revision: Revision.make(1) }],
        },
      );
      assert.deepEqual(
        explicitDelivery.references
          .filter((ref) => ref.category === "explicit_reference")
          .map((ref) => ref.text),
        ["MATTER_B_ONLY_USER_FACT_51"],
      );
    }).pipe(Effect.provide(layer)),
);

it.effect(
  "blocks cross-matter automatic handoff materials at Main delivery while keeping explicit references and Fork summary continuation intact",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authorization = yield* SourceAuthorization;
      const now = "2026-11-20T03:00:00.000Z";

      yield* seedMainBot();
      yield* grantProject("grant-matter-delivery-guard");
      yield* insertMatter("matter:alpha", "Matter Alpha", now);
      yield* insertMatter("matter:beta", "Matter Beta", now);

      const matterABinding = {
        bindingId: BindingId.make("binding:delivery-matter-a"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 2,
        projectId: projectA,
        matterId: "matter:alpha",
        threadId: ThreadId.make("thread:delivery-matter-a"),
        now,
      };
      const matterBBinding = {
        bindingId: BindingId.make("binding:delivery-matter-b"),
        conversationId: mainCaller.conversationId,
        botId: mainCaller.botId,
        kind: "bot_main" as const,
        generation: 3,
        projectId: projectA,
        matterId: "matter:beta",
        threadId: ThreadId.make("thread:delivery-matter-b"),
        now,
      };
      const forkConversationId = ConversationId.make("conversation:fork-from-matter-a");
      yield* insertConversation(forkConversationId, "fork", mainCaller.botId, null);
      const forkBinding = {
        bindingId: BindingId.make("binding:fork-from-matter-a"),
        conversationId: forkConversationId,
        botId: mainCaller.botId,
        kind: "bot_fork" as const,
        generation: 1,
        projectId: projectA,
        matterId: null,
        threadId: ThreadId.make("thread:fork-from-matter-a"),
        now,
      };
      for (const binding of [matterABinding, matterBBinding, forkBinding]) {
        yield* insertBindingWithMatter(binding);
      }

      const matterACaller = yield* authorization.readLiveCallerByThread(matterABinding.threadId);
      const forkCaller = yield* authorization.readLiveCallerByThread(forkBinding.threadId);
      assert(matterACaller !== undefined && forkCaller !== undefined);

      const matterAUserText = "MATTER_A_ORIGIN_FACT";
      const matterAUserSourceId = yield* insertCompletedExchange({
        threadId: matterABinding.threadId,
        projectId: projectA,
        runId: RunId.make("run-delivery-matter-a-1"),
        ordinal: 1,
        userMessageId: MessageId.make("msg-delivery-matter-a-1"),
        userText: matterAUserText,
        timestamp: "2026-11-20T03:00:10.000Z",
      });
      const compactionMatterA: CompactionRecord = {
        compactionId: CompactionId.make("compaction-delivery-matter-a"),
        conversationId: mainCaller.conversationId,
        bindingId: matterABinding.bindingId,
        threadId: matterABinding.threadId,
        settledRunId: RunId.make("run-delivery-matter-a-1"),
        providerThreadId: ProviderThreadId.make("pi-delivery-matter-a"),
        sessionFile: null,
        piEntryId: "pi-entry-delivery-a",
        firstKeptEntryId: null,
        summaryText: "MATTER_A_DELIVERY_SUMMARY",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: matterAUserSourceId, revision: Revision.make(1) }],
        beforeTokenCount: 2_000,
        afterTokenCount: 200,
        createdAt: "2026-11-20T03:00:20.000Z",
      };
      yield* insertCompactionRecordInTx(sql, compactionMatterA);

      const matterBUserText = "MATTER_B_AUTO_EXCHANGE_SECRET";
      const matterBUserSourceId = yield* insertCompletedExchange({
        threadId: matterBBinding.threadId,
        projectId: projectA,
        runId: RunId.make("run-delivery-matter-b-1"),
        ordinal: 1,
        userMessageId: MessageId.make("msg-delivery-matter-b-1"),
        userText: matterBUserText,
        timestamp: "2026-11-20T03:00:30.000Z",
      });
      const matterBExplicitText = "MATTER_B_EXPLICIT_USER_QUOTE";
      const matterBExplicitSourceId = yield* insertCompletedExchange({
        threadId: matterBBinding.threadId,
        projectId: projectA,
        runId: RunId.make("run-delivery-matter-b-2"),
        ordinal: 2,
        userMessageId: MessageId.make("msg-delivery-matter-b-2"),
        userText: matterBExplicitText,
        timestamp: "2026-11-20T03:00:40.000Z",
      });
      const compactionMatterB: CompactionRecord = {
        compactionId: CompactionId.make("compaction-delivery-matter-b"),
        conversationId: mainCaller.conversationId,
        bindingId: matterBBinding.bindingId,
        threadId: matterBBinding.threadId,
        settledRunId: RunId.make("run-delivery-matter-b-1"),
        providerThreadId: ProviderThreadId.make("pi-delivery-matter-b"),
        sessionFile: null,
        piEntryId: "pi-entry-delivery-b",
        firstKeptEntryId: null,
        summaryText: "MATTER_B_DELIVERY_SUMMARY",
        coveredRunOrdinalFrom: 1,
        coveredRunOrdinalTo: 1,
        constituentSources: [{ sourceId: matterBUserSourceId, revision: Revision.make(1) }],
        beforeTokenCount: 2_000,
        afterTokenCount: 200,
        createdAt: "2026-11-20T03:00:50.000Z",
      };
      yield* insertCompactionRecordInTx(sql, compactionMatterB);

      // A persisted cross-matter handoff intent targeting Matter A drops Matter B's summary and
      // automatic handoff_exchange, while preserving an explicit user reference.
      const handoffNow = "2026-11-20T03:01:00.000Z";
      yield* persistHandoffIntentInTx({
        conversationId: mainCaller.conversationId,
        sourceBindingId: matterBBinding.bindingId,
        targetBindingId: matterABinding.bindingId,
        reason: "project_switch_resume",
        selection: {
          compaction: compactionMatterB,
          plan: {
            constituentSources: [
              {
                sourceId: matterBUserSourceId,
                revision: Revision.make(1),
                digest: mainMessageDigest(matterBUserText),
              },
            ],
            references: [
              {
                sourceId: matterBUserSourceId,
                revision: Revision.make(1),
                digest: mainMessageDigest(matterBUserText),
                category: "handoff_exchange",
              },
              {
                sourceId: matterBExplicitSourceId,
                revision: Revision.make(1),
                digest: mainMessageDigest(matterBExplicitText),
                category: "explicit_reference",
              },
            ],
          },
          excluded: [],
          summaryDroppedReason: null,
        },
        now: handoffNow,
      });

      const forgedDelivery = yield* prepareSegmentHandoffDelivery(
        matterACaller,
        RunId.make("run-forged-cross-matter"),
        {
          snapshotId: ExecutionSnapshotId.make("snap-forged-cross-matter"),
          createdAt: "2026-11-20T03:01:01.000Z",
        },
      );
      assert.equal(forgedDelivery.handoffs[0]?.summaryDroppedReason, "unverified_handoff_source");
      assert.deepEqual(forgedDelivery.handoffs[0]?.excluded, [
        {
          source: { sourceId: matterBUserSourceId, revision: Revision.make(1) },
          reason: "unverified_handoff_source",
        },
      ]);
      assert.deepEqual(
        forgedDelivery.references.map((ref) => ({ category: ref.category, text: ref.text })),
        [{ category: "explicit_reference", text: matterBExplicitText }],
      );

      // Fork summary continuation from a matter-bound Main binding keeps legacy Fork semantics.
      const forkHandoffId = yield* persistHandoffIntentInTx({
        conversationId: forkConversationId,
        sourceBindingId: matterABinding.bindingId,
        targetBindingId: forkBinding.bindingId,
        reason: "fork_summary_continuation",
        selection: {
          compaction: compactionMatterA,
          plan: {
            constituentSources: [
              {
                sourceId: matterAUserSourceId,
                revision: Revision.make(1),
                digest: mainMessageDigest(matterAUserText),
              },
            ],
            references: [],
          },
          excluded: [],
          summaryDroppedReason: null,
        },
        now: handoffNow,
      });
      yield* sql`
        INSERT INTO exodus_forks (
          fork_conversation_id, bot_id, origin_conversation_id, origin_binding_id, origin_thread_id,
          origin_cut_run_id, mode, project_id, binding_id, handoff_id, title, status, version,
          created_at, updated_at
        ) VALUES (
          ${forkConversationId}, ${mainCaller.botId}, ${mainCaller.conversationId},
          ${matterABinding.bindingId}, ${matterABinding.threadId}, NULL, 'summary_continuation',
          ${projectA}, ${forkBinding.bindingId}, ${forkHandoffId}, 'Fork from Matter A',
          'active', 1, ${handoffNow}, ${handoffNow}
        )
      `;
      const forkDelivery = yield* prepareSegmentHandoffDelivery(
        forkCaller,
        RunId.make("run-fork-from-matter-a"),
        {
          snapshotId: ExecutionSnapshotId.make("snap-fork-from-matter-a"),
          createdAt: "2026-11-20T03:01:01.000Z",
        },
      );
      assert.isNull(forkDelivery.handoffs[0]?.summaryDroppedReason);
      assert.deepEqual(
        forkDelivery.references.map((ref) => ({ category: ref.category, text: ref.text })),
        [{ category: "handoff_summary", text: "MATTER_A_DELIVERY_SUMMARY" }],
      );
    }).pipe(Effect.provide(layer)),
);
