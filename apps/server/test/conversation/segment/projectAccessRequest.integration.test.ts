import { resolveToolExposureTier } from "../../../src/access/policy/PolicyEngine.ts";
import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ApproveProjectGrantRequestCommand,
  RejectProjectGrantRequestCommand,
} from "@exodus/contracts/access";
import {
  BindingId,
  CommandId,
  EntityVersion,
  ProjectId,
  RequestId,
  RunId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import * as HostProcess from "@exodus/shared/HostProcess";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { CurrentProviderBatch } from "../../../src/execution/commit/EventSinkProviderBatch.ts";
import { EventSinkV2 } from "../../../src/execution/commit/EventSink.ts";
import { OrchestrationEventStore } from "../../../src/platform/sqlite/OrchestrationEventStore.ts";
import { readProjectGrantRequestSnapshotPages } from "../../../src/protocol/projection/ProjectionSnapshotPages.ts";
import { makeProjectGrantRequestDispatch } from "../../../src/composition/runtime/projectGrantRequestCommands.ts";
import { requestBotProjectAccess } from "../../../src/conversation/segment/projectAccessRequest.ts";
import { resolveFrozenToolIds } from "../../../src/execution/context/frozenToolAdmission.ts";
import {
  RequestProjectAccessToolName,
  buildToolCatalog,
} from "../../../src/access/tool-policy/toolCatalog.ts";
import { ExodusToolkit } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import * as RuntimeLayer from "../../../src/composition/runtime/runtimeLayer.ts";
import * as ProjectFaviconResolver from "../../../src/workspace/project/store/ProjectFaviconResolver.ts";
import * as ProjectService from "../../../src/workspace/project/store/ProjectService.ts";
import * as ProjectStore from "../../../src/workspace/project/store/ProjectStore.ts";
import * as RepositoryIdentityResolver from "../../../src/workspace/project/store/RepositoryIdentityResolver.ts";
import * as WorkspacePaths from "../../../src/workspace/files/fs/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "../../../src/workspace/project/store/ProjectEnrichmentService.ts";
import * as GitVcsDriver from "../../../src/workspace/source-control/git/driver/GitVcsDriver.ts";
import * as VcsProcess from "../../../src/workspace/source-control/git/driver/VcsProcess.ts";
import * as ServerSettings from "../../../src/host/settings/serverSettings.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import {
  botId,
  insertBot,
  insertConversation,
  layer as authLayer,
  mainCaller,
} from "../../access/session/Authorization.testkit.ts";

const makeTestLayer = (baseDir: string) => {
  const enrichmentLayer = ProjectEnrichmentService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
          resolve: () => Effect.succeed(null),
        }),
        Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
          invalidate: () => Effect.void,
          resolvePath: () => Effect.succeed(null),
        }),
      ),
    ),
  );
  return Layer.mergeAll(
    RuntimeLayer.layerProjectService,
    RuntimeLayer.layerEventSink,
    ProjectStore.layer,
  ).pipe(
    Layer.provideMerge(enrichmentLayer),
    Layer.provideMerge(WorkspacePaths.layer),
    Layer.provideMerge(GitVcsDriver.layer.pipe(Layer.provide(VcsProcess.layer))),
    Layer.provideMerge(ServerSettings.layerTest()),
    Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    Layer.provideMerge(authLayer),
    Layer.provideMerge(NodeCrypto.layer),
    Layer.provideMerge(NodeServices.layer),
  );
};

