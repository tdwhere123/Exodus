import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";
import {
  isToolCallableByPolicy,
  isToolListedByPolicy,
  isToolSearchableByPolicy,
  listDirectToolNamesForSession,
  parseMcpToolExposureMode,
  resolveToolExposureTier,
  type ToolExposureSessionContext,
} from "../../../src/access/policy/PolicyEngine.ts";
import { ProjectId } from "@exodus/contracts/protocol/identity";
import { resolveToolCeiling } from "@exodus/provider-core/server/toolCeiling";
import { describe, expect, it } from "@effect/vitest";
import { Schema } from "effect";
import { Tool } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Result from "effect/Result";

import { resolveFrozenToolIds } from "../../../src/execution/context/frozenToolAdmission.ts";
import { ServerSettingsService } from "../../../src/host/settings/serverSettings.ts";
import { ExodusToolkit } from "../../../src/transport/mcp/toolkits/communication/collaboration/tools.ts";
import {
  buildToolCatalog,
  ContinueContextToolName,
  EXODUS_TOOL_CATEGORIES,
  ExodusToolCategoryTag,
  ExodusToolExposureHintsTag,
  EventReadToolName,
  EventSearchToolName,
  ExtensionAssistantToolName,
  PublicFeedToolName,
  MatterToolName,
  ExternalMcpToolsName,
  ExternalMcpCallName,
  ManagedSkillFileToolName,
  getCatalogToolCategory,
  isValidExodusToolCategory,
  readDeclaredExodusToolCategory,
  RoomInviteMemberToolName,
  RoomInviteRosterToolName,
  RoomReplyToInviterToolName,
  TOOL_SEARCH_NAME,
  ToolCatalogValidationError,
  validateToolCatalog,
  type ExodusToolCategory,
  type ExodusToolRegistrationDescriptor,
} from "../../../src/access/tool-policy/toolCatalog.ts";
import { AttachmentToolkit } from "../../../src/transport/mcp/toolkits/content/attachment/tools.ts";
import { DeviceToolkit } from "../../../src/transport/mcp/toolkits/environment/device/tools.ts";
import { RemoteHostToolkit } from "../../../src/transport/mcp/toolkits/environment/remoteHost/tools.ts";
import { EnvironmentToolkit } from "../../../src/transport/mcp/toolkits/environment/environment/tools.ts";
import { advertisedJsonSchema } from "../../../src/transport/mcp/server/advertisedJsonSchema.ts";
import { decodeAsAdvertised } from "../../../src/transport/mcp/transport/specialTools.ts";
import { HtmlToolkit } from "../../../src/transport/mcp/toolkits/content/html/tools.ts";
import { IssuesToolkit } from "../../../src/transport/mcp/toolkits/workspace/issues/tools.ts";
import { MessageToolkit } from "../../../src/transport/mcp/toolkits/communication/message/tools.ts";
import { OrchestratorToolkit } from "../../../src/transport/mcp/toolkits/communication/orchestrator/tools.ts";
import { PreviewToolkit } from "../../../src/transport/mcp/toolkits/environment/preview/tools.ts";
import { PreviewControlsToolkit } from "../../../src/transport/mcp/toolkits/environment/previewControls/tools.ts";
import { ProjectToolkit } from "../../../src/transport/mcp/toolkits/workspace/project/tools.ts";
import { PullRequestsToolkit } from "../../../src/transport/mcp/toolkits/workspace/pullRequests/tools.ts";
import { ThemeToolkit } from "../../../src/transport/mcp/toolkits/environment/theme/tools.ts";
import { ThreadToolkit } from "../../../src/transport/mcp/toolkits/communication/thread/tools.ts";
import { ToolSearchToolkit } from "../../../src/transport/mcp/toolkits/communication/toolSearch/tools.ts";
import { WorkflowToolkit } from "../../../src/transport/mcp/toolkits/communication/workflow/tools.ts";
import { WorktreeToolkit } from "../../../src/transport/mcp/toolkits/workspace/worktree/tools.ts";

const projectId = ProjectId.make("project:policy-test");

const ALL_PRODUCTION_TOOLKITS = [
  ExodusToolkit,
  MessageToolkit,
  HtmlToolkit,
  ToolSearchToolkit,
  OrchestratorToolkit,
  ThreadToolkit,
  WorkflowToolkit,
  AttachmentToolkit,
  ProjectToolkit,
  EnvironmentToolkit,
  ThemeToolkit,
  PreviewControlsToolkit,
  WorktreeToolkit,
  PullRequestsToolkit,
  IssuesToolkit,
  PreviewToolkit,
  DeviceToolkit,
  RemoteHostToolkit,
] as const;

const descriptorFromTool = (tool: Tool.Any): ExodusToolRegistrationDescriptor => ({
  name: tool.name,
  description: Tool.getDescription(tool),
  annotations: tool.annotations,
});

const PRODUCTION_DESCRIPTORS: ReadonlyArray<ExodusToolRegistrationDescriptor> =
  ALL_PRODUCTION_TOOLKITS.flatMap((toolkit) =>
    Object.values(toolkit.tools as Record<string, Tool.Any>).map(descriptorFromTool),
  );

const PRODUCTION_CATALOG = buildToolCatalog(PRODUCTION_DESCRIPTORS);
const ALL_REGISTERED_TOOLS = PRODUCTION_CATALOG.entries.map((entry) => entry.name);

