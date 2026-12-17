import type { OrchestrationV2TurnItem } from "@exodus/contracts/execution";
import {
  CheckpointId,
  CheckpointScopeId,
  MessageId,
  NonNegativeInt,
  PlanId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@exodus/contracts/protocol/identity";
import * as DateTime from "effect/DateTime";
import { GTProvider, initializeGT } from "gt-react";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { TurnToolTraceGroup } from "~/domains/conversation/trace/TurnToolTraceGroup";
import {
  groupConsecutiveExecutionItems,
  projectExecutionTraceGroups,
  projectTurnItemsToToolTrace,
  resolveTurnItemTraceStatus,
} from "~/domains/conversation/trace/traceProjection";

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const THREAD_ID = ThreadId.make("thread-trace-1");
const RUN_ID = RunId.make("run-trace-1");
const START_DT = DateTime.makeUnsafe("2026-11-30T10:00:00.000Z");
const END_DT = DateTime.makeUnsafe("2026-11-30T10:00:04.200Z");

function baseFields(
  id: string,
  ordinal: number,
  overrides: Partial<{
    readonly status: OrchestrationV2TurnItem["status"];
    readonly title: string | null;
    readonly startedAt: DateTime.Utc | null;
    readonly completedAt: DateTime.Utc | null;
    readonly updatedAt: DateTime.Utc;
  }> = {},
) {
  return {
    id: TurnItemId.make(id),
    threadId: THREAD_ID,
    runId: RUN_ID,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: NonNegativeInt.make(ordinal),
    status: overrides.status ?? ("completed" as const),
    title: overrides.title ?? null,
    startedAt: overrides.startedAt === undefined ? START_DT : overrides.startedAt,
    completedAt: overrides.completedAt === undefined ? END_DT : overrides.completedAt,
    updatedAt: overrides.updatedAt ?? END_DT,
  };
}

function renderWithLocale(
  node: ReactNode,
  locale = "en",
  translations: Record<string, Record<string, string>> = { en: {} },
) {
  return renderToStaticMarkup(createElement(GTProvider, { locale, translations }, node));
}

describe("traceProjection", () => {
  it("maps every execution item type and partitions consecutive execution runs across formal messages", () => {
    const items: readonly OrchestrationV2TurnItem[] = [
      {
        ...baseFields("user-1", 0),
        type: "user_message",
        createdBy: "user",
        creationSource: "web",
        messageId: MessageId.make("msg-1"),
        freshContext: false,
        inputIntent: "turn_start",
        text: "Fix sorting",
        attachments: [],
      },
      {
        ...baseFields("reason-1", 1),
        type: "reasoning",
        text: "**Inspecting order**\nChecking tie-breakers",
        streaming: false,
      },
      {
        ...baseFields("cmd-1", 2),
        type: "command_execution",
        input: "vp test run src/sort.test.ts",
        output: "4 passed",
        exitCode: 0,
      },
      {
        ...baseFields("edit-1", 3, { title: "write" }),
        type: "file_change",
        fileName: "/work/exodus/src/sort.ts",
        additions: 5,
        deletions: 2,
      },
      {
        ...baseFields("fsearch-1", 4),
        type: "file_search",
        pattern: "sortByName",
        results: [{ fileName: "src/sort.ts", line: 12, preview: "export function sortByName" }],
      },
      {
        ...baseFields("wsearch-1", 5),
        type: "web_search",
        patterns: ["Intl.Collator numeric"],
        results: [{ title: "MDN Collator", url: "https://developer.mozilla.org/collator" }],
      },
      {
        ...baseFields("dyn-1", 6),
        type: "dynamic_tool",
        toolName: "read_file",
        input: { path: "/work/exodus/src/sort.ts" },
        output: "export const ok = true;",
      },
      {
        ...baseFields("sub-1", 7, { title: "Audit edge cases" }),
        type: "subagent",
        subagentId: "node-sub-1" as never,
        origin: "app_owned",
        driver: "pi" as never,
        providerInstanceId: "pi-default" as never,
        childThreadId: null,
        prompt: "Review tie-breakers",
        result: "All edge cases covered",
      },
      {
        ...baseFields("ckpt-1", 8),
        type: "checkpoint",
        checkpointId: CheckpointId.make("cp-1"),
        scopeId: CheckpointScopeId.make("scope-1"),
        files: [{ path: "/work/exodus/src/sort.ts", kind: "modified", additions: 5, deletions: 2 }],
      },
      {
        ...baseFields("todo-1", 9),
        type: "todo_list",
        planId: PlanId.make("plan-1"),
        steps: [
          { id: "s1", text: "Update comparator", status: "completed" },
          { id: "s2", text: "Verify tests", status: "pending" },
        ],
      },
      {
        ...baseFields("asst-1", 10),
        type: "assistant_message",
        messageId: MessageId.make("msg-2"),
        text: "Updated the comparator.",
        streaming: false,
      },
      {
        ...baseFields("cmd-2", 11),
        type: "command_execution",
        input: "vp lint",
        output: "0 errors",
        exitCode: 0,
      },
    ];

    const rawGroups = groupConsecutiveExecutionItems(items);
    expect(rawGroups).toHaveLength(2);
    expect(rawGroups[0]?.map((item) => item.id)).toEqual([
      "reason-1",
      "cmd-1",
      "edit-1",
      "fsearch-1",
      "wsearch-1",
      "dyn-1",
      "sub-1",
      "ckpt-1",
      "todo-1",
    ]);
    expect(rawGroups[1]?.map((item) => item.id)).toEqual(["cmd-2"]);

    const groups = projectExecutionTraceGroups(items, { workspaceRoot: "/work/exodus" });
    expect(groups).toHaveLength(2);
    const first = groups[0]!;
    expect(first.status).toBe("done");
    expect(first.durationLabel).toBe("4.2s");
    expect(first.steps.map((step) => [step.id, step.kind, step.status])).toEqual([
      ["reason-1", "thinking", "done"],
      ["cmd-1", "command", "done"],
      ["edit-1", "edit", "done"],
      ["fsearch-1", "search", "done"],
      ["wsearch-1", "search", "done"],
      ["dyn-1", "read", "done"],
      ["sub-1", "delegate", "done"],
      ["ckpt-1", "edit", "done"],
      ["todo-1", "thinking", "done"],
    ]);
    expect(first.steps[0]?.label).toBe("Inspecting order");
    expect(first.steps[2]?.label).toBe("write exodus/src/sort.ts");
    expect(first.steps[2]?.lineStats).toEqual({ additions: 5, deletions: 2 });
    expect(first.steps[5]?.label).toBe("read_file exodus/src/sort.ts");
    expect(first.steps[5]?.detail).toBe("path: /work/exodus/src/sort.ts");
    expect(first.summary).toBe("Tool calls · 5");
    expect(first.steps[6]?.monoOutput).toBe("All edge cases covered");
    expect(first.steps[7]?.label).toBe("Checkpoint (1 file)");
    expect(first.steps[8]?.label).toBe("Updated task list (1/2)");
  });

  it.each([
    ["fffind", { query: "RoomCompanionCard", note: "details only" }, "fffind RoomCompanionCard"],
    ["mcp__github__list_issues", { repo: "Exodus" }, "GitHub · list_issues Exodus"],
    [
      "mcp__exodus__exodus_mcp_call",
      { serverId: "codegraph", tool: "explore", argumentsJson: '{"query":"TraceStep"}' },
      "CodeGraph · explore TraceStep",
    ],
    [
      "mcp__other__exodus_mcp_call",
      { serverId: "github", tool: "explore" },
      "other · exodus_mcp_call",
    ],
    ["mcp__x__my__function", {}, "x · my__function"],
    [
      "exodus_mcp_call",
      { serverId: "files", tool: "grep", argumentsJson: '{"query":' },
      "files · grep",
    ],
  ] as const)(
    "displays the actual %s call and keeps other arguments out of the live row",
    (toolName, input, label) => {
      const item = {
        ...baseFields("plugin", 0, {
          status: "running",
          completedAt: null,
          title: "Translated title",
        }),
        type: "dynamic_tool" as const,
        toolName,
        input,
      };
      const group = projectTurnItemsToToolTrace([item])!;
      expect(group.summary).toBe(label);
      expect(group.steps[0]?.label).toBe(label);
      const html = renderWithLocale(createElement(TurnToolTraceGroup, { items: [item] }));
      expect(html).not.toContain("details only");
      expect(html).not.toContain("Translated title");
      expect(html).not.toContain('data-slot="tool-trace-live-preview"');
      expect(html).toContain('data-slot="activity-shimmer"');
    },
  );

  it("keeps original paths and alternate targets in the full arguments", () => {
    const path = "/work/exodus/src/sort.ts";
    const item: OrchestrationV2TurnItem = {
      ...baseFields("read-targets", 0),
      type: "dynamic_tool",
      toolName: "read_file",
      input: {
        path,
        filePath: "/work/exodus/src/alternate/sort.ts",
        locations: [{ path: "/work/exodus/src/sort.test.ts" }],
        offset: 20,
        note: path,
      },
      output: "export const sort = new Intl.Collator();",
    };
    const step = projectTurnItemsToToolTrace([item], { workspaceRoot: "/work/exodus" })?.steps[0];
    expect(step?.label).toBe("read_file exodus/src/sort.ts +2");
    expect(step?.detail).toContain(`path: ${path}`);
    expect(step?.detail).toContain("filePath: /work/exodus/src/alternate/sort.ts");
    expect(step?.detail).toContain("src/sort.test.ts");
    expect(step?.detail).toContain("offset: 20");
    expect(step?.detail).toContain(`note: ${path}`);
    expect(step?.monoOutput).toBe(item.output);
  });

  it("never maps streaming or partial items (including missing completedAt) to done or completed copy", () => {
    const partialStatuses: readonly OrchestrationV2TurnItem["status"][] = [
      "idle",
      "pending",
      "running",
      "waiting",
    ];

    for (const status of partialStatuses) {
      const cmd: OrchestrationV2TurnItem = {
        ...baseFields(`cmd-${status}`, 0, { status, completedAt: null }),
        type: "command_execution",
        input: "vp test",
      };
      expect(resolveTurnItemTraceStatus(cmd)).toBe("running");
      const projected = projectTurnItemsToToolTrace([cmd])!;
      expect(projected.status).toBe("running");
      expect(projected.steps[0]?.status).toBe("running");
      expect(projected.summary.toLowerCase()).not.toContain("completed");
      expect(projected.steps[0]?.label.toLowerCase()).not.toContain("completed");
    }

    const completedWithoutTimestamp: OrchestrationV2TurnItem = {
      ...baseFields("dyn-partial", 1, { status: "completed", completedAt: null }),
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "src/sort.ts" },
    };
    expect(resolveTurnItemTraceStatus(completedWithoutTimestamp)).toBe("running");
    const partialProjection = projectTurnItemsToToolTrace([completedWithoutTimestamp])!;
    expect(partialProjection.status).toBe("running");
    expect(partialProjection.steps[0]?.status).toBe("running");
    expect(partialProjection.summary).toBe("read_file src/sort.ts");
    const readFailure = projectTurnItemsToToolTrace([
      { ...completedWithoutTimestamp, completedAt: END_DT },
      {
        ...completedWithoutTimestamp,
        ...baseFields("read-missing", 3, { status: "failed", completedAt: END_DT }),
        input: { path: "missing.md" },
      },
    ])!;
    expect(readFailure.summary).toBe("read_file missing.md");

    const streamingReasoning: OrchestrationV2TurnItem = {
      ...baseFields("reason-live", 2, { status: "completed", completedAt: END_DT }),
      type: "reasoning",
      text: "Working through constraints",
      streaming: true,
    };
    expect(resolveTurnItemTraceStatus(streamingReasoning)).toBe("running");

    const finalizedEdit: OrchestrationV2TurnItem = {
      ...baseFields("edit-done", 3, { status: "completed", completedAt: END_DT }),
      type: "file_change",
      fileName: "src/sort.ts",
    };
    const mixedGroup = projectTurnItemsToToolTrace([finalizedEdit, completedWithoutTimestamp])!;
    expect(mixedGroup.status).toBe("running");
    expect(mixedGroup.isStreaming).toBe(true);
  });

  it("preserves stable item.id across streaming updates and maps failed, cancelled, and interrupted to error", () => {
    const stepId = "cmd-stream-1";
    const liveUpdatedAt = DateTime.makeUnsafe("2026-11-30T10:00:01.000Z");
    const liveItem: OrchestrationV2TurnItem = {
      ...baseFields(stepId, 0, {
        status: "running",
        completedAt: null,
        updatedAt: liveUpdatedAt,
      }),
      type: "command_execution",
      input: "vp lint",
    };
    const liveGroup = projectTurnItemsToToolTrace([liveItem], {
      nowMs: DateTime.toEpochMillis(START_DT) + 1_500,
    })!;
    expect(liveGroup.id).toBe(stepId);
    expect(liveGroup.steps[0]?.id).toBe(stepId);
    expect(liveGroup.steps[0]?.status).toBe("running");
    expect(liveGroup.steps[0]?.executionLocation).toBeUndefined();
    expect(liveGroup.durationLabel).toBe("1.5s");

    const finalizedItem: OrchestrationV2TurnItem = {
      ...liveItem,
      executionLocation: { host: "pi-test", cwd: "/workspace/subdirectory" },
      status: "completed",
      completedAt: END_DT,
      updatedAt: END_DT,
      output: "Clean",
      exitCode: 0,
    };
    const doneGroup = projectTurnItemsToToolTrace([finalizedItem])!;
    expect(doneGroup.id).toBe(liveGroup.id);
    expect(doneGroup.steps[0]?.id).toBe(liveGroup.steps[0]?.id);
    expect(doneGroup.steps[0]?.status).toBe("done");
    expect(doneGroup.steps[0]?.executionLocation).toEqual({
      host: "pi-test",
      cwd: "/workspace/subdirectory",
    });
    expect(doneGroup.status).toBe("done");

    const failedItem: OrchestrationV2TurnItem = {
      ...baseFields("cmd-failed", 1, { status: "failed", completedAt: END_DT }),
      type: "command_execution",
      input: "vp test",
      exitCode: 1,
    };
    const cancelledItem: OrchestrationV2TurnItem = {
      ...baseFields("cmd-cancelled", 2, { status: "cancelled", completedAt: null }),
      type: "command_execution",
      input: "vp build",
    };
    const interruptedItem: OrchestrationV2TurnItem = {
      ...baseFields("sub-interrupted", 3, { status: "interrupted", completedAt: END_DT }),
      type: "subagent",
      subagentId: "node-2" as never,
      origin: "app_owned",
      driver: "pi" as never,
      providerInstanceId: "pi-default" as never,
      childThreadId: null,
      prompt: "Run audit",
      result: null,
    };
    const mcpErrorItem: OrchestrationV2TurnItem = {
      ...baseFields("mcp-err", 4, { status: "completed", completedAt: END_DT }),
      type: "dynamic_tool",
      toolName: "custom_check",
      input: { target: "lint" },
      output: { isError: true, text: "Lint failed" },
    };

    const errorGroup = projectTurnItemsToToolTrace([
      failedItem,
      cancelledItem,
      interruptedItem,
      mcpErrorItem,
    ])!;
    expect(errorGroup.status).toBe("error");
    expect(errorGroup.hasFailure).toBe(true);
    expect(errorGroup.steps.map((step) => step.status)).toEqual([
      "error",
      "error",
      "error",
      "error",
    ]);
  });

  it("wires clean file_change and checkpoint action hooks only when finalized", () => {
    const onOpenFile = vi.fn();
    const onOpenDiff = vi.fn();

    const streamingEdit: OrchestrationV2TurnItem = {
      ...baseFields("edit-streaming", 0, { status: "running", completedAt: null }),
      type: "file_change",
      fileName: "src/sort.ts",
    };
    const streamingCheckpoint: OrchestrationV2TurnItem = {
      ...baseFields("ckpt-partial", 1, { status: "completed", completedAt: null }),
      type: "checkpoint",
      checkpointId: CheckpointId.make("cp-partial"),
      scopeId: CheckpointScopeId.make("scope-1"),
      files: [{ path: "src/sort.ts", kind: "modified", additions: 2, deletions: 1 }],
    };
    const streamingProjected = projectTurnItemsToToolTrace([streamingEdit, streamingCheckpoint], {
      onOpenFile,
      onOpenDiff,
    })!;
    expect(streamingProjected.steps[0]?.onAction).toBeUndefined();
    expect(streamingProjected.steps[1]?.onAction).toBeUndefined();

    const finalizedEdit: OrchestrationV2TurnItem = {
      ...streamingEdit,
      status: "completed",
      completedAt: END_DT,
    };
    const finalizedCheckpoint: OrchestrationV2TurnItem = {
      ...streamingCheckpoint,
      status: "completed",
      completedAt: END_DT,
    };

    const finalized = projectTurnItemsToToolTrace([finalizedEdit, finalizedCheckpoint], {
      onOpenFile,
      onOpenDiff,
    })!;
    expect(finalized.steps[0]?.actionLabel).toBe("Open file");
    expect(finalized.steps[1]?.actionLabel).toBe("View diff");
    finalized.steps[0]?.onAction?.();
    finalized.steps[1]?.onAction?.();
    expect(onOpenFile).toHaveBeenCalledExactlyOnceWith("src/sort.ts");
    expect(onOpenDiff).toHaveBeenCalledExactlyOnceWith({
      item: finalizedCheckpoint,
      path: "src/sort.ts",
    });

    const diffOnlyEdit = projectTurnItemsToToolTrace([finalizedEdit], { onOpenDiff })!;
    expect(diffOnlyEdit.steps[0]?.actionLabel).toBe("View diff");
    diffOnlyEdit.steps[0]?.onAction?.();
    expect(onOpenDiff).toHaveBeenLastCalledWith({ item: finalizedEdit, path: "src/sort.ts" });
  });

  it("renders TurnToolTraceGroup collapsed by default and expands progressive disclosure cleanly", () => {
    const emptyHtml = renderWithLocale(createElement(TurnToolTraceGroup, { items: [] }));
    expect(emptyHtml).toBe("");

    const items: readonly OrchestrationV2TurnItem[] = [
      {
        ...baseFields("cmd-1", 0, { title: "bash" }),
        type: "command_execution",
        input: "vp test run src/sort.test.ts",
        output: "8 passed",
        exitCode: 0,
      },
      {
        ...baseFields("edit-1", 1, { title: "edit" }),
        type: "file_change",
        fileName: "src/sort.ts",
        additions: 3,
        deletions: 1,
      },
    ];

    const collapsedHtml = renderWithLocale(
      createElement(TurnToolTraceGroup, {
        items,
        separator: true,
        onOpenFile: () => {},
      }),
    );
    expect(collapsedHtml).toContain('data-slot="turn-tool-trace-group"');
    expect(collapsedHtml).toContain('data-status="done"');
    expect(collapsedHtml).toContain('aria-expanded="false"');
    expect(collapsedHtml).toContain("Tool calls · 2");
    expect(collapsedHtml).toContain("4.2s");
    expect(collapsedHtml).not.toContain("8 passed");
    expect(collapsedHtml).not.toContain(" title=");
    expect(collapsedHtml).not.toContain("Completed");
    expect(
      renderWithLocale(createElement(TurnToolTraceGroup, { items, visibility: "hideSuccessful" })),
    ).toBe("");

    const expandedHtml = renderWithLocale(
      createElement(TurnToolTraceGroup, {
        items,
        defaultExpanded: true,
        separator: true,
        onOpenFile: () => {},
      }),
    );
    expect(expandedHtml).toContain('aria-expanded="true"');
    expect(expandedHtml).toContain('data-slot="reveal-disclosure"');
    expect(expandedHtml).toContain(">bash<");
    expect(expandedHtml).toContain("vp test run src/sort.test.ts");
    expect(expandedHtml).toContain(">edit<");
    expect(expandedHtml).toContain("src/sort.ts");
    expect(expandedHtml).toContain(">Open file</button>");
    expect(expandedHtml).not.toContain(" title=");

    const runningHtml = renderWithLocale(
      createElement(TurnToolTraceGroup, {
        visibility: "hideSuccessful",
        items: [
          {
            ...baseFields("cmd-live", 0, {
              title: "powershell",
              status: "running",
              completedAt: null,
              updatedAt: START_DT,
            }),
            type: "command_execution",
            input: "vp test",
          },
        ],
      }),
    );
    expect(runningHtml).toContain('data-status="running"');
    expect(runningHtml).toContain('aria-label="Running"');
    expect(runningHtml).toContain(">powershell<");
    expect(runningHtml).toContain("vp test");
    expect(runningHtml).not.toContain("Completed");

    const errorHtml = renderWithLocale(
      createElement(TurnToolTraceGroup, {
        visibility: "hideAll",
        items: [
          {
            ...baseFields("cmd-err", 0, { status: "failed", completedAt: END_DT }),
            type: "command_execution",
            input: "vp test",
            exitCode: 1,
          },
        ],
      }),
    );
    expect(errorHtml).toContain('data-status="error"');
    expect(errorHtml).toContain(">Failed</span>");
    expect(errorHtml).toContain('aria-label="Tool activity"');
  });
});

