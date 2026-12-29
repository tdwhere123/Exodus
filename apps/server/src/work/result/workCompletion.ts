import {
  MessageId,
  TrimmedNonEmptyString,
  type WorkAttemptId,
} from "@exodus/contracts/protocol/identity";
import { ProjectRelativePath, type SourceRevisionRef } from "@exodus/contracts/source";
import type {
  StartWorkerPayload,
  WorkAttempt,
  WorkItem,
  WorkLaunchMode,
  WorkerRequiredArtifacts,
} from "@exodus/contracts/work";
import { derive } from "@exodus/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { workerDelegationCommandId } from "../../execution/binding/DispatchEffect.ts";
import type { ExecutionSnapshotAdmission } from "../../execution/binding/executionSnapshots.ts";

const workerCompletionInstructions =
  '\n\nEnd your final reply with a fenced `work-result` JSON block: {"status":"completed|partial|blocked|failed","artifacts":["project-relative/path"],"unfinishedItems":["reason or remaining work"]}. Use one status. List only produced artifacts and report any unmet goal in unfinishedItems.';

export function workerGoalSuffix(brief: Pick<WorkItem, "goal" | "completionCondition">) {
  return `\n\nGoal: ${brief.goal}\nCompletion condition: ${brief.completionCondition}`;
}

export function workerReportSuffix(requiredArtifacts: StartWorkerPayload["requiredArtifacts"]) {
  return (
    workerCompletionInstructions +
    (requiredArtifacts === undefined
      ? ""
      : `\nRequired project artifacts: ${JSON.stringify(requiredArtifacts)}`)
  );
}

export function workerPromptMessageId(
  attemptId: WorkAttemptId,
  launchMode: WorkLaunchMode,
  snapshotId: ExecutionSnapshotAdmission["snapshotId"],
) {
  return launchMode === "idle_standalone"
    ? MessageId.make(`worker-prompt-${attemptId}`)
    : derive.delegatedTaskMessage({ commandId: workerDelegationCommandId(snapshotId) });
}

export const readFrozenWorkerPrompt = Effect.fn("WorkerAdmission.readFrozenPrompt")(function* (
  attempt: WorkAttempt,
  item: WorkItem,
  requiredArtifacts: StartWorkerPayload["requiredArtifacts"],
) {
  if (attempt.executionSnapshotId === null) return undefined;
  const sql = yield* SqlClient.SqlClient;
  const messageId = workerPromptMessageId(
    attempt.attemptId,
    attempt.launchMode,
    attempt.executionSnapshotId,
  );
  const [row] = yield* sql<{ readonly text: string | null }>`
    SELECT COALESCE(
      (SELECT json_extract(payload_json, '$.message.text')
       FROM exodus_effect_outbox
       WHERE thread_id = ${attempt.childThreadId} AND effect_type = 'exodus.native.dispatch'
         AND json_valid(payload_json) = 1
         AND json_extract(payload_json, '$.message.worker.attemptId') = ${attempt.attemptId}
       ORDER BY rowid DESC LIMIT 1),
      (SELECT json_extract(payload_json, '$.text') FROM exodus_messages
       WHERE thread_id = ${attempt.childThreadId} AND message_id = ${messageId} AND role = 'user')
    ) AS text
  `;
  const suffix = workerGoalSuffix(item);
  const text = row?.text;
  const currentSuffix = suffix + workerReportSuffix(requiredArtifacts);
  if (text?.endsWith(currentSuffix)) return text.slice(0, -currentSuffix.length);
  if (text?.endsWith(suffix)) return text.slice(0, -suffix.length);
  return undefined;
});

const WorkReport = Schema.Struct({
  status: Schema.Literals(["completed", "partial", "blocked", "failed"]),
  artifacts: Schema.Array(ProjectRelativePath).check(Schema.isMaxLength(20)),
  unfinishedItems: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))).check(
    Schema.isMaxLength(20),
  ),
});
const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(WorkReport));

export const assessWorkerCompletion = Effect.fn("WorkCompletion.assess")(function* <E, R>(input: {
  readonly text: string;
  readonly eventEvidence?:
    | { readonly complete: true }
    | { readonly complete: false; readonly reason: string }
    | undefined;
  readonly required: typeof WorkerRequiredArtifacts.Type;
  readonly verifyArtifact: (
    path: string,
    sha256?: string,
  ) => Effect.Effect<SourceRevisionRef | null, E, R>;
}) {
  const text = input.text.trim();
  const block = /(?:^|\n)```work-result\s*\n([\s\S]*?)\n```$/.exec(text);
  const report =
    block?.[1] === undefined ? undefined : Option.getOrUndefined(decodeReport(block[1]));
  const unfinished = [...(report?.unfinishedItems ?? [])];
  if (input.eventEvidence) {
    if (!input.eventEvidence.complete) unfinished.push(input.eventEvidence.reason);
    if (report === undefined) unfinished.push("An explicit event processing report is required.");
  }
  if (report === undefined && text.includes("```work-result")) {
    unfinished.push("The Worker completion report is invalid.");
  }
  const checks = new Map<string, string[]>();
  for (const path of report?.artifacts ?? []) checks.set(path, []);
  for (const { path, sha256 } of input.required) {
    const digests = checks.get(path) ?? [];
    if (sha256 !== undefined) digests.push(sha256);
    checks.set(path, digests);
  }
  const artifacts: SourceRevisionRef[] = [];
  for (const [path, digests] of checks) {
    const evidence =
      new Set(digests).size > 1 ? null : yield* input.verifyArtifact(path, digests[0]);
    if (evidence === null) unfinished.push(`Missing or unverified artifact: ${path}`);
    else artifacts.push(evidence);
  }
  const plainStatus = /^(partial|blocked|failed)(?:[.:]|$)/i.exec(text)?.[1]?.toLowerCase();
  const reportedStatus = report?.status ?? plainStatus;
  const achieved =
    (reportedStatus === undefined || reportedStatus === "completed") && unfinished.length === 0;
  return {
    artifacts,
    outcome: achieved ? ("completed" as const) : ("failed" as const),
    failureReason: achieved
      ? null
      : `${reportedStatus && reportedStatus !== "completed" ? reportedStatus : "blocked"}: ${unfinished.join("\n") || (report === undefined ? text : "Worker reported an incomplete goal.")}`,
  };
});
