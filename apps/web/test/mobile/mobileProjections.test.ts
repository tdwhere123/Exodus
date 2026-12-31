import {
  RichComponentId,
  RichViewId,
  type RichUiNode,
  type RichViewRecord,
} from "@exodus/contracts/content";
import type { ExecutionTurnItem } from "@exodus/contracts/execution";
import {
  ConversationId,
  EntityVersion,
  ProjectId,
  Revision,
  SourceId,
  ThreadId,
  TurnItemId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "@effect/vitest";

import type { DiffSurfaceFile } from "~/domains/git/diff-surface/diffSurfaceTypes";
import {
  deriveUserInitials,
  parseMobileAboutMeDocument,
  extractRichArtifactProps,
  mapDiffSurfaceFilesToMobileDiffFiles,
  mergeMobileDiffFiles,
  mergeMobileArtifactWorkItems,
  parseUnifiedDiffPatch,
  projectMobileArtifacts,
  projectTurnItemsToDiffFiles,
  resolveBoundProjectName,
} from "~/mobile/mobileProjections";

import {
  BIND_MAIN,
  BOT_ADA,
  BOT_LIN,
  CONV_MAIN,
  makeWorkerItem,
} from "../domains/work/worker/connected/workerTestFixtures";

const BASE_TURN_ITEM = {
  id: TurnItemId.make("ti-1"),
  threadId: ThreadId.make("thr-1"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "completed" as const,
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: "2026-12-23T12:00:00.000Z" as unknown as ExecutionTurnItem["updatedAt"],
};

describe("mobileProjections (real data wiring for diff, artifacts, model/effort, profile, and dedup)", () => {
  it("parses unified diff patches and splits multi-file git diffs from file_change turn items", () => {
    const multiFilePatch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "index 1111111..2222222 100644",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -10,3 +10,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      "diff --git a/src/b.css b/src/b.css",
      "--- a/src/b.css",
      "+++ b/src/b.css",
      "@@ -1,2 +1,2 @@",
      "-height: 100vh;",
      "+height: 100dvh;",
    ].join("\n");

    const fileChangeItem = {
      ...BASE_TURN_ITEM,
      type: "file_change" as const,
      fileName: "src/a.ts",
      diffStr: multiFilePatch,
    } as ExecutionTurnItem;

    const files = projectTurnItemsToDiffFiles([fileChangeItem]);
    expect(files.map((f) => f.path)).toEqual(["src/a.ts", "src/b.css"]);
    expect(files[0]?.additions).toBe(2);
    expect(files[0]?.deletions).toBe(1);
    expect(files[0]?.lines.map((l) => [l.ln, l.kind, l.text])).toEqual([
      [10, "ctx", "const a = 1;"],
      [11, "del", "- const b = 2;"],
      [11, "add", "+ const b = 3;"],
      [12, "add", "+ const c = 4;"],
    ]);
    expect(files[1]?.additions).toBe(1);
    expect(files[1]?.deletions).toBe(1);
  });

  it("handles file_change oldStr/newStr and merges DiffSurfaceFile entries without duplicates", () => {
    const oldNewItem = {
      ...BASE_TURN_ITEM,
      id: TurnItemId.make("ti-2"),
      type: "file_change" as const,
      fileName: "src/shell/SpaceShell.tsx",
      oldStr: "const pad = '12px';",
      newStr: "const inset = safeAreaBottom();\nconst pad = inset;",
    } as ExecutionTurnItem;

    const fromItems = projectTurnItemsToDiffFiles([oldNewItem]);
    expect(fromItems).toHaveLength(1);
    expect(fromItems[0]?.additions).toBe(2);
    expect(fromItems[0]?.deletions).toBe(1);

    const surfaceFiles: readonly DiffSurfaceFile[] = [
      {
        id: "f-1",
        path: "src/shell/SpaceShell.tsx",
        status: "modified",
        additions: 3,
        deletions: 1,
        patch: [
          "@@ -1,2 +1,4 @@",
          " export function SpaceShell() {",
          "-  return null;",
          "+  const inset = safeAreaBottom();",
          "+  return inset;",
          "+}",
        ].join("\n"),
      },
    ];
    const fromSurface = mapDiffSurfaceFilesToMobileDiffFiles(surfaceFiles);
    expect(fromSurface[0]?.lines).toHaveLength(5);

    const merged = mergeMobileDiffFiles(fromSurface, fromItems);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.lines).toHaveLength(5);

    const directParsed = parseUnifiedDiffPatch("@@ -5,1 +5,1 @@\n-old\n+new");
    expect(directParsed.additions).toBe(1);
    expect(directParsed.deletions).toBe(1);
  });

  it("projects real artifacts from RichArtifactNode trees, proposed_plan, workItems, and file_change", () => {
    const richArtifactNode = [
      "stack",
      { id: RichComponentId.make("stk-1") },
      [
        "artifact",
        {
          id: RichComponentId.make("art-1"),
          title: "CHANGELOG.md",
          summary: "v0.9.4 release notes draft",
          previewMode: "file",
          sourceRef: {
            sourceId: SourceId.make("src-changelog"),
            revision: Revision.make(1),
          },
          metadata: {
            resourceKind: "artifact",
            mimeType: "text/markdown",
            byteSize: 512,
            filename: "docs/CHANGELOG.md",
          },
        },
      ],
    ] as unknown as RichUiNode;

    const extracted = extractRichArtifactProps([richArtifactNode]);
    expect(extracted).toHaveLength(1);
    expect(extracted[0]?.title).toBe("CHANGELOG.md");

    const conversationId = ConversationId.make("conv-artifacts");
    const artifacts = projectMobileArtifacts({
      conversationId,
      richViews: [
        {
          viewId: RichViewId.make("rv-1"),
          title: "Release Summary",
          nodes: [richArtifactNode] as unknown as RichViewRecord["nodes"],
        },
      ],
      turnItems: [
        {
          ...BASE_TURN_ITEM,
          id: TurnItemId.make("ti-plan"),
          type: "proposed_plan" as const,
          planId: "plan-1" as never,
          markdown: "# 安全区方案\n补齐 Android 15 底部安全区\n- 更新 SpaceShell.tsx\n- 跑视口回归",
          streaming: false,
        } as ExecutionTurnItem,
        {
          ...BASE_TURN_ITEM,
          id: TurnItemId.make("ti-md"),
          type: "file_change" as const,
          fileName: "docs/NOTES.md",
          newStr: "# 变更备忘\n移动端 14 屏已对齐\n- 零纹理暖纸质",
        } as ExecutionTurnItem,
      ],
      workItems: [
        {
          workItemId: WorkItemId.make("wi-1"),
          goal: "发版检查清单",
          origin: { conversationId },
          result: { sourceId: SourceId.make("work-art-1"), revision: Revision.make(2) },
          artifacts: [
            {
              sourceId: SourceId.make("work-art-1"),
              revision: Revision.make(2),
            },
            { sourceId: SourceId.make("work-art-1"), revision: Revision.make(1) },
          ],
        },
        {
          workItemId: WorkItemId.make("wi-other"),
          goal: "Different conversation",
          origin: { conversationId: ConversationId.make("other-conversation") },
          result: { sourceId: SourceId.make("other-source"), revision: Revision.make(2) },
          artifacts: [],
        },
      ],
    });

    expect(artifacts.map((a) => a.title)).toEqual([
      "CHANGELOG.md",
      "安全区方案",
      "发版检查清单",
      "发版检查清单",
      "NOTES.md",
    ]);
    expect(artifacts[1]?.bullets).toEqual(["更新 SpaceShell.tsx", "跑视口回归"]);
    expect(artifacts[0]?.sourceRef).toEqual({ sourceId: "src-changelog", revision: 1 });
    expect(artifacts[2]?.sourceRef).toEqual({ sourceId: "work-art-1", revision: 2 });
    expect(artifacts[3]?.sourceRef).toEqual({ sourceId: "work-art-1", revision: 1 });
    expect(artifacts[2]?.id).not.toBe(artifacts[3]?.id);
    expect(artifacts[4]?.sourceTurnItemId).toBe("ti-md");
    expect(artifacts[4]?.content).toContain("移动端 14 屏已对齐");
  });

  it("parses about_me persona document JSON and falls back cleanly on plain text", () => {
    expect(
      parseMobileAboutMeDocument(
        {
          content: JSON.stringify({ displayName: "Jamie Yellow", handle: "@jamie" }),
        } as never,
        "Personal Workspace",
      ),
    ).toEqual({ displayName: "Jamie Yellow", handle: "@jamie" });
    expect(parseMobileAboutMeDocument({ content: "plain notes" } as never, "My Host")).toEqual({
      displayName: "My Host",
      handle: "@local",
    });
  });

  it("derives user initials cleanly for Latin, CJK, and empty names", () => {
    expect(deriveUserInitials("Jamie Yellow")).toBe("JY");
    expect(deriveUserInitials("Personal Workspace")).toBe("PW");
    expect(deriveUserInitials("阿黄")).toBe("阿黄");
    expect(deriveUserInitials("   ")).toBe("EX");
  });

  it("resolves bound non-scratch project names and returns null when unbound or scratch", () => {
    const projects = [
      { id: ProjectId.make("proj-scratch"), title: "Scratch", isScratch: true },
      { id: ProjectId.make("proj-real"), title: "exodus-web", isScratch: false },
    ];
    expect(resolveBoundProjectName(null, projects)).toBeNull();
    expect(resolveBoundProjectName(undefined, projects)).toBeNull();
    expect(resolveBoundProjectName(ProjectId.make("proj-scratch"), projects)).toBeNull();
    expect(resolveBoundProjectName(ProjectId.make("proj-real"), projects)).toBe("exodus-web");
  });
});

