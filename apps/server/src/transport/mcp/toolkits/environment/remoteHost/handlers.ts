import * as FileSystem from "effect/FileSystem";
import { checkOwnedMainScratch } from "../../../../../conversation/segment/nativeProjectAccess.ts";
import { listPersonalReadRoots } from "../../../../../conversation/segment/personal-read/personalReadFolders.ts";
import {
  readExecutionSnapshot,
  hasMessageBoundPermission,
} from "../../../../../execution/binding/executionSnapshots.ts";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { LOCAL_TARGET_ENVIRONMENT } from "@exodus/contracts/work";
import * as Result from "effect/Result";
import * as SqlClient from "effect/sql/SqlClient";
import { projectGrantAllows } from "../../../../../access/project-grants/ProjectGrants.ts";
import { readCurrentMainBindingInTx } from "../../../../../conversation/main/mainStore.ts";
import { validateDirectoryAccessPath } from "../../../../../conversation/segment/projectAccessRequest.ts";
import { BotId, WorkAttemptId, type ProjectId } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { readRemoteWorkerDiff } from "../../../../../work/remote/artifacts/remoteWorkerDiffRead.ts";

import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import { requirePersonaCaller } from "../../../../../source/reader/personaAccess.ts";
import {
  acceptRemoteWorkerLease,
  answerRemoteWorkerLease,
  inspectRemoteWorkspace,
  readRemoteWorkerLease,
  stopRemoteWorkerLease,
} from "../../../../../work/remote/remoteLease.ts";
import {
  listHostsForBot,
  readRemoteWorkspace,
} from "../../../../../work/remote/remoteWorkerDriver.ts";
import * as McpToolAccess from "../../../access/McpToolAccess.ts";
import { RemoteHostToolkit } from "./tools.ts";

const decodeAttemptId = Schema.decodeUnknownEffect(WorkAttemptId);
const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "This remote host tool is not available to this caller.",
});

const executorUnavailable = new OrchestratorMcpFailure({
  code: "provider_unavailable",
  message: "This host has no remote worker executor.",
});

const workspaceUnavailable = new OrchestratorMcpFailure({
  code: "provider_unavailable",
  message: "The remote workspace is currently unavailable.",
});

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

// Keep access refusals intact; a fault resolving authorization is a typed tool failure.
const requireRemoteHostCaller = () =>
  requirePersonaCaller().pipe(
    Effect.catchTags({
      internal_fault: () =>
        Effect.fail(failed("Could not verify the current execution's access to remote hosts.")),
    }),
  );

const leaseFailure = (reason: unknown, message: string) =>
  reason === "denied" ? denied : reason === "unavailable" ? executorUnavailable : failed(message);

const nowIso = Effect.gen(function* () {
  return DateTime.formatIso(yield* DateTime.now);
});

const verifiedPeer = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const client = scope.client;
  if (scope.thread !== undefined || client?.linked !== true) return yield* denied;
  return { sessionId: client.sessionId, access: client.access };
});

// A folder listing never grants an operation. Only the current, local Main can
// discover canonical registered paths for which its existing project authority is live.
const currentLocalMain = Effect.fn("RemoteHost.currentLocalMain")(function* (
  caller: ExecutionCallerContext,
) {
  if (caller.kind !== "bot_main") return undefined;
  const current = yield* readCurrentMainBindingInTx(caller.conversationId);
  return current?.bindingId === caller.bindingId &&
    current.generation === caller.generation &&
    current.projectId === caller.projectId &&
    current.threadId === caller.threadId &&
    current.status === "valid" &&
    current.environmentId === "local"
    ? current
    : undefined;
});
const localReadRootsForMain = Effect.fn("RemoteHost.localReadRoots")(function* (
  caller: ExecutionCallerContext,
  localProjectIds: readonly ProjectId[],
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.client !== undefined || scope.thread?.subagent) return undefined;
  const initial = yield* currentLocalMain(caller);
  if (!initial) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const rows = () => sql<{
    projectId: ProjectId;
    title: string;
    path: string;
    access: "read" | "work";
  }>`SELECT
    p.project_id AS projectId, p.title, p.workspace_root AS path,
    CASE WHEN ${projectGrantAllows(sql, sql`${caller.botId}`, sql`p.project_id`, "work")} THEN 'work' ELSE 'read' END AS access
    FROM exodus_projects p WHERE p.project_id IN (SELECT value FROM json_each(${JSON.stringify(localProjectIds)}))
    AND p.deleted_at IS NULL AND p.archived_at IS NULL AND p.project_id NOT LIKE 'exodus-isolated-worker:%'
    AND ${projectGrantAllows(sql, sql`${caller.botId}`, sql`p.project_id`, "read")}
    ORDER BY p.project_id IS ${caller.projectId} DESC, p.title, p.project_id LIMIT 100`;
  const checked = new Map<ProjectId, { title: string; path: string; canonical: string }>();
  for (const item of yield* rows()) {
    const directory = yield* Effect.result(validateDirectoryAccessPath(item.path));
    if (Result.isSuccess(directory))
      checked.set(item.projectId, {
        title: item.title,
        path: item.path,
        canonical: directory.success.realPath,
      });
  }
  // Recheck the exact live identity and grant/path facts after filesystem validation.
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const live = yield* requireRemoteHostCaller();
      const current = yield* currentLocalMain(live);
      if (
        !current ||
        current.bindingId !== initial.bindingId ||
        current.botId !== initial.botId ||
        current.generation !== initial.generation ||
        current.threadId !== initial.threadId ||
        current.projectId !== initial.projectId ||
        current.pointerVersion !== initial.pointerVersion
      )
        return undefined;
      return (yield* rows()).flatMap((item) => {
        const target = checked.get(item.projectId);
        return target?.path === item.path && target.title === item.title
          ? [{ ...item, path: target.canonical }]
          : [];
      });
    }),
  );
});

