import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { FilesExplorerWorkspace } from "~/domains/files/explorer/FilesExplorerWorkspace";
import "~/index.css";
import { render } from "../../../render";

it.each([420, 620])(
  "matches the file tree disclosure and preserves keyboard focus in a %ipx resource pane",
  async (width) => {
    await page.viewport(1280, 800);
    const frame = document.createElement("div");
    frame.style.width = `${width}px`;
    frame.style.height = "520px";
    const narrow = width < 480;
    const onSelectFile = vi.fn();

    function Fixture() {
      const [path, setPath] = useState("alpha.txt");
      return (
        <FilesExplorerWorkspace
          entries={[
            { path: "alpha.txt", kind: "file" },
            { path: "beta.txt", kind: "file" },
          ]}
          selectedPath={path}
          fileStatus="ready"
          previewContent={{ text: `Preview content for ${path}` }}
          onSelectFile={(next) => {
            onSelectFile(next);
            setPath(next);
          }}
        />
      );
    }

    await using screen = await render(<Fixture />, { container: frame, router: false });
    const toggle = screen.getByRole("button", { name: /^(Toggle|Show|Hide) file tree$/ });
    const beta = screen.getByRole("treeitem", { name: "beta.txt" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", narrow ? "false" : "true");

    (toggle.element() as HTMLButtonElement).focus();
    if (!narrow) {
      await expect.element(beta).toBeVisible();
      await userEvent.keyboard("{Enter}");
      await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    }
    await expect.element(beta).not.toBeInTheDocument();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(beta).toBeVisible();

    (beta.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Enter}");
    expect(onSelectFile).toHaveBeenCalledExactlyOnceWith("beta.txt");
    await expect
      .element(screen.getByText("Preview content for beta.txt", { exact: true }))
      .toBeVisible();

    if (!narrow) {
      await expect.element(beta).toHaveFocus();
      await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
      return;
    }

    await expect.element(toggle).toHaveFocus();
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(beta).not.toBeInTheDocument();

    frame.style.width = "479px";
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    frame.style.width = "480px";
    await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
    await expect.element(beta).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    frame.style.width = "420px";
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(beta).not.toBeInTheDocument();
    frame.style.width = "620px";
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await expect.element(beta).not.toBeInTheDocument();
  },
);
