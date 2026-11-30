import "../../conversation/conversation.test.css";
import { expect, it } from "vite-plus/test";

import { render } from "../../../render";
import { buildFileDiffEntries, getRenderablePatch } from "~/lib/diffRendering";
import { DiffPanel } from "~/domains/git/core/DiffPanel";
import { diffFileTreeEntries } from "~/domains/git/core/diff/navigation/diffFileTree.logic";
import type { DiffPanelContent } from "~/domains/git/core/diffPanelProps";

it("renders a supplied patch, file tree, and status states without a workspace connection", async () => {
  const patch = getRenderablePatch(
    [
      "diff --git a/example.ts b/example.ts",
      "--- a/example.ts",
      "+++ b/example.ts",
      "@@ -1 +1 @@",
      "-const choice = 1;",
      "+const choice = 2;",
      "",
    ].join("\n"),
  );
  if (patch?.kind !== "files") throw new Error("Expected a file patch");
  const view = (content: DiffPanelContent) => (
    <div style={{ width: 680, height: 300 }}>
      <DiffPanel scope={<span>Branch changes</span>} content={content} />
    </div>
  );

  await using screen = await render(
    view({
      kind: "diff",
      codeView: {
        codeViewKey: "changes",
        sectionId: "changes",
        sectionTitle: "Branch changes",
        className: "h-full overflow-auto",
        files: buildFileDiffEntries(patch.files).map((file) => ({
          ...file,
          filePath: file.fileDiff.name,
          collapsed: false,
        })),
        pendingFiles: [],
        options: { theme: "pierre-light", diffStyle: "unified" },
        renderHeaderFilenameSuffix: () => null,
        renderHeaderPrefix: () => null,
        onFileCollapsedChange: () => {},
      },
      fileTree: {
        ariaLabel: "Changed files",
        entries: diffFileTreeEntries(patch.files),
        selectedPath: "example.ts",
        onSelectFile: () => {},
      },
    }),
    { router: false },
  );

  await expect.element(screen.getByText("Branch changes", { exact: true })).toBeVisible();
  await expect.element(screen.getByLabelText("Changed files", { exact: true })).toBeVisible();
  await expect
    .poll(
      () =>
        screen
          .getByLabelText("Changed files")
          .element()
          .shadowRoot?.querySelector('[data-item-path="example.ts"]')
          ?.getBoundingClientRect().height ?? 0,
    )
    .toBeGreaterThan(0);
  const diff = () => screen.container.querySelector("diffs-container")?.shadowRoot;
  await expect.poll(() => diff()?.querySelector("[data-title]")?.textContent).toBe("example.ts");
  await expect
    .poll(() => diff()?.querySelector("[data-diff]")?.textContent)
    .toContain("const choice = 2;");

  await screen.rerender(view({ kind: "loading", message: "Loading a patch" }));
  await expect.element(screen.getByRole("status", { name: "Loading a patch" })).toBeVisible();
  await screen.rerender(view({ kind: "empty", message: "No changes" }));
  await expect.element(screen.getByText("No changes")).toBeVisible();
  await screen.rerender(view({ kind: "error", message: "Patch unavailable" }));
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Patch unavailable");
  expect(diff()).toBeUndefined();
});
