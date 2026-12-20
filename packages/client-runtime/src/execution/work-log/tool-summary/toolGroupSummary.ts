import type { ToolActivitySource } from "@exodus/contracts/execution";
import {
  resolveExodusMcpSummaryAction,
  resolveExodusMcpToolDefinition,
  type ExodusMcpToolSummaryAction,
} from "@exodus/shared/exodusMcpToolPresentation";
import { mFallback, msg } from "gt-i18n";
import type { MFunctionType } from "gt-i18n/types";

import { summarizeExodusToolCalls, type ExodusToolSummaryCall } from "../exodusToolSummary.ts";
import {
  resolveWorkEntryToolPresentation,
  toolGroupAction,
  workEntryDisplayIndicatesToolFailure,
  workEntryToolInput,
  workEntryToolName,
  workEntryToolOutput,
  type ToolGroupAction,
  type ToolGroupSummaryKind,
  type WorkLogPresentationEntry,
} from "../presentation.ts";

function toolGroupActionCount(
  action: ToolGroupAction,
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): number {
  if (action !== "edit") return entries.length;
  const changedFiles = new Set<string>();
  let editsWithoutFileDetails = 0;
  for (const entry of entries) {
    if (!entry.changedFiles || entry.changedFiles.length === 0) {
      editsWithoutFileDetails += 1;
    } else {
      for (const file of entry.changedFiles) changedFiles.add(file);
    }
  }
  return changedFiles.size + editsWithoutFileDetails;
}

function toolGroupActionLabel(
  action: ToolGroupAction,
  count: number,
  resolve: MFunctionType,
): string {
  switch (action) {
    case "link-pr":
      return resolve(
        msg(
          "{count, plural, one {Linked {count} pull request} other {Linked {count} pull requests}}",
          {
            count,
          },
        ),
      );
    case "unlink-pr":
      return resolve(
        msg(
          "{count, plural, one {Unlinked {count} pull request} other {Unlinked {count} pull requests}}",
          { count },
        ),
      );
    case "watch-pr":
      return resolve(
        msg(
          "{count, plural, one {Watching {count} pull request} other {Watching {count} pull requests}}",
          { count },
        ),
      );
    case "unwatch-pr":
      return resolve(
        msg(
          "{count, plural, one {Stopped watching {count} pull request} other {Stopped watching {count} pull requests}}",
          { count },
        ),
      );
    case "list-prs":
      return resolve(
        msg(
          "{count, plural, =1 {Checked linked pull requests} other {Checked linked pull requests {count} times}}",
          { count },
        ),
      );
    case "read":
      return resolve(
        msg("{count, plural, one {Read {count} file} other {Read {count} files}}", { count }),
      );
    case "edit":
      return resolve(
        msg("{count, plural, one {Changed {count} file} other {Changed {count} files}}", { count }),
      );
    case "command":
      return resolve(
        msg("{count, plural, one {Ran {count} command} other {Ran {count} commands}}", { count }),
      );
    case "thread-create":
      return resolve(
        msg("{count, plural, one {Created {count} thread} other {Created {count} threads}}", {
          count,
        }),
      );
    case "device":
      return resolve(
        msg(
          "{count, plural, one {Used device controls {count} time} other {Used device controls {count} times}}",
          { count },
        ),
      );
    case "browser":
      return resolve(
        msg("{count, plural, one {Used browser {count} time} other {Used browser {count} times}}", {
          count,
        }),
      );
    case "search":
      return resolve(
        msg(
          "{count, plural, one {Searched the web {count} time} other {Searched the web {count} times}}",
          { count },
        ),
      );
    case "code-search":
      return resolve(
        msg(
          "{count, plural, one {Searched code {count} time} other {Searched code {count} times}}",
          { count },
        ),
      );
    case "other":
      return resolve(
        msg("{count, plural, one {Used {count} tool} other {Used {count} tools}}", { count }),
      );
    case "update":
      return resolve(
        msg("{count, plural, one {Received {count} update} other {Received {count} updates}}", {
          count,
        }),
      );
  }
}

function joinClauses(items: ReadonlyArray<string>, resolve: MFunctionType): string {
  if (items.length < 2) return items[0] ?? "";
  if (items.length === 2) {
    return resolve(msg("{first} and {second}", { first: items[0]!, second: items[1]! }));
  }
  return resolve(
    msg("{items}, and {last}", { items: items.slice(0, -1).join(", "), last: items.at(-1)! }),
  );
}

function exodusToolSummaryCall(entry: WorkLogPresentationEntry): ExodusToolSummaryCall {
  return {
    input: workEntryToolInput(entry),
    output: workEntryToolOutput(entry),
    outcome:
      entry.toolLifecycleStatus === "failed" ||
      entry.toolLifecycleStatus === "declined" ||
      entry.tone === "error"
        ? "failed"
        : entry.toolLifecycleStatus === "completed"
          ? "completed"
          : "unfinished",
  };
}

