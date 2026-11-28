import { expect, it } from "vite-plus/test";

import type { WorkLogEntry } from "~/session-logic";

import {
  buildToolCallExpandedBody,
  liveWorkEntryLabel,
  thoughtPreviewMarkdown,
  toolGroupSummaryIconName,
  workEntryDisplayLabel,
  workEntryIconName,
  workEntryIsVisibleInGroup,
  workEntryReadOutput,
  workToneIcon,
} from "./TimelineWorkEntryRow.logic";

function baseEntry(overrides: Partial<WorkLogEntry> = {}): WorkLogEntry {
  return {
    id: "entry-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    label: "Run tests",
    tone: "tool",
    ...overrides,
  };
}

it("maps summary kinds and tones to expected WorkEntryIconName values", () => {
  expect(toolGroupSummaryIconName("read")).toBe("eye");
  expect(toolGroupSummaryIconName("edit")).toBe("square-pen");
  expect(toolGroupSummaryIconName("command")).toBe("terminal");
  expect(workToneIcon("error").iconName).toBe("circle-alert");
  expect(workToneIcon("thinking").iconName).toBe("brain");
  expect(workToneIcon("info").iconName).toBe("check");
});

it("formats expanded tool call body without repeating the visible label", () => {
  const entry = baseEntry({
    command: "pnpm test",
    rawCommand: "pnpm test --filter @exodus/web",
    detail: "All specs passed",
    changedFiles: ["/repo/src/index.ts", "/repo/src/other.ts"],
  });
  const body = buildToolCallExpandedBody(entry, "/repo", "pnpm test", "/repo/src/other.ts");
  expect(body).toContain("pnpm test --filter @exodus/web");
  expect(body).toContain("All specs passed");
  expect(body).toContain("src/index.ts");
  expect(body).not.toContain("src/other.ts");
});

it("computes icon names, visibility, read output paths, and compact thought markdown", () => {
  const reasoning = baseEntry({ itemType: "reasoning", detail: "Check logs" });
  expect(workEntryIsVisibleInGroup(reasoning, false)).toBe(true);
  expect(workEntryDisplayLabel(reasoning, undefined)).toBe("Check logs");
  expect(liveWorkEntryLabel(reasoning, undefined, true)).toBe("Check logs");

  const readEntry = baseEntry({
    changedFiles: ["./src/a.ts", "/repo/src/b.ts"],
  });
  expect(workEntryReadOutput(readEntry, "/repo")).toBe("/repo/src/a.ts\n/repo/src/b.ts");
  expect(workEntryIconName(baseEntry({ itemType: "todo_list" }))).toBe("list-todo");

  const first = thoughtPreviewMarkdown("Thought");
  const second = thoughtPreviewMarkdown("Thought");
  expect(first).toBe(second);
});
