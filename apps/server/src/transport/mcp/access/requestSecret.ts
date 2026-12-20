import { isTerminalRunStatus } from "../../../protocol/command/rpcCommandPolicy.ts";
import { SECRET_REQUEST_UNSAVED_NOTE } from "@exodus/contracts/access";
import type { OrchestrationV2ThreadProjection } from "@exodus/contracts/execution";
import type {
  OrchestratorMcpFailure,
  OrchestratorMcpRequestSecretInput,
  OrchestratorMcpRequestSecretResult,
} from "@exodus/contracts/protocol/mcp";
import { TurnItemId, type RunId, type ThreadId } from "@exodus/contracts/protocol/identity";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Option from "effect/Option";

import type { SecretRequests } from "../../../access/secrets/SecretRequests.ts";
import * as ThreadManagementService from "../../../execution/engine/threads/ThreadManagementService.ts";
import * as Metrics from "../../../platform/observability/Metrics.ts";
import * as McpInvocationContext from "../../../protocol/command/McpInvocationContext.ts";
import type { McpInvocationScope } from "../../../protocol/command/McpInvocationContext.ts";
import type { makeCallerContext } from "./callerContext.ts";
import { errorMessage, failure } from "./threadAccess.ts";

const DEFAULT_SECRET_REQUEST_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_SECRET_REQUEST_TIMEOUT_MS = 60 * 60 * 1_000;
const SECRET_REQUEST_POLL_INTERVAL_MS = 500;

export interface RequestSecretDependencies {
  readonly threadManagement: Pick<
    ThreadManagementService.ThreadManagementService["Service"],
    "getThreadShell" | "getThreadRecords" | "recordAccessRequest"
  >;
  readonly callerContext: ReturnType<typeof makeCallerContext>;
  readonly secretRequests: Pick<
    SecretRequests["Service"],
    "savePasted" | "saveToFile" | "savedRef"
  >;
  readonly requestKey: (clientRequestId: string | undefined) => Effect.Effect<string>;
}

const orchestrationFailure = (prefix?: string) =>
  Effect.mapError((error: unknown) =>
    failure(
      "orchestration_error",
      prefix === undefined ? errorMessage(error) : `${prefix}: ${errorMessage(error)}`,
    ),
  );

const readSecretRecords = <K extends "runs" | "turnItems">(
  threadManagement: RequestSecretDependencies["threadManagement"],
  threadId: ThreadId,
  fields: ReadonlyArray<K>,
) =>
  threadManagement
    .getThreadRecords(threadId, fields, { turnItemTypes: ["secret_request"], messageRoles: [] })
    .pipe(orchestrationFailure("Unable to read the secret request"));

// Shares OrchestratorMcpService.requestSecret's span while waiting for a user decision.
const awaitSecretRequestCard = Effect.fnUntraced(function* (
  threadManagement: RequestSecretDependencies["threadManagement"],
  threadId: ThreadId,
  runId: RunId,
  nodeId: NonNullable<OrchestrationV2ThreadProjection["runs"][number]["rootNodeId"]>,
  turnItemId: TurnItemId,
  requestedTimeoutMs: number | undefined,
  record: (status: "pending" | "cancelled") => Effect.Effect<unknown, OrchestratorMcpFailure>,
) {
  const closeCard = record("cancelled").pipe(
    Effect.catch((error) =>
      Effect.logWarning("Could not close a secret request card", { error: error.message }),
    ),
  );
  const timeoutMs = Math.min(
    requestedTimeoutMs ?? DEFAULT_SECRET_REQUEST_TIMEOUT_MS,
    MAX_SECRET_REQUEST_TIMEOUT_MS,
  );
  const answered = yield* Effect.gen(function* () {
    while (true) {
      const projection = yield* readSecretRecords(threadManagement, threadId, [
        "runs",
        "turnItems",
      ]);
      const item = projection.turnItems.find((candidate) => candidate.id === turnItemId);
      if (item?.type === "secret_request" && item.secretStatus !== "pending") {
        return item.secretStatus;
      }
      const current = projection.runs.find((candidate) => candidate.id === runId);
      // Stop waiting when the run finishes or a steering restart replaces its root node.
      if (
        current === undefined ||
        isTerminalRunStatus(current.status) ||
        current.rootNodeId !== nodeId
      ) {
        yield* record("cancelled");
        return "cancelled" as const;
      }
      yield* Effect.sleep(Duration.millis(SECRET_REQUEST_POLL_INTERVAL_MS));
    }
  }).pipe(
    Effect.timeoutOption(Duration.millis(timeoutMs)),
    Effect.onExit((exit) => (Exit.isSuccess(exit) ? Effect.void : closeCard)),
  );
  if (Option.isSome(answered)) return answered.value;
  yield* closeCard;
  return yield* readSecretRecords(threadManagement, threadId, ["turnItems"]).pipe(
    Effect.map((records) => {
      const item = records.turnItems.find((candidate) => candidate.id === turnItemId);
      return item?.type === "secret_request" &&
        (item.secretStatus === "saved" || item.secretStatus === "declined")
        ? item.secretStatus
        : ("timed_out" as const);
    }),
    Effect.orElseSucceed(() => "timed_out" as const),
  );
});