it("counts only active operations and never hides earlier failures behind a later running command", () => {
  const entries = ["failed", "completed", "running"].map((status, index) => ({
    ...baseFields("cmd-" + index, index, {
      status: status as "failed" | "completed" | "running",
      completedAt: status === "running" ? null : END_DT,
    }),
    type: "command_execution" as const,
    input: "pnpm test",
  }));
  const projection = projectTurnItemsToToolTrace(entries)!;
  expect(projection.summary).toBe("command_execution pnpm test");
  const html = renderWithLocale(
    createElement(TurnToolTraceGroup, { items: entries, visibility: "hideAll" }),
  );
  expect(html).toContain("1 of 3 failed");
  expect(html).toContain('aria-label="Running"');
});

it.each(["waiting", "pending", "cancelled", "interrupted"] as const)(
  "keeps the %s phase distinct from active execution or failure",
  (status) => {
    const item = {
      ...baseFields("cmd", 0, { status, completedAt: null }),
      type: "command_execution" as const,
      input: "pnpm test",
    };
    const html = renderWithLocale(
      createElement(TurnToolTraceGroup, { items: [item], defaultExpanded: true }),
    );
    expect(html).toContain('data-phase="' + status + '"');
    expect(html).toContain("pnpm");
    expect(html).not.toContain("Running");
    expect(html).not.toContain('data-slot="activity-shimmer"');
    expect(html).not.toContain(">Failed<");
  },
);
