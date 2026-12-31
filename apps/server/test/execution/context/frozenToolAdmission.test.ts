import { WorkflowPlanProposalToolName } from "@exodus/contracts/workflow";
import { expect, it } from "@effect/vitest";
import { ExecutionSnapshotId, ToolId } from "@exodus/contracts/execution";
import {
  EnvironmentId,
  ObservationDeliveryId,
  ProviderInstanceId,
  RunId,
} from "@exodus/contracts/protocol/identity";
import { buildPiRpcLaunch } from "@exodus/provider-pi/testkit";
import type { StartWorkerPayload } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as SqlClient from "effect/sql/SqlClient";

import {
  resolveFrozenToolIds,
  resolveRemoteWorkerCeiling,
  resolveWorkerCeiling,
} from "../../../src/execution/context/frozenToolAdmission.ts";
import {
  EventReadToolName,
  EventSearchToolName,
  PublicFeedToolName,
  RemoteWorkspaceReadToolName,
} from "../../../src/access/tool-policy/toolCatalog.ts";
import {
  botId,
  grantProject,
  mainCaller,
  projectA,
  roomCaller,
  seedMainBot,
  seedRoomMember,
} from "../../access/session/Authorization.testkit.ts";
import { layer } from "../../testkit/persona/personaRuntime.testkit.ts";
import { seedExecutionRun } from "../../testkit/access/executionHttpTestkit.ts";

it.effect("confines the public feed tool to an explicitly requested Main turn", () =>
  Effect.gen(function* () {
    const tool = ToolId.make(`mcp__exodus__${PublicFeedToolName}`);
    const request = { grantedProjectId: null, requestedToolIds: [tool] };
    expect(yield* resolveFrozenToolIds({ ...request, kind: "bot_main" })).toEqual([]);
    for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
      const tools = yield* resolveFrozenToolIds({ ...request, kind, publicFeedRequested: true });
      expect(tools).toEqual(kind === "bot_main" ? [tool] : []);
    }
  }),
);

it.effect("allows workflow proposals only in Main's frozen tool set", () =>
  Effect.gen(function* () {
    const tool = ToolId.make(`mcp__exodus__${WorkflowPlanProposalToolName}`);
    for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
      const tools = yield* resolveFrozenToolIds({
        kind,
        grantedProjectId: null,
        requestedToolIds: [tool],
      });
      expect(tools).toEqual(kind === "bot_main" ? [tool] : []);
    }
  }),
);

it.effect.each(["linux", "win32", "darwin"] as const)(
  "preserves the projectless Bot ceiling through protected Pi launch on %s",
  (platform) =>
    Effect.gen(function* () {
      for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const) {
        const allowedToolIds = yield* resolveFrozenToolIds({ kind, grantedProjectId: null });
        const { args } = buildPiRpcLaunch(
          {
            launchArgs: [],
            environment: {},
            extensionPath: "bridge.ts",
            requireTransportGuard: true,
            mcpSession: {
              browserToolsAvailable: false,
              threadId: mainCaller.threadId,
              environmentId: EnvironmentId.make("local"),
              providerSessionId: "isolated",
              providerInstanceId: ProviderInstanceId.make("pi"),
              endpoint: "http://fixture.invalid/mcp",
              authorizationHeader: "Bearer fixture",
            },
            toolCeiling: { allowedToolIds },
          },
          platform,
        );
        expect(args).toContain("--tools");
        const tools = args[args.indexOf("--tools") + 1]!.split(",");
        expect(tools.every((tool) => allowedToolIds.includes(ToolId.make(tool)))).toBe(true);
        expect(tools).toContain("tool_search");
        for (const name of [
          "exodus_history_search",
          EventSearchToolName,
          EventReadToolName,
          "exodus_hosts_list",
          "exodus_start_worker",
          "exodus_organize_documents",
          "exodus_environment_read",
        ]) {
          expect(tools.includes("mcp__exodus__" + name)).toBe(kind !== "ephemeral_worker");
        }
        expect(tools).not.toContain("mcp__exodus__exodus_remote_workspace_read");
        expect(tools.includes("mcp__exodus__exodus_matters")).toBe(kind === "bot_main");
        expect(tools.includes("mcp__exodus__exodus_extensions")).toBe(kind === "bot_main");
        expect(tools).not.toContain("mcp__exodus__exodus_thread_read");
        if (platform !== "linux") {
          expect(args).toContain("--no-builtin-tools");
          for (const name of [
            "read",
            "ls",
            "write",
            "edit",
            "grep",
            "find",
            "mcp__exodus__exodus_request_project_access",
          ]) {
            expect(tools.includes(name)).toBe(kind === "bot_main");
          }
          expect(tools).not.toContain("bash");
          expect(tools).not.toContain("mcp__exodus__delegate_task");
        }
      }
    }),
);

