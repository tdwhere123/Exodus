import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthStandardClientScopes,
  RevokeBotProjectCommand,
  type AuthGrantScope,
} from "@exodus/contracts/access";
import {
  MainSendCommand,
  MainSendResult,
  SegmentSwitchProjectCommand,
} from "@exodus/contracts/conversation";
import { type ExecutionSnapshot } from "@exodus/contracts/execution";
import {
  AuthSessionId,
  EntityVersion,
  RequestId,
  Revision,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { type DraftTaskReviewDecisionInput } from "@exodus/contracts/workspace";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import { canonicalizeToolId, NATIVE_READ_TOOLS } from "@exodus/provider-core/server/toolCeiling";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { SourceAuthorization } from "../../src/access/disclosure/SourceAuthorization.ts";
import * as EnvironmentAuth from "../../src/access/session/EnvironmentAuth.ts";
import { verifyHumanOperatePrincipal } from "../../src/access/session/HumanPrincipal.ts";
import { SessionStore } from "../../src/access/session/store/SessionStore.ts";
import * as ServerSecretStore from "../../src/access/secrets/ServerSecretStore.ts";
import { BotService } from "../../src/bot/identity/BotService.ts";
import { MainService } from "../../src/conversation/main/MainService.ts";
import {
  associateExecutionRun,
  readExecutionSnapshot,
} from "../../src/execution/binding/executionSnapshots.ts";
import { ThreadManagementService } from "../../src/execution/threads/ThreadManagementService.ts";
import { identifyProjectRoot } from "../../src/platform/filesystem/projectDirectory.ts";
import {
  ServerEnvironment,
  ServerEnvironmentIdentity,
  layerIdentity,
} from "../../src/platform/identity/ServerEnvironmentTag.ts";
import * as McpHttpServer from "../../src/transport/mcp/server/McpHttpServer.ts";
import {
  KnownWorkspaces,
  UnknownWorkspaceError,
} from "../../src/workspace/files/fs/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../../src/workspace/files/fs/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../../src/workspace/files/fs/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../../src/workspace/files/fs/WorkspacePaths.ts";
import {
  DraftProposalStore,
  layer as draftLayer,
} from "../../src/workspace/files/leases/draftProposalStore.ts";
import { makeWorkspaceCollaborationHandlers } from "../../src/transport/ws/handlers/workspaceCollaborationHandlers.ts";
import { WORKSPACE_COLLAB_METHODS } from "@exodus/contracts/protocol/rpc";
import * as ResourceWriterLease from "../../src/workspace/files/leases/resourceWriterLease.ts";
import { ManagedProjectFolders } from "../../src/workspace/project/store/ManagedProjectFolders.ts";
import { ProjectService } from "../../src/workspace/project/store/ProjectService.ts";
import {
  initializeMcp,
  makeExecutionHttp,
  mcpRequest,
} from "../testkit/access/executionHttpTestkit.ts";
import { liveThreadShell } from "../transport/mcp/access/McpToolAccess.testkit.ts";
import {
  DEFAULT_MODEL_A,
  DEFAULT_PI_INSTANCE,
  JOURNEY_TIME,
  JourneyHarness,
  PROJECT_ALPHA,
  SCRATCH_PROJECT_ID,
  dispatchAsHuman,
  grantBotProjectInTx,
  makeJourneyLayer,
  seedNativeThread,
  seedProject,
} from "./journeyTestkit.ts";

const decodeMainSendResult = Schema.decodeUnknownEffect(MainSendResult);

const authLayer = EnvironmentAuth.layer.pipe(
  Layer.provide(ServerSecretStore.layer),
  Layer.provideMerge(layerIdentity),
  Layer.provide(NodeCrypto.layer),
);
const request = (url: string, headers?: Record<string, string>) =>
  HttpServerRequest.fromWeb(
    new Request("http://127.0.0.1:13773" + url, headers ? { headers } : {}),
  );

const human = Effect.fn("FileReviewFixture.human")(function* (
  scopes: readonly AuthGrantScope[] = AuthStandardClientScopes,
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore;
  const pairing = yield* auth.issuePairingCredential({ label: "Review fixture desktop", scopes });
  const browser = yield* auth.createBrowserSession(pairing.credential, {
    deviceType: "desktop",
    os: "fixture",
    browser: "Chromium",
    ipAddress: "127.0.0.1",
  });
  const session = yield* auth.authenticateHttpRequest(
    request("/api/auth/session", { cookie: sessions.cookieName + "=" + browser.sessionToken }),
  );
  const ticket = yield* auth.issueWebSocketTicket(session, { use: "rpc" });
  const verified = yield* auth.authenticateWebSocketUpgrade(
    request("/ws?" + new URLSearchParams({ wsTicket: Redacted.value(ticket.ticket) })),
    "rpc",
  );
  const principal = verifyHumanOperatePrincipal(verified);
  assert(principal);
  return { principal, currentSession: verified };
});

const decide = (
  input: DraftTaskReviewDecisionInput,
  currentSession: EnvironmentAuth.AuthenticatedSession,
) =>
  makeWorkspaceCollaborationHandlers({ currentSession })[
    WORKSPACE_COLLAB_METHODS.decideDraftTaskReview
  ](input);

const activate = Effect.fn("FileReviewFixture.activate")(function* (snapshot: ExecutionSnapshot) {
  const sql = yield* SqlClient.SqlClient;
  const runId = RunId.make("run:" + snapshot.snapshotId);
  yield* seedNativeThread({
    threadId: snapshot.t3ThreadId,
    projectId: snapshot.projectId,
    cwd: snapshot.workspaceIdentity.cwd,
  });
  yield* sql`INSERT INTO exodus_runs
    (run_id,thread_id,ordinal,provider,provider_instance_id,status,requested_at,payload_json)
    VALUES (${runId},${snapshot.t3ThreadId},1,'pi',${DEFAULT_PI_INSTANCE},'running',${JOURNEY_TIME},
      json_object('rootNodeId','node:review-fixture','userMessageId',${snapshot.fileTaskReview?.messageId ?? null}))`;
  assert(
    yield* associateExecutionRun({
      snapshotId: snapshot.snapshotId,
      threadId: snapshot.t3ThreadId,
      runId,
    }),
  );
  const auth = yield* SourceAuthorization;
  const caller = yield* auth.readLiveCallerByThread(snapshot.t3ThreadId);
  assert(caller);
  return { runId, caller };
});

type Scenario = "apply" | "reject" | "stale" | "revoked" | "revoked_session" | "partial" | "legacy";
const baseline = "original text\n";
const paths = ["a.txt", "b.txt", "c.txt"] as const;
const resultText = (index: number) => "approved text " + index + "\n";

const makeGroup = Effect.fn("FileReviewFixture.group")(function* (scenario: Scenario) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sql = yield* SqlClient.SqlClient;
  const harness = yield* JourneyHarness;
  const bots = yield* BotService;
  const main = yield* MainService;
  const { principal, currentSession } = yield* human();
  const { bot } = yield* bots.createBot({
    name: "Fixture review author",
    identityColor: "sage",
    defaultModel: DEFAULT_MODEL_A,
  });
  yield* seedProject({ projectId: SCRATCH_PROJECT_ID, workspaceRoot: harness.paths.scratchDir });
  yield* fs.makeDirectory(harness.paths.projectRootA, { recursive: true });
  const cwd = yield* fs.realPath(harness.paths.projectRootA);
  yield* seedProject({ projectId: PROJECT_ALPHA, workspaceRoot: cwd });
  yield* main.send({ botId: bot.botId, text: "Initialize" });
  yield* grantBotProjectInTx({ botId: bot.botId, projectId: PROJECT_ALPHA, access: "work" });
  const switched = yield* dispatchAsHuman(
    {
      requestId: RequestId.make("review:scope"),
      expectedVersion: EntityVersion.make(1),
      command: SegmentSwitchProjectCommand,
      payload: { botId: bot.botId, projectId: PROJECT_ALPHA },
    },
    principal,
  );
  expect(switched.outcome.kind).toBe("success");
  const currentBinding = (yield* main.getState(bot.botId))?.binding;
  assert(currentBinding?.projectId === PROJECT_ALPHA);
  const sent = yield* dispatchAsHuman(
    {
      requestId: RequestId.make("review:send"),
      expectedVersion: scenario === "legacy" ? null : currentBinding.version,
      command: MainSendCommand,
      payload: {
        botId: bot.botId,
        text: "Propose three reviewed text changes",
        ...(scenario === "legacy" ? {} : { fileTaskReview: true as const }),
      },
    },
    principal,
  );
  assert(sent.outcome.kind === "success", JSON.stringify(sent.outcome));
  const send = yield* decodeMainSendResult(sent.outcome.value);
  const snapshot = yield* readExecutionSnapshot({ snapshotId: send.snapshotId });
  assert(snapshot);
  if (scenario !== "legacy") {
    assert(snapshot.fileTaskReview);
    const allowed = snapshot.allowedToolIds.map(canonicalizeToolId);
    const maximum = new Set<string>([
      ...NATIVE_READ_TOOLS,
      "tool_search",
      "mcp__exodus__tool_search",
      "mcp__exodus__exodus_file_draft",
    ]);
    expect(allowed.every((id) => maximum.has(id))).toBe(true);
    expect(allowed).toContain("mcp__exodus__exodus_file_draft");
    expect(snapshot.allowedSkillIds).toEqual([]);
    expect(snapshot.externalMcp).toBeUndefined();
  } else expect(snapshot.fileTaskReview).toBeUndefined();
  const { runId, caller } = yield* activate(snapshot);
  for (const relativePath of paths)
    yield* fs.writeFileString(path.join(cwd, relativePath), baseline);

  const identity = yield* ServerEnvironmentIdentity;
  const environmentId = yield* identity.getEnvironmentId;
  const environment = Layer.succeed(ServerEnvironment, {
    getEnvironmentId: Effect.succeed(environmentId),
    getDescriptor: Effect.die("Not needed for file review fixture"),
  });
  const filesLayer = WorkspaceFileSystem.layer.pipe(
    Layer.provide(WorkspaceEntries.layer.pipe(Layer.provide(WorkspacePaths.layer))),
    Layer.provide(WorkspacePaths.layer),
    Layer.provide(
      Layer.mock(KnownWorkspaces)({
        assertContains: (root) =>
          root === cwd
            ? Effect.void
            : Effect.fail(new UnknownWorkspaceError({ cwd: root, cause: "Not fixture project" })),
      }),
    ),
  );
  const fixture = Layer.mergeAll(draftLayer, ResourceWriterLease.layer).pipe(
    Layer.provideMerge(filesLayer),
    Layer.provideMerge(environment),
  );
  const fixtureContext = yield* Layer.build(fixture);
  const prepared = yield* Effect.gen(function* () {
    const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    const drafts = yield* DraftProposalStore;
    const baselineFile = yield* files.readFile({ cwd, relativePath: paths[0] });
    assert(baselineFile.digest);
    const changes = paths.map((relativePath, index) => ({
      relativePath,
      expectedDigest: baselineFile.digest!,
      content: resultText(index),
    }));
    if (scenario === "legacy") {
      // Simulate a retained pre-marker immutable proposal row, not a new tool
      // invocation. This bypass is fixture-only; the actual marked tool gate is
      // proved by the positive scenario via the production MCP session.
      const { realPath, ...rootIdentity } = yield* identifyProjectRoot(cwd, fs);
      assert(realPath === cwd);
      const group = yield* sql.withTransaction(
        drafts.submitTaskReviewInTx(
          {
            runId,
            threadId: caller.threadId,
            bindingId: caller.bindingId,
            bindingGeneration: caller.generation,
            conversationId: caller.conversationId,
            botId: bot.botId,
            authorLabel: bot.name,
            projectId: PROJECT_ALPHA,
            cwd,
            rootIdentity,
            grantRevision: Revision.make(1),
          },
          changes,
        ),
      );
      return group.review.reviewId;
    }
    const http = yield* makeExecutionHttp(
      Layer.mergeAll(McpHttpServer.layerFileDraftToolkit, McpHttpServer.layerToolSearch).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.succeed(WorkspaceFileSystem.WorkspaceFileSystem, files),
            Layer.succeed(DraftProposalStore, drafts),
            Layer.mock(ProjectService)({
              getById: (id) =>
                Effect.succeed(
                  id === PROJECT_ALPHA
                    ? Option.some({
                        id,
                        title: "Fixture",
                        workspaceRoot: cwd,
                        scripts: [],
                        defaultModelSelection: null,
                        createdAt: JOURNEY_TIME,
                        updatedAt: JOURNEY_TIME,
                        deletedAt: null,
                      })
                    : Option.none(),
                ),
            }),
            Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: harness.paths.scratchDir }),
            McpProviderSessions.layer,
          ),
        ),
      ),
    ).pipe(
      Effect.provide(
        Layer.mock(ThreadManagementService)({
          getThreadShell: (id) =>
            Effect.succeed({
              ...liveThreadShell(id),
              projectId: PROJECT_ALPHA,
              providerInstanceId: DEFAULT_PI_INSTANCE,
              worktreePath: cwd,
            }),
        }),
      ),
    );
    const { config } = yield* http.issue(runId, DEFAULT_PI_INSTANCE, caller);
    const session = yield* initializeMcp(config);
    const submit = Effect.fn("FileReviewFixture.submit")(function* (proposed: typeof changes) {
      const response = yield* mcpRequest(
        config,
        "tools/call",
        {
          name: "exodus_file_draft",
          arguments: { operation: "submit_task", changes: proposed },
        },
        session,
        "deferred",
      );
      expect(response.status).toBe(200);
      return yield* Effect.promise(() => response.text());
    });
    if (scenario === "apply") {
      expect(
        yield* submit([{ ...changes[0]!, expectedDigest: "0".repeat(64) }, ...changes.slice(1)]),
      ).toContain("baseline changed");
      expect(yield* submit([changes[0]!, changes[0]!])).toContain("distinct existing");
      expect(
        Option.getOrThrow(yield* Stream.runHead(drafts.subscribe())).taskReviews ?? [],
      ).toHaveLength(0);
    }
    const result = yield* submit(changes);
    const group = Option.getOrThrow(yield* Stream.runHead(drafts.subscribe())).taskReviews?.[0];
    assert(group);
    expect(result).toContain(group.reviewId);
    expect(group.receipt).toBeNull();
    if (scenario === "apply") {
      expect(yield* submit(changes)).toContain(group.reviewId);
      expect(
        yield* submit([{ ...changes[0]!, content: "different" }, ...changes.slice(1)]),
      ).toContain("different immutable proposal");
      for (const child of group.files) {
        for (const decision of ["apply", "reject"] as const) {
          const error = yield* drafts
            .review({ proposalId: child.proposalId, decision })
            .pipe(Effect.flip);
          expect(error.reason).toBe("not_found");
        }
      }
      expect(Option.getOrThrow(yield* Stream.runHead(drafts.subscribe())).taskReviews).toHaveLength(
        1,
      );
      yield* assertFiles(
        cwd,
        paths.map(() => baseline),
      );
    }
    return group.reviewId;
  }).pipe(Effect.provide(fixtureContext));
  // Actual frozen run remains the same logical task after ordinary completion.
  yield* sql`UPDATE exodus_runs SET status='completed', completed_at=${DateTime.formatIso(yield* DateTime.now)}
    WHERE run_id=${runId}`;
  return { fixtureContext, reviewId: prepared, cwd, principal, currentSession, botId: bot.botId };
});

