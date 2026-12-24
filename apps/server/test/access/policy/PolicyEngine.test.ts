import {
  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
} from "@exodus/contracts/access";
import { ToolId } from "@exodus/contracts/execution";
import {
  BotId,
  EnvironmentId,
  ProjectId,
  Revision,
  ThreadId,
  type BotProjectGrant,
} from "@exodus/contracts/protocol/identity";
import { EXODUS_WS_METHODS } from "@exodus/contracts/protocol/rpc";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import {
  PolicyEngine,
  allowDecision,
  applyWorkerToolCeiling,
  checkProjectAccessDirectory,
  checkProjectWorkspaceAdmission,
  denyDecision,
  isAllowedDecision,
  isDeniedDecision,
  isToolCallableByPolicy,
  makeIsServerInternalPath,
  projectWorkTools,
  requireNativeProjectCreation,
  requiredScopeForDeviceList,
  requiredScopeForRpcMethod,
  resolveToolExposureTier,
  restrictProjectTools,
  type ToolExposureSessionContext,
} from "../../../src/access/policy/PolicyEngine.ts";
import {
  ExodusToolCategoryTag,
  buildToolCatalog,
} from "../../../src/access/tool-policy/toolCatalog.ts";
import { ServerConfig } from "../../../src/platform/config/ServerConfig.ts";
import type { McpInvocationScope } from "../../../src/protocol/command/McpInvocationContext.ts";

