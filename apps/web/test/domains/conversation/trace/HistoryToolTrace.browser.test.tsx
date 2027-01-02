import "../conversation.test.css";
import {
  HistoryContextToolName,
  HistoryReadToolName,
  HistorySearchToolName,
  type BotHistoryEntry,
} from "@exodus/contracts/conversation";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import { NonNegativeInt, PositiveInt, TurnItemId } from "@exodus/contracts/protocol/identity";
import { formatHistoryLinkHref } from "@exodus/shared/historyLinks";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";

import { FetchedRecordedEditDetail } from "~/domains/conversation/trace/TraceStepDetail";
import { TurnChangeCapsule } from "~/domains/conversation/handoff/TurnChangeCapsule";
import { TurnToolTraceGroup } from "~/domains/conversation/trace/TurnToolTraceGroup";

import { render } from "../../../render";
import {
  botId,
  environmentId,
  forkId,
  sampleForkReply,
} from "../conversationWorkspace.test-fixtures";
import { turnItemBase } from "../timeline/timeline.test-fixtures";

const detailReads = vi.hoisted(() => vi.fn());
vi.mock(import("@exodus/client-runtime/conversation/timeline"), async (load) => {
  const actual = await load();
  const { AsyncResult, Atom } = await import("effect/reactivity");
  return {
    ...actual,
    createTraceDetailQuery: () => (key) => Atom.make(() => AsyncResult.success(detailReads(key))),
  };
});

const target = {
  conversationId: forkId,
  bindingId: sampleForkReply.bindingId,
  turnItemId: sampleForkReply.turnItemId,
};
const entry: BotHistoryEntry = {
  ...target,
  conversationKind: "fork",
  conversationTitle: "Earlier Fork",
  projectId: null,
  messageId: null,
  roomSeq: null,
  author: { kind: "bot", botId },
  createdAt: sampleForkReply.createdAt,
  sourceRef: null,
  text: "Preserve the release checklist.",
  link: formatHistoryLinkHref(target),
};
const searchResult = {
  query: "release checklist",
  totalHits: 1,
  hits: [{ ...entry, snippet: entry.text, matchCount: PositiveInt.make(1) }],
  hasMore: false,
  nextCursor: null,
};
const readResult = {
  conversationId: forkId,
  conversationKind: "fork",
  conversationTitle: entry.conversationTitle,
  entries: [entry],
  olderCursor: null,
  newerCursor: null,
  hasOlder: false,
  hasNewer: false,
};
const contextResult = { ...readResult, targetIndex: 0, target: entry };

function toolItem(
  toolId: string,
  input: unknown,
  output: unknown,
): Extract<ExecutionTurnItem, { type: "dynamic_tool" }> {
  const base = sampleForkReply.item;
  return {
    id: TurnItemId.make(toolId),
    threadId: base.threadId,
    runId: base.runId,
    nodeId: base.nodeId,
    providerThreadId: base.providerThreadId ?? null,
    providerTurnId: base.providerTurnId,
    nativeItemRef: base.nativeItemRef,
    parentItemId: base.parentItemId,
    ordinal: NonNegativeInt.make(0),
    status: "completed",
    title: null,
    startedAt: base.startedAt,
    completedAt: base.completedAt,
    updatedAt: base.updatedAt,
    type: "dynamic_tool",
    toolName: `mcp__exodus__${toolId}`,
    input,
    output,
  };
}

it.each([
  {
    toolId: HistorySearchToolName,
    input: { query: "release checklist", scope: "forks" },
    output: searchResult,
    kind: "search",
    detail: /Query: release checklist/,
  },
  {
    toolId: HistoryReadToolName,
    input: { conversationId: forkId },
    output: JSON.stringify(readResult),
    kind: "read",
    detail: /Conversation: conversation-fork/,
  },
  {
    toolId: HistoryContextToolName,
    input: { turnItemId: target.turnItemId },
    output: {
      structuredContent: contextResult,
      content: [{ type: "text", text: JSON.stringify(contextResult) }],
    },
    kind: "read",
    detail: /Timeline item: turn-fork-reply/,
  },
])(
  "opens $toolId details and a deduplicated citation from the collapsed WorkLog",
  async ({ toolId, input, output, kind, detail }) => {
    const onOpenHistoryLink = vi.fn();
    await using screen = await render(
      <TurnToolTraceGroup
        items={[toolItem(toolId, input, output)]}
        onOpenHistoryLink={onOpenHistoryLink}
      />,
    );
    const trigger = screen.getByRole("button");
    await expect.element(trigger).toHaveAttribute("aria-expanded", "false");
    await trigger.click();
    expect(
      screen.container.querySelector('[data-slot="tool-trace-step"]')?.getAttribute("data-kind"),
    ).toBe(kind);
    const step = screen.getByRole("button").nth(1);
    await expect.element(step).toHaveAttribute("aria-expanded", "false");
    await step.click();
    await expect.element(screen.getByText(detail)).toBeVisible();
    await screen
      .getByRole("button", { name: /Earlier Fork.*Preserve the release checklist/ })
      .click();
    expect(onOpenHistoryLink).toHaveBeenCalledExactlyOnceWith(target);
    expect(screen.container.querySelector("pre")).toBeNull();
  },
);

