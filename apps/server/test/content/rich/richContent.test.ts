import { layerRichContentSources } from "../../../src/composition/runtime/runtimePorts.ts";
import {
  AuthOrchestrationOperateScope,
  AuthTerminalOperateScope,
  AuthOrchestrationReadScope,
  ExecutionCallerContext,
} from "@exodus/contracts/access";
import { RichActionId, RichComponentId, RichViewId } from "@exodus/contracts/content";
import {
  EntityVersion,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import {
  WorkflowPlanProposalToolName,
  type WorkflowDefinitionFiles,
  type WorkflowPlan,
} from "@exodus/contracts/workflow";
import { SourceRevisionRef } from "@exodus/contracts/source";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { WorkflowDefinitions } from "../../../src/workflow/run/WorkflowRuntime.ts";
import {
  proposeWorkflowPlan,
  readWorkflowPlanProposal,
  confirmWorkflowPlanProposal,
  rejectWorkflowPlanProposal,
} from "../../../src/workflow/run/workflowPlanProposal.ts";
import { ProviderRegistry } from "../../../src/execution/provider/registry/ProviderRegistry.ts";
import {
  McpInvocationContext,
  type McpCapability,
} from "../../../src/protocol/command/McpInvocationContext.ts";
import { canonicalJsonDigest } from "../../../src/protocol/command/UnifiedCommandReceiptStore.ts";
import * as HumanPrincipal from "../../../src/access/session/HumanPrincipal.ts";
import { PersonaDocuments } from "../../../src/bot/persona/storage/PersonaDocuments.ts";
import { runMigrations } from "../../../src/composition/startup/migrations/Migrations.ts";
import {
  ExodusUiToolName,
  RichContentService,
} from "../../../src/content/rich/richContentService.ts";
import { formatRichViewWriteFailure } from "../../../src/content/rich/richContentValidation.ts";
import { noPersonaVersions } from "../../../src/execution/context/stableContext.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";
import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerWithManagedFolders,
  mainCaller,
  otherBotId,
  otherCaller,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  roomId,
  seedOtherBot,
} from "../../access/session/Authorization.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";

const timestamp = "2026-11-26T00:00:00.000Z";
const decodeSourceRevisionRef = Schema.decodeUnknownSync(SourceRevisionRef);
const scratchProjectId = ProjectId.make("project:scratch");

const modelSelection = {
  instanceId: ProviderInstanceId.make("pi"),
  model: "local/fixture",
  effort: "high",
} as const;

const dbServiceLayer = RichContentService.layer.pipe(
  Layer.provide(layerRichContentSources),
  Layer.provideMerge(
    layerWithManagedFolders(
      Layer.mock(ManagedProjectFolders)({
        namedProjectsRoot: "/fixture",
      }),
    ),
  ),
);

const humanRead = HumanPrincipal.verifyHumanReadPrincipal({
  sessionId: "sess-rich-read",
  subject: "human",
  scopes: [AuthOrchestrationReadScope],
})!;

const humanOperate = HumanPrincipal.verifyHumanOperatePrincipal({
  sessionId: "sess-rich-op",
  subject: "human",
  scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope],
})!;

const seedRichExecution = Effect.fn("RichContentTest.seedExecution")(function* (
  caller: ExecutionCallerContext = mainCaller,
  proposalTool = false,
) {
  const runId = RunId.make(`run:${caller.threadId}`);
  yield* seedExecutionRun({
    caller,
    runId,
    ordinal: 1,
    cwd: "/fixture",
    modelSelection,
    allowedToolIds: [ExodusUiToolName, ...(proposalTool ? [WorkflowPlanProposalToolName] : [])],
  }).pipe(
    Effect.provide(
      Layer.mock(PersonaDocuments)({
        resolveVersionRefs: () => Effect.succeed(noPersonaVersions),
      }),
    ),
  );
  if (caller.projectId === null) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`UPDATE exodus_threads
      SET payload_json = json_set(payload_json, '$.projectId', ${scratchProjectId}) WHERE thread_id = ${caller.threadId}`;
  }
  return {
    threadId: caller.threadId,
    providerInstanceId: modelSelection.instanceId,
    execution: { runId, bindingId: caller.bindingId, bindingGeneration: caller.generation },
  };
});