const asSecretResult = (result: OrchestratorMcpRequestSecretResult) => result;

/** Only status (plus file path or secretRef when saved) reaches the agent, never the secret value. */
export const makeRequestSecret = (deps: RequestSecretDependencies) => {
  const { threadManagement, callerContext, secretRequests } = deps;
  const requestSecret = Effect.fn("OrchestratorMcpService.requestSecret")(function* (
    scope: McpInvocationScope,
    input: OrchestratorMcpRequestSecretInput,
  ) {
    const { scope: threadScope, parent } = yield* callerContext.loadThreadCaller(
      scope,
      "request_secret",
    );
    const threadId = threadScope.thread.threadId;
    const run = ThreadManagementService.latestActiveRun(parent);
    if (
      run === undefined ||
      run.rootNodeId === null ||
      run.providerInstanceId !== threadScope.thread.providerInstanceId
    ) {
      return yield* failure(
        "parent_not_active",
        "Asking for a secret requires an active run owned by this MCP provider session.",
      );
    }
    if (
      input.fields !== undefined &&
      (input.value !== undefined || input.delivery === "secretRef")
    ) {
      return yield* failure(
        "invalid_request",
        '`fields` values are saved as files. Leave out `value` and `delivery: "secretRef"`.',
      );
    }
    const delivery = input.fields === undefined ? input.delivery : "file";
    // A secret the user already pasted needs no card: it goes straight to a file.
    if (input.value !== undefined) {
      if (input.delivery === "secretRef") {
        return yield* failure(
          "invalid_request",
          'A pasted `value` is saved as a file. Leave out `delivery: "secretRef"`.',
        );
      }
      const file = yield* secretRequests
        .savePasted({
          threadId,
          requestNamespace: scope.requestNamespace,
          requestKey: yield* deps.requestKey(input.clientRequestId),
          value: input.value,
        })
        .pipe(orchestrationFailure());
      yield* Effect.annotateCurrentSpan({ "secret_request.status": "saved_pasted" });
      yield* Metrics.increment(Metrics.secretRequestsTotal, { status: "saved_pasted" });
      return asSecretResult({ status: "saved", file });
    }
    const runId = run.id;
    const nodeId = run.rootNodeId;
    const key = `${runId}:${yield* deps.requestKey(input.clientRequestId)}`;
    const turnItemId = TurnItemId.make(
      `turn-item:secret-request:${McpInvocationContext.stableCommandPart(threadId)}:${McpInvocationContext.stableCommandPart(key)}`,
    );
    const record = (secretStatus: "pending" | "cancelled") =>
      threadManagement
        .recordAccessRequest({
          type: "secret_request.record",
          commandId: McpInvocationContext.stableMcpCommandId({
            scope,
            requestKey: key,
            operation: `secret-${secretStatus}`,
          }),
          threadId,
          runId,
          nodeId,
          turnItemId,
          label: input.label,
          reason: input.reason,
          ...(input.url === undefined ? {} : { url: input.url }),
          ...(input.placeholder === undefined ? {} : { placeholder: input.placeholder }),
          ...(delivery === "file" ? { delivery: "file" as const } : {}),
          ...(input.fields === undefined ? {} : { fields: input.fields }),
          secretStatus,
        })
        .pipe(orchestrationFailure("Could not record the secret request"));
    yield* record("pending");
    // Only this call can hand the agent its ref, so the card must not
    // outlive it: a timeout, a failed wait or an aborted call closes it as cancelled.
    const status = yield* awaitSecretRequestCard(
      threadManagement,
      threadId,
      runId,
      nodeId,
      turnItemId,
      input.timeoutMs,
      record,
    );
    yield* Effect.annotateCurrentSpan({ "secret_request.status": status });
    yield* Metrics.increment(Metrics.secretRequestsTotal, { status });
    if (status !== "saved") {
      return asSecretResult({ status, note: SECRET_REQUEST_UNSAVED_NOTE[status] });
    }
    if (delivery === "file") {
      const saved = yield* secretRequests
        .saveToFile({ threadId, turnItemId })
        .pipe(orchestrationFailure());
      return asSecretResult({ status, ...saved });
    }
    const secretRef = yield* secretRequests.savedRef({ threadId, turnItemId });
    if (Option.isNone(secretRef)) {
      return yield* failure(
        "orchestration_error",
        "The user saved the secret, but it could not be read. Ask again with a new clientRequestId.",
      );
    }
    return asSecretResult({ status, secretRef: secretRef.value });
  });

  return requestSecret;
};
