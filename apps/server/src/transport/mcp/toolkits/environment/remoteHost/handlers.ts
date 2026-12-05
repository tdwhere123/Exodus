import { BotId } from "@exodus/contracts/protocol/identity";
import { OrchestratorMcpFailure } from "@exodus/contracts/protocol/mcp";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as McpInvocationContext from "../../../../../protocol/command/McpInvocationContext.ts";
import { requirePersonaCaller } from "../../../../../source/reader/personaAccess.ts";
import {
  acceptRemoteWorkerLease,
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

const denied = new OrchestratorMcpFailure({
  code: "capability_denied",
  message: "This remote host tool is not available to this caller.",
});

const failed = (message: string) =>
  new OrchestratorMcpFailure({ code: "orchestration_error", message });

const nowIso = Effect.gen(function* () {
  return DateTime.formatIso(yield* DateTime.now);
});

const outsideOnly = Effect.gen(function* () {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.thread !== undefined) return yield* denied;
});

export const layer = McpToolAccess.toLayer(RemoteHostToolkit, {
  exodus_hosts_list: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const caller = yield* requirePersonaCaller();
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
      const caller = yield* requirePersonaCaller();
      return yield* readRemoteWorkspace({
        botId: BotId.make(caller.botId),
        environmentId: input.environmentId,
        projectId: input.projectId,
        kind: input.kind,
        path: input.path,
        port: input.port,
      }).pipe(Effect.mapError(() => denied));
    }),
  ),
  exodus_remote_worker_accept: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* outsideOnly;
      return yield* acceptRemoteWorkerLease(input, yield* nowIso).pipe(
        Effect.mapError(() => failed("Remote worker lease was not accepted.")),
      );
    }),
  ),
  exodus_remote_worker_status: McpToolAccess.reads(({ receiptKey }) =>
    Effect.gen(function* () {
      yield* outsideOnly;
      return yield* readRemoteWorkerLease(receiptKey).pipe(
        Effect.mapError(() => failed("Remote worker lease was not readable.")),
      );
    }),
  ),
  exodus_remote_worker_stop: McpToolAccess.reads(({ receiptKey }) =>
    Effect.gen(function* () {
      yield* outsideOnly;
      return yield* stopRemoteWorkerLease(receiptKey, yield* nowIso).pipe(
        Effect.mapError(() => failed("Remote worker lease was not stopped.")),
      );
    }),
  ),
  exodus_remote_workspace_inspect: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* outsideOnly;
      return yield* inspectRemoteWorkspace(input).pipe(Effect.mapError(() => denied));
    }),
  ),
});
