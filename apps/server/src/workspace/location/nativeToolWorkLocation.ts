import type { ConversationId, EntityVersion } from "@exodus/contracts/protocol/identity";
import type { ExecutionRunIdentity } from "@exodus/provider-core/server/mcpSession";
import {
  isNativeReadTool,
  isNativeShellTool,
  type NATIVE_SHELL_TOOLS,
} from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import {
  checkWorkLocationOperationInTx,
  fileOperation,
  readWorkLocationPolicyInTx,
  shellOperation,
} from "./workLocationPolicy.ts";

/** The credential owns binding and Run identity. The managed adapter supplies the actual
 * operation, never a model-provided approval flag or confirmation id. */
export const checkNativeToolWorkLocation = Effect.fn("NativeToolWorkLocation.check")(function* (
  execution: ExecutionRunIdentity,
  operation: {
    readonly tool: string;
    readonly path?: string;
    readonly file?: {
      readonly phase: "preview" | "open" | "verify";
      readonly resourceId: string;
      readonly toolCallId: string;
      readonly inputSha256: string;
    };
    readonly shell?: {
      readonly tool?: (typeof NATIVE_SHELL_TOOLS)[number];
      readonly phase: "reserve" | "launch" | "confirm" | "renew";
      readonly resourceId: string;
      readonly toolCallId: string;
      readonly command: string;
      readonly cwd: string;
    };
  },
) {
  if (operation.shell !== undefined) {
    const shellTool = operation.shell.tool ?? "bash";
    if (
      !isNativeShellTool(operation.tool) ||
      !isNativeShellTool(shellTool) ||
      shellTool !== operation.tool
    )
      return yield* Effect.fail({ _tag: "permission_denied" } as const);
  }
  if (isNativeReadTool(operation.tool)) return;
  const sql = yield* SqlClient.SqlClient;
  yield* sql.withTransaction(
    Effect.gen(function* () {
      const [binding] = yield* sql<{
        conversationId: ConversationId | null;
        version: EntityVersion;
        environmentId: string;
      }>`SELECT conversation_id AS conversationId, version, environment_id AS environmentId
      FROM exodus_execution_bindings
      WHERE binding_id = ${execution.bindingId} AND generation = ${execution.bindingGeneration}
        AND status = 'valid'`;
      if (!binding) {
        const [inbound] = yield* sql`SELECT 1 FROM inbound_peer_worker_runs
          WHERE run_id = ${execution.runId} AND binding_id = ${execution.bindingId}
            AND status IN ('starting', 'running', 'waiting')`;
        if (inbound) return;
        return yield* Effect.fail({ _tag: "permission_denied" } as const);
      }
      // Non-conversation executions have no conversation policy. Existing tool authorization still applies.
      if (binding.conversationId === null) return;
      const policy = yield* readWorkLocationPolicyInTx(binding.conversationId);
      if (policy.locked === 0) return;
      const shellTool = isNativeShellTool(operation.tool) ? operation.tool : undefined;
      const shell = shellTool ? operation.shell : undefined;
      const fileTool =
        operation.tool === "write" || operation.tool === "edit" ? operation.tool : undefined;
      const cwd = shell?.cwd ?? (fileTool ? operation.path : undefined);
      if (!cwd) return yield* Effect.fail({ _tag: "permission_denied" } as const);
      yield* checkWorkLocationOperationInTx(
        binding.conversationId,
        {
          bindingId: execution.bindingId,
          bindingVersion: binding.version,
          environmentId: binding.environmentId,
          cwd,
          action: shell ? "execute" : "write",
          ...(shell && shellTool
            ? shellOperation(execution.runId, shell.toolCallId, shell.command, shellTool)
            : fileTool && operation.file
              ? fileOperation(
                  execution.runId,
                  operation.file.toolCallId,
                  fileTool,
                  operation.file.inputSha256,
                )
              : {
                  operationId: `${execution.runId}:native:${operation.tool}`,
                  operation: operation.tool,
                }),
        },
        shell ?? (fileTool ? operation.file : undefined),
      );
    }),
  );
});