const seedMainActor = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* runMigrations();
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* sql`
    INSERT INTO exodus_execution_bindings (
      binding_id, conversation_id, bot_id, kind, generation, project_id,
      cwd, thread_id, status, version, created_at, updated_at
    ) VALUES (
      ${mainCaller.bindingId}, ${mainCaller.conversationId}, ${botId}, 'bot_main', 1, ${projectA},
      '/repo/project-a', ${mainCaller.threadId}, 'valid', 1, ${timestamp}, ${timestamp}
    )
  `;
  yield* grantProject("grant-a", { projectId: projectA });
});

const seedProjectSource = Effect.fn("RichContentTest.seedProjectSource")(function* (
  sourceId: SourceId,
  projectId: ProjectId,
  relativePath = "docs/guide.md",
) {
  const sql = yield* SqlClient.SqlClient;
  const metadataJson = JSON.stringify({
    resourceKind: "text",
    mimeType: "text/markdown",
    byteSize: 256,
    location: { kind: "project_relative", projectId, relativePath },
  });
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, revision, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      digest, author_kind, author_bot_id, metadata_json, publication_status, created_at
    ) VALUES (
      ${sourceId}, 1, 'project', ${projectId}, 'project_file', ${projectId}, ${relativePath},
      ${`digest:${sourceId}`}, 'user', NULL, ${metadataJson}, 'committed', ${timestamp}
    )
  `;
});

it.effect(
  "persists AST nodes with degraded siblings, strips untrusted artifact metadata, and replays cleanly",
  () =>
    Effect.gen(function* () {
      yield* seedMainActor;
      const cred = yield* seedRichExecution(mainCaller);
      const artSourceId = SourceId.make("src:project-art");
      yield* seedProjectSource(artSourceId, projectA, "docs/spec.md");

      const service = yield* RichContentService;
      const viewId = RichViewId.make("view-ast-1");
      const created = yield* service.createView({
        viewId,
        credential: cred,
        title: "AST Overview",
        state: { tab: "one" },
        nodes: [
          [
            "stack",
            { id: "root", dir: "v" },
            ["text", { id: "t-ok", text: "Healthy telemetry" }],
            ["bad_primitive", { id: "t-bad" }],
            [
              "artifact",
              {
                id: "art-1",
                sourceRef: decodeSourceRevisionRef({ sourceId: artSourceId, revision: 1 }),
                title: "Spec",
                metadata: {
                  resourceKind: "text",
                  mimeType: "text/plain",
                  byteSize: 999999,
                  location: {
                    kind: "project_relative",
                    projectId: projectB,
                    relativePath: "evil/spoofed.md",
                  },
                },
              },
            ],
          ],
        ],
      });

      expect(created.degradedComponentIds).toEqual([RichComponentId.make("t-bad")]);
      const replayed = yield* service.replayView({ viewId, caller: mainCaller });
      expect(replayed.kind).toBe("ready");
      if (replayed.kind !== "ready") return;
      const stackChildren = replayed.view.nodes[0]!.slice(2);
      expect(stackChildren[0]).toMatchObject(["text", { id: "t-ok" }]);
      expect(stackChildren[1]).toMatchObject([
        "degraded",
        { id: "t-bad", reason: "unsupported_primitive" },
      ]);
      expect(stackChildren[2]).toMatchObject([
        "artifact",
        {
          id: "art-1",
          metadata: {
            location: {
              kind: "project_relative",
              projectId: projectA,
              relativePath: "docs/spec.md",
            },
          },
        },
      ]);
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect("keeps independent concurrent saves and clears the last save marker", () =>
  Effect.gen(function* () {
    yield* seedMainActor;
    const service = yield* RichContentService;
    const viewId = RichViewId.make("view-save");
    yield* service.createView({
      viewId,
      author: { kind: "system", originBindingId: null },
      conversationId: mainCaller.conversationId,
      nodes: [["text", { id: "note", text: "Save me" }]],
    });
    const target = { viewId, principal: humanOperate };
    const results = yield* Effect.all(
      [
        service.saveView({ ...target, savedName: "  Checklist  " }),
        service.saveView({ ...target, pinned: true }),
        service.saveView({ ...target, reusable: true }),
      ],
      { concurrency: "unbounded" },
    );
    expect(results.map((result) => result.kind)).toEqual(["saved", "saved", "saved"]);
    expect(yield* service.replayView(target)).toMatchObject({
      kind: "ready",
      view: { savedName: "Checklist", pinned: true, reusable: true, savedAt: expect.any(String) },
    });
    expect(yield* service.saveView({ ...target, savedName: null })).toMatchObject({
      kind: "saved",
      view: { savedName: null, pinned: true, reusable: true, savedAt: expect.any(String) },
    });
    expect(yield* service.saveView({ ...target, pinned: false, reusable: false })).toMatchObject({
      kind: "saved",
      view: { savedName: null, pinned: false, reusable: false, savedAt: null },
    });
  }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect("replays submitted fields from the committed revision until access is revoked", () =>
  Effect.gen(function* () {
    yield* seedMainActor;
    const credential = yield* seedRichExecution(mainCaller);
    const service = yield* RichContentService;
    const viewId = RichViewId.make("view-history");
    const state = { first: "A", second: "B" };
    const buttons = (key: string) =>
      ["submit", "continue"].map((actionKind) => [
        "button",
        { id: actionKind, label: actionKind, action: ["@Submit", { include: [key], actionKind }] },
      ]);
    yield* service.createView({ viewId, credential, state, nodes: buttons("first") });
    for (const actionKind of ["submit", "continue"]) {
      const receipt = yield* service.submitAction({
        caller: mainCaller,
        principal: humanOperate,
        envelope: {
          channel: "server",
          actionId: RichActionId.make("action-" + actionKind),
          viewId,
          sourceVersion: EntityVersion.make(1),
          componentId: RichComponentId.make(actionKind),
          actionKind,
          payload: { values: state },
        },
      });
      expect(receipt.submittedValues).toEqual({ first: "A" });
    }
    yield* service.reviseView({
      viewId,
      expectedVersion: EntityVersion.make(1),
      state,
      nodes: buttons("second"),
    });
    const query = { conversationId: mainCaller.conversationId, caller: mainCaller };
    const history = yield* service.listViews(query);
    expect(history.views[0]?.sourceVersion).toBe(2);
    expect(history.actionReceipts).toHaveLength(2);
    for (const receipt of history.actionReceipts) {
      expect(receipt.sourceVersion).toBe(1);
      expect(receipt.submittedValues).toEqual({ first: "A" });
      if (receipt.actionKind === "continue") expect(receipt.continuationDispatch).toBe("not_sent");
    }
    expect(yield* service.invalidateView(viewId)).toBe(true);
    expect(
      yield* service.reviseView({
        viewId,
        expectedVersion: EntityVersion.make(2),
        state,
        nodes: buttons("second"),
      }),
    ).toBeUndefined();
    const retired = yield* service.listViews(query);
    expect(retired.views).toMatchObject([{ viewId, status: "invalidated", nodes: [] }]);
    expect(retired.actionReceipts).toEqual(history.actionReceipts);

    yield* revokeProject("revoke-main", { botId, projectId: projectA });
    const revoked = yield* service.listViews(query);
    expect(revoked.views).toMatchObject([{ viewId, status: "invalidated", nodes: [] }]);
    expect(revoked.actionReceipts).toEqual([]);
  }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect("rejects concurrent rich view revisions based on the same source version", () =>
  Effect.gen(function* () {
    yield* seedMainActor;
    const service = yield* RichContentService;
    const viewId = RichViewId.make("view-concurrent-revisions");
    const created = yield* service.createView({
      viewId,
      author: { kind: "system", originBindingId: null },
      conversationId: mainCaller.conversationId,
      nodes: [["text", { id: "original", text: "Original" }]],
    });
    const expectedVersion = created.view.sourceVersion;
    const revisions = yield* Effect.all(
      [
        service.reviseView({
          viewId,
          expectedVersion,
          title: "First revision",
          nodes: [["text", { id: "first", text: "First" }]],
        }),
        service.reviseView({
          viewId,
          expectedVersion,
          title: "Second revision",
          nodes: [["text", { id: "second", text: "Second" }]],
        }),
      ],
      { concurrency: "unbounded" },
    );

    expect(revisions.filter((revision) => revision !== undefined)).toHaveLength(1);
    expect(revisions.filter((revision) => revision === undefined)).toHaveLength(1);
    const final = yield* service.replayView({ viewId, caller: mainCaller });
    expect(final.kind).toBe("ready");
    if (final.kind !== "ready") return;
    expect(final.view.sourceVersion).toBe(2);
    expect(["First revision", "Second revision"]).toContain(final.view.title);
    expect(final.view.nodes[0]?.[1]).toMatchObject({
      id: final.view.title === "First revision" ? "first" : "second",
    });
  }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "enforces live cross-session SourceAuthorization and caller grants on saved/pinned/reusable views",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* seedOtherBot();

      // Ensure otherBot has projectB only, NOT projectA.
      yield* grantProject("grant-b-only", { botId: otherBotId, projectId: projectB });

      const srcA = SourceId.make("src:project-a-secret");
      yield* seedProjectSource(srcA, projectA, "secrets/audit.md");

      const credA = yield* seedRichExecution(mainCaller);
      const credB = yield* seedRichExecution(otherCaller);
      const service = yield* RichContentService;

      const privateViewId = RichViewId.make("view-private-a");
      yield* service.createView({
        viewId: privateViewId,
        credential: credA,
        title: "Private Audit",
        state: { decision: "ok" },
        nodes: [
          [
            "excerpt",
            {
              id: "ex-a",
              sourceRef: decodeSourceRevisionRef({ sourceId: srcA, revision: 1 }),
              author: { kind: "user" },
              snippet: "Secret Project A text",
            },
          ],
          [
            "choice",
            {
              id: "ch-a",
              bind: "decision",
              mode: "single",
              options: [{ optionId: "ok", label: "Approve" }],
            },
          ],
          [
            "button",
            {
              id: "btn-a",
              label: "Submit",
              action: ["@Submit", { include: ["decision"], actionKind: "submit" }],
            },
          ],
        ],
      });

      // 1. Non-reusable view CANNOT be replayed or submitted from Session B.
      expect(
        yield* service.replayView({
          viewId: privateViewId,
          conversationId: otherCaller.conversationId,
          caller: otherCaller,
        }),
      ).toEqual({
        kind: "invalidated",
        viewId: privateViewId,
        reason: "binding_invalidated",
      });

      const nonReusableSubmitErr = yield* Effect.flip(
        service.submitAction({
          caller: otherCaller,
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-cross-1"),
            viewId: privateViewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("btn-a"),
            actionKind: "submit",
            payload: { values: { decision: "ok" }, include: ["decision"] },
            conversationId: otherCaller.conversationId,
          },
        }),
      );
      expect(nonReusableSubmitErr).toMatchObject({
        _tag: "permission_denied",
        reason: "cross_conversation_denied",
      });

      // 2. Save, name, pin, and mark reusable in Session A.
      const saved = yield* service.saveView({
        viewId: privateViewId,
        savedName: "Audit Checklist",
        pinned: true,
        reusable: true,
        caller: mainCaller,
      });
      expect(saved).toMatchObject({
        kind: "saved",
        view: { viewId: privateViewId, savedName: "Audit Checklist", pinned: true, reusable: true },
      });

      // 3. CRITICAL SECURITY BOUNDARY: Replaying or acting in Session B (otherBotId without projectA grant)
      // MUST evaluate Session B's live grants, NEVER inherit Session A's grant!
      const crossReplayDenied = yield* service.replayView({
        viewId: privateViewId,
        conversationId: otherCaller.conversationId,
        caller: otherCaller,
      });
      expect(crossReplayDenied).toEqual({
        kind: "invalidated",
        viewId: privateViewId,
        reason: "project_grant_revoked",
      });

      // Reusable system view without view-level projectId still redacts unauthorized project-A excerpts in-place!
      const reusableMixedId = RichViewId.make("view-mixed-reusable");
      yield* service.createView({
        viewId: reusableMixedId,
        author: { kind: "system", originBindingId: null },
        conversationId: mainCaller.conversationId,
        reusable: true,
        nodes: [
          [
            "excerpt",
            {
              id: "ex-mixed",
              sourceRef: decodeSourceRevisionRef({ sourceId: srcA, revision: 1 }),
              author: { kind: "user" },
              snippet: "Secret Project A text",
            },
          ],
          ["text", { id: "txt-public", text: "Public summary" }],
        ],
      });
      const crossMixedDenied = yield* service.replayView({
        viewId: reusableMixedId,
        conversationId: otherCaller.conversationId,
        caller: otherCaller,
      });
      expect(crossMixedDenied.kind).toBe("ready");
      if (crossMixedDenied.kind === "ready") {
        expect(crossMixedDenied.view.nodes[0]).toMatchObject([
          "invalidated",
          { id: "ex-mixed", originalKind: "excerpt", reason: "unauthorized" },
        ]);
        expect(JSON.stringify(crossMixedDenied.view.nodes)).not.toContain("Secret Project A text");
      }

      // Even Human UI replay inside Conversation B checks Conversation B's live binding/grants!
      const crossHumanConvB = yield* service.replayView({
        viewId: privateViewId,
        conversationId: otherCaller.conversationId,
        principal: humanRead,
      });
      expect(crossHumanConvB.kind).toBe("invalidated");

      // Cross-session @Submit from Session B MUST fail permission_denied!
      const deniedCrossSubmit = yield* Effect.flip(
        service.submitAction({
          caller: otherCaller,
          envelope: {
            channel: "server",
            actionId: RichActionId.make("act-cross-2"),
            viewId: privateViewId,
            sourceVersion: EntityVersion.make(1),
            componentId: RichComponentId.make("btn-a"),
            actionKind: "submit",
            payload: { values: { decision: "ok" }, include: ["decision"] },
            conversationId: otherCaller.conversationId,
          },
        }),
      );
      expect(deniedCrossSubmit._tag).toBe("permission_denied");

      // 4. Granting projectA to otherBotId allows live cross-session replay, reuseView, and @Submit.
      yield* grantProject("grant-other-a", { botId: otherBotId, projectId: projectA });
      // Update credB's binding projectId to projectA to align view project scope or replay cleanly:
      yield* sql`UPDATE exodus_execution_bindings SET project_id = ${projectA} WHERE binding_id = ${otherCaller.bindingId}`;
      const updatedCredB = { ...otherCaller, projectId: projectA };

      const crossReplayAllowed = yield* service.replayView({
        viewId: privateViewId,
        conversationId: otherCaller.conversationId,
        caller: updatedCredB,
      });
      expect(crossReplayAllowed.kind).toBe("ready");
      if (crossReplayAllowed.kind === "ready") {
        expect(crossReplayAllowed.view.nodes[0]).toMatchObject([
          "excerpt",
          { id: "ex-a", snippet: "Secret Project A text" },
        ]);
      }

      // Turning off reuse would invalidate the target session. Rejection must leave A intact.
      const rejected = yield* service.saveView({
        viewId: privateViewId,
        caller: updatedCredB,
        reusable: false,
        savedName: null,
      });
      expect(rejected.kind).toBe("rejected");
      expect(
        yield* service.replayView({ viewId: privateViewId, caller: mainCaller }),
      ).toMatchObject({
        kind: "ready",
        view: { savedName: "Audit Checklist", reusable: true },
      });

      const reused = yield* service.reuseView({
        sourceViewId: privateViewId,
        conversationId: otherCaller.conversationId,
        savedName: "Reused in B",
        pinned: true,
        caller: updatedCredB,
      });
      expect(reused.kind).toBe("saved");
      if (reused.kind !== "saved") return;
      expect(reused.view.conversationId).toBe(otherCaller.conversationId);
      expect(reused.view.nodes[0]).toMatchObject(["excerpt", { id: "ex-a" }]);

      // 5. Revoking projectA from otherBotId immediately denies access in Session B while Session A remains unaffected!
      yield* revokeProject("revoke-other-a", { botId: otherBotId, projectId: projectA });
      const postRevokeReused = yield* service.replayView({
        viewId: reused.view.viewId,
        caller: updatedCredB,
      });
      expect(postRevokeReused).toEqual({
        kind: "invalidated",
        viewId: reused.view.viewId,
        reason: "project_grant_revoked",
      });

      const savedInB = yield* service.listSavedViews({
        conversationId: otherCaller.conversationId,
        scope: "conversation",
        caller: updatedCredB,
      });
      expect(savedInB.views).toEqual([]);

      // Sanity: Session A still works with its own active grant and credB variable used cleanly.
      expect(credB.threadId).toBe(otherCaller.threadId);
      expect((yield* service.replayView({ viewId: privateViewId, caller: mainCaller })).kind).toBe(
        "ready",
      );
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "enforces Room membership, excerpt navigation resolution, and cleanup on bot deletion",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* seedMainActor;
      yield* seedOtherBot();
      yield* grantProject("grant-other-room", { botId: otherBotId, projectId: projectA });
      yield* insertConversation(roomCaller.conversationId, "room", null, roomId);
      yield* sql`
      INSERT INTO exodus_rooms (
        room_id, conversation_id, name, coordinator_bot_id, project_id, next_seq, revision, created_at, updated_at
      ) VALUES (${roomId}, ${roomCaller.conversationId}, 'Room', ${otherBotId}, ${projectA}, 1, 1, ${timestamp}, ${timestamp})
    `;
      yield* sql`
      INSERT INTO exodus_execution_bindings (
        binding_id, conversation_id, bot_id, kind, generation, project_id,
        cwd, thread_id, status, version, created_at, updated_at
      ) VALUES (
        ${roomCaller.bindingId}, ${roomCaller.conversationId}, ${botId}, 'room_member', 1, ${projectA},
        '/repo/project-a', ${roomCaller.threadId}, 'valid', 1, ${timestamp}, ${timestamp}
      )
    `;
      yield* sql`
      INSERT INTO exodus_room_members (room_id, bot_id, status, revision, joined_at, removed_at, updated_at)
      VALUES (${roomId}, ${otherBotId}, 'active', 1, ${timestamp}, NULL, ${timestamp}),
             (${roomId}, ${botId}, 'active', 1, ${timestamp}, NULL, ${timestamp})
    `;

      const srcId = SourceId.make("src:room-msg");
      yield* sql`
      INSERT INTO exodus_source_refs (
        source_id, revision, owner_kind, owner_id, native_kind, native_scope_id, native_id,
        digest, author_kind, author_bot_id, metadata_json, publication_status, created_at
      ) VALUES (
        ${srcId}, 1, 'project', ${projectA}, 'thread_message', ${mainCaller.threadId}, 'msg-1',
        'room-msg-digest', 'user', NULL, NULL, 'committed', ${timestamp}
      )
    `;

      const credRoom = yield* seedRichExecution(roomCaller);
      const service = yield* RichContentService;
      const roomViewId = RichViewId.make("view-room-1");
      yield* service.createView({
        viewId: roomViewId,
        credential: credRoom,
        nodes: [
          [
            "excerpt",
            {
              id: "ex-room",
              sourceRef: decodeSourceRevisionRef({ sourceId: srcId, revision: 1 }),
              author: { kind: "user" },
              snippet: "Room cited decision.",
            },
          ],
        ],
      });

      const replayOk = yield* service.replayView({
        viewId: roomViewId,
        excerptComponentId: RichComponentId.make("ex-room"),
        principal: humanRead,
      });
      expect(replayOk.kind).toBe("ready");

      // Removing room membership denies subsequent replay.
      yield* sql`
      UPDATE exodus_room_members
      SET status = 'removed', revision = 2, removed_at = ${timestamp}, updated_at = ${timestamp}
      WHERE room_id = ${roomId} AND bot_id = ${botId}
    `;
      expect(yield* service.replayView({ viewId: roomViewId, caller: roomCaller })).toEqual({
        kind: "invalidated",
        viewId: roomViewId,
        reason: "room_membership_denied",
      });

      // Bot cleanup deletes private views, keeps room views intact.
      const privViewId = RichViewId.make("view-private-cleanup");
      const credMain = yield* seedRichExecution(mainCaller);
      yield* service.createView({
        viewId: privViewId,
        credential: credMain,
        nodes: [["text", { id: "t1", text: "Private note" }]],
      });
      const cleaned = yield* service.cleanupForBot(botId);
      expect(cleaned.deletedViewCount).toBe(1);
      expect(yield* service.replayView({ viewId: privViewId })).toEqual({
        kind: "not_found",
        viewId: privViewId,
      });
      expect(
        (yield* service.listConversationViews(roomCaller.conversationId, undefined, {
          principal: humanOperate,
        })).length,
      ).toBe(1);

      expect(formatRichViewWriteFailure([["table", {}]], "no_renderable_component")).toContain(
        "table",
      );
    }).pipe(Effect.provide(dbServiceLayer)),
);

it.effect(
  "binds a Main proposal to its admitted receipt and accepts only one verified human decision",
  () =>
    Effect.gen(function* () {
      yield* seedMainActor;
      const credential = yield* seedRichExecution(mainCaller, true);
      const rich = yield* RichContentService;
      const human = HumanPrincipal.verifyHumanOperatePrincipal({
        sessionId: "verified-plan-human",
        subject: "human",
        scopes: [
          AuthOrchestrationReadScope,
          AuthOrchestrationOperateScope,
          AuthTerminalOperateScope,
        ],
      })!;
      let files: WorkflowDefinitionFiles = {
        directory: "/fixture/workflows",
        single: false,
        files: [],
        problems: [],
        revision: 0,
        problem: null,
      };
      let writes = 0;
      const defs = Layer.mock(WorkflowDefinitions)({
        read: Effect.sync(() => files),
        registerPlan: (plan) =>
          Effect.sync(() => {
            const name = `${plan.name}.${plan.version}.flow.json`;
            const exists = files.files.some((file) => file.name === name);
            if (!exists) {
              writes++;
              files = {
                ...files,
                files: [
                  ...files.files,
                  {
                    name,
                    source: JSON.stringify(plan),
                    workflows: [`${plan.name}@${plan.version}`],
                    problems: [],
                  },
                ],
              };
            }
            return {
              workflow: plan.name,
              version: plan.version,
              planDigest: canonicalJsonDigest(plan),
              registered: true,
              changed: !exists,
              problems: [],
            };
          }),
      });
      yield* Effect.gen(function* () {
        const proposalPlan: WorkflowPlan = {
          name: "new-plan",
          version: 1,
          botId: null,
          nodes: [{ id: "out", kind: "output", parameter: "", inputs: [] }],
        };
        const propose = (
          plan: WorkflowPlan,
          toolCallId: string,
          executionKind: "bot_main" | "ephemeral_worker" = "bot_main",
        ) =>
          proposeWorkflowPlan({ plan }).pipe(
            Effect.provideService(McpInvocationContext, {
              environmentId: EnvironmentId.make("workflow-test"),
              capabilities: new Set<McpCapability>(),
              issuedAt: 0,
              requestNamespace: "workflow-test",
              thread: { ...credential, providerSessionId: "pi-session" },
              client: undefined,
              executionKind,
              executionToolIds: new Set([WorkflowPlanProposalToolName, ExodusUiToolName]),
              toolCallId,
            }),
          );
        expect(
          (yield* Effect.exit(propose(proposalPlan, "call-worker", "ephemeral_worker")))._tag,
        ).toBe("Failure");
        const proposed = yield* propose(proposalPlan, "call-approve");
        expect((yield* propose(proposalPlan, "call-approve")).ref).toEqual(proposed.ref);
        expect(writes).toBe(0);
        expect(yield* readWorkflowPlanProposal(proposed.ref, human)).toMatchObject({
          plan: proposalPlan,
          decision: "pending",
          registered: false,
        });
        // Copying marker state into another view cannot manufacture the receipt identity.
        const original = yield* rich.replayView({ viewId: proposed.ref.viewId, principal: human });
        if (original.kind !== "ready") return yield* Effect.die("Expected proposal view");
        const forged = yield* rich.createView({
          credential,
          title: "Forged",
          state: original.view.state,
          nodes: [["text", { id: "fake", text: "Not the real proposal" }]],
        });
        expect(
          (yield* Effect.exit(
            readWorkflowPlanProposal({ ...proposed.ref, viewId: forged.view.viewId }, human),
          ))._tag,
        ).toBe("Failure");
        expect(
          (yield* Effect.exit(
            confirmWorkflowPlanProposal(
              {
                ...proposed.ref,
                sourceVersion: EntityVersion.make(proposed.ref.sourceVersion + 1),
              },
              human,
            ),
          ))._tag,
        ).toBe("Failure");
        expect(
          (yield* Effect.exit(confirmWorkflowPlanProposal(proposed.ref, humanOperate)))._tag,
        ).toBe("Failure");
        expect(writes).toBe(0);
        const result = yield* confirmWorkflowPlanProposal(proposed.ref, human);
        expect(result).toMatchObject({ registered: true, changed: true, workflow: "new-plan" });
        expect(yield* readWorkflowPlanProposal(proposed.ref, human)).toMatchObject({
          decision: "approved",
          registered: true,
        });
        expect(yield* confirmWorkflowPlanProposal(proposed.ref, human)).toMatchObject({
          registered: true,
          changed: false,
        });
        expect((yield* Effect.exit(rejectWorkflowPlanProposal(proposed.ref, human)))._tag).toBe(
          "Failure",
        );
        expect(writes).toBe(1);
        const declined = yield* propose({ ...proposalPlan, name: "declined" }, "call-decline");
        expect(yield* rejectWorkflowPlanProposal(declined.ref, human)).toMatchObject({
          decision: "rejected",
          registered: false,
        });
        expect((yield* Effect.exit(confirmWorkflowPlanProposal(declined.ref, human)))._tag).toBe(
          "Failure",
        );
        expect(writes).toBe(1);

        const workerPlan: WorkflowPlan = {
          name: "bound-plan",
          version: 1,
          botId: mainCaller.botId,
          nodes: [
            {
              id: "worker",
              kind: "worker",
              parameter: "Analyze the assigned project.",
              inputs: [],
            },
            {
              id: "out",
              kind: "output",
              parameter: "",
              inputs: [{ from: "worker", when: "always" }],
            },
          ],
        };
        const scoped = yield* propose(workerPlan, "call-scoped");
        const review = yield* readWorkflowPlanProposal(scoped.ref, human);
        expect(review.plan).toEqual({ ...workerPlan, projectId: projectA });
        expect(review.planDigest).toBe(canonicalJsonDigest(review.plan));
        expect(yield* confirmWorkflowPlanProposal(scoped.ref, human)).toMatchObject({
          registered: true,
          changed: true,
        });
        expect(writes).toBe(2);
        const personal = yield* propose(
          { ...workerPlan, name: "personal-plan", projectId: null },
          "call-personal",
        );
        expect((yield* readWorkflowPlanProposal(personal.ref, human)).plan.projectId).toBeNull();
        expect(
          (yield* Effect.exit(
            propose({ ...workerPlan, projectId: projectB }, "call-wrong-project"),
          ))._tag,
        ).toBe("Failure");
        const pending = yield* propose(
          { ...workerPlan, name: "pending-project-plan" },
          "call-after-revoke",
        );
        yield* revokeProject("revoke-before-plan-confirm");
        expect((yield* Effect.exit(confirmWorkflowPlanProposal(pending.ref, human)))._tag).toBe(
          "Failure",
        );
        expect(writes).toBe(2);
      }).pipe(Effect.provide(Layer.merge(defs, Layer.mock(ProviderRegistry)({}))));
    }).pipe(Effect.provide(dbServiceLayer)),
);
