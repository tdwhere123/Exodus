import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  SegmentSwitchResult,
  type SegmentCommand,
  type SegmentSwitchSuccess,
} from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  EntityVersion,
  MessageId,
  RequestId,
  SourceId,
  type BotId,
  type ProjectId,
  type ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { MatterDraft } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import {
  botId,
  grantProject,
  insertBot,
  insertConversation,
  layerWithManagedFolders,
  mainCaller,
  operatorPrincipal,
  otherBotId,
  otherThreadId,
  projectA,
  projectB,
  revokeProject,
  roomCaller,
  seedOtherBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import { findMainContextByTopicInTx } from "../../../src/conversation/main/mainContext.ts";
import { readCurrentMainBindingInTx } from "../../../src/conversation/main/mainStore.ts";
import { makeSegmentDispatch } from "../../../src/conversation/segment/segmentService.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  mainMessageDigest,
  publishMainUserMessage,
} from "../../../src/source/reader/mainMessageSources.ts";
import { changeMatter } from "../../../src/work/matter/matters.ts";
import { canonicalLocalWorkLocation } from "../../../src/workspace/location/workLocationPolicy.ts";
import { ManagedProjectFolders } from "../../../src/workspace/project/store/ManagedProjectFolders.ts";

type SegmentTestCommandTag = SegmentCommand["command"];

const decodeSwitch = Schema.decodeUnknownSync(SegmentSwitchResult);
const T0 = "2026-12-30T00:00:00.000Z";
const T1 = "2026-12-30T00:01:00.000Z";

const scratchFolders = Layer.effect(
  ManagedProjectFolders,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs
      .makeTempDirectoryScoped({ prefix: "main-context-topic-" })
      .pipe(Effect.orDie);
    return ManagedProjectFolders.of({
      ensureScratchRoot: Effect.succeed("/tmp/scratch"),
      folderForThread: Effect.fn("MainContextTopic.folderForThread")(function* ({ threadId }) {
        const path = `${root}/${threadId}`;
        yield* fs.makeDirectory(path).pipe(Effect.orDie);
        return Option.some(path);
      }),
      namedProjectsRoot: root,
      scratchRoot: Effect.succeedSome(root),
      createNamedProject: () => Effect.die("Unexpected project creation"),
    });
  }),
).pipe(Layer.provide(NodeServices.layer));

const runtime = Layer.merge(layerWithManagedFolders(scratchFolders), scratchFolders).pipe(
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "main-context-topic-state-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const draft = (title: string): MatterDraft => ({
  text: {
    title,
    goal: "Keep topic resolution aligned with Main scope semantics.",
    decisions: "Never scan private matter draft titles.",
    progress: "In progress",
    next: "Continue when uniquely identified.",
    questions: [],
  },
  sources: [],
  documentIds: [],
});

const requireSwitched = (
  receipt: {
    readonly outcome:
      | { readonly kind: "success"; readonly value: unknown }
      | { readonly kind: "error"; readonly error: unknown };
  },
  label: string,
): SegmentSwitchSuccess => {
  if (receipt.outcome.kind !== "success") {
    throw new Error(`${label}: ${JSON.stringify(receipt.outcome)}`);
  }
  const value = decodeSwitch(receipt.outcome.value);
  if (value.kind !== "switched") {
    throw new Error(`${label}: ${JSON.stringify(value)}`);
  }
  return value;
};

const addUserMessage = Effect.fn("MainContextTopic.addUserMessage")(function* (input: {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly text: string;
  readonly authorBotId?: BotId;
  readonly role?: "user" | "assistant";
  readonly publicationStatus?: "committed" | "interrupted";
}) {
  const sql = yield* SqlClient.SqlClient;
  const messageId = MessageId.make(input.id);
  const role = input.role ?? "user";
  const ownerBotId = input.authorBotId ?? botId;
  yield* sql`
    INSERT INTO exodus_messages (
      message_id, thread_id, role, streaming, created_at, updated_at, payload_json
    ) VALUES (
      ${messageId}, ${input.threadId}, ${role}, 0, ${T0}, ${T0},
      ${JSON.stringify({ id: messageId, threadId: input.threadId, role, text: input.text })}
    )
  `;
  if (role === "user" && (input.publicationStatus ?? "committed") === "committed") {
    yield* publishMainUserMessage({
      botId: ownerBotId,
      projectId: input.projectId,
      threadId: input.threadId,
      messageId,
      text: input.text,
      createdAt: T0,
    });
    return;
  }
  const sourceId = SourceId.make(`main-message:${messageId}`);
  const ownerKind = input.projectId === null ? "bot_private" : "project";
  const ownerId = input.projectId === null ? ownerBotId : input.projectId;
  const authorKind = role === "assistant" ? "bot" : "user";
  yield* sql`
    INSERT INTO exodus_source_refs (
      source_id, owner_kind, owner_id, native_kind, native_scope_id, native_id,
      author_kind, author_bot_id, revision, digest, publication_status, created_at
    ) VALUES (
      ${sourceId}, ${ownerKind}, ${ownerId}, 'thread_message', ${input.threadId}, ${messageId},
      ${authorKind}, ${authorKind === "bot" ? ownerBotId : null}, 1,
      ${mainMessageDigest(input.text)}, ${input.publicationStatus ?? "committed"}, ${T0}
    )
  `;
});