const personalRootsForMain = Effect.fn("RemoteHost.personalReadRoots")(
  function* (caller: ExecutionCallerContext) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    if (
      scope.client !== undefined ||
      scope.thread?.subagent ||
      caller.kind !== "bot_main" ||
      caller.projectId !== null ||
      !scope.thread?.execution
    )
      return undefined;
    const runId = scope.thread.execution.runId;
    const snapshot = yield* readExecutionSnapshot({ runId });
    if (
      !snapshot ||
      snapshot.bindingId !== caller.bindingId ||
      snapshot.bindingGeneration !== caller.generation ||
      hasMessageBoundPermission(snapshot) ||
      snapshot.disclosures?.length
    )
      return undefined;
    const fs = yield* FileSystem.FileSystem;
    const cwd = yield* fs.realPath(snapshot.workspaceIdentity.cwd);
    yield* checkOwnedMainScratch(caller, runId, snapshot, cwd);
    return yield* listPersonalReadRoots(caller, runId);
  },
  Effect.orElseSucceed(() => undefined),
);

export const layer = McpToolAccess.toLayer(RemoteHostToolkit, {
  exodus_hosts_list: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* requireRemoteHostCaller();
      const hosts = yield* listHostsForBot(caller.botId).pipe(
        Effect.mapError(() => failed("Execution hosts are unavailable.")),
      );
      const listed =
        input.environmentId === undefined
          ? hosts
          : hosts.filter((host) => host.environmentId === input.environmentId);
      const local = listed.find(
        (host) => host.environmentId === LOCAL_TARGET_ENVIRONMENT && host.access === "local",
      );
      const localReadRoots =
        local === undefined
          ? undefined
          : yield* localReadRootsForMain(
              caller,
              local.projects.map((project) => project.projectId),
            ).pipe(
              Effect.catchTags({
                SqlError: () => Effect.fail(failed("Local folder access is unavailable.")),
              }),
            );
      const personalReadRoots =
        local === undefined ? undefined : yield* personalRootsForMain(caller);
      return {
        hosts: listed,
        ...(localReadRoots === undefined ? {} : { localReadRoots }),
        ...(personalReadRoots === undefined ? {} : { personalReadRoots }),
      };
    }),
  ),
  exodus_remote_workspace_read: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* requireRemoteHostCaller();
      if (input.kind === "diff") {
        const attemptId = yield* decodeAttemptId(input.path).pipe(Effect.mapError(() => denied));
        const result = yield* readRemoteWorkerDiff(attemptId, {
          kind: "bot",
          botId: caller.botId,
          bindingId: caller.bindingId,
          environmentId: input.environmentId,
          projectId: input.projectId,
        }).pipe(Effect.mapError(() => executorUnavailable));
        if (result.status !== "ready")
          return yield* result.status === "denied" ? denied : executorUnavailable;
        return { text: result.text };
      }
      return yield* readRemoteWorkspace({
        botId: BotId.make(caller.botId),
        environmentId: input.environmentId,
        projectId: input.projectId,
        kind: input.kind,
        path: input.path,
        port: input.port,
      }).pipe(
        Effect.mapError((error) => {
          switch (error._tag) {
            case "configuration_unavailable":
              return workspaceUnavailable;
            case "permission_denied":
            case "target_invalidated":
              return denied;
            default:
              return failed("Could not verify remote workspace access.");
          }
        }),
      );
    }),
  ),
  exodus_remote_worker_accept: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const peer = yield* verifiedPeer;
        return yield* acceptRemoteWorkerLease(input, yield* nowIso, peer).pipe(
          Effect.mapError((reason) =>
            leaseFailure(reason, "Remote worker lease was not accepted."),
          ),
        );
      }),
    { linkedCallers: "allowed" },
  ),
  exodus_remote_worker_status: McpToolAccess.reads(({ receiptKey }) =>
    Effect.gen(function* () {
      const peer = yield* verifiedPeer;
      return yield* readRemoteWorkerLease(receiptKey, peer).pipe(
        Effect.mapError((reason) => leaseFailure(reason, "Remote worker lease was not readable.")),
      );
    }),
  ),
  exodus_remote_worker_stop: McpToolAccess.writes(
    ({ receiptKey }) =>
      Effect.gen(function* () {
        const peer = yield* verifiedPeer;
        return yield* stopRemoteWorkerLease(receiptKey, yield* nowIso, peer).pipe(
          Effect.mapError((reason) => leaseFailure(reason, "Remote worker lease was not stopped.")),
        );
      }),
    { linkedCallers: "allowed" },
  ),
  exodus_remote_worker_answer: McpToolAccess.writes(
    (input) =>
      Effect.gen(function* () {
        const peer = yield* verifiedPeer;
        return yield* answerRemoteWorkerLease(input, yield* nowIso, peer).pipe(
          Effect.mapError((reason) =>
            leaseFailure(reason, "Remote worker interaction answer was not accepted."),
          ),
        );
      }),
    { linkedCallers: "allowed" },
  ),
  exodus_remote_workspace_inspect: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const peer = yield* verifiedPeer;
      return yield* inspectRemoteWorkspace(input, peer).pipe(
        Effect.mapError((reason) => (reason === "unavailable" ? executorUnavailable : denied)),
      );
    }),
  ),
});