it.live("admits remote workspace reads only with a registered remote read grant", () =>
  Effect.gen(function* () {
    yield* seedMainBot();
    const sql = yield* SqlClient.SqlClient;
    const t0 = "2026-11-20T00:00:00.000Z";
    const host = "remote-read-test";
    const tool = ToolId.make(`mcp__exodus__${RemoteWorkspaceReadToolName}`);
    const admission = resolveFrozenToolIds({
      kind: "bot_main",
      botId,
      grantedProjectId: null,
      requestedToolIds: [tool],
    });

    expect(yield* admission).toEqual([]);
    yield* sql`
      INSERT INTO exodus_bot_host_grants (
        bot_id, environment_id, project_id, project_key, capability_ceiling_json,
        status, revision, revoked_at, created_at, updated_at
      ) VALUES (${botId}, ${host}, ${projectA}, ${projectA}, '["read"]',
        'active', 1, NULL, ${t0}, ${t0})
    `;
    expect(yield* admission).toEqual([]); // a stale grant alone is not enough
    yield* sql`
      INSERT INTO exodus_ssh_managed_peers (
        connection_key, alias, hostname, environment_id, enabled, created_at, updated_at
      ) VALUES ('remote-read', 'remote', 'peer.example', ${host}, 1, ${t0}, ${t0})
    `;
    expect(yield* admission).toEqual([tool]);
    yield* sql`UPDATE exodus_bot_host_grants SET capability_ceiling_json = '["dispatch"]'`;
    expect(yield* admission).toEqual([]);
    yield* sql`UPDATE exodus_bot_host_grants SET capability_ceiling_json = '["read"]', status = 'revoked', revoked_at = ${t0}`;
    expect(yield* admission).toEqual([]);
  }).pipe(Effect.provide(layer)),
);

const makeWorkerPayload = (allowedToolIds?: ReadonlyArray<ToolId>): StartWorkerPayload => ({
  origin: {
    conversationId: mainCaller.conversationId,
    bindingId: mainCaller.bindingId,
    messageId: null,
    initiator: { kind: "bot", botId },
    audience: { kind: "bot_private", botId },
  },
  responsibleBotId: botId,
  projectId: projectA,
  goal: "Inspect repository",
  completionCondition: "Summarize findings",
  prompt: "Read files and report",
  ...(allowedToolIds === undefined ? {} : { allowedToolIds }),
});