describe("PolicyEngine PDP", () => {
  describe("unified PolicyDecision contract", () => {
    it("constructs and narrows allow/deny decisions cleanly", () => {
      const allow = allowDecision();
      const deny = denyDecision("blocked");
      expect(isAllowedDecision(allow)).toBe(true);
      expect(isDeniedDecision(allow)).toBe(false);
      expect(isAllowedDecision(deny)).toBe(false);
      expect(isDeniedDecision(deny)).toBe(true);
      if (isDeniedDecision(deny)) {
        expect(deny.reason).toBe("blocked");
      }
    });
  });

  describe("workspace boundary & server-internal path security", () => {
    it.effect("rejects protected Exodus roots and admits legitimate subprojects", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpRoot = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-policy-pdp-" });
        const baseDir = path.join(tmpRoot, ".exodus");
        const projectDir = path.join(tmpRoot, "my-app");
        yield* fs.makeDirectory(path.join(baseDir, "secrets"), { recursive: true });
        yield* fs.makeDirectory(path.join(baseDir, "workflows"), { recursive: true });
        yield* fs.makeDirectory(path.join(baseDir, "state"), { recursive: true });
        yield* fs.makeDirectory(projectDir, { recursive: true });

        const layer = Layer.mergeAll(
          Layer.succeed(HostProcess.HomeDirectory, tmpRoot),
          ServerConfig.layerTest(process.cwd(), baseDir).pipe(Layer.provide(NodeServices.layer)),
        );

        const homeDecision = yield* checkProjectWorkspaceAdmission(tmpRoot).pipe(
          Effect.provide(layer),
        );
        expect(homeDecision.effect).toBe("deny");

        const exodusDecision = yield* checkProjectWorkspaceAdmission(baseDir).pipe(
          Effect.provide(layer),
        );
        expect(exodusDecision.effect).toBe("deny");

        const secretsDecision = yield* checkProjectAccessDirectory(
          path.join(baseDir, "secrets"),
        ).pipe(Effect.provide(layer));
        expect(secretsDecision.effect).toBe("deny");

        const okDecision = yield* checkProjectAccessDirectory(projectDir).pipe(
          Effect.provide(layer),
        );
        expect(okDecision.effect).toBe("allow");
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect("identifies server-internal paths via single shared root definition", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tmpRoot = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-internal-path-" });
        const baseDir = path.join(tmpRoot, ".exodus");
        const appDir = path.join(tmpRoot, "repo");
        yield* fs.makeDirectory(appDir, { recursive: true });

        const layer = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
          Layer.provide(NodeServices.layer),
        );
        const { config, isInternal } = yield* Effect.gen(function* () {
          const cfg = yield* ServerConfig;
          yield* fs.makeDirectory(cfg.secretsDir, { recursive: true });
          yield* fs.makeDirectory(cfg.workflowsDir, { recursive: true });
          yield* fs.makeDirectory(cfg.stateDir, { recursive: true });
          yield* fs.makeDirectory(path.join(cfg.baseDir, "pi", "agent"), { recursive: true });
          yield* fs.makeDirectory(path.join(cfg.baseDir, "pi-agent"), { recursive: true });
          return { config: cfg, isInternal: yield* makeIsServerInternalPath };
        }).pipe(Effect.provide(layer));

        expect(yield* isInternal(path.join(config.secretsDir, "token.json"))).toBe(true);
        expect(yield* isInternal(path.join(config.workflowsDir, "run.yaml"))).toBe(true);
        expect(yield* isInternal(path.join(config.baseDir, "pi", "agent", "auth.json"))).toBe(true);
        expect(yield* isInternal(path.join(config.baseDir, "pi-agent", "auth.json"))).toBe(true);
        expect(yield* isInternal(path.join(config.stateDir, "exodus.sqlite"))).toBe(true);
        expect(yield* isInternal(path.join(appDir, "README.md"))).toBe(false);
      }).pipe(Effect.provide(NodeServices.layer)),
    );
  });

  describe("tool access & worker ceiling (option 1)", () => {
    const sampleTools = [
      ToolId.make("read"),
      ToolId.make("grep"),
      ToolId.make("write"),
      ToolId.make("edit"),
      ToolId.make("bash"),
      projectWorkTools[0]!,
    ];

    it("enforces live work->read downgrade and revoked grant blocking", () => {
      const baseGrant: BotProjectGrant = {
        botId: BotId.make("bot-1"),
        projectId: ProjectId.make("proj-1"),
        access: "work",
        status: "active",
        revision: Revision.make(1),
        createdAt: "2026-12-24T00:00:00.000Z",
        updatedAt: "2026-12-24T00:00:00.000Z",
      };

      expect(restrictProjectTools(sampleTools, baseGrant)).toEqual(sampleTools);
      expect(restrictProjectTools(sampleTools, { ...baseGrant, access: "read" })).toEqual([
        ToolId.make("read"),
        ToolId.make("grep"),
      ]);
      expect(restrictProjectTools(sampleTools, { ...baseGrant, status: "revoked" })).toEqual([]);
      expect(restrictProjectTools(sampleTools, undefined)).toEqual([]);
    });

    it.effect("applies worker ceiling option 1 using ProjectGrants truth", () =>
      Effect.gen(function* () {
        const sqlLayer = NodeSqliteClient.layer({ filename: ":memory:" });
        const botId = BotId.make("bot-ceiling");
        const projectId = ProjectId.make("proj-ceiling");
        const otherProjectId = ProjectId.make("proj-other");

        yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
            CREATE TABLE exodus_bot_project_grants (
              bot_id TEXT NOT NULL,
              project_id TEXT NOT NULL,
              status TEXT NOT NULL,
              access TEXT NOT NULL,
              revision INTEGER NOT NULL,
              created_at TEXT NOT NULL,
              updated_at TEXT NOT NULL,
              PRIMARY KEY (bot_id, project_id)
            )
          `;

          const resolved = [
            ToolId.make("read"),
            ToolId.make("grep"),
            ToolId.make("write"),
            ToolId.make("edit"),
            ToolId.make("bash"),
          ];
          const parentTools = [ToolId.make("mcp__exodus__send_to_user")];

          // 1. Projectless parent + active "read" grant -> read-only tools only
          yield* sql`
            INSERT INTO exodus_bot_project_grants (bot_id, project_id, status, access, revision, created_at, updated_at)
            VALUES (${botId}, ${projectId}, 'active', 'read', 1, '2026-12-24T00:00:00Z', '2026-12-24T00:00:00Z')
          `;
          const readCeiling = yield* applyWorkerToolCeiling({
            resolvedToolIds: resolved,
            parentAllowedToolIds: parentTools,
            parentProjectId: null,
            targetProjectId: projectId,
            responsibleBotId: botId,
          });
          expect(readCeiling).toEqual([ToolId.make("read"), ToolId.make("grep")]);

          // 2. Projectless parent + active "work" grant -> read + write/edit/bash
          yield* sql`
            UPDATE exodus_bot_project_grants SET access = 'work', revision = 2
            WHERE bot_id = ${botId} AND project_id = ${projectId}
          `;
          const workCeiling = yield* applyWorkerToolCeiling({
            resolvedToolIds: resolved,
            parentAllowedToolIds: parentTools,
            parentProjectId: null,
            targetProjectId: projectId,
            responsibleBotId: botId,
          });
          expect(workCeiling).toEqual(resolved);

          // 3. Parent WITH a project -> strict intersection with parent snapshot
          const projectParentCeiling = yield* applyWorkerToolCeiling({
            resolvedToolIds: resolved,
            parentAllowedToolIds: [ToolId.make("read")],
            parentProjectId: otherProjectId,
            targetProjectId: projectId,
            responsibleBotId: botId,
          });
          expect(projectParentCeiling).toEqual([ToolId.make("read")]);

          // 4. Revoked grant -> write/edit/bash denied even for projectless parent
          yield* sql`
            UPDATE exodus_bot_project_grants SET status = 'revoked', revision = 3
            WHERE bot_id = ${botId} AND project_id = ${projectId}
          `;
          const revokedCeiling = yield* applyWorkerToolCeiling({
            resolvedToolIds: resolved,
            parentAllowedToolIds: parentTools,
            parentProjectId: null,
            targetProjectId: projectId,
            responsibleBotId: botId,
          });
          expect(revokedCeiling).toEqual([ToolId.make("read"), ToolId.make("grep")]);
        }).pipe(Effect.provide(sqlLayer));
      }),
    );
  });

  describe("tool exposure, MCP creation boundary, and RPC scope policy", () => {
    it("enforces failClosed on tool exposure policy", () => {
      const catalog = buildToolCatalog([
        {
          name: "send_to_user",
          annotations: Context.make(ExodusToolCategoryTag, "conversation_core"),
        },
      ]);
      const baseSession: ToolExposureSessionContext = {
        kind: "bot_main",
        projectId: null,
        isMainBot: true,
        hasActiveProjectGrant: false,
        deferredToolSearchEnabled: true,
        allowedToolIds: new Set(["mcp__exodus__send_to_user"]),
      };

      expect(resolveToolExposureTier(catalog, baseSession, "send_to_user")).toBe("direct");
      expect(isToolCallableByPolicy(catalog, baseSession, "send_to_user")).toBe(true);
      expect(
        resolveToolExposureTier(catalog, { ...baseSession, failClosed: true }, "send_to_user"),
      ).toBe("forbidden");
      expect(
        isToolCallableByPolicy(catalog, { ...baseSession, failClosed: true }, "send_to_user"),
      ).toBe(false);
    });

    it.effect("blocks execution callers from native project creation", () =>
      Effect.gen(function* () {
        const execScope = {
          environmentId: EnvironmentId.make("env-1"),
          thread: {
            threadId: ThreadId.make("thread-1"),
            execution: { kind: "bot_main" },
          },
        } as unknown as McpInvocationScope;

        const err = yield* requireNativeProjectCreation(execScope).pipe(Effect.flip);
        expect(err.code).toBe("capability_denied");

        const nativeScope = {
          environmentId: EnvironmentId.make("env-1"),
          thread: { threadId: ThreadId.make("thread-1") },
        } as unknown as McpInvocationScope;
        yield* requireNativeProjectCreation(nativeScope);
      }),
    );

    it("resolves RPC and device list scopes through PolicyEngine facade", () => {
      expect(requiredScopeForRpcMethod(EXODUS_WS_METHODS.dispatchCommand)).toBe(
        AuthOrchestrationOperateScope,
      );
      expect(PolicyEngine.rpc.requiredScopeForMethod(EXODUS_WS_METHODS.queryEvidence)).toBe(
        AuthDiagnosticsReadScope,
      );
      expect(requiredScopeForDeviceList({})).toBe(AuthOrchestrationReadScope);
      expect(requiredScopeForDeviceList({ development: { hostId: "h1", type: "probe" } })).toBe(
        AuthOrchestrationOperateScope,
      );
    });
  });
});