it.each([
  { title: "powershell", host: "DEV-PC", cwd: "C:\\Users\\alex\\project" },
  { title: "bash", host: "alex-mac.local", cwd: "/Users/alex/project" },
  { title: "bash", host: "dev-linux", cwd: "/home/alex/project" },
])(
  "shows $title for Git and reveals the reported working directory on $host",
  async ({ title, host, cwd }) => {
    const item = {
      ...turnItemBase("git-status", 0),
      type: "command_execution" as const,
      title,
      input: "git status",
      executionLocation: { host, cwd },
    };
    await using screen = await render(
      <TurnToolTraceGroup defaultExpanded items={[item]} workspaceRoot="/host/project" />,
    );
    const step = screen.getByRole("button").nth(1);
    await expect.element(step).toHaveTextContent(`${title} git status`);
    await step.click();
    await expect.element(screen.getByText(`${host} · ${cwd}`, { exact: true })).toBeVisible();
    expect(screen.container.textContent).not.toContain("/host/project");
  },
);

it("loads the original external MCP call only on demand and preserves the actual function", async () => {
  const item = toolItem(
    "exodus_mcp_call",
    {
      serverId: "codegraph",
      tool: "explore",
      argumentsJson: '{"query":"TraceStep","depth":3}',
    },
    "Found TraceStep",
  );
  detailReads.mockReset().mockReturnValue({ item });
  await using screen = await render(
    <TurnToolTraceGroup
      environmentId={environmentId}
      items={[{ ...item, output: undefined, outputOmitted: true }]}
    />,
  );
  const summary = screen.getByRole("button");
  await expect.element(summary).toHaveTextContent("CodeGraph · explore TraceStep");
  await summary.click();
  expect(detailReads).not.toHaveBeenCalled();
  expect(screen.container.textContent).not.toContain("argumentsJson");
  await screen.getByRole("button").nth(1).click();
  await expect.element(screen.getByText("Found TraceStep")).toBeVisible();
  expect(screen.container.textContent).toContain("mcp__exodus__exodus_mcp_call");
  expect(screen.container.textContent).toContain('"depth":3');
  expect(screen.container.textContent).not.toContain("Command launch directory");
  expect(detailReads).toHaveBeenCalledTimes(1);
});

it("loads withheld output only after the user expands the history step", async () => {
  const item = toolItem(
    HistorySearchToolName,
    { query: "release checklist" },
    {
      content: [{ type: "text", text: JSON.stringify(searchResult) }],
    },
  );
  detailReads.mockReset().mockReturnValue({ item });
  const onOpenHistoryLink = vi.fn();
  await using screen = await render(
    <TurnToolTraceGroup
      environmentId={environmentId}
      items={[{ ...item, output: undefined, outputOmitted: true }]}
      onOpenHistoryLink={onOpenHistoryLink}
    />,
  );
  await screen.getByRole("button").click();
  expect(detailReads).not.toHaveBeenCalled();
  await screen.getByRole("button").nth(1).click();
  await screen
    .getByRole("button", { name: /Earlier Fork.*Preserve the release checklist/ })
    .click();
  expect(detailReads).toHaveBeenCalledWith({
    environmentId,
    input: {
      threadId: item.threadId,
      itemId: item.id,
      revision: DateTime.formatIso(item.updatedAt),
    },
  });
  expect(onOpenHistoryLink).toHaveBeenCalledExactlyOnceWith(target);
});