it.effect(
  "registers an unregistered folder, grants access, after human approval without switching Main",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = `${root}/state`;
      const targetDir = `${root}/Do-SOUL-Alaya`;
      yield* fs.makeDirectory(baseDir, { recursive: true });
      yield* fs.makeDirectory(targetDir, { recursive: true });

      yield* Effect.gen(function* () {
        yield* insertBot(botId);
        yield* insertConversation(mainCaller.conversationId, "main", botId, null);
        const sql = yield* SqlClient.SqlClient;
        const projects = yield* ProjectService.ProjectService;
        const decide = yield* makeProjectGrantRequestDispatch();

        const requested = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: targetDir,
          access: "read",
          reason: "Inspect brainstorm notes",
        });
        expect(requested.status).toBe("pending_approval");
        expect(requested.projectId).toBeNull();
        expect(requested.alreadyRegistered).toBe(false);
        expect(requested.workspaceRoot).toBe(yield* fs.realPath(targetDir));
        expect((yield* projects.snapshot).projects).toHaveLength(0);

        const [pendingRow] = yield* sql<{
          readonly request_id: string;
          readonly version: number;
          readonly target_kind: string;
          readonly project_id: string | null;
          readonly requested_workspace_root: string | null;
          readonly requested_access: string | null;
          readonly reason: string | null;
        }>`
          SELECT request_id, version, target_kind, project_id,
                 requested_workspace_root, requested_access, reason
          FROM exodus_project_grant_requests
          WHERE request_id = ${requested.requestId}
        `;
        expect(pendingRow).toMatchObject({
          target_kind: "project_access",
          project_id: null,
          requested_workspace_root: requested.workspaceRoot,
          requested_access: "read",
          reason: "Inspect brainstorm notes",
        });

        const approval = {
          requestId: RequestId.make("approve-folder-access"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: requested.requestId!,
            expectedVersion: pendingRow!.version as never,
            access: "work",
          },
        } as const;
        const approved = yield* decide(approval);
        expect(approved.outcome.kind).toBe("success");
        if (approved.outcome.kind !== "success" || !("grant" in approved.outcome.value)) return;

        const resolvedProjectId = approved.outcome.value.grant.projectId;
        expect(approved.outcome.value.request.status).toBe("approved");
        expect(approved.outcome.value.request.projectId).toBe(resolvedProjectId);
        expect(approved.outcome.value.grant.access).toBe("work");
        expect(approved.outcome.value.resumedSegmentBindingId).toBeNull();

        // A lost response is reconciled under the original command identity.
        expect(yield* decide(approval)).toEqual(approved);
        const [effectiveGrant] = yield* sql<{ readonly revision: number }>`
          SELECT revision FROM exodus_bot_project_grants
          WHERE bot_id = ${mainCaller.botId} AND project_id = ${resolvedProjectId}
        `;
        expect(effectiveGrant?.revision).toBe(approved.outcome.value.grant.revision);

        const activeProjects = (yield* projects.snapshot).projects;
        expect(activeProjects).toHaveLength(1);
        expect(activeProjects[0]?.id).toBe(resolvedProjectId);
        expect(activeProjects[0]?.workspaceRoot).toBe(requested.workspaceRoot);

        const currentBindings = yield* sql<{
          readonly project_id: string | null;
          readonly cwd: string;
        }>`
          SELECT b.project_id, b.cwd
          FROM exodus_current_bindings c
          JOIN exodus_execution_bindings b ON b.binding_id = c.binding_id
          WHERE c.conversation_id = ${mainCaller.conversationId}
        `;
        expect(currentBindings).toEqual([]);

        const alreadyAccessible = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: targetDir,
          access: "read",
          reason: "Re-read notes",
        });
        expect(alreadyAccessible.status).toBe("already_accessible");
        expect(alreadyAccessible.projectId).toBe(resolvedProjectId);
      }).pipe(Effect.provide(makeTestLayer(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "discards staged project publication when the ordinary decision savepoint rolls back",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = `${root}/state`;
      const targetDir = `${root}/batch-registration`;
      yield* fs.makeDirectory(baseDir, { recursive: true });
      yield* fs.makeDirectory(targetDir, { recursive: true });
      yield* Effect.gen(function* () {
        const projects = yield* ProjectService.ProjectService;
        const eventSink = yield* EventSinkV2;
        const sql = yield* SqlClient.SqlClient;
        const projectId = ProjectId.make("normal-batch-registration");
        const injectedFailure = { _tag: "ordinary_write_failure" } as const;

        yield* eventSink.withProviderBatch(
          Effect.gen(function* () {
            const result = yield* Effect.result(
              eventSink.withProviderBatch(
                Effect.gen(function* () {
                  yield* projects.bootstrap({
                    projectId,
                    commandId: CommandId.make("stage-normal-project"),
                    title: "Temporary read-only project",
                    workspaceRoot: targetDir,
                  });
                  expect(
                    yield* sql`SELECT project_id FROM exodus_projects WHERE project_id = ${projectId}`,
                  ).toHaveLength(1);
                  expect((yield* CurrentProviderBatch)?.publish.length).toBe(1);
                  return yield* Effect.fail(injectedFailure);
                }),
              ),
            );
            expect(result).toMatchObject({ _tag: "Failure", failure: injectedFailure });
            expect((yield* CurrentProviderBatch)?.publish).toEqual([]);
            expect(
              yield* sql`SELECT project_id FROM exodus_projects WHERE project_id = ${projectId}`,
            ).toEqual([]);
          }),
        );

        expect(
          yield* sql`SELECT stream_id FROM exodus_domain_events WHERE stream_id = ${projectId}`,
        ).toEqual([]);
        expect((yield* projects.snapshot).projects).toEqual([]);
      }).pipe(Effect.provide(makeTestLayer(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("preserves the same operation origin in the consent event and reconnect snapshot", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const baseDir = `${root}/state`;
    const targetDir = `${root}/ordinary-consent-preview`;
    yield* fs.makeDirectory(baseDir, { recursive: true });
    yield* fs.makeDirectory(targetDir, { recursive: true });
    yield* Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertConversation(mainCaller.conversationId, "main", botId, null);
      const sql = yield* SqlClient.SqlClient;
      const events = yield* OrchestrationEventStore;
      const before = yield* events.latestExodusSequence;
      const operationOrigin = {
        runId: RunId.make("explicit-read-preview"),
        bindingId: mainCaller.bindingId,
      };
      const pending = yield* requestBotProjectAccess({
        caller: mainCaller,
        path: targetDir,
        access: "read",
        reason: "Authorize the empty project preview",
        operation: {
          ...operationOrigin,
          id: "preview-consent-request",
          tool: "read",
          path: targetDir,
        },
      });
      expect(pending.status).toBe("pending_approval");
      const eventPage = yield* events.readExodusEventsPage({
        afterSequence: before,
        throughSequence: yield* events.latestExodusSequence,
        limit: 10,
      });
      const snapshot: unknown[] = [];
      yield* readProjectGrantRequestSnapshotPages(sql, 1, (rows) =>
        Effect.sync(() => {
          snapshot.push(...(rows.projectGrantRequests ?? []));
        }),
      );
      expect(eventPage.map(({ event }) => event)).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            change: expect.objectContaining({
              entity: {
                entity: "project_grant_request",
                value: expect.objectContaining({
                  requestId: pending.requestId,
                  operationOrigin,
                  workItemId: null,
                  status: "pending",
                }),
              },
            }),
          }),
        ]),
      );
      expect(snapshot).toEqual([
        expect.objectContaining({
          requestId: pending.requestId,
          operationOrigin,
          workItemId: null,
          status: "pending",
        }),
      ]);
      expect(yield* fs.readDirectory(targetDir)).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer(baseDir)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("rolls back project registration if a normal read approval cannot be persisted", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped();
    const baseDir = `${root}/state`;
    const targetDir = `${root}/ordinary-read-project`;
    yield* fs.makeDirectory(baseDir, { recursive: true });
    yield* fs.makeDirectory(targetDir, { recursive: true });

    yield* Effect.gen(function* () {
      yield* insertBot(botId);
      yield* insertConversation(mainCaller.conversationId, "main", botId, null);
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* ProjectService.ProjectService;
      const decide = yield* makeProjectGrantRequestDispatch();
      const pending = yield* requestBotProjectAccess({
        caller: mainCaller,
        path: targetDir,
        access: "read",
        reason: "Register the empty temporary project for read-only use",
      });
      expect(pending.status).toBe("pending_approval");
      const requestId = pending.requestId!;
      const [request] = yield* sql<{ version: EntityVersion }>`
          SELECT version FROM exodus_project_grant_requests WHERE request_id = ${requestId}`;
      expect((yield* projects.snapshot).projects).toEqual([]);
      yield* sql`
          CREATE TEMP TRIGGER interrupt_normal_project_grant
          BEFORE INSERT ON exodus_bot_project_grants
          BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`;
      const approval = {
        requestId: RequestId.make("synthetic-read-approval"),
        command: ApproveProjectGrantRequestCommand,
        payload: { requestId, expectedVersion: request!.version, access: "read" },
      } as const;
      const result = yield* Effect.result(decide(approval));
      expect(result._tag === "Failure" || result.success.outcome.kind === "error").toBe(true);
      const rows =
        yield* sql`SELECT status, project_id, version FROM exodus_project_grant_requests WHERE request_id = ${requestId}`;
      expect(rows).toEqual([{ status: "pending", project_id: null, version: request!.version }]);
      expect(yield* sql`SELECT bot_id FROM exodus_bot_project_grants`).toEqual([]);
      expect((yield* projects.snapshot).projects.map((project) => project.id)).toEqual([]);
      expect(yield* fs.readDirectory(targetDir)).toEqual([]);
    }).pipe(Effect.provide(makeTestLayer(baseDir)));
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "rejects denied requests without registering folders and blocks protected/swapped paths",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* HostProcess.HomeDirectory;
      const root = yield* fs.makeTempDirectoryScoped();
      const baseDir = `${root}/state`;
      const deniedDir = `${root}/denied-folder`;
      const swappedDir = `${root}/swapped-folder`;
      const replacementDir = `${root}/moved-away`;
      yield* fs.makeDirectory(baseDir, { recursive: true });
      yield* fs.makeDirectory(deniedDir, { recursive: true });
      yield* fs.makeDirectory(swappedDir, { recursive: true });

      yield* Effect.gen(function* () {
        yield* insertBot(botId);
        yield* insertConversation(mainCaller.conversationId, "main", botId, null);
        const projects = yield* ProjectService.ProjectService;
        const decide = yield* makeProjectGrantRequestDispatch();

        // Protected host/runtime state roots are rejected before creating any request.
        const blockedBase = yield* Effect.flip(
          requestBotProjectAccess({
            caller: mainCaller,
            path: baseDir,
            access: "read",
            reason: "Try reading Exodus runtime state",
          }),
        );
        expect(blockedBase.code).toBe("permission_denied");

        const blockedT3 = yield* Effect.flip(
          requestBotProjectAccess({
            caller: mainCaller,
            path: path.resolve(home, ".t3"),
            access: "read",
            reason: "Try reading legacy T3 home",
          }),
        );
        expect(blockedT3.code).toBe("permission_denied");

        const hostPlatform = yield* HostProcess.Platform;
        const systemDir =
          hostPlatform === "win32" ? "C:\\Windows" : hostPlatform === "darwin" ? "/System" : "/etc";
        const blockedSystem = yield* Effect.flip(
          requestBotProjectAccess({
            caller: mainCaller,
            path: systemDir,
            access: "read",
            reason: "Try reading system directory",
          }),
        );
        expect(blockedSystem.code).toBe("permission_denied");

        const blockedUnc = yield* Effect.flip(
          requestBotProjectAccess({
            caller: mainCaller,
            path: "\\\\server\\share\\folder",
            access: "read",
            reason: "Try reading network share",
          }),
        );
        expect(["invalid_request", "permission_denied"]).toContain(blockedUnc.code);

        if (symlinksSupported && hostPlatform !== "win32" && (yield* fs.exists(systemDir))) {
          const linkToSystem = path.join(root, "link-to-system");
          yield* fs.symlink(systemDir, linkToSystem);
          const blockedLink = yield* Effect.flip(
            requestBotProjectAccess({
              caller: mainCaller,
              path: linkToSystem,
              access: "read",
              reason: "Try escaping via symlink to system directory",
            }),
          );
          expect(blockedLink.code).toBe("permission_denied");
        }

        // Legal spaces and Chinese folder names complete the normal approval flow.
        const unicodeDir = path.join(root, "我的 项目", "中文 笔记");
        yield* fs.makeDirectory(unicodeDir, { recursive: true });
        const unicodeRequest = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: unicodeDir,
          access: "read",
          reason: "Read Chinese notes folder",
        });
        expect(unicodeRequest.status).toBe("pending_approval");
        expect(unicodeRequest.workspaceRoot).toBe(yield* fs.realPath(unicodeDir));

        // Ephemeral Workers cannot nominate local folders.
        const workerDenied = yield* Effect.flip(
          requestBotProjectAccess({
            caller: {
              kind: "ephemeral_worker",
              botId,
              conversationId: mainCaller.conversationId,
              bindingId: BindingId.make("worker-binding"),
              generation: 1 as never,
              projectId: ProjectId.make("proj-none"),
              threadId: ThreadId.make("worker-thread"),
            },
            path: deniedDir,
            access: "read",
            reason: "Worker trying to request folder",
          }),
        );
        expect(workerDenied.code).toBe("permission_denied");

        // Human rejection registers zero projects and creates zero grants.
        const toDeny = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: deniedDir,
          access: "work",
          reason: "Need edit access",
        });
        const rejected = yield* decide({
          requestId: RequestId.make("deny-folder-access"),
          command: RejectProjectGrantRequestCommand,
          payload: {
            requestId: toDeny.requestId!,
            expectedVersion: 1 as never,
          },
        });
        expect(rejected.outcome.kind).toBe("success");
        expect((yield* projects.snapshot).projects).toHaveLength(0);

        // TOCTOU directory swap invalidates approval without registering or granting.
        const toSwap = yield* requestBotProjectAccess({
          caller: mainCaller,
          path: swappedDir,
          access: "read",
          reason: "Check folder before swap",
        });
        yield* fs.rename(swappedDir, replacementDir);
        yield* fs.makeDirectory(swappedDir);
        const invalidated = yield* decide({
          requestId: RequestId.make("approve-swapped-folder"),
          command: ApproveProjectGrantRequestCommand,
          payload: {
            requestId: toSwap.requestId!,
            expectedVersion: 1 as never,
            access: "read",
          },
        });
        expect(invalidated.outcome).toEqual({
          kind: "error",
          error: { _tag: "target_invalidated" },
        });
        expect((yield* projects.snapshot).projects).toHaveLength(0);
      }).pipe(Effect.provide(makeTestLayer(baseDir)));
    }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect("exposes exodus_request_project_access directly to projectless Main/Room Bots only", () =>
  Effect.gen(function* () {
    const catalog = buildToolCatalog(
      Object.values(ExodusToolkit.tools).map((tool) => ({
        name: tool.name,
        description: tool.description,
        annotations: tool.annotations,
      })),
    );
    const mainTools = yield* resolveFrozenToolIds({
      kind: "bot_main",
      grantedProjectId: null,
      botId,
    });
    const workerTools = yield* resolveFrozenToolIds({
      kind: "ephemeral_worker",
      grantedProjectId: null,
      botId,
    });
    expect(mainTools).toContain(`mcp__exodus__${RequestProjectAccessToolName}`);
    expect(workerTools).not.toContain(`mcp__exodus__${RequestProjectAccessToolName}`);

    expect(
      resolveToolExposureTier(
        catalog,
        {
          kind: "bot_main",
          projectId: null,
          isMainBot: false,
          hasActiveProjectGrant: false,
          deferredToolSearchEnabled: true,
          allowedToolIds: new Set(mainTools),
        },
        RequestProjectAccessToolName,
      ),
    ).toBe("direct");

    expect(
      resolveToolExposureTier(
        catalog,
        {
          kind: "ephemeral_worker",
          projectId: null,
          isMainBot: false,
          hasActiveProjectGrant: false,
          deferredToolSearchEnabled: true,
          allowedToolIds: undefined,
        },
        RequestProjectAccessToolName,
      ),
    ).toBe("forbidden");
  }),
);