function summaryActionPriority(action: ToolGroupAction | ExodusMcpToolSummaryAction): number {
  switch (action) {
    case "command":
    case "edit":
    case "delegate":
    case "task-cancel":
    case "thread-create":
    case "thread-send":
    case "thread-interrupt":
    case "background-wait":
    case "thread-configure":
    case "thread-fork":
    case "thread-merge":
    case "thread-organize":
    case "thread-update":
    case "queue-edit":
    case "queue-cancel":
    case "queue-reorder":
    case "queue-steer":
    case "question-respond":
    case "worktree-handoff":
    case "project-create":
    case "project-update":
    case "project-delete":
    case "project-clone":
    case "environment-update":
    case "theme-set":
    case "attachment-prepare":
    case "attachment-discard":
    case "attachment-send":
      return 0;
    case "other":
    case "update":
      return 2;
    default:
      return 1;
  }
}

export function summarizeToolGroup(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
  resolve: MFunctionType = mFallback,
): {
  summary: string;
  hasFailure: boolean;
} {
  const toolEntries = entries.filter((entry) => entry.structuredPayload.type !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) {
    return {
      summary:
        entries.length === 1
          ? resolve(msg("Thought", { $context: "noun, a reasoning step" }))
          : resolve(msg("Thought (×{count})", { count: entries.length })),
      hasFailure: false,
    };
  }
  entries = toolEntries;
  const groups = new Map<
    ToolGroupAction | ExodusMcpToolSummaryAction,
    {
      action: ToolGroupAction;
      t3Action: ExodusMcpToolSummaryAction | null;
      entries: WorkLogPresentationEntry[];
    }
  >();
  const sources = new Map<string, ToolActivitySource>();
  for (const entry of entries) {
    const t3Action = resolveExodusMcpSummaryAction(
      workEntryToolName(entry),
      exodusToolSummaryCall(entry).input,
    );
    if (entry.toolSource && t3Action === null) {
      sources.set(entry.toolSource.key, entry.toolSource);
      continue;
    }
    const action = toolGroupAction(entry);
    const key = t3Action ?? action;
    const group = groups.get(key);
    if (group) group.entries.push(entry);
    else groups.set(key, { action, t3Action, entries: [entry] });
  }
  const summaries = [...groups].map(([action, group], index) => ({
    index,
    count: group.entries.length,
    priority: summaryActionPriority(action),
    ...(group.t3Action
      ? summarizeExodusToolCalls(group.t3Action, group.entries.map(exodusToolSummaryCall), resolve)
      : {
          label: toolGroupActionLabel(
            group.action,
            toolGroupActionCount(group.action, group.entries),
            resolve,
          ),
          failedCount: group.entries.filter(workEntryDisplayIndicatesToolFailure).length,
        }),
  }));
  const selected = [...summaries]
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .sort((a, b) => a.index - b.index);
  const labels = selected.map(({ label }) => label);
  if (sources.size > 0) {
    const sourceValues = [...sources.values()];
    const sourceNames = [...new Set(sourceValues.map((source) => source.name))];
    const names = joinClauses(sourceNames, resolve);
    const allIntegrations = sourceValues.every((source) => source.kind === "integration");
    labels.unshift(
      allIntegrations
        ? resolve(
            msg(
              "{count, plural, =1 {Used {names} integration} other {Used {names} integrations}}",
              { count: sourceNames.length, names },
            ),
          )
        : resolve(msg("Used {names}", { names })),
    );
  }
  const sourcedCount = entries.filter(
    (entry) =>
      entry.toolSource !== undefined &&
      resolveExodusMcpToolDefinition(workEntryToolName(entry)) === null,
  ).length;
  const remainingCount =
    entries.length - sourcedCount - selected.reduce((count, group) => count + group.count, 0);
  if (remainingCount > 0) {
    labels.push(
      resolve(
        msg(
          "{count, plural, one {Performed {count} other action} other {Performed {count} other actions}}",
          { count: remainingCount },
        ),
      ),
    );
  }
  const sentenceLabels = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1),
  );
  const summary = joinClauses(sentenceLabels, resolve);
  return { summary, hasFailure: summaries.some((group) => group.failedCount > 0) };
}

export function toolGroupSummaryKind(
  entries: ReadonlyArray<WorkLogPresentationEntry>,
): ToolGroupSummaryKind {
  const toolEntries = entries.filter((entry) => entry.structuredPayload.type !== "reasoning");
  if (entries.length > 0 && toolEntries.length === 0) return "reasoning";
  entries = toolEntries;
  if (
    entries.length > 0 &&
    entries.every((entry) => resolveWorkEntryToolPresentation(entry)?.icon === "pull-request")
  )
    return "pull-request";
  const actions = new Set(entries.map(toolGroupAction));
  if (actions.size !== 1) return "mixed";
  const action = actions.values().next().value!;
  if (action !== "other") return action;
  const fallbackKinds = new Set(
    entries.map((entry): ToolGroupSummaryKind => {
      if (entry.structuredPayload.type === "dynamic_tool") return "dynamic-tool";
      if (entry.structuredPayload.type === "subagent") return "agent-tool";
      if (entry.tone === "thinking") return "agent-tool";
      if (entry.tone === "tool") return "tone-tool";
      return "other";
    }),
  );
  return fallbackKinds.size === 1 ? fallbackKinds.values().next().value! : "mixed";
}
