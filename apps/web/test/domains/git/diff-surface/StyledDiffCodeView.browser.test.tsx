import "~/index.css";
import "~/shell/workspaceAppearance.css";

import type { CodeViewHandle } from "@pierre/diffs/react";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { useState, type Ref } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page } from "vite-plus/test/browser";
import { applyAppearanceFontVariables } from "~/appearance/appearanceFonts";

import { act, render } from "../../../render";

import { buildFileDiffEntries, getRenderablePatch } from "~/ui/code/diffRendering";
import { StyledDiffCodeView } from "~/domains/git/diff-surface/StyledDiffCodeView";

/** Records each worker pool's initialization so the test can wait for highlighting. */
function captureWorkerPools() {
  const pools = new Map<WorkerPoolManager, Promise<void>>();
  const initialize = WorkerPoolManager.prototype.initialize;
  const spy = vi.spyOn(WorkerPoolManager.prototype, "initialize").mockImplementation(function (
    this: WorkerPoolManager,
    ...args
  ) {
    const pending = initialize.apply(this, args);
    pools.set(this, pending);
    return pending;
  });
  return { pools, [Symbol.dispose]: () => spy.mockRestore() };
}

function RepeatedDiffs({
  entries,
  viewerRef,
}: {
  entries: ReturnType<typeof buildFileDiffEntries>;
  viewerRef: Ref<CodeViewHandle<undefined, undefined>>;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (key: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return (
    <StyledDiffCodeView
      viewerRef={viewerRef}
      className="h-[600px] w-[800px]"
      items={entries.map(({ fileDiff, fileKey, fileVersion }) => ({
        type: "diff",
        id: fileKey,
        fileDiff,
        version: fileVersion + Number(collapsed.has(fileKey)),
        collapsed: collapsed.has(fileKey),
      }))}
      options={{ theme: "pierre-dark", diffStyle: "unified" }}
      renderHeaderPrefix={(item) => (
        <button type="button" data-diff-file-key={item.id} onClick={() => toggle(item.id)}>
          Chevron
        </button>
      )}
    />
  );
}

describe("repeated diff blocks", () => {
  it("renders every repeated block and collapses only the clicked one", async () => {
    const parsed = getRenderablePatch(
      ["first", "second", "second"]
        .map((content) =>
          [
            "diff --git a/same.ts b/same.ts",
            "--- a/same.ts",
            "+++ b/same.ts",
            "@@ -1 +1 @@",
            "-before",
            `+${content}`,
            "",
          ].join("\n"),
        )
        .join(""),
    );
    if (parsed?.kind !== "files") throw new Error("Expected file diffs");
    using captured = captureWorkerPools();
    const { pools } = captured;
    const entries = buildFileDiffEntries(parsed.files);
    let viewer: CodeViewHandle<undefined, undefined> | null = null;
    await using _screen = await render(
      <RepeatedDiffs
        entries={entries}
        viewerRef={(value) => {
          viewer = value;
        }}
      />,
      // This viewer fixture does not navigate or read router state.
      { router: false },
    );
    const pool = [...pools.keys()][0]!;
    await act(async () => {
      await pools.get(pool);
      await Promise.all(parsed.files.map((file) => pool.primeDiffHighlightCache(file)));
    });
    const flush = () => act(async () => viewer?.getInstance()?.render(true));
    await flush();
    const blocks = () => [...document.querySelectorAll("diffs-container")];
    const body = (index: number) => blocks()[index]!.shadowRoot!.querySelector("[data-diff]");
    const click = async (element: Element) => {
      await act(async () =>
        element.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true })),
      );
      await flush();
    };
    const expectExpanded = async (expanded: boolean[]) => {
      await vi.waitFor(() => {
        expect(blocks()).toHaveLength(3);
        expect(blocks().map((_, index) => body(index) !== null)).toEqual(expanded);
      });
    };
    await expectExpanded([true, true, true]);
    await vi.waitFor(() => {
      expect(body(0)?.textContent).toContain("first");
      expect(body(1)?.textContent).toContain("second");
      expect(body(2)?.textContent).toContain("second");
    });

    await click(blocks()[1]!.querySelector("button")!);
    await expectExpanded([true, false, true]);
    await click(blocks()[1]!.querySelector("button")!);
    await expectExpanded([true, true, true]);
    await click(blocks()[0]!.querySelector("button")!);
    await expectExpanded([false, true, true]);
  });
});