const prepareHarness = Effect.fn("MainContextTopic.prepare")(function* (
  initialLocation: ProjectId | null,
) {
  const sql = yield* SqlClient.SqlClient;
  const fs = yield* FileSystem.FileSystem;
  const cwdA = yield* fs.makeTempDirectoryScoped({ prefix: "topic-proj-a-" });
  const cwdB = yield* fs.makeTempDirectoryScoped({ prefix: "topic-proj-b-" });
  yield* insertBot(botId);
  yield* insertConversation(mainCaller.conversationId, "main", botId, null);
  yield* sql`
    INSERT INTO exodus_projects (project_id, title, workspace_root, scripts_json, created_at, updated_at)
    VALUES
      (${projectA}, 'Project A', ${cwdA}, '[]', ${T0}, ${T0}),
      (${projectB}, 'Project B', ${cwdB}, '[]', ${T0}, ${T0})
  `;
  yield* grantProject("grant-a", { projectId: projectA });
  yield* grantProject("grant-b", { projectId: projectB });

  let reqSeq = 0;
  let pointerVersion: number | null = null;
  const rawDispatch = yield* makeSegmentDispatch();

  const sendSegment = Effect.fn("MainContextTopic.sendSegment")(function* <
    K extends SegmentTestCommandTag,
  >(command: K, payload: CommandEnvelope<K>["payload"], label: string) {
    reqSeq += 1;
    const receipt = yield* rawDispatch(
      {
        requestId: RequestId.make(`seg-${reqSeq}`),
        expectedVersion: pointerVersion === null ? null : EntityVersion.make(pointerVersion),
        command,
        payload,
      } as CommandEnvelope<K>,
      { principal: operatorPrincipal },
    );
    const switched = requireSwitched(receipt, label);
    pointerVersion = switched.binding.version;
    return switched;
  });

  const makeMatter = (id: string, title: string) =>
    changeMatter(operatorPrincipal, {
      action: "organize",
      requestId: RequestId.make(`organize-${id}`),
      draft: draft(title),
    });

  const switchProject = (projectId: ProjectId | null, matterId?: string | null) =>
    sendSegment(
      "segment.switchProject",
      { botId, projectId, ...(matterId === undefined ? {} : { matterId }) },
      `switch(${projectId ?? "scratch"},${matterId === undefined ? "keep" : (matterId ?? "daily")})`,
    );

  const openNew = (projectId: ProjectId | null) =>
    sendSegment("segment.openNew", { botId, projectId }, `openNew(${projectId ?? "scratch"})`);

  const current = Effect.fn("MainContextTopic.current")(function* () {
    const row = yield* readCurrentMainBindingInTx(mainCaller.conversationId);
    assert.isDefined(row);
    return row;
  });

  const initial = yield* switchProject(initialLocation);
  return {
    sql,
    fs,
    cwdA,
    cwdB,
    initial,
    makeMatter,
    switchProject,
    openNew,
    current,
  };
});