it("only merges actually loaded terminal work with current unresolved work from the same conversation", () => {
  const item = makeWorkerItem({ workItemId: WorkItemId.make("paged"), status: "completed" });
  const oldSource = { sourceId: SourceId.make("old"), revision: Revision.make(1) };
  const newSource = { sourceId: SourceId.make("new"), revision: Revision.make(2) };
  const past = { ...item, result: oldSource };
  const live = {
    ...item,
    version: EntityVersion.make(3),
    result: newSource,
    artifacts: [newSource],
  };
  const running = makeWorkerItem({ workItemId: WorkItemId.make("running"), result: oldSource });
  const unpaged = makeWorkerItem({
    workItemId: WorkItemId.make("unpaged"),
    status: "completed",
    result: oldSource,
  });
  const unrelated = makeWorkerItem({
    workItemId: WorkItemId.make("unrelated"),
    origin: {
      conversationId: ConversationId.make("other-conversation"),
      bindingId: BIND_MAIN,
      messageId: null,
      initiator: { kind: "bot", botId: BOT_LIN },
      audience: { kind: "bot_private", botId: BOT_ADA },
    },
  });
  const workItems = mergeMobileArtifactWorkItems(
    CONV_MAIN,
    [live, running, unpaged, unrelated],
    [past, unrelated],
  );
  expect(workItems).toEqual([live, running]);
  expect(
    projectMobileArtifacts({
      conversationId: CONV_MAIN,
      workItems,
      richViews: [],
      turnItems: [],
    }).map((a) => a.id),
  ).toEqual(["work-artifact:paged:new:2", "work-artifact:running:old:1"]);
  expect(mergeMobileArtifactWorkItems(null, [live, running], [past])).toEqual([]);
});
