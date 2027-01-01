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
import * as NodePath from "@effect/platform-node/NodePath";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as NodeSqliteClient from "@exodus/shared/nodeSqliteClient";
import { symlinksSupported } from "@exodus/shared/testing/symlinks";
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
import { mainCaller } from "../session/Authorization.testkit.ts";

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

        const unicodeDir = path.join(tmpRoot, "中文 项目", "子 目录");
        yield* fs.makeDirectory(unicodeDir, { recursive: true });
        expect(
          (yield* checkProjectAccessDirectory(unicodeDir).pipe(Effect.provide(layer))).effect,
        ).toBe("allow");

        // Host-native protected dot-directories, network paths, and system directories are denied.
        const hostPlatform = yield* HostProcess.Platform;
        const hostSystemDir =
          hostPlatform === "win32" ? "C:\\Windows" : hostPlatform === "darwin" ? "/System" : "/etc";
        for (const blocked of [
          hostSystemDir,
          path.join(tmpRoot, ".ssh"),
          path.join(tmpRoot, ".gnupg"),
          "\\\\server\\share\\repo",
          "//server/share/repo",
        ]) {
          expect(
            (yield* checkProjectAccessDirectory(blocked).pipe(Effect.provide(layer))).effect,
          ).toBe("deny");
        }

        if (symlinksSupported && hostPlatform !== "win32" && (yield* fs.exists(hostSystemDir))) {
          const linkToSystem = path.join(tmpRoot, "alias-to-system");
          yield* fs.symlink(hostSystemDir, linkToSystem);
          expect(
            (yield* checkProjectAccessDirectory(linkToSystem).pipe(Effect.provide(layer))).effect,
          ).toBe("deny");
        }
      }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect(
      "enforces Linux system directory denials while allowing spaces and Chinese folders",
      () =>
        Effect.gen(function* () {
          const home = "/home/alice";
          const linuxLayer = Layer.mergeAll(
            NodePath.layerPosix,
            FileSystem.layerNoop({
              realPath: (target) => Effect.succeed(target),
            }),
            Layer.succeed(HostProcess.Platform, "linux"),
            Layer.succeed(HostProcess.HomeDirectory, home),
            Layer.succeed(HostProcess.Environment, {}),
          );

          expect(
            (yield* checkProjectAccessDirectory("/home/alice/中文 项目/子 目录").pipe(
              Effect.provide(linuxLayer),
            )).effect,
          ).toBe("allow");

          for (const denied of [
            "/",
            "/etc",
            "/etc/ssh",
            "/proc",
            "/sys",
            "/dev",
            "/boot",
            "/home/alice/.ssh",
            "/home/alice/.gnupg",
          ]) {
            expect(
              (yield* checkProjectAccessDirectory(denied).pipe(Effect.provide(linuxLayer))).effect,
            ).toBe("deny");
          }
        }),
    );

    it.effect(
      "enforces macOS system/case-folded denials while allowing legal Unicode and space folders",
      () =>
        Effect.gen(function* () {
          const home = "/Users/Alice";
          const darwinLayer = Layer.mergeAll(
            NodePath.layerPosix,
            FileSystem.layerNoop({
              realPath: (target) => Effect.succeed(target),
            }),
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.HomeDirectory, home),
            Layer.succeed(HostProcess.Environment, {}),
          );

          for (const allowed of [
            "/Users/Alice/中文 笔记/项目 目录",
            "/Users/Alice/My Project/Cafe\u0301",
            "/Users/Alice/Library/CloudStorage/My Notes",
            "/Users/Alice/Library/Keychains-notes",
            "/Users/Alice/Library/Keychains2",
            "/Users/Alice/Library-notes/Keychains",
            "/var/folders/ab/cd/T/中文 项目",
            "/private/var/folders/ab/cd/T/中文 项目",
          ]) {
            expect(
              (yield* checkProjectWorkspaceAdmission(allowed).pipe(Effect.provide(darwinLayer)))
                .effect,
            ).toBe("allow");
            expect(
              (yield* checkProjectAccessDirectory(allowed).pipe(Effect.provide(darwinLayer)))
                .effect,
            ).toBe("allow");
          }

          for (const denied of [
            "/",
            "/System",
            "/SYSTEM/Library",
            "/Library",
            "/Library/Preferences",
            "/etc",
            "/ETC",
            "/private/etc",
            "/private/var/db",
            "/private/var/root",
            "/private",
            "/var",
            "/users/alice/.exodus",
            "/USERS/ALICE/.T3",
            "/users/alice/.pi",
            "/Users/Alice/.ssh",
            "/Users/Alice/Library",
            "/Users/Alice/Library/Keychains",
            "/users/alice/library/keychains",
            "/USERS/ALICE/LIBRARY/KEYCHAINS/login.keychain-db",
          ]) {
            expect(
              (yield* checkProjectAccessDirectory(denied).pipe(Effect.provide(darwinLayer))).effect,
            ).toBe("deny");
          }

          for (const deniedCredential of [
            "/Users/Alice/Library",
            "/Users/Alice/Library/Keychains",
            "/users/alice/library/keychains",
            "/USERS/ALICE/LIBRARY/KEYCHAINS/login.keychain-db",
          ]) {
            expect(
              (yield* checkProjectWorkspaceAdmission(deniedCredential).pipe(
                Effect.provide(darwinLayer),
              )).effect,
            ).toBe("deny");
          }

          // NFD/NFC home normalization matches ~/Library/Keychains while keeping same-name prefixes allowed.
          const darwinNfcLayer = Layer.mergeAll(
            NodePath.layerPosix,
            FileSystem.layerNoop({
              realPath: (target) => Effect.succeed(target),
            }),
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.HomeDirectory, "/Users/Ren\u00e9"),
            Layer.succeed(HostProcess.Environment, {}),
          );
          expect(
            (yield* checkProjectWorkspaceAdmission("/Users/Rene\u0301/Library/Keychains").pipe(
              Effect.provide(darwinNfcLayer),
            )).effect,
          ).toBe("deny");
          expect(
            (yield* checkProjectAccessDirectory("/Users/Rene\u0301/Library/Keychains").pipe(
              Effect.provide(darwinNfcLayer),
            )).effect,
          ).toBe("deny");
          expect(
            (yield* checkProjectAccessDirectory("/Users/Rene\u0301/Library/Keychains-notes").pipe(
              Effect.provide(darwinNfcLayer),
            )).effect,
          ).toBe("allow");
        }),
    );

    it.effect(
      "enforces macOS ~/Library/Keychains denial and same-name prefix allowance on real temporary directories",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const fakeHome = yield* fs.makeTempDirectoryScoped({ prefix: "exodus-darwin-keychain-" });
          const keychainsDir = path.join(fakeHome, "Library", "Keychains");
          const samePrefixDir = path.join(fakeHome, "Library", "Keychains-notes");
          const workDir = path.join(fakeHome, "work");
          yield* fs.makeDirectory(keychainsDir, { recursive: true });
          yield* fs.makeDirectory(samePrefixDir, { recursive: true });
          yield* fs.makeDirectory(workDir, { recursive: true });

          const layer = Layer.mergeAll(
            Layer.succeed(HostProcess.Platform, "darwin"),
            Layer.succeed(HostProcess.HomeDirectory, fakeHome),
            Layer.succeed(HostProcess.Environment, {}),
          );

          expect(
            (yield* checkProjectWorkspaceAdmission(keychainsDir).pipe(Effect.provide(layer)))
              .effect,
          ).toBe("deny");
          expect(
            (yield* checkProjectAccessDirectory(keychainsDir).pipe(Effect.provide(layer))).effect,
          ).toBe("deny");
          expect(
            (yield* checkProjectWorkspaceAdmission(samePrefixDir).pipe(Effect.provide(layer)))
              .effect,
          ).toBe("allow");
          expect(
            (yield* checkProjectAccessDirectory(samePrefixDir).pipe(Effect.provide(layer))).effect,
          ).toBe("allow");

          if (symlinksSupported) {
            const alias = path.join(workDir, "keychains-alias");
            yield* fs.symlink(keychainsDir, alias);
            expect(
              (yield* checkProjectWorkspaceAdmission(alias).pipe(Effect.provide(layer))).effect,
            ).toBe("deny");
            expect(
              (yield* checkProjectAccessDirectory(alias).pipe(Effect.provide(layer))).effect,
            ).toBe("deny");
          }
        }).pipe(Effect.provide(NodeServices.layer)),
    );

    it.effect(
      "enforces Windows system/UNC/drive-relative denials while allowing legal drive folders with spaces and Chinese",
      () =>
        Effect.gen(function* () {
          const home = "C:\\Users\\Alice";
          const winLayer = Layer.mergeAll(
            NodePath.layerWin32,
            FileSystem.layerNoop({
              realPath: (target) => Effect.succeed(target),
            }),
            Layer.succeed(HostProcess.Platform, "win32"),
            Layer.succeed(HostProcess.HomeDirectory, home),
            Layer.succeed(HostProcess.Environment, {
              SystemRoot: "E:\\WinSys",
              ProgramData: "C:\\ProgramData",
              APPDATA: "D:\\Profiles\\Alice\\Roaming",
              LocalAppData: "E:\\Profiles\\Alice\\Local",
            }),
          );

          for (const allowed of [
            "C:\\Users\\Alice\\我的 项目\\中文 笔记",
            "D:\\Work\\Space Dir (2026)\\子目录",
            "C:\\Users\\Alice\\AppData\\Local\\Temp\\exodus-test",
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect-notes",
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Credentials2",
            "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials-dev",
            "D:\\Profiles\\Alice\\Roaming\\MyApp",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Protect-notes",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Credentials2",
            "E:\\Profiles\\Alice\\Local\\Temp\\exodus-test",
            "E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials-backup",
          ]) {
            expect(
              (yield* checkProjectWorkspaceAdmission(allowed).pipe(Effect.provide(winLayer)))
                .effect,
            ).toBe("allow");
            expect(
              (yield* checkProjectAccessDirectory(allowed).pipe(Effect.provide(winLayer))).effect,
            ).toBe("allow");
          }

          for (const denied of [
            "C:\\",
            "D:\\",
            "C:\\Windows",
            "c:\\windows\\system32",
            "D:\\Windows\\System32",
            "E:\\WinSys\\System32",
            "C:\\ProgramData",
            "C:\\Program Files",
            "C:\\Program Files (x86)",
            "C:\\System Volume Information",
            "C:\\$Recycle.Bin",
            "\\Users\\Alice\\repo",
            "C:repo",
            "\\\\server\\share\\repo",
            "//server/share/repo",
            "\\\\?\\C:\\Users\\Alice\\repo",
            "\\\\.\\pipe\\exodus",
            "c:\\users\\alice\\.exodus",
            "C:\\USERS\\ALICE\\.T3",
            "C:\\Users\\Alice\\.ssh",
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
            "c:\\users\\alice\\appdata\\roaming\\microsoft\\protect\\s-1-5-21",
            "C:/Users/Alice/AppData/Roaming/Microsoft/Credentials",
            "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials",
            "c:\\users\\alice\\appdata\\local\\microsoft\\credentials\\vault",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Protect",
            "d:\\profiles\\alice\\roaming\\microsoft\\credentials\\item",
            "E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials",
            "e:\\profiles\\alice\\local\\microsoft\\credentials\\item",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft",
            "E:\\Profiles\\Alice\\Local\\Microsoft",
          ]) {
            expect(
              (yield* checkProjectAccessDirectory(denied).pipe(Effect.provide(winLayer))).effect,
            ).toBe("deny");
          }

          for (const deniedCredential of [
            "C:\\Users\\Alice\\AppData\\Roaming\\Microsoft\\Protect",
            "c:\\users\\alice\\appdata\\roaming\\microsoft\\protect\\s-1-5-21",
            "C:/Users/Alice/AppData/Roaming/Microsoft/Credentials",
            "C:\\Users\\Alice\\AppData\\Local\\Microsoft\\Credentials",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft\\Protect",
            "d:\\profiles\\alice\\roaming\\microsoft\\credentials\\item",
            "E:\\Profiles\\Alice\\Local\\Microsoft\\Credentials",
            "D:\\Profiles\\Alice\\Roaming\\Microsoft",
            "E:\\Profiles\\Alice\\Local\\Microsoft",
          ]) {
            expect(
              (yield* checkProjectWorkspaceAdmission(deniedCredential).pipe(
                Effect.provide(winLayer),
              )).effect,
            ).toBe("deny");
          }
        }),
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
        expect(yield* isInternal(path.join(appDir, "new", "draft.txt"))).toBe(false);
        if (symlinksSupported) {
          const alias = path.join(tmpRoot, "repo-alias");
          yield* fs.symlink(appDir, alias);
          expect(yield* isInternal(path.join(alias, "new", "draft.txt"))).toBe(false);

          // An unresolved link is not equivalent to a missing ordinary file.
          const unresolved = path.join(appDir, "unresolved");
          yield* fs.symlink(path.join(tmpRoot, "missing-fixture"), unresolved);
          expect(yield* isInternal(unresolved)).toBe(true);
          expect(yield* isInternal(path.join(unresolved, "draft.txt"))).toBe(true);
          const protectedAlias = path.join(appDir, "protected-alias");
          yield* fs.symlink(config.secretsDir, protectedAlias);
          expect(yield* isInternal(path.join(protectedAlias, "not-created.json"))).toBe(true);
          const loop = path.join(appDir, "loop");
          yield* fs.symlink(loop, loop);
          expect(yield* isInternal(loop)).toBe(true);
        }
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

    it("retains frozen Main file-change candidates without granting shell authority", () => {
      const frozen = ["read", "write", "edit", "bash", "powershell"].map((tool) =>
        ToolId.make(tool),
      );
      const live = {
        caller: { ...mainCaller, projectId: null },
        isMain: 1,
        deletionBarrierAt: null,
      };
      expect(PolicyEngine.tools.restrictLiveTools(frozen, live, undefined)).toEqual(
        ["read", "write", "edit"].map((tool) => ToolId.make(tool)),
      );
      expect(PolicyEngine.tools.restrictLiveTools([ToolId.make("read")], live, undefined)).toEqual([
        ToolId.make("read"),
      ]);
      for (const kind of ["room_member", "bot_fork", "ephemeral_worker"] as const) {
        expect(
          PolicyEngine.tools.restrictLiveTools(
            frozen,
            {
              ...live,
              caller: { ...live.caller, kind },
            },
            undefined,
          ),
        ).toEqual([ToolId.make("read")]);
      }
    });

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
