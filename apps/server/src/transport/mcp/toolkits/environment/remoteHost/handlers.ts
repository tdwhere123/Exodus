import { BotId, WorkAttemptId } from "@exodus/contracts/protocol/identity";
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
      return { hosts: listed };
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
