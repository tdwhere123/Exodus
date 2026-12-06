import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../render";
import { FilesExplorerWorkspace } from "~/domains/files/explorer/FilesExplorerWorkspace";

describe("file tree resource actions", () => {
  it("opens a sibling through the file menu without replacing the preview on click", async () => {
    await page.viewport(1280, 800);
    const onSelectFile = vi.fn();
    const onOpenInNewTab = vi.fn();
    await using screen = await render(
      <FilesExplorerWorkspace
        entries={[
          { path: "alpha.txt", kind: "file" },
          { path: "beta.txt", kind: "file" },
        ]}
        selectedPath="alpha.txt"
        fileStatus="ready"
        previewContent={{ text: "alpha" }}
        onSelectFile={onSelectFile}
        onOpenInNewTab={onOpenInNewTab}
      />,
      { router: false },
    );
    const beta = screen.getByRole("treeitem", { name: "beta.txt" });
    await beta.click();
    expect(onSelectFile).toHaveBeenCalledExactlyOnceWith("beta.txt");
    expect(onOpenInNewTab).not.toHaveBeenCalled();
    await userEvent.keyboard("{Shift>}{F10}{/Shift}");
    const action = page.getByRole("menuitem", { name: "Open in new tab" });
    await expect.element(action).toBeVisible();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(action).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onOpenInNewTab).toHaveBeenCalledExactlyOnceWith("beta.txt");
    expect(onSelectFile).toHaveBeenCalledTimes(1);
  });
});
