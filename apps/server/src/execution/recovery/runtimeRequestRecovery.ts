import {
  isProviderNativeSubagentThread,
  ProviderRequestKind,
  type ExecutionAppThread,
  type ExecutionRuntimeRequest,
  type ExecutionThreadProjection,
} from "@exodus/contracts/execution";
import * as Schema from "effect/Schema";

const isApproval = Schema.is(ProviderRequestKind);

export function reconcileRuntimeRequests(
  projection: {
    readonly thread: Pick<ExecutionAppThread, "lineage" | "creationSource">;
    readonly runtimeRequests: ReadonlyArray<ExecutionRuntimeRequest>;
    readonly turnItems: ExecutionThreadProjection["turnItems"];
  },
  blocked: boolean,
) {
  const messageNodeIds = new Set<ExecutionRuntimeRequest["nodeId"]>();
  const expiredRequestIds = new Set<ExecutionRuntimeRequest["id"]>();
  const updates: Array<{ request: ExecutionRuntimeRequest; resumeByMessage: boolean }> = [];
  const canReceiveMessages =
    !blocked &&
    (projection.thread.creationSource !== "provider" ||
      !isProviderNativeSubagentThread(projection.thread));
  const liveQuestionNodes = new Map(
    (projection.turnItems ?? []).flatMap((item) =>
      item.type === "user_input_request" &&
      (item.status === "pending" || item.status === "running" || item.status === "waiting") &&
      item.questions.length > 0 &&
      item.questions.every(({ question }) => question.trim().length > 0)
        ? [[item.requestId, item.nodeId] as const]
        : [],
    ),
  );
  for (const request of projection.runtimeRequests) {
    if (request.status !== "pending") continue;
    const canContinueByMessage =
      canReceiveMessages &&
      !isApproval(request.kind) &&
      (request.responseCapability.type === "message" ||
        (request.kind === "user_input" &&
          request.responseCapability.type === "live" &&
          liveQuestionNodes.get(request.id) === request.nodeId));
    if (canContinueByMessage) {
      messageNodeIds.add(request.nodeId);
      if (request.responseCapability.type === "live") {
        updates.push({ request, resumeByMessage: true });
      }
      continue;
    }
    expiredRequestIds.add(request.id);
    updates.push({ request, resumeByMessage: false });
  }
  return { messageNodeIds, expiredRequestIds, updates };
}