/** The text Chromium's accessibility tree gives a screen reader, in reading order. */
async function screenReaderText() {
  const session = cdp();
  const { frameTree } = await session.send("Page.getFrameTree");
  const frame = [frameTree, ...(frameTree.childFrames ?? [])].find(
    (tree) => tree.frame.url === location.href,
  );
  const { nodes } = await session.send("Accessibility.getFullAXTree", {
    frameId: frame!.frame.id,
  });
  return nodes
    .filter((node) => !node.ignored && node.role?.value === "StaticText")
    .map((node) => String(node.name?.value ?? ""))
    .join("");
}

it("tells a screen reader which lines were removed and which were added", async () => {
  const parsed = getRenderablePatch(
    [
      "diff --git a/limits.ts b/limits.ts",
      "--- a/limits.ts",
      "+++ b/limits.ts",
      "@@ -1,2 +1,2 @@",
      " export const name = 1;",
      "-const limit = 10;",
      "+const limit = 20;",
      "",
    ].join("\n"),
  );
  if (parsed?.kind !== "files") throw new Error("Expected file diffs");
  await using _screen = await render(
    <StyledDiffCodeView
      className="h-[600px] w-[800px]"
      items={buildFileDiffEntries(parsed.files).map(({ fileDiff, fileKey, fileVersion }) => ({
        type: "diff",
        id: fileKey,
        fileDiff,
        version: fileVersion,
      }))}
      options={{ theme: "pierre-dark", diffStyle: "unified" }}
    />,
    // This viewer fixture does not navigate or read router state.
    { router: false },
  );
  await vi.waitFor(async () => {
    const text = await screenReaderText();
    expect(text).toContain("export const name = 1;Removedconst limit = 10;Addedconst limit = 20;");
  });
});

it("reads interface and code roles independently inside the Diff shadow DOM", async () => {
  await page.viewport(372, 670);
  const parsed = getRenderablePatch(
    "diff --git a/theme.ts b/theme.ts\n--- a/theme.ts\n+++ b/theme.ts\n@@ -1 +1 @@\n-before\n+after\n",
  );
  if (parsed?.kind !== "files") throw new Error("Expected file diffs");
  const root = document.documentElement;
  const original = root.getAttribute("style");
  const update = (sizeInterface: number, sizeCode: number) =>
    applyAppearanceFontVariables(root, {
      sans: "",
      code: "",
      composer: "",
      sizeInterface,
      sizePrompt: 14,
      sizeCode,
      separate: false,
      smoothing: false,
    });
  try {
    update(12, 12);
    await using _screen = await render(
      <div data-ex-desktop="" data-exodus-shell="" data-exodus-theme="dark">
        <StyledDiffCodeView
          className="h-[450px] w-full"
          items={buildFileDiffEntries(parsed.files).map(({ fileDiff, fileKey, fileVersion }) => ({
            type: "diff",
            id: fileKey,
            fileDiff,
            version: fileVersion,
          }))}
          options={{ theme: "pierre-dark", diffStyle: "unified" }}
        />
      </div>,
      { router: false },
    );
    const verify = (ui: number, code: number) => {
      const shadow = document.querySelector("diffs-container")?.shadowRoot;
      const header = shadow?.querySelector("[data-diffs-header]");
      const body = shadow?.querySelector("[data-diff]");
      expect(header).toBeTruthy();
      expect(body).toBeTruthy();
      if (!header || !body) throw new Error("Diff not rendered");
      expect(getComputedStyle(header).fontSize).toBe(`${ui}px`);
      expect(header.getBoundingClientRect().height).toBe(32);
      const line = body.querySelector("[data-line]")!;
      expect(getComputedStyle(line).fontSize).toBe(`${code}px`);
      expect(getComputedStyle(line).lineHeight).toBe(`${Math.ceil(code * 1.55)}px`);
    };
    await vi.waitFor(() => verify(12, 12));
    update(20, 16);
    await vi.waitFor(() => verify(20, 16));
    update(20, 18);
    await vi.waitFor(() => verify(20, 18));
  } finally {
    if (original === null) root.removeAttribute("style");
    else root.setAttribute("style", original);
  }
});