it.live.each([mainCaller, roomCaller])(
  "allows a projectless $kind to delegate requested native tools without enabling them locally",
  (source) =>
    Effect.gen(function* () {
      yield* seedMainBot();
      if (source.kind === "room_member") yield* seedRoomMember();
      const caller = { ...source, projectId: null };
      const sql = yield* SqlClient.SqlClient;
      yield* sql`UPDATE exodus_execution_bindings SET project_id = NULL WHERE binding_id = ${caller.bindingId}`;
      const allowedToolIds = yield* resolveFrozenToolIds({
        kind: source.kind,
        grantedProjectId: null,
      });
      expect(allowedToolIds).not.toContain("bash");
      const runId = RunId.make("remote-projectless");
      const sender = { runId, caller };
      const request = makeWorkerPayload(
        ["read", "bash", "mcp__exodus__tool_search"].map((id) => ToolId.make(id)),
      );
      expect(yield* resolveRemoteWorkerCeiling(request, projectA, sender)).toEqual([]);
      yield* seedExecutionRun({
        runId,
        caller,
        ordinal: 1,
        cwd: "/workspace",
        allowedToolIds,
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      expect(yield* resolveRemoteWorkerCeiling(request, projectA, sender)).toEqual([
        "read",
        "bash",
      ]);
      expect(yield* resolveRemoteWorkerCeiling(makeWorkerPayload([]), projectA, sender)).toEqual(
        [],
      );
      expect(yield* resolveRemoteWorkerCeiling(request, null, sender)).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.live(
  "intersects Worker tools with a narrowed parent Run ceiling even when payload omits allowedToolIds",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("worker-ceiling-narrow");
      const sql = yield* SqlClient.SqlClient;
      const runId = RunId.make("run:narrow-parent");
      yield* seedExecutionRun({
        runId,
        ordinal: 1,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      const narrowedParentTools = [
        ToolId.make("read"),
        ToolId.make("grep"),
        ToolId.make("mcp__exodus__tool_search"),
        ToolId.make("mcp__exodus__exodus_submit_output"),
      ];
      yield* sql`
      UPDATE exodus_execution_snapshots
      SET snapshot_json = json_set(snapshot_json, '$.allowedToolIds', json(${JSON.stringify(narrowedParentTools)}))
      WHERE run_id = ${runId}
    `;

      const sender = { caller: mainCaller, runId };

      // Without payload.allowedToolIds: Worker must still be intersected with parent ceiling
      const withoutRequested = yield* resolveWorkerCeiling(makeWorkerPayload(), sender);
      expect(withoutRequested.allowedToolIds).toContain(ToolId.make("read"));
      expect(withoutRequested.allowedToolIds).toContain(ToolId.make("grep"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("bash"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(withoutRequested.allowedToolIds).not.toContain(ToolId.make("edit"));

      // Negative check: explicitly requesting a tool outside parent ceiling must still be stripped
      const withDisallowedRequested = yield* resolveWorkerCeiling(
        makeWorkerPayload([ToolId.make("read"), ToolId.make("bash"), ToolId.make("write")]),
        sender,
      );
      expect(withDisallowedRequested.allowedToolIds).toEqual([ToolId.make("read")]);
      expect(ExecutionSnapshotId.make("snap-ok")).toBeDefined();
    }).pipe(Effect.provide(layer)),
);

it.live(
  "preserves read-only granted project tools when a projectless parent dispatches a Worker into a granted project while keeping write/edit/bash and non-project tools intersected",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("worker-ceiling-projectless-parent");
      const sql = yield* SqlClient.SqlClient;
      const runId = RunId.make("run:projectless-parent");
      yield* seedExecutionRun({
        runId,
        ordinal: 2,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      // Simulate a projectless parent snapshot (projectId: null, no native project tools, and without html_render).
      const projectlessParentTools = [
        ToolId.make("mcp__exodus__tool_search"),
        ToolId.make("mcp__exodus__exodus_submit_output"),
        ToolId.make("mcp__exodus__request_secret"),
      ];
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET snapshot_json = json_set(
          snapshot_json,
          '$.projectId', NULL,
          '$.allowedToolIds', json(${JSON.stringify(projectlessParentTools)})
        )
        WHERE run_id = ${runId}
      `;

      const sender = { caller: mainCaller, runId };
      const result = yield* resolveWorkerCeiling(makeWorkerPayload(), sender);

      // Read-only project-scoped worker tools are admitted for the granted project.
      expect(result.allowedToolIds).toContain(ToolId.make("read"));
      expect(result.allowedToolIds).toContain(ToolId.make("grep"));
      expect(result.allowedToolIds).toContain(ToolId.make("find"));
      expect(result.allowedToolIds).toContain(ToolId.make("ls"));
      expect(result.allowedToolIds).toContain(ToolId.make("mcp__exodus__exodus_project_read"));
      // Mutating/execution tools remain strictly intersected with the parent's ceiling.
      expect(result.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(result.allowedToolIds).not.toContain(ToolId.make("edit"));
      expect(result.allowedToolIds).not.toContain(ToolId.make("bash"));
      // Non-project tools remain strictly intersected with the parent's ceiling.
      expect(result.allowedToolIds).toContain(ToolId.make("mcp__exodus__exodus_submit_output"));
      expect(result.allowedToolIds).not.toContain(ToolId.make("mcp__exodus__html_render"));
    }).pipe(Effect.provide(layer)),
);

it.live(
  "admits write/edit/bash for a projectless parent only when the bot has an active work grant, and denies them on revoked/missing grants or project-bound narrowed parents",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("worker-ceiling-work-grant");
      const sql = yield* SqlClient.SqlClient;
      const projectlessRunId = RunId.make("run:projectless-work-parent");
      yield* seedExecutionRun({
        runId: projectlessRunId,
        ordinal: 3,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      const projectlessParentTools = yield* resolveFrozenToolIds({
        kind: "bot_main",
        grantedProjectId: null,
        botId,
      });
      expect(projectlessParentTools).toContain(ToolId.make("write"));
      expect(projectlessParentTools).toContain(ToolId.make("edit"));
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET snapshot_json = json_set(
          snapshot_json,
          '$.projectId', NULL,
          '$.allowedToolIds', json(${JSON.stringify(projectlessParentTools)})
        )
        WHERE run_id = ${projectlessRunId}
      `;

      const projectlessSender = { caller: mainCaller, runId: projectlessRunId };

      // 1. Active "read" grant: write/edit/bash must NOT be admitted.
      yield* sql`
        UPDATE exodus_bot_project_grants
        SET status = 'active', access = 'read'
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
      const underRead = yield* resolveWorkerCeiling(makeWorkerPayload(), projectlessSender);
      expect(underRead.allowedToolIds).toContain(ToolId.make("read"));
      expect(underRead.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(underRead.allowedToolIds).not.toContain(ToolId.make("edit"));
      expect(underRead.allowedToolIds).not.toContain(ToolId.make("bash"));
      const withoutSender = yield* resolveWorkerCeiling(
        makeWorkerPayload(["read", "write", "edit", "bash"].map((name) => ToolId.make(name))),
      );
      expect(withoutSender.allowedToolIds).toEqual([ToolId.make("read")]);

      // 2. Active "work" grant: write/edit/bash ARE admitted, non-project tools still intersected.
      yield* sql`
        UPDATE exodus_bot_project_grants
        SET status = 'active', access = 'work'
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
      const underWork = yield* resolveWorkerCeiling(makeWorkerPayload(), projectlessSender);
      expect(underWork.allowedToolIds).toContain(ToolId.make("read"));
      expect(underWork.allowedToolIds).toContain(ToolId.make("write"));
      expect(underWork.allowedToolIds).toContain(ToolId.make("edit"));
      expect(underWork.allowedToolIds).toContain(ToolId.make("bash"));
      expect(underWork.allowedToolIds).toContain(ToolId.make("mcp__exodus__html_render"));
      const requestedReadOnly = yield* resolveWorkerCeiling(
        makeWorkerPayload([ToolId.make("read")]),
        projectlessSender,
      );
      expect(requestedReadOnly.allowedToolIds).toEqual([ToolId.make("read")]);

      // 3. Project-bound narrowed parent even with active "work" grant: MUST still intersect all tools.
      const narrowedRunId = RunId.make("run:project-bound-work-narrow");
      yield* seedExecutionRun({
        runId: narrowedRunId,
        ordinal: 4,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      const narrowedParentTools = [
        ToolId.make("read"),
        ToolId.make("mcp__exodus__tool_search"),
        ToolId.make("mcp__exodus__exodus_submit_output"),
      ];
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET snapshot_json = json_set(
          snapshot_json,
          '$.allowedToolIds', json(${JSON.stringify(narrowedParentTools)})
        )
        WHERE run_id = ${narrowedRunId}
      `;
      const projectBoundUnderWork = yield* resolveWorkerCeiling(makeWorkerPayload(), {
        caller: mainCaller,
        runId: narrowedRunId,
      });
      expect(projectBoundUnderWork.allowedToolIds).toContain(ToolId.make("read"));
      expect(projectBoundUnderWork.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(projectBoundUnderWork.allowedToolIds).not.toContain(ToolId.make("edit"));
      expect(projectBoundUnderWork.allowedToolIds).not.toContain(ToolId.make("bash"));

      // 4. Revoked grant (even if access column were 'work'): write/edit/bash must NOT be admitted.
      yield* sql`
        UPDATE exodus_bot_project_grants
        SET status = 'revoked', access = 'work'
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
      const underRevoked = yield* resolveWorkerCeiling(makeWorkerPayload(), projectlessSender);
      expect(underRevoked.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(underRevoked.allowedToolIds).not.toContain(ToolId.make("edit"));
      expect(underRevoked.allowedToolIds).not.toContain(ToolId.make("bash"));

      // 5. Missing grant: write/edit/bash must NOT be admitted.
      yield* sql`
        DELETE FROM exodus_bot_project_grants
        WHERE bot_id = ${botId} AND project_id = ${projectA}
      `;
      const underMissing = yield* resolveWorkerCeiling(makeWorkerPayload(), projectlessSender);
      expect(underMissing.allowedToolIds).not.toContain(ToolId.make("write"));
      expect(underMissing.allowedToolIds).not.toContain(ToolId.make("edit"));
      expect(underMissing.allowedToolIds).not.toContain(ToolId.make("bash"));
    }).pipe(Effect.provide(layer)),
);

it.live(
  "grants event lookup tools in resolveWorkerCeiling only to automation Workers without a sender, even with empty action toolIds",
  () =>
    Effect.gen(function* () {
      yield* seedMainBot();
      yield* grantProject("worker-ceiling-event-lookup");
      const sql = yield* SqlClient.SqlClient;
      const runId = RunId.make("run:event-lookup-parent");
      yield* seedExecutionRun({
        runId,
        ordinal: 5,
        cwd: "/workspace",
        modelSelection: {
          instanceId: ProviderInstanceId.make("pi"),
          model: "local/fixture",
          effort: "off",
        },
      });
      const eventSearchTool = ToolId.make(`mcp__exodus__${EventSearchToolName}`);
      const eventReadTool = ToolId.make(`mcp__exodus__${EventReadToolName}`);
      const parentTools = [
        ToolId.make("read"),
        ToolId.make("mcp__exodus__tool_search"),
        eventSearchTool,
        eventReadTool,
      ];
      yield* sql`
        UPDATE exodus_execution_snapshots
        SET snapshot_json = json_set(snapshot_json, '$.allowedToolIds', json(${JSON.stringify(parentTools)}))
        WHERE run_id = ${runId}
      `;

      // Base resolveFrozenToolIds keeps event lookup tools out of ephemeral_worker ceilings (business grant list unchanged).
      expect(
        yield* resolveFrozenToolIds({
          kind: "ephemeral_worker",
          grantedProjectId: null,
          requestedToolIds: [eventSearchTool, eventReadTool],
        }),
      ).toEqual([]);
      for (const kind of ["bot_main", "room_member", "bot_fork"] as const) {
        const tools = yield* resolveFrozenToolIds({
          kind,
          grantedProjectId: null,
          requestedToolIds: [eventSearchTool, eventReadTool],
        });
        expect(tools).toEqual([eventSearchTool, eventReadTool]);
      }

      const automationPayload = (
        allowedToolIds: ReadonlyArray<ToolId> | undefined,
        targetProjectId: typeof projectA | null = null,
      ): StartWorkerPayload => ({
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: {
            kind: "automation",
            deliveryId: ObservationDeliveryId.make("delivery:event-lookup-test"),
          },
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId: targetProjectId,
        goal: "Inspect observation delivery",
        completionCondition: "Summarize observed event",
        prompt: "Read claimed observation event",
        ...(allowedToolIds === undefined ? {} : { allowedToolIds }),
      });

      // Automation worker with empty action toolIds still receives base event lookup tools.
      const automationEmpty = yield* resolveWorkerCeiling(automationPayload([]));
      expect(automationEmpty.allowedToolIds).toEqual([eventSearchTool, eventReadTool]);

      // Automation worker with explicit project read tool retains it plus event lookup tools.
      const automationWithRead = yield* resolveWorkerCeiling(
        automationPayload([ToolId.make("read")], projectA),
      );
      expect(automationWithRead.allowedToolIds).toEqual([
        ToolId.make("read"),
        eventSearchTool,
        eventReadTool,
      ]);

      // Automation payload with a sender does NOT receive automatic event lookup tools.
      const sender = { caller: mainCaller, runId };
      const automationWithSender = yield* resolveWorkerCeiling(automationPayload([]), sender);
      expect(automationWithSender.allowedToolIds).toEqual([]);

      // Ordinary Bot-dispatched Workers never receive event lookup tools, even if requested or present on parent.
      const botWorker = yield* resolveWorkerCeiling(
        makeWorkerPayload([ToolId.make("read"), eventSearchTool, eventReadTool]),
        sender,
      );
      expect(botWorker.allowedToolIds).toEqual([ToolId.make("read")]);
      const botWorkerNoSender = yield* resolveWorkerCeiling(
        makeWorkerPayload([ToolId.make("read"), eventSearchTool, eventReadTool]),
      );
      expect(botWorkerNoSender.allowedToolIds).toEqual([ToolId.make("read")]);

      // Workflow step Workers do not receive automatic event lookup tools.
      const workflowWorker = yield* resolveWorkerCeiling({
        origin: {
          conversationId: null,
          bindingId: null,
          messageId: null,
          initiator: { kind: "workflow_step", runId: "wf:run-1", stepName: "inspect" },
          audience: { kind: "bot_private", botId },
        },
        responsibleBotId: botId,
        projectId: null,
        goal: "Workflow worker",
        completionCondition: "Done",
        prompt: "Run workflow step",
        allowedToolIds: [eventSearchTool, eventReadTool],
      });
      expect(workflowWorker.allowedToolIds).toEqual([]);
    }).pipe(Effect.provide(layer)),
);

it.effect.each(["linux", "win32", "darwin"] as const)(
  "preserves exact frozen capability sets for all roles and project states on %s",
  (platform) =>
    Effect.gen(function* () {
      const mcp = (name: string) => "mcp__exodus__" + name;
      const base = [
        "tool_search",
        mcp("tool_search"),
        ...["html_render", "html_preview", "request_secret", "exodus_submit_output"].map(mcp),
      ];
      const conversation = [
        "exodus_organize_documents",
        "update_self_agreement",
        "update_self_habits",
        "exodus_history_search",
        "exodus_history_read",
        "exodus_history_context",
        "exodus_events_search",
        "exodus_events_read",
        "exodus_start_worker",
        "exodus_hosts_list",
        "send_to_user",
        "exodus_pending_request",
        "exodus_attachment_prepare_upload",
        "exodus_attachment_discard",
        "exodus_thread_send_attachments",
        "exodus_theme_read",
        "exodus_theme_set",
        "exodus_environment_read",
        "exodus_environment_preferences_update",
      ].map(mcp);
      const projectRead = [
        "pull_request_read",
        "pull_request_list",
        "ci_logs",
        "read_pull_request_guide",
        "list_issues",
        "read_issue",
        "preview_status",
        "preview_snapshot",
        "exodus_preview_list",
        "device_list",
        "device_screenshot",
        "exodus_worktree_status",
        "exodus_worktree_list",
        "exodus_project_list",
        "exodus_project_read",
      ].map(mcp);
      const projectWork = [
        "list_thread_pull_requests",
        "list_thread_issues",
        "exodus_file_draft",
        "pull_request_create",
        "pull_request_update",
        "pull_request_respond",
        "pull_request_review",
        "pull_request_merge",
        "ci_rerun",
        "link_pull_request",
        "link_pull_requests",
        "unlink_pull_request",
        "unlink_pull_requests",
        "write_pull_request_guides",
        "create_issue",
        "comment_on_issue",
        "set_issue_state",
        "link_issue",
        "unlink_issue",
        "preview_open",
        "preview_dialog",
        "preview_navigate",
        "preview_resize",
        "preview_set_appearance",
        "preview_act",
        "preview_evaluate",
        "preview_wait_for",
        "preview_recording_start",
        "preview_recording_stop",
        "exodus_preview_close",
        "device_open",
        "device_close",
        "exodus_worktree_handoff",
      ].map(mcp);
      const native = ["read", "write", "edit", "grep", "find", "ls"];
      for (const kind of ["bot_main", "room_member", "bot_fork", "ephemeral_worker"] as const)
        for (const grantedProjectId of [null, projectA])
          for (const extras of [false, true]) {
            const ids = yield* resolveFrozenToolIds({
              kind,
              grantedProjectId,
              hasConversation: extras,
              isMainBot: extras,
              canContinueContext: extras,
              publicFeedRequested: extras,
              isHumanRoomCoordinator: extras,
              canReplyToRoomInviter: extras,
            }).pipe(Effect.provideService(HostProcess.Platform, platform));
            const expected = [...base];
            if (kind !== "ephemeral_worker" || extras) expected.push(mcp("exodus_ui"));
            if (kind !== "ephemeral_worker") expected.push(...conversation);
            if (kind === "bot_main" || kind === "room_member")
              expected.push(mcp("exodus_request_project_access"));
            if (kind === "bot_main") {
              expected.push(
                ...[
                  "exodus_extensions",
                  "exodus_matters",
                  "exodus_workflow_propose",
                  "exodus_automation_propose",
                ].map(mcp),
              );
              if (extras)
                expected.push(
                  ...[
                    "exodus_continue_context",
                    "exodus_follow_public_feed",
                    "exodus_create_bots",
                    "exodus_list_bot_models",
                  ].map(mcp),
                );
            }
            if (kind === "room_member" && extras)
              expected.push(
                ...[
                  "exodus_room_invite_recipients",
                  "exodus_room_invite_member",
                  "exodus_room_reply_to_inviter",
                ].map(mcp),
              );
            if (grantedProjectId === null && kind === "bot_main") expected.push(...native);
            if (grantedProjectId !== null) {
              expected.push(
                ...native,
                platform === "win32" ? "powershell" : "bash",
                ...projectRead,
              );
              if (kind !== "ephemeral_worker") expected.push(...projectWork);
            }
            expect([...ids].sort()).toEqual([...expected].sort());
            const launch = buildPiRpcLaunch(
              {
                launchArgs: [],
                environment: {},
                extensionPath: "bridge.ts",
                requireTransportGuard: true,
                mcpSession: {
                  browserToolsAvailable: false,
                  threadId: mainCaller.threadId,
                  environmentId: EnvironmentId.make("local"),
                  providerSessionId: "isolated",
                  providerInstanceId: ProviderInstanceId.make("pi"),
                  endpoint: "http://fixture.invalid/mcp",
                  authorizationHeader: "Bearer fixture",
                },
                toolCeiling: { allowedToolIds: ids },
              },
              platform,
            );
            const tools = launch.args[launch.args.indexOf("--tools") + 1]!.split(",");
            const hasNative = expected.some(
              (name) => native.includes(name) || name === "bash" || name === "powershell",
            );
            const expectedDesktop = expected.filter(
              (name) =>
                name !== mcp("tool_search") &&
                !projectRead.includes(name) &&
                !projectWork.includes(name) &&
                (name !== mcp("exodus_request_project_access") || hasNative),
            );
            expect(tools.sort()).toEqual(
              (platform === "linux" ? expected : expectedDesktop).sort(),
            );
          }
    }),
);