it.effect.each([null, projectA])(
  "resolves the latest segment in the same matter scope when only B1 or both B1 and B2 mention the topic at %s",
  (location) =>
    Effect.gen(function* () {
      const { sql, fs, cwdA, makeMatter, switchProject, openNew, current } =
        yield* prepareHarness(location);
      const matterA = yield* makeMatter("a", "Matter A");
      const matterB = yield* makeMatter("b", "Matter B");

      const b1 = yield* switchProject(location, matterB.matterId);
      const b2 = yield* openNew(location);
      if (location === null) {
        const scratchB2 = `${cwdA}/scratch-b2`;
        yield* fs.makeDirectory(scratchB2);
        yield* sql`
          UPDATE exodus_execution_bindings SET cwd = ${scratchB2}
          WHERE binding_id = ${b2.binding.bindingId}
        `;
      }
      yield* switchProject(location, matterA.matterId);
      const currentA = yield* current();

      yield* addUserMessage({
        id: "msg-b1",
        threadId: b1.binding.threadId,
        projectId: location,
        text: "我们来规划 Website 网站首页",
      });

      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"),
        b2.binding.bindingId,
      );
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "Continue website please", "Website"),
        b2.binding.bindingId,
      );
      assert.isUndefined(
        yield* findMainContextByTopicInTx(currentA, "Continue web please", "Website"),
      );

      yield* addUserMessage({
        id: "msg-b2",
        threadId: b2.binding.threadId,
        projectId: location,
        text: "网站二期上线清单",
      });
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"),
        b2.binding.bindingId,
      );

      // Already inside matterB's scope: older B1 in the same scope must be excluded.
      yield* switchProject(location, matterB.matterId);
      const currentB = yield* current();
      assert.equal(currentB.bindingId, b2.binding.bindingId);
      assert.isUndefined(yield* findMainContextByTopicInTx(currentB, "继续网站", "网站"));
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "keeps different work locations and unfiled null-matter segments separate instead of merging them",
  () =>
    Effect.gen(function* () {
      const { sql, fs, cwdA, makeMatter, switchProject, openNew, current } =
        yield* prepareHarness(projectA);
      const matterA = yield* makeMatter("a", "Matter A");
      const matterB = yield* makeMatter("b", "Matter B");
      const matterC = yield* makeMatter("c", "Matter C");

      // Same matter across two projects -> distinct scopes -> ambiguous when both match.
      const bProjA = yield* switchProject(projectA, matterB.matterId);
      const bProjB = yield* switchProject(projectB);
      yield* addUserMessage({
        id: "msg-b-pa",
        threadId: bProjA.binding.threadId,
        projectId: projectA,
        text: "网站前端在 A 仓",
      });
      yield* addUserMessage({
        id: "msg-b-pb",
        threadId: bProjB.binding.threadId,
        projectId: projectB,
        text: "网站后端在 B 仓",
      });

      // Same matter and project across two cwds (root vs worktree) -> distinct scopes.
      yield* switchProject(projectA);
      const cRoot = yield* switchProject(projectA, matterC.matterId);
      const cWorktree = yield* openNew(projectA);
      const worktreeCwd = `${cwdA}/worktree`;
      yield* fs.makeDirectory(worktreeCwd);
      yield* sql`
        UPDATE exodus_execution_bindings SET cwd = ${worktreeCwd}
        WHERE binding_id = ${cWorktree.binding.bindingId}
      `;
      const cRemote = yield* openNew(projectA);
      yield* addUserMessage({
        id: "msg-c-root",
        threadId: cRoot.binding.threadId,
        projectId: projectA,
        text: "工单与主目录检查",
      });
      yield* addUserMessage({
        id: "msg-c-wt",
        threadId: cWorktree.binding.threadId,
        projectId: projectA,
        text: "工单在 worktree 分支",
      });
      yield* addUserMessage({
        id: "msg-c-remote",
        threadId: cRemote.binding.threadId,
        projectId: projectA,
        text: "远端独有话题",
      });

      // Two unfiled daily segments (matterId = null) must never merge by null.
      yield* switchProject(null);
      yield* sql`
        UPDATE exodus_execution_bindings SET environment_id = 'remote-host'
        WHERE binding_id = ${cRemote.binding.bindingId}
      `;
      const u1 = yield* switchProject(null, null);
      const u2 = yield* openNew(null);
      yield* addUserMessage({
        id: "msg-u1",
        threadId: u1.binding.threadId,
        projectId: null,
        text: "报税和日常网站记录",
      });
      yield* addUserMessage({
        id: "msg-u2",
        threadId: u2.binding.threadId,
        projectId: null,
        text: "另一段日常网站记录",
      });

      // From unfiled U2, unfiled U1 is NOT merged into current's scope.
      const currentU2 = yield* current();
      assert.equal(
        yield* findMainContextByTopicInTx(currentU2, "继续报税", "报税"),
        u1.binding.bindingId,
      );

      yield* switchProject(projectA);
      yield* switchProject(projectA, matterA.matterId);
      const currentA = yield* current();

      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"));
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续工单", "工单"));
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续主目录", "主目录"),
        cRoot.binding.bindingId,
      );
      assert.isUndefined(
        yield* findMainContextByTopicInTx(currentA, "继续远端独有话题", "远端独有话题"),
      );
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续日常网站", "日常网站"));
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "excludes invalidated, unsafe-replay, locked, inactive-matter, and unauthorized latest segments before uniqueness without falling back",
  () =>
    Effect.gen(function* () {
      const { sql, fs, cwdA, makeMatter, switchProject, openNew, current } =
        yield* prepareHarness(null);
      const matterA = yield* makeMatter("a", "Matter A");
      const matterB = yield* makeMatter("b", "Matter B");
      const matterC = yield* makeMatter("c", "Matter C");
      const matterD = yield* makeMatter("d", "Matter D");
      const matterE = yield* makeMatter("e", "Matter E");

      const b1 = yield* switchProject(null, matterB.matterId);
      const b2 = yield* openNew(null);
      const scratchB1 = `${cwdA}/scratch-b1`;
      const scratchB2 = `${cwdA}/scratch-b2`;
      const scratchC1 = `${cwdA}/scratch-c1`;
      yield* fs.makeDirectory(scratchB1);
      yield* fs.makeDirectory(scratchB2);
      yield* fs.makeDirectory(scratchC1);
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${scratchB1} WHERE binding_id = ${b1.binding.bindingId}`;
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${scratchB2} WHERE binding_id = ${b2.binding.bindingId}`;

      const c1 = yield* switchProject(null, matterC.matterId);
      yield* sql`UPDATE exodus_execution_bindings SET cwd = ${scratchC1} WHERE binding_id = ${c1.binding.bindingId}`;

      yield* switchProject(null, matterA.matterId);
      const currentA = yield* current();

      yield* addUserMessage({
        id: "msg-b1-only",
        threadId: b1.binding.threadId,
        projectId: null,
        text: "网站重构方案",
      });

      // 1. Latest B2 invalidated -> do NOT fall back to older valid B1.
      yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'invalidated', invalidation_reason = 'test'
        WHERE binding_id = ${b2.binding.bindingId}
      `;
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"));
      yield* sql`
        UPDATE exodus_execution_bindings
        SET status = 'valid', invalidation_reason = NULL
        WHERE binding_id = ${b2.binding.bindingId}
      `;

      // 2. Latest B2 unsafe replay -> excluded before uniqueness, never falls back to B1.
      yield* sql`
        INSERT INTO exodus_handoff_evidence (
          handoff_id, conversation_id, source_binding_id, target_binding_id, target_run_id,
          reason, included_sources_json, created_at
        ) VALUES (
          'handoff:unsafe-b2', ${mainCaller.conversationId}, ${b1.binding.bindingId},
          ${b2.binding.bindingId}, 'run:unsafe-b2', 'project_switch_resume',
          '[{"sourceId":"main-message:missing","revision":1}]', ${T0}
        )
      `;
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"));

      // Adding eligible C1 makes C1 unique while B2 is unsafe.
      yield* addUserMessage({
        id: "msg-c1-site",
        threadId: c1.binding.threadId,
        projectId: null,
        text: "另一个网站方案",
      });
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"),
        c1.binding.bindingId,
      );

      // Once B2 is replay-safe again, both B2 and C1 survive -> ambiguous.
      yield* sql`DELETE FROM exodus_handoff_evidence WHERE handoff_id = 'handoff:unsafe-b2'`;
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"));

      // 3. Work location lock checked on latest B2 (not older B1); locked-out B2 leaves C1 unique.
      const canonicalB1 = yield* canonicalLocalWorkLocation(scratchB1);
      yield* sql`
        UPDATE exodus_work_location_policies
        SET locked = 1, environment_id = 'local', canonical_cwd = ${canonicalB1}, version = version + 1
        WHERE conversation_id = ${mainCaller.conversationId}
      `;
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"));

      const canonicalC1 = yield* canonicalLocalWorkLocation(scratchC1);
      yield* sql`
        UPDATE exodus_work_location_policies
        SET locked = 1, environment_id = 'local', canonical_cwd = ${canonicalC1}, version = version + 1
        WHERE conversation_id = ${mainCaller.conversationId}
      `;
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"),
        c1.binding.bindingId,
      );
      // The lock selects one resumable location but both remain readable.
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "对比网站", "网站", "lookup"));
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "参考网站重构", "网站重构", "lookup"),
        b2.binding.bindingId,
      );

      yield* sql`
        UPDATE exodus_work_location_policies
        SET locked = 0, environment_id = NULL, canonical_cwd = NULL, version = version + 1
        WHERE conversation_id = ${mainCaller.conversationId}
      `;

      // 4. Paused matter C is excluded before uniqueness -> B2 becomes unique.
      yield* changeMatter(operatorPrincipal, {
        action: "status",
        requestId: RequestId.make("pause-c"),
        matterId: matterC.matterId,
        expectedVersion: 1,
        status: "paused",
      });
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续网站", "网站"),
        b2.binding.bindingId,
      );

      // Unauthorized project scope is excluded before uniqueness.
      yield* switchProject(projectA);
      const dFirst = yield* switchProject(projectA, matterD.matterId);
      const dLatest = yield* openNew(projectA);
      yield* addUserMessage({
        id: "msg-d-matter",
        threadId: dFirst.binding.threadId,
        projectId: projectA,
        text: "工程部署计划",
      });

      yield* switchProject(projectB);
      const e1 = yield* switchProject(projectB, matterE.matterId);
      yield* addUserMessage({
        id: "msg-e-matter",
        threadId: e1.binding.threadId,
        projectId: projectB,
        text: "工程部署备选",
      });

      yield* switchProject(null);
      yield* switchProject(null, matterA.matterId);
      const currentAfter = yield* current();
      assert.isUndefined(yield* findMainContextByTopicInTx(currentAfter, "继续工程", "工程"));

      // Revoke projectB while leaving E1 status valid in SQL to verify live grant enforcement.
      yield* sql`
        UPDATE exodus_bot_project_grants SET status = 'revoked', revision = revision + 1
        WHERE bot_id = ${botId} AND project_id = ${projectB}
      `;
      assert.equal(
        yield* findMainContextByTopicInTx(currentAfter, "继续工程", "工程"),
        dLatest.binding.bindingId,
      );

      // Revoking projectA leaves no eligible scope.
      yield* revokeProject("revoke-a", { projectId: projectA });
      assert.isUndefined(yield* findMainContextByTopicInTx(currentAfter, "继续工程", "工程"));
    }).pipe(Effect.provide(runtime)),
);

it.effect(
  "preserves history isolation and ignores private draft titles, bot replies, tombstoned or interrupted messages, and other bots or rooms",
  () =>
    Effect.gen(function* () {
      const { sql, makeMatter, switchProject, current } = yield* prepareHarness(null);
      const matterA = yield* makeMatter("a", "Matter A");
      const matterDraft = yield* makeMatter("draft", "私密网站蓝图");

      const target = yield* switchProject(null, matterDraft.matterId);
      yield* switchProject(null, matterA.matterId);
      const currentA = yield* current();

      // Private draft title alone must never match.
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续蓝图", "蓝图"));

      // Assistant reply and interrupted user message must never match.
      yield* addUserMessage({
        id: "msg-assistant",
        threadId: target.binding.threadId,
        projectId: null,
        role: "assistant",
        text: "回复里提到了蓝图",
      });
      yield* addUserMessage({
        id: "msg-interrupted",
        threadId: target.binding.threadId,
        projectId: null,
        publicationStatus: "interrupted",
        text: "中断话题蓝图",
      });
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续蓝图", "蓝图"));
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续中断话题", "中断话题"));

      // Tombstoned user message stops matching once deleted.
      yield* addUserMessage({
        id: "msg-tombstone",
        threadId: target.binding.threadId,
        projectId: null,
        text: "已删话题记录",
      });
      assert.equal(
        yield* findMainContextByTopicInTx(currentA, "继续已删话题", "已删话题"),
        target.binding.bindingId,
      );
      yield* sql`
        UPDATE exodus_source_refs SET deleted_at = ${T1}
        WHERE source_id = 'main-message:msg-tombstone'
      `;
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续已删话题", "已删话题"));

      // Other bot's Main and same bot's Room remain isolated.
      yield* seedOtherBot();
      yield* seedRoomMember();
      yield* addUserMessage({
        id: "msg-other-bot",
        threadId: otherThreadId,
        projectId: projectA,
        authorBotId: otherBotId,
        text: "隔离话题来自其他助手",
      });
      yield* addUserMessage({
        id: "msg-room",
        threadId: roomCaller.threadId,
        projectId: projectA,
        text: "隔离话题来自房间",
      });
      assert.isUndefined(yield* findMainContextByTopicInTx(currentA, "继续隔离话题", "隔离话题"));
    }).pipe(Effect.provide(runtime)),
);
