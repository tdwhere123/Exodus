import { ProjectRelativePath, type SourceRevisionRef } from "@exodus/contracts/source";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import type { WorkerRequiredArtifacts } from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

export const workerCompletionInstructions =
  '\n\nEnd your final reply with a fenced `work-result` JSON block: {"status":"completed|partial|blocked|failed","artifacts":["project-relative/path"],"unfinishedItems":["reason or remaining work"]}. Use one status. List only produced artifacts and report any unmet goal in unfinishedItems.';

const WorkReport = Schema.Struct({
  status: Schema.Literals(["completed", "partial", "blocked", "failed"]),
  artifacts: Schema.Array(ProjectRelativePath).check(Schema.isMaxLength(20)),
  unfinishedItems: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(1024))).check(Schema.isMaxLength(20)),
});
const decodeReport = Schema.decodeUnknownOption(Schema.fromJsonString(WorkReport));

export const assessWorkerCompletion = Effect.fn("WorkCompletion.assess")(function* <E, R>(input: {
  readonly text: string;
  readonly required: typeof WorkerRequiredArtifacts.Type;
  readonly verifyArtifact: (path: string, sha256?: string) => Effect.Effect<SourceRevisionRef | null, E, R>;
}) {
  const text = input.text.trim();
  const block = /(?:^|\n)```work-result\s*\n([\s\S]*?)\n```$/.exec(text);
  const report = block?.[1] === undefined ? undefined : Option.getOrUndefined(decodeReport(block[1]));
  const unfinished = [...(report?.unfinishedItems ?? [])];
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
    const evidence = new Set(digests).size > 1 ? null : yield* input.verifyArtifact(path, digests[0]);
    if (evidence === null) unfinished.push(`Missing or unverified artifact: ${path}`);
    else artifacts.push(evidence);
  }
  const plainStatus = /^(partial|blocked|failed)(?:[.:]|$)/i.exec(text)?.[1]?.toLowerCase();
  const reportedStatus = report?.status ?? plainStatus;
  const achieved = (reportedStatus === undefined || reportedStatus === "completed") && unfinished.length === 0;
  return {
    artifacts,
    outcome: achieved ? "completed" as const : "failed" as const,
    failureReason: achieved ? null : `${reportedStatus && reportedStatus !== "completed" ? reportedStatus : "blocked"}: ${unfinished.join("\n") || (report === undefined ? text : "Worker reported an incomplete goal.")}`,
  };
});