it.each([
  { toolId: HistorySearchToolName, withheld: false },
  { toolId: HistorySearchToolName, withheld: true },
  { toolId: HistoryReadToolName, withheld: false },
  { toolId: HistoryReadToolName, withheld: true },
])("displays an empty notice for $toolId (withheld: $withheld)", async ({ toolId, withheld }) => {
  const input =
    toolId === HistorySearchToolName ? { query: "missing" } : { conversationId: forkId };
  const output =
    toolId === HistorySearchToolName
      ? { ...searchResult, query: "missing", totalHits: 0, hits: [] }
      : { ...readResult, entries: [] };
  const item = toolItem(toolId, input, { structuredContent: output });
  detailReads.mockReset().mockReturnValue({ item });
  await using screen = await render(
    <TurnToolTraceGroup
      environmentId={environmentId}
      items={[withheld ? { ...item, output: undefined, outputOmitted: true } : item]}
    />,
  );
  await screen.getByRole("button").click();
  expect(detailReads).not.toHaveBeenCalled();
  await screen.getByRole("button").nth(1).click();
  await expect.element(screen.getByText("No matching history entries.")).toBeVisible();
  expect(screen.container.querySelectorAll("pre")).toHaveLength(0);
  if (withheld) expect(detailReads).toHaveBeenCalled();
});

it.each([
  { status: "failed", output: "History access denied." },
  { status: "completed", output: "Unrecognized search response." },
] as const)("keeps raw diagnostics for a $status history step", async ({ status, output }) => {
  const item = toolItem(HistorySearchToolName, { query: "release checklist" }, output);
  await using screen = await render(<TurnToolTraceGroup items={[{ ...item, status }]} />);
  await screen.getByRole("button").click();
  await screen.getByRole("button").nth(1).click();
  await expect.element(screen.getByText(output)).toBeVisible();
  expect(screen.container.querySelector("pre")?.textContent).toBe(output);
  await expect.element(screen.getByText("No matching history entries.")).not.toBeInTheDocument();
});

it.each([true, false])(
  "fetches a historical edit receipt only on disclosure (patch=%s)",
  async (hasPatch) => {
    const item = {
      ...turnItemBase("recorded-edit", 0),
      type: "file_change" as const,
      fileName: "notes.md",
    };
    const patch = "--- notes.md\n+++ notes.md\n@@ -1 +1 @@\n-before\n+after";
    detailReads
      .mockReset()
      .mockReturnValue({ item: hasPatch ? { ...item, diffStr: patch } : item });
    await using screen = await render(
      <TurnChangeCapsule
        renderRecordedEdit={(edit) => (
          <FetchedRecordedEditDetail item={edit} environmentId={environmentId} />
        )}
        fileCount={1}
        additions={null}
        deletions={null}
        recordedEdits={[item]}
      />,
    );
    expect(detailReads).not.toHaveBeenCalled();
    await screen.getByRole("button", { name: "Recorded edits" }).click();
    await expect
      .element(screen.getByText(hasPatch ? patch : "No saved diff", { exact: true }))
      .toBeVisible();
    expect(detailReads).toHaveBeenCalledWith({
      environmentId,
      input: {
        threadId: item.threadId,
        itemId: item.id,
        revision: DateTime.formatIso(item.updatedAt),
      },
    });
  },
);

it("keeps a tool row in place, shows running without final duration, and settles on the same row", async () => {
  const item = {
    ...toolItem(HistorySearchToolName, { query: "release checklist" }, searchResult),
    startedAt: DateTime.makeUnsafe("2026-11-30T10:00:00Z"),
    completedAt: DateTime.makeUnsafe("2026-11-30T10:00:01Z"),
    updatedAt: DateTime.makeUnsafe("2026-11-30T10:00:01Z"),
  };
  const running = { ...item, status: "running" as const, completedAt: null };
  await using screen = await render(<TurnToolTraceGroup items={[running]} />);
  const trigger = screen.container.querySelector<HTMLElement>('[data-slot="tool-trace-trigger"]')!;
  const height = trigger.offsetHeight;
  expect(trigger.querySelector('[data-slot="tool-trace-duration"]')).toBeNull();
  expect(trigger.querySelector('[data-slot="tool-trace-phase"]')?.textContent).toBe("Running");
  expect(trigger.querySelector('[data-slot="activity-shimmer"]')).not.toBeNull();
  await screen.rerender(<TurnToolTraceGroup items={[item]} />);
  expect(screen.container.querySelector('[data-slot="tool-trace-trigger"]')).toBe(trigger);
  expect(trigger.offsetHeight).toBe(height);
  expect(trigger.querySelector('[data-slot="activity-shimmer"]')).toBeNull();
  expect(trigger.querySelector('[data-slot="tool-trace-phase"]')).toBeNull();
  expect(trigger.querySelector('[data-slot="tool-trace-duration"]')).not.toBeNull();
});