const ALL_MCP_CEILING = resolveToolCeiling({
  allowedToolIds: ALL_REGISTERED_TOOLS.map((name) => `mcp__exodus__${name}`),
});

const makeSession = (
  overrides: Partial<ToolExposureSessionContext> = {},
): ToolExposureSessionContext => ({
  kind: "bot_main",
  projectId: null,
  isMainBot: true,
  hasActiveProjectGrant: false,
  deferredToolSearchEnabled: true,
  allowedToolIds: ALL_MCP_CEILING,
  ...overrides,
});

describe("toolExposurePolicy", () => {
  it("publishes a no-argument public feed tool and rejects model-supplied targets", () => {
    const tool = EnvironmentToolkit.tools[PublicFeedToolName];
    expect(advertisedJsonSchema(tool)).toMatchObject({ type: "object" });
    const decode = Schema.decodeUnknownResult(
      decodeAsAdvertised(EnvironmentToolkit).tools[PublicFeedToolName].parametersSchema,
    );
    expect(Result.isSuccess(decode({}))).toBe(true);
    expect(Result.isFailure(decode({ feedUrl: "https://unrequested.example/" }))).toBe(true);
    expect(Result.isFailure(decode({ runId: "other-run" }))).toBe(true);
  });

  it("only offers a public feed follow to a Main run with that frozen capability", () => {
    const allowedToolIds = resolveToolCeiling({
      allowedToolIds: [`mcp__exodus__${PublicFeedToolName}`],
    });
    const main = makeSession({ isMainBot: false, allowedToolIds });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, main, PublicFeedToolName)).toBe("deferred");
    for (const session of [
      makeSession({ allowedToolIds: undefined }),
      makeSession({ allowedToolIds: new Set() }),
      ...(
        ["native_thread", "outside_client", "room_member", "bot_fork", "ephemeral_worker"] as const
      ).map((kind) => makeSession({ kind, allowedToolIds })),
    ]) {
      expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, PublicFeedToolName)).toBe(false);
      expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, PublicFeedToolName)).toBe(false);
      expect(
        isToolListedByPolicy(PRODUCTION_CATALOG, session, PublicFeedToolName, {
          mode: "catalog",
          isDeferredLoaded: true,
        }),
      ).toBe(false);
    }
  });

  it("only offers context continuation directly to a Main run with that frozen capability", () => {
    const allowedToolIds = resolveToolCeiling({
      allowedToolIds: [`mcp__exodus__${ContinueContextToolName}`],
    });
    const main = makeSession({ isMainBot: false, allowedToolIds });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, main, ContinueContextToolName)).toBe(
      "direct",
    );
    expect(isToolCallableByPolicy(PRODUCTION_CATALOG, main, ContinueContextToolName)).toBe(true);
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, main, ContinueContextToolName)).toBe(true);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, main, ContinueContextToolName, {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(true);
    for (const session of [
      makeSession({ allowedToolIds: undefined }),
      makeSession({ allowedToolIds: new Set() }),
      ...(
        ["native_thread", "outside_client", "room_member", "bot_fork", "ephemeral_worker"] as const
      ).map((kind) => makeSession({ kind, allowedToolIds })),
    ]) {
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, ContinueContextToolName)).toBe(
        "forbidden",
      );
      expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, ContinueContextToolName)).toBe(
        false,
      );
      expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, ContinueContextToolName)).toBe(
        false,
      );
      expect(
        isToolListedByPolicy(PRODUCTION_CATALOG, session, ContinueContextToolName, {
          mode: "catalog",
          isDeferredLoaded: true,
        }),
      ).toBe(false);
    }
  });

  it("reserves shared matters for a Main run with the capability", () => {
    const allowedToolIds = resolveToolCeiling({ allowedToolIds: ["mcp__exodus__exodus_matters"] });
    for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
      const session = makeSession({ kind, allowedToolIds });
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, MatterToolName)).toBe(
        kind === "bot_main" ? "deferred" : "forbidden",
      );
      expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, MatterToolName)).toBe(
        kind === "bot_main",
      );
      expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, MatterToolName)).toBe(
        kind === "bot_main",
      );
    }
    expect(
      resolveToolExposureTier(
        PRODUCTION_CATALOG,
        makeSession({ allowedToolIds: undefined }),
        MatterToolName,
      ),
    ).toBe("forbidden");
  });
  it("keeps extension installation requests in Main and requires a frozen ceiling for Worker resources", () => {
    const delegated = [ExternalMcpToolsName, ExternalMcpCallName, ManagedSkillFileToolName];
    const names = [ExtensionAssistantToolName, ...delegated];
    const catalog = buildToolCatalog(
      names.map((name) => ({
        name,
        description: name,
        annotations: Context.make(ExodusToolCategoryTag, "appearance_and_environment"),
      })),
    );
    const allowedToolIds = resolveToolCeiling({
      allowedToolIds: names.map((name) => "mcp__exodus__" + name),
    });
    const worker = makeSession({ kind: "ephemeral_worker", allowedToolIds });
    expect(
      resolveToolExposureTier(catalog, makeSession({ allowedToolIds }), ExtensionAssistantToolName),
    ).toBe("deferred");
    expect(resolveToolExposureTier(catalog, worker, ExtensionAssistantToolName)).toBe("forbidden");
    for (const name of delegated) {
      expect(resolveToolExposureTier(catalog, worker, name)).toBe("deferred");
      expect(resolveToolExposureTier(catalog, { ...worker, allowedToolIds: undefined }, name)).toBe(
        "forbidden",
      );
      expect(resolveToolExposureTier(catalog, { ...worker, allowedToolIds: new Set() }, name)).toBe(
        "forbidden",
      );
    }
  });

  it("exposes event lookup tools as deferred for Main/Room/Fork, direct for allowed Workers, and forbidden for native/outside", () => {
    const names = [EventSearchToolName, EventReadToolName] as const;
    const allowedToolIds = resolveToolCeiling({
      allowedToolIds: names.map((name) => `mcp__exodus__${name}`),
    });
    for (const name of names) {
      expect(PRODUCTION_CATALOG.byName.get(name)?.allowEphemeralWorker).toBe(true);
      expect(PRODUCTION_CATALOG.byName.get(name)?.nativeDirect).toBe(false);

      for (const kind of ["bot_main", "room_member", "bot_fork"] as const) {
        const session = makeSession({ kind, isMainBot: false, allowedToolIds });
        expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, name)).toBe("deferred");
        expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, name)).toBe(true);
        expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, name)).toBe(true);
        expect(
          isToolListedByPolicy(PRODUCTION_CATALOG, session, name, {
            mode: "deferred",
            isDeferredLoaded: false,
          }),
        ).toBe(false);
        expect(
          isToolListedByPolicy(PRODUCTION_CATALOG, session, name, {
            mode: "deferred",
            isDeferredLoaded: true,
          }),
        ).toBe(true);
        expect(
          isToolListedByPolicy(PRODUCTION_CATALOG, session, name, {
            mode: "direct",
            isDeferredLoaded: false,
          }),
        ).toBe(false);
        expect(
          resolveToolExposureTier(
            PRODUCTION_CATALOG,
            { ...session, allowedToolIds: undefined },
            name,
          ),
        ).toBe("forbidden");
        expect(
          resolveToolExposureTier(
            PRODUCTION_CATALOG,
            { ...session, allowedToolIds: new Set() },
            name,
          ),
        ).toBe("forbidden");
      }

      const allowedWorker = makeSession({
        kind: "ephemeral_worker",
        isMainBot: false,
        allowedToolIds,
      });
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, allowedWorker, name)).toBe("direct");
      expect(isToolCallableByPolicy(PRODUCTION_CATALOG, allowedWorker, name)).toBe(true);
      expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, allowedWorker, name)).toBe(true);
      expect(
        isToolListedByPolicy(PRODUCTION_CATALOG, allowedWorker, name, {
          mode: "direct",
          isDeferredLoaded: false,
        }),
      ).toBe(true);
      for (const deniedWorker of [
        makeSession({ kind: "ephemeral_worker", isMainBot: false, allowedToolIds: undefined }),
        makeSession({ kind: "ephemeral_worker", isMainBot: false, allowedToolIds: new Set() }),
      ]) {
        expect(resolveToolExposureTier(PRODUCTION_CATALOG, deniedWorker, name)).toBe("forbidden");
        expect(isToolCallableByPolicy(PRODUCTION_CATALOG, deniedWorker, name)).toBe(false);
        expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, deniedWorker, name)).toBe(false);
      }

      for (const kind of ["native_thread", "outside_client"] as const) {
        for (const ceiling of [allowedToolIds, undefined] as const) {
          const session = makeSession({ kind, isMainBot: false, allowedToolIds: ceiling });
          expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, name)).toBe("forbidden");
          expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, name)).toBe(false);
          expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, name)).toBe(false);
          expect(
            isToolListedByPolicy(PRODUCTION_CATALOG, session, name, {
              mode: "catalog",
              isDeferredLoaded: true,
            }),
          ).toBe(false);
        }
      }
    }
  });

  it("builds and validates the full production tool catalog from declared categories without duplicates", () => {
    expect(PRODUCTION_CATALOG.entries.length).toBe(PRODUCTION_DESCRIPTORS.length);
    expect(PRODUCTION_CATALOG.byName.has("html_preview")).toBe(true);
    expect(PRODUCTION_CATALOG.byName.has("preview_snapshot")).toBe(true);
    expect(PRODUCTION_CATALOG.byName.has("device_screenshot")).toBe(true);
    expect(PRODUCTION_CATALOG.byName.has(TOOL_SEARCH_NAME)).toBe(true);

    const declaredCategories = new Set(PRODUCTION_CATALOG.entries.map((entry) => entry.category));
    expect(declaredCategories).toEqual(new Set(EXODUS_TOOL_CATEGORIES));

    for (const toolName of ALL_REGISTERED_TOOLS) {
      const category = getCatalogToolCategory(PRODUCTION_CATALOG, toolName);
      expect(isValidExodusToolCategory(category)).toBe(true);
    }

    expect(getCatalogToolCategory(PRODUCTION_CATALOG, TOOL_SEARCH_NAME)).toBe("discovery");
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "send_to_user")).toBe("conversation_core");
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_history_search")).toBe(
      "conversation_history",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_history_read")).toBe(
      "conversation_history",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_history_context")).toBe(
      "conversation_history",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, ContinueContextToolName)).toBe(
      "conversation_history",
    );
    expect(PRODUCTION_CATALOG.byName.get("exodus_history_search")?.allowEphemeralWorker).toBe(
      false,
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "update_self_agreement")).toBe(
      "persona_self_write",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_create_bots")).toBe("bot_management");
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_list_bot_models")).toBe(
      "bot_management",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "exodus_start_worker")).toBe(
      "worker_dispatch",
    );
    expect(getCatalogToolCategory(PRODUCTION_CATALOG, "task_status")).toBe("project_orchestration");
    expect(PRODUCTION_CATALOG.byName.get("task_status")?.nativeDirect).toBe(true);
    expect(PRODUCTION_CATALOG.byName.get("send_to_user")?.allowEphemeralWorker).toBe(false);

    expect(readDeclaredExodusToolCategory(Context.empty())).toBeUndefined();
    expect(
      readDeclaredExodusToolCategory(
        Context.make(ExodusToolCategoryTag, "unknown_category" as ExodusToolCategory),
      ),
    ).toBeUndefined();
    expect(
      readDeclaredExodusToolCategory(Context.make(ExodusToolCategoryTag, "project_issue")),
    ).toBe("project_issue");
  });

  it.effect("fails closed on missing, invalid, empty, or duplicate tool declarations", () =>
    Effect.gen(function* () {
      const missingCategory: ExodusToolRegistrationDescriptor = {
        name: "unannotated_tool",
        description: "Missing category",
        annotations: Context.empty(),
      };
      const missingResult = yield* Effect.result(validateToolCatalog([missingCategory]));
      expect(Result.isFailure(missingResult)).toBe(true);
      if (Result.isFailure(missingResult)) {
        expect(missingResult.failure).toBeInstanceOf(ToolCatalogValidationError);
        expect(missingResult.failure.code).toBe("missing_category");
        expect(missingResult.failure.toolName).toBe("unannotated_tool");
      }

      const invalidCategory: ExodusToolRegistrationDescriptor = {
        name: "bad_category_tool",
        description: "Bad category",
        annotations: Context.make(ExodusToolCategoryTag, "not_a_category" as ExodusToolCategory),
      };
      const invalidResult = yield* Effect.result(validateToolCatalog([invalidCategory]));
      expect(Result.isFailure(invalidResult)).toBe(true);
      if (Result.isFailure(invalidResult)) {
        expect(invalidResult.failure.code).toBe("invalid_category");
        expect(invalidResult.failure.toolName).toBe("bad_category_tool");
      }

      const emptyToolId: ExodusToolRegistrationDescriptor = {
        name: "   ",
        description: "Blank ID",
        annotations: Context.make(ExodusToolCategoryTag, "conversation_core"),
      };
      const emptyResult = yield* Effect.result(validateToolCatalog([emptyToolId]));
      expect(Result.isFailure(emptyResult)).toBe(true);
      if (Result.isFailure(emptyResult)) {
        expect(emptyResult.failure.code).toBe("invalid_tool_id");
      }

      const firstTool: ExodusToolRegistrationDescriptor = {
        name: "duplicate_tool",
        description: "First copy",
        annotations: Context.make(ExodusToolCategoryTag, "conversation_core"),
      };
      const secondTool: ExodusToolRegistrationDescriptor = {
        name: "duplicate_tool",
        description: "Second copy",
        annotations: Context.make(ExodusToolCategoryTag, "project_issue"),
      };
      const duplicateResult = yield* Effect.result(validateToolCatalog([firstTool, secondTool]));
      expect(Result.isFailure(duplicateResult)).toBe(true);
      if (Result.isFailure(duplicateResult)) {
        expect(duplicateResult.failure.code).toBe("duplicate_tool_id");
        expect(duplicateResult.failure.toolName).toBe("duplicate_tool");
      }
    }),
  );

  it("keeps the proposal-only workflow tool off Worker, Room, Fork and external callers", () => {
    expect(
      resolveToolExposureTier(PRODUCTION_CATALOG, makeSession(), WorkflowPlanProposalToolName),
    ).toBe("deferred");
    for (const kind of [
      "room_member",
      "bot_fork",
      "ephemeral_worker",
      "native_thread",
      "outside_client",
    ] as const)
      expect(
        resolveToolExposureTier(
          PRODUCTION_CATALOG,
          makeSession({ kind }),
          WorkflowPlanProposalToolName,
        ),
      ).toBe("forbidden");
  });

  it("blocks all repository, PR, issue, worktree, preview, device, and ADE tools on projectless sessions", () => {
    const projectTools = [
      "exodus_project_list",
      "exodus_project_create",
      "exodus_worktree_handoff",
      "exodus_worktree_status",
      "pull_request_read",
      "pull_request_create",
      "list_issues",
      "preview_open",
      "preview_snapshot",
      "device_open",
      "exodus_thread_launch",
      "exodus_workflow",
    ];
    for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
      const session = makeSession({
        kind,
        projectId: null,
        hasActiveProjectGrant: true,
        isMainBot: kind === "bot_main",
      });
      for (const tool of projectTools) {
        expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, tool)).toBe("forbidden");
        expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, session, tool)).toBe(false);
        expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, tool)).toBe(false);
        expect(
          isToolListedByPolicy(PRODUCTION_CATALOG, session, tool, {
            mode: "deferred",
            isDeferredLoaded: true,
          }),
        ).toBe(false);
      }
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, "unknown_future_tool")).toBe(
        "forbidden",
      );
    }
  });

  it("keeps projectless Main Bot first-turn direct set minimal and gates Bot creation and model discovery to Main Bot", () => {
    const mainProjectless = makeSession({
      kind: "bot_main",
      projectId: null,
      isMainBot: true,
      allowedToolIds: new Set(
        [...ALL_MCP_CEILING].filter((id) => id !== "mcp__exodus__task_status"),
      ),
    });
    expect(
      resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "update_self_agreement"),
    ).toBe("direct");
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "update_self_habits")).toBe(
      "direct",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "exodus_create_bots")).toBe(
      "direct",
    );
    expect(
      resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "exodus_list_bot_models"),
    ).toBe("direct");
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "send_to_user")).toBe(
      "direct",
    );
    expect(
      resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "exodus_start_worker"),
    ).toBe("deferred");
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "html_render")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "html_preview")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, mainProjectless, "exodus_ui")).toBe(
      "deferred",
    );
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, mainProjectless, "exodus_ui")).toBe(true);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, mainProjectless, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, mainProjectless, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: true,
      }),
    ).toBe(true);

    const listedDeferred = ALL_REGISTERED_TOOLS.filter((tool) =>
      isToolListedByPolicy(PRODUCTION_CATALOG, mainProjectless, tool, {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    );
    expect(listedDeferred.sort()).toEqual(
      [
        "update_self_agreement",
        "update_self_habits",
        "exodus_create_bots",
        "exodus_list_bot_models",
        "exodus_history_search",
        "exodus_history_read",
        "exodus_history_context",
        ContinueContextToolName,
        "exodus_hosts_list",
        "exodus_request_project_access",
        "send_to_user",
        "request_secret",
        "exodus_pending_request",
        "exodus_submit_output",
        TOOL_SEARCH_NAME,
      ].sort(),
    );

    for (const restricted of [
      makeSession({ kind: "bot_main", isMainBot: false }),
      makeSession({ kind: "room_member", isMainBot: true }),
      makeSession({ kind: "bot_fork", isMainBot: true }),
    ]) {
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, restricted, "exodus_create_bots")).toBe(
        "forbidden",
      );
      expect(
        resolveToolExposureTier(PRODUCTION_CATALOG, restricted, "exodus_list_bot_models"),
      ).toBe("forbidden");
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, restricted, ContinueContextToolName)).toBe(
        restricted.kind === "bot_main" ? "direct" : "forbidden",
      );
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, restricted, "update_self_agreement")).toBe(
        "direct",
      );
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, restricted, "exodus_start_worker")).toBe(
        "deferred",
      );
    }
  });

  it("exposes task status directly on a projectless Bot wake with the frozen tool grant", () => {
    for (const [allowedToolIds, tier] of [
      [undefined, "forbidden"],
      [new Set(["mcp__exodus__send_to_user"]), "forbidden"],
      [new Set(["mcp__exodus__task_status"]), "direct"],
    ] as const) {
      const session = makeSession({ allowedToolIds });
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, "task_status")).toBe(tier);
      expect(
        isToolListedByPolicy(PRODUCTION_CATALOG, session, "task_status", {
          mode: "deferred",
          isDeferredLoaded: false,
        }),
      ).toBe(tier === "direct");
    }
  });

  it("moves project tools into deferred catalog only when projectId and grant are both active", () => {
    const grantedMain = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: true,
      isMainBot: true,
    });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "pull_request_list")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "exodus_worktree_status")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "list_issues")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "preview_snapshot")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "device_list")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "exodus_start_worker")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "delegate_task")).toBe(
      "forbidden",
    );
    expect(isToolCallableByPolicy(PRODUCTION_CATALOG, grantedMain, "delegate_task")).toBe(false);
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, grantedMain, "delegate_task")).toBe(false);
    for (const kind of ["room_member", "bot_fork"] as const) {
      const granted = makeSession({
        kind,
        projectId,
        hasActiveProjectGrant: true,
        isMainBot: false,
      });
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, granted, "exodus_start_worker")).toBe(
        "deferred",
      );
    }
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "exodus_ui")).toBe("deferred");
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, grantedMain, "html_render")).toBe(
      "deferred",
    );
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, grantedMain, "exodus_ui")).toBe(true);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, grantedMain, "exodus_ui", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, grantedMain, "pull_request_list", {
        mode: "deferred",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, grantedMain, "pull_request_list", {
        mode: "deferred",
        isDeferredLoaded: true,
      }),
    ).toBe(true);
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, grantedMain, "pull_request_list")).toBe(
      true,
    );

    const revokedMain = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: false,
      isMainBot: true,
    });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, revokedMain, "pull_request_list")).toBe(
      "forbidden",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, revokedMain, "exodus_worktree_status")).toBe(
      "forbidden",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, revokedMain, "exodus_start_worker")).toBe(
      "forbidden",
    );
    expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, revokedMain, "pull_request_list")).toBe(
      false,
    );
  });

  it("forbids persona self-writes, exodus_create_bots, exodus_start_worker, and worker-restricted tools for Workers", () => {
    const worker = makeSession({
      kind: "ephemeral_worker",
      projectId,
      hasActiveProjectGrant: true,
      isMainBot: false,
      allowedToolIds: ALL_MCP_CEILING,
    });
    for (const forbidden of [
      "update_self_agreement",
      "update_self_habits",
      "exodus_create_bots",
      "exodus_list_bot_models",
      "exodus_start_worker",
      "exodus_request_project_access",
      "exodus_history_search",
      "exodus_history_read",
      "exodus_history_context",
      ContinueContextToolName,
      "send_to_user",
    ]) {
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, worker, forbidden)).toBe("forbidden");
      expect(isToolCallableByPolicy(PRODUCTION_CATALOG, worker, forbidden)).toBe(false);
      expect(isToolSearchableByPolicy(PRODUCTION_CATALOG, worker, forbidden)).toBe(false);
    }
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, worker, "exodus_submit_output")).toBe(
      "direct",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, worker, "pull_request_read")).toBe(
      "deferred",
    );

    const narrowWorker = makeSession({
      kind: "ephemeral_worker",
      projectId,
      hasActiveProjectGrant: true,
      allowedToolIds: resolveToolCeiling({ allowedToolIds: ["tool_search", "read"] }),
    });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, narrowWorker, "pull_request_read")).toBe(
      "forbidden",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, narrowWorker, "exodus_submit_output")).toBe(
      "forbidden",
    );
  });

  it("exposes ONLY the declared direct set when search is OFF (never dumping deferred tools)", () => {
    const grantedSearchOff = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: true,
      deferredToolSearchEnabled: false,
    });
    for (const mode of ["default", "direct"] as const) {
      const listed = ALL_REGISTERED_TOOLS.filter((tool) =>
        isToolListedByPolicy(PRODUCTION_CATALOG, grantedSearchOff, tool, {
          mode,
          isDeferredLoaded: false,
        }),
      );
      expect(listed).not.toContain(TOOL_SEARCH_NAME);
      expect(listed).not.toContain("pull_request_list");
      expect(listed).not.toContain("exodus_worktree_handoff");
      expect(listed).not.toContain("exodus_start_worker");
      expect(listed.sort()).toEqual(
        [
          "update_self_agreement",
          "update_self_habits",
          "exodus_create_bots",
          "exodus_list_bot_models",
          "exodus_history_search",
          "exodus_history_read",
          "exodus_history_context",
          ContinueContextToolName,
          "exodus_hosts_list",
          "exodus_request_project_access",
          "send_to_user",
          "request_secret",
          "exodus_pending_request",
          "exodus_submit_output",
        ].sort(),
      );
    }
    expect(
      listDirectToolNamesForSession(
        PRODUCTION_CATALOG,
        grantedSearchOff,
        ALL_REGISTERED_TOOLS,
      ).toSorted(),
    ).toEqual(
      [
        "update_self_agreement",
        "update_self_habits",
        "exodus_create_bots",
        "exodus_list_bot_models",
        "exodus_history_search",
        "exodus_history_read",
        "exodus_history_context",
        ContinueContextToolName,
        "exodus_hosts_list",
        "exodus_request_project_access",
        "send_to_user",
        "request_secret",
        "exodus_pending_request",
        "exodus_submit_output",
      ].sort(),
    );
  });

  it("loads remote workspace read only from a frozen authorized persona ceiling", () => {
    const name = "exodus_remote_workspace_read";
    const allowedToolIds = resolveToolCeiling({ allowedToolIds: [`mcp__exodus__${name}`] });
    const main = makeSession({ allowedToolIds });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, main, name)).toBe("deferred");
    for (const session of [
      makeSession({ allowedToolIds: undefined }),
      makeSession({ allowedToolIds: new Set() }),
      makeSession({ kind: "ephemeral_worker", allowedToolIds }),
      makeSession({ kind: "outside_client", allowedToolIds }),
    ])
      expect(resolveToolExposureTier(PRODUCTION_CATALOG, session, name)).toBe("forbidden");
  });

  it("supports native_thread progressive exposure while failing closed on failClosed sessions", () => {
    const nativeThread = makeSession({
      kind: "native_thread",
      projectId: null,
      isMainBot: false,
      hasActiveProjectGrant: false,
      allowedToolIds: undefined,
    });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, nativeThread, "task_status")).toBe("direct");
    expect(isToolCallableByPolicy(PRODUCTION_CATALOG, nativeThread, "task_status")).toBe(true);
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, nativeThread, "preview_open")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, nativeThread, "update_self_agreement")).toBe(
      "forbidden",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, nativeThread, "exodus_create_bots")).toBe(
      "forbidden",
    );
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, nativeThread, "preview_open", {
        mode: "direct",
        isDeferredLoaded: false,
      }),
    ).toBe(false);
    expect(
      isToolListedByPolicy(PRODUCTION_CATALOG, nativeThread, "preview_open", {
        mode: "default",
        isDeferredLoaded: false,
      }),
    ).toBe(true);

    const closed = makeSession({ failClosed: true });
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, closed, "update_self_agreement")).toBe(
      "forbidden",
    );
    expect(resolveToolExposureTier(PRODUCTION_CATALOG, closed, TOOL_SEARCH_NAME)).toBe("forbidden");
    expect(parseMcpToolExposureMode(["catalog"])).toBe("catalog");
    expect(parseMcpToolExposureMode("direct")).toBe("direct");
    expect(parseMcpToolExposureMode("deferred")).toBe("deferred");
    expect(parseMcpToolExposureMode(undefined)).toBe("default");
  });

  it("derives exposure tiers from declarative categories and hints on custom catalogs without central lists", () => {
    const syntheticTools = [
      Tool.make("custom_preview_probe", {
        description: "Custom preview check.",
        success: Schema.Struct({}),
      }).annotate(ExodusToolCategoryTag, "project_preview"),
      Tool.make("custom_native_direct_orchestration", {
        description: "Custom orchestration direct for native threads.",
        success: Schema.Struct({}),
      })
        .annotate(ExodusToolCategoryTag, "project_orchestration")
        .annotate(ExodusToolExposureHintsTag, { nativeDirect: true }),
      Tool.make("custom_worker_blocked_core", {
        description: "Custom core tool blocked for workers.",
        success: Schema.Struct({}),
      })
        .annotate(ExodusToolCategoryTag, "conversation_core")
        .annotate(ExodusToolExposureHintsTag, { allowEphemeralWorker: false }),
    ];
    const customCatalog = buildToolCatalog(syntheticTools.map(descriptorFromTool));

    const grantedMain = makeSession({
      kind: "bot_main",
      projectId,
      hasActiveProjectGrant: true,
      allowedToolIds: undefined,
    });
    const projectlessMain = makeSession({
      kind: "bot_main",
      projectId: null,
      hasActiveProjectGrant: false,
      allowedToolIds: undefined,
    });
    const worker = makeSession({
      kind: "ephemeral_worker",
      projectId,
      hasActiveProjectGrant: true,
      isMainBot: false,
      allowedToolIds: undefined,
    });
    const nativeThread = makeSession({
      kind: "native_thread",
      projectId: null,
      isMainBot: false,
      hasActiveProjectGrant: false,
      allowedToolIds: undefined,
    });

    expect(resolveToolExposureTier(customCatalog, grantedMain, "custom_preview_probe")).toBe(
      "deferred",
    );
    expect(resolveToolExposureTier(customCatalog, projectlessMain, "custom_preview_probe")).toBe(
      "forbidden",
    );
    expect(
      resolveToolExposureTier(customCatalog, nativeThread, "custom_native_direct_orchestration"),
    ).toBe("direct");
    expect(
      resolveToolExposureTier(customCatalog, grantedMain, "custom_native_direct_orchestration"),
    ).toBe("deferred");
    expect(resolveToolExposureTier(customCatalog, worker, "custom_worker_blocked_core")).toBe(
      "forbidden",
    );
    expect(
      resolveToolExposureTier(customCatalog, projectlessMain, "custom_worker_blocked_core"),
    ).toBe("direct");
  });

  it.effect(
    "accounts for every registered MCP tool in resolveFrozenToolIds without leaking legacy ADE tools",
    () =>
      Effect.gen(function* () {
        const linksEnabledLayer = Layer.mock(ServerSettingsService)({
          getSettings: Effect.succeed({ linkedEnvironmentsEnabled: true } as never),
        });
        const grantedMainIds = yield* resolveFrozenToolIds({
          kind: "bot_main",
          grantedProjectId: projectId,
          isMainBot: true,
        }).pipe(Effect.provide(linksEnabledLayer));
        const projectlessMainIds = yield* resolveFrozenToolIds({
          kind: "bot_main",
          grantedProjectId: null,
          isMainBot: true,
        }).pipe(Effect.provide(linksEnabledLayer));
        const grantedWorkerIds = yield* resolveFrozenToolIds({
          kind: "ephemeral_worker",
          grantedProjectId: projectId,
          hasConversation: false,
        }).pipe(Effect.provide(linksEnabledLayer));
        const requested = yield* resolveFrozenToolIds({
          kind: "bot_main",
          grantedProjectId: null,
          publicFeedRequested: true,
        }).pipe(Effect.provide(linksEnabledLayer));
        const continuableMainIds = yield* resolveFrozenToolIds({
          kind: "bot_main",
          grantedProjectId: null,
          canContinueContext: true,
        }).pipe(Effect.provide(linksEnabledLayer));
        for (const kind of ["room_member", "ephemeral_worker"] as const) {
          const ids = yield* resolveFrozenToolIds({
            kind,
            grantedProjectId: projectId,
            canContinueContext: true,
          }).pipe(Effect.provide(linksEnabledLayer));
          expect(ids).not.toContain(`mcp__exodus__${ContinueContextToolName}`);
        }
        for (const ids of [grantedMainIds, projectlessMainIds, grantedWorkerIds]) {
          expect(ids.some((id) => id === "mcp__exodus__task_status")).toBe(false);
        }
        const openProjectGrant = makeSession({
          kind: "bot_main",
          projectId,
          hasActiveProjectGrant: true,
          isMainBot: true,
          allowedToolIds: undefined,
        });
        expect(isToolCallableByPolicy(PRODUCTION_CATALOG, openProjectGrant, "task_status")).toBe(
          false,
        );
        expect(resolveToolExposureTier(PRODUCTION_CATALOG, openProjectGrant, "task_status")).toBe(
          "forbidden",
        );

        const grantedMainSession = makeSession({
          kind: "bot_main",
          projectId,
          hasActiveProjectGrant: true,
          isMainBot: true,
          allowedToolIds: new Set(grantedMainIds),
        });
        const projectlessMainSession = makeSession({
          kind: "bot_main",
          projectId: null,
          hasActiveProjectGrant: false,
          isMainBot: true,
          allowedToolIds: new Set(projectlessMainIds),
        });
        const grantedWorkerSession = makeSession({
          kind: "ephemeral_worker",
          projectId,
          hasActiveProjectGrant: true,
          isMainBot: false,
          allowedToolIds: new Set(grantedWorkerIds),
        });

        const explicitlyExcludedLegacyOrAdmin = new Set([
          "task_status",
          "exodus_thread_launch",
          "exodus_thread_list",
          "exodus_thread_read",
          "exodus_thread_update",
          "exodus_thread_send",
          "exodus_thread_wait",
          "exodus_thread_interrupt",
          "exodus_thread_organize",
          "exodus_queue",
          "exodus_thread_configure",
          "exodus_thread_transfer",
          "exodus_thread_search",
          "exodus_workflow",
          "exodus_project_create",
          "exodus_project_update",
          "exodus_project_delete",
          "exodus_project_clone",
          "exodus_remote_worker_accept",
          "exodus_remote_worker_status",
          "exodus_remote_worker_stop",
          "exodus_remote_worker_answer",
          "exodus_remote_workspace_inspect",
        ]);

        // Room handoffs are bound to this Run's frozen capabilities, not Main's.
        const roomSession = (authority: {
          isHumanRoomCoordinator?: boolean;
          canReplyToRoomInviter?: boolean;
        }) =>
          resolveFrozenToolIds({ kind: "room_member", grantedProjectId: null, ...authority }).pipe(
            Effect.map((ids) =>
              makeSession({ kind: "room_member", isMainBot: false, allowedToolIds: new Set(ids) }),
            ),
          );
        const coordinator = yield* roomSession({ isHumanRoomCoordinator: true });
        const invited = yield* roomSession({ canReplyToRoomInviter: true });
        const ordinary = yield* roomSession({});
        const roomOnly = new Set<string>([
          RoomInviteRosterToolName,
          RoomInviteMemberToolName,
          RoomReplyToInviterToolName,
        ]);
        for (const name of roomOnly) expect(PRODUCTION_CATALOG.byName.has(name)).toBe(true);
        for (const toolName of ALL_REGISTERED_TOOLS) {
          const callable = isToolCallableByPolicy(PRODUCTION_CATALOG, grantedMainSession, toolName);
          if (toolName === PublicFeedToolName || toolName === ContinueContextToolName) {
            for (const session of [
              grantedMainSession,
              projectlessMainSession,
              grantedWorkerSession,
            ])
              expect(isToolCallableByPolicy(PRODUCTION_CATALOG, session, toolName)).toBe(false);
            expect(
              isToolCallableByPolicy(
                PRODUCTION_CATALOG,
                {
                  ...projectlessMainSession,
                  allowedToolIds: new Set(
                    toolName === PublicFeedToolName ? requested : continuableMainIds,
                  ),
                },
                toolName,
              ),
            ).toBe(true);
          } else if (roomOnly.has(toolName)) {
            expect(callable, `Main must not inherit Room tool ${toolName}`).toBe(false);
            expect(isToolCallableByPolicy(PRODUCTION_CATALOG, grantedWorkerSession, toolName)).toBe(
              false,
            );
            expect(isToolCallableByPolicy(PRODUCTION_CATALOG, ordinary, toolName)).toBe(false);
            expect(isToolCallableByPolicy(PRODUCTION_CATALOG, coordinator, toolName)).toBe(
              toolName !== RoomReplyToInviterToolName,
            );
            expect(isToolCallableByPolicy(PRODUCTION_CATALOG, invited, toolName)).toBe(
              toolName === RoomReplyToInviterToolName,
            );
          } else if (toolName === "exodus_remote_workspace_read") {
            // These fresh Main ceilings have no registered remote host/read
            // grant. The dedicated positive/negative test covers granted use.
            expect(callable, "remote workspace read requires a frozen remote grant").toBe(false);
          } else if (explicitlyExcludedLegacyOrAdmin.has(toolName)) {
            expect(callable, `legacy/admin tool ${toolName} must stay forbidden`).toBe(false);
          } else {
            expect(
              callable,
              `Phase 1 tool ${toolName} must be reachable via resolveFrozenToolIds`,
            ).toBe(true);
          }
        }

        // Projectless Main cannot reach project or linked-env tools.
        for (const denied of [
          "pull_request_list",
          "list_issues",
          "preview_snapshot",
          "device_list",
          "exodus_worktree_status",
          "exodus_environment_link",
        ]) {
          expect(isToolCallableByPolicy(PRODUCTION_CATALOG, projectlessMainSession, denied)).toBe(
            false,
          );
        }

        // Workers cannot reach persona, history, event lookup, bot management, user-direct messaging, or destructive PR/Issue writes by default.
        for (const denied of [
          "update_self_agreement",
          "update_self_habits",
          "exodus_history_search",
          ContinueContextToolName,
          EventSearchToolName,
          EventReadToolName,
          "exodus_create_bots",
          "exodus_list_bot_models",
          "exodus_start_worker",
          "send_to_user",
          "pull_request_merge",
          "create_issue",
        ]) {
          expect(isToolCallableByPolicy(PRODUCTION_CATALOG, grantedWorkerSession, denied)).toBe(
            false,
          );
        }
        expect(
          isToolCallableByPolicy(PRODUCTION_CATALOG, grantedWorkerSession, "pull_request_read"),
        ).toBe(true);
        expect(
          isToolCallableByPolicy(PRODUCTION_CATALOG, grantedWorkerSession, "exodus_submit_output"),
        ).toBe(true);
      }),
  );
});
