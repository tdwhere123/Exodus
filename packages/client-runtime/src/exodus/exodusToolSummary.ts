import { mFallback } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";
import type { ExodusMcpToolSummaryAction } from "@exodus/shared/exodusMcpToolPresentation";

import { asRecord, id, readInput, readResult } from "../work-log/tool-summary/callData.ts";
import type { ToolSummaryFormatters } from "../work-log/tool-summary/callData.ts";
import { orchestrationSummaries } from "../work-log/tool-summary/orchestrationSummaries.ts";
import { sourceControlSummaries } from "../work-log/tool-summary/sourceControlSummaries.ts";
import { workspaceSummaries } from "../work-log/tool-summary/workspaceSummaries.ts";

const formatters: Required<ToolSummaryFormatters> = {
  ...orchestrationSummaries,
  ...sourceControlSummaries,
  ...workspaceSummaries,
};

export interface ExodusToolSummaryCall {
  readonly input: unknown;
  readonly output: unknown;
  readonly outcome: "completed" | "failed" | "unfinished";
}

/** MCP errors can be returned as data even when the provider completed the tool call. */
export function exodusToolResultIndicatesFailure(output: unknown): boolean {
  return readResult(output).failed;
}

export function summarizeExodusToolCalls(
  action: ExodusMcpToolSummaryAction,
  calls: ReadonlyArray<ExodusToolSummaryCall>,
  resolve: MFunctionType = mFallback,
): { label: string; failedCount: number } {
  const results = calls.map((call) => {
    const result = readResult(call.output);
    return {
      input: readInput(call.input),
      output: result.data,
      outcome: result.failed ? ("failed" as const) : call.outcome,
    };
  });
  const completed = results.filter((call) => call.outcome === "completed");
  const failedCount = results.filter((call) => call.outcome === "failed").length;
  const done = completed.length > 0;
  const selected = done ? completed : results;
  const entityIds = (key: string) =>
    selected.map((call) => id(call.output?.[key]) ?? id(call.input?.[key]));
  const projectIds = selected.map(
    (call) => id(call.output?.id) ?? id(call.output?.projectId) ?? id(call.input?.projectId),
  );
  const threadIds = selected.map(
    (call) =>
      id(call.output?.threadId) ??
      id(asRecord(call.output?.thread)?.threadId) ??
      id(call.input?.threadId),
  );
  const summary = formatters[action]({
    completed,
    selected,
    done,
    entityIds,
    projectIds,
    threadIds,
    resolve,
  });
  return typeof summary === "string"
    ? { label: summary, failedCount }
    : { label: summary.label, failedCount: failedCount + summary.failedCount };
}