const assertFiles = Effect.fn("FileReviewFixture.assertFiles")(function* (
  cwd: string,
  contents: readonly string[],
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  expect(
    yield* Effect.forEach(paths, (relativePath) => fs.readFileString(path.join(cwd, relativePath))),
  ).toEqual(contents);
});

const exerciseDecision = Effect.fn("FileReviewFixture.exercise")(function* (
  scenario: Scenario,
  fixture: Effect.Success<ReturnType<typeof makeGroup>>,
) {
  const { cwd, principal, currentSession, botId } = fixture;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const drafts = yield* DraftProposalStore;
  const files = yield* WorkspaceFileSystem.WorkspaceFileSystem;
  const group = yield* drafts.readTaskReview(fixture.reviewId);
  expect(group.receipt).toBeNull();
  yield* assertFiles(cwd, [baseline, baseline, baseline]);
  const input: DraftTaskReviewDecisionInput = {
    reviewId: group.reviewId,
    manifestDigest: group.manifestDigest,
    requestId: RequestId.make("review:decision"),
    decision: scenario === "reject" ? "reject" : "apply",
  };
  if (scenario === "apply") {
    const limited = yield* human(
      AuthStandardClientScopes.filter((scope) => scope !== AuthFilesystemWriteScope),
    );
    expect((yield* decide(input, limited.currentSession).pipe(Effect.result))._tag).toBe("Failure");
    const readOnlyHandlers = makeWorkspaceCollaborationHandlers({
      currentSession: limited.currentSession,
    });
    expect(
      yield* readOnlyHandlers[WORKSPACE_COLLAB_METHODS.readDraftTaskReview]({
        reviewId: group.reviewId,
      }),
    ).toEqual(group);
    const publicSnapshot = Option.getOrThrow(
      yield* Stream.runHead(readOnlyHandlers[WORKSPACE_COLLAB_METHODS.subscribeDraftProposals]()),
    );
    expect(publicSnapshot).not.toHaveProperty("taskReviews");
    const noFileRead = yield* human(
      AuthStandardClientScopes.filter((scope) => scope !== AuthFilesystemReadScope),
    );
    const noFileReadHandlers = makeWorkspaceCollaborationHandlers({
      currentSession: noFileRead.currentSession,
    });
    expect(
      (yield* noFileReadHandlers[WORKSPACE_COLLAB_METHODS.readDraftTaskReview]({
        reviewId: group.reviewId,
      }).pipe(Effect.result))._tag,
    ).toBe("Failure");
    expect(
      (yield* decide({ ...input, manifestDigest: "0".repeat(64) }, currentSession).pipe(
        Effect.result,
      ))._tag,
    ).toBe("Failure");
    expect((yield* drafts.readTaskReview(group.reviewId)).receipt).toBeNull();
  }
  if (scenario === "stale") yield* fs.writeFileString(path.join(cwd, "b.txt"), "newer human text");
  if (scenario === "revoked") {
    const revoked = yield* dispatchAsHuman(
      {
        command: RevokeBotProjectCommand,
        requestId: RequestId.make("review:revoke"),
        expectedVersion: Revision.make(1),
        payload: { botId, projectId: PROJECT_ALPHA, access: "work", reason: "Fixture revocation" },
      },
      principal,
    );
    expect(revoked.outcome.kind).toBe("success");
  }
  if (scenario === "revoked_session") {
    expect(yield* auth.revokeSession(AuthSessionId.make(principal.sessionId))).toBe(true);
    expect((yield* decide(input, currentSession).pipe(Effect.result))._tag).toBe("Failure");
    expect((yield* drafts.readTaskReview(group.reviewId)).receipt).toBeNull();
    yield* assertFiles(cwd, [baseline, baseline, baseline]);
    return;
  }
  let writeCalls = 0;
  const decision = decide(input, currentSession);
  const applyWithPublication = Effect.gen(function* () {
    // A second read-capable client sees an actual publication even though the
    // ordinary draft list is unchanged. The exact review is read separately.
    const limited = yield* human(
      AuthStandardClientScopes.filter((scope) => scope !== AuthFilesystemWriteScope),
    );
    const reader = makeWorkspaceCollaborationHandlers({ currentSession: limited.currentSession });
    const subscribed = yield* Deferred.make<void>();
    const [publications, result] = yield* Effect.all(
      [
        reader[WORKSPACE_COLLAB_METHODS.subscribeDraftProposals]().pipe(
          Stream.tap(() => Deferred.succeed(subscribed, undefined)),
          Stream.take(2),
          Stream.runCollect,
        ),
        Deferred.await(subscribed).pipe(Effect.andThen(decision)),
      ],
      { concurrency: 2 },
    );
    expect(publications).toHaveLength(2);
    expect(publications[0]).toEqual(publications[1]);
    expect(publications[1]).not.toHaveProperty("taskReviews");
    expect(
      (yield* reader[WORKSPACE_COLLAB_METHODS.readDraftTaskReview]({
        reviewId: group.reviewId,
      })).receipt,
    ).toEqual(result);
    return result;
  });
  const receipt =
    scenario === "partial"
      ? yield* decision.pipe(
          Effect.provideService(WorkspaceFileSystem.WorkspaceFileSystem, {
            ...files,
            writeFile: (write, owner, proof) => {
              writeCalls += 1;
              // Real checked writer, then deliberately lose its second success
              // acknowledgement to prove we never infer success or retry from disk.
              return files.writeFile(write, owner, proof).pipe(
                Effect.filterOrFail(
                  () => write.relativePath !== "b.txt",
                  () =>
                    new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
                      workspaceRoot: cwd,
                      relativePath: write.relativePath,
                      resolvedPath: path.join(cwd, write.relativePath),
                      operationPath: path.join(cwd, write.relativePath),
                      operation: "write-file",
                      cause: "Synthetic lost receipt",
                    }),
                ),
              );
            },
          }),
        )
      : scenario === "apply"
        ? yield* applyWithPublication
        : yield* decision;
  expect(receipt.state).toBe("settled");
  const statuses = receipt.outcomes.map((entry) => entry.status);
  if (scenario === "apply") {
    expect(receipt.stopReason).toBeNull();
    expect(statuses).toEqual(["applied", "applied", "applied"]);
    for (const [index, entry] of receipt.outcomes.entries()) {
      assert(entry.status === "applied");
      expect(entry.writtenRevision.digest).toBe(group.files[index]?.resultDigest);
    }
    yield* assertFiles(
      cwd,
      paths.map((_, index) => resultText(index)),
    );
    yield* fs.writeFileString(path.join(cwd, "a.txt"), "later human edit");
  } else if (scenario === "partial") {
    expect(receipt.stopReason).toBe("unknown");
    expect(statuses).toEqual(["applied", "unknown", "not_attempted"]);
    expect(writeCalls).toBe(2);
    yield* assertFiles(cwd, [resultText(0), resultText(1), baseline]);
  } else if (scenario === "stale") {
    expect(receipt.stopReason).toBe("preflight_stale");
    expect(statuses).toEqual(["not_attempted", "not_attempted", "not_attempted"]);
    yield* assertFiles(cwd, [baseline, "newer human text", baseline]);
  } else {
    expect(receipt.stopReason).toBe(scenario === "reject" ? null : "preflight_denied");
    expect(statuses).toEqual(["not_attempted", "not_attempted", "not_attempted"]);
    yield* assertFiles(cwd, [baseline, baseline, baseline]);
  }
  const after = yield* Effect.forEach(paths, (name) => fs.readFileString(path.join(cwd, name)));
  expect(yield* decide(input, currentSession)).toEqual(receipt);
  expect((yield* drafts.readTaskReview(group.reviewId)).receipt).toEqual(receipt);
  yield* assertFiles(cwd, after);
});

it.live.each([
  "apply",
  "reject",
  "stale",
  "revoked",
  "revoked_session",
  "partial",
  "legacy",
] as const)("human task-file decision: %s", (scenario) =>
  Effect.gen(function* () {
    const fixture = yield* makeGroup(scenario);
    yield* exerciseDecision(scenario, fixture).pipe(Effect.provide(fixture.fixtureContext));
  }).pipe(Effect.scoped, Effect.provide(authLayer.pipe(Layer.provideMerge(makeJourneyLayer())))),
);
