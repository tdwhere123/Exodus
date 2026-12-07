import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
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

it("enters file editing only after the writer handoff succeeds", async () => {
  const handoff = vi.fn<() => Promise<boolean>>();
  handoff.mockResolvedValueOnce(false);
  const success = Promise.withResolvers<boolean>();
  handoff.mockReturnValueOnce(success.promise);
  const onEditingChange = vi.fn();
  function Fixture() {
    const [hasWriter, setHasWriter] = useState(true);
    return (
      <FilesExplorerWorkspace
        entries={[{ path: "alpha.txt", kind: "file" }]}
        selectedPath="alpha.txt"
        fileStatus="ready"
        environmentId={EnvironmentId.make("fixture")}
        projectId={ProjectId.make("project")}
        cwd="/project"
        previewContent={{ text: "alpha" }}
        activeWriter={hasWriter ? { kind: "bot", name: "Ada" } : null}
        onSelectFile={vi.fn()}
        onEditingChange={onEditingChange}
        onTakeover={async () => {
          const stopped = await handoff();
          if (stopped) setHasWriter(false);
          return stopped;
        }}
        editorIo={{
          readFile: async () => ({
            relativePath: "alpha.txt",
            contents: "new disk baseline",
            byteLength: 17,
            truncated: false,
            exists: true,
            digest: "a".repeat(64),
            mtimeNs: "1000",
          }),
          writeFile: vi.fn(),
        }}
      />
    );
  }
  await using screen = await render(<Fixture />, { router: false });

  const action = screen.getByRole("button", { name: "Interrupt and take over" });
  await expect.element(action).toBeVisible();
  await action.click();
  expect(handoff).toHaveBeenCalledTimes(1);
  expect(onEditingChange).not.toHaveBeenCalled();
  await action.click();
  expect(handoff).toHaveBeenCalledTimes(2);
  expect(onEditingChange).not.toHaveBeenCalled();
  success.resolve(true);
  await expect.poll(() => onEditingChange.mock.calls).toEqual([[true]]);
  await expect.element(screen.getByRole("region", { name: "Project file editor" })).toBeVisible();
  const source = screen.getByRole("textbox", { name: "File contents" });
  await expect.element(source).toHaveTextContent("new disk baseline");
  await expect.element(source).not.toHaveAttribute("aria-readonly");
});

it("shows the proposed text diff in preview and disables accepting a stale baseline", async () => {
  const projectId = ProjectId.make("draft-project");
  const onReviewDraft = vi.fn();
  const baselineDigest = "a".repeat(64);
  const renderDraft = (digest: string) => (
    <FilesExplorerWorkspace
      entries={[{ path: "note.txt", kind: "file" }]}
      selectedPath="note.txt"
      fileStatus="ready"
      projectId={projectId}
      previewContent={{ text: "Original line\n", digest }}
      onSelectFile={vi.fn()}
      onReviewDraft={onReviewDraft}
      draftProposal={{
        proposalId: "draft-fixture",
        resource: { kind: "workspace_file", projectId, cwd: "/project", relativePath: "note.txt" },
        baseDigest: baselineDigest,
        content: "Proposed line\n",
        authorKind: "bot",
        authorLabel: TrimmedNonEmptyString.make("Editor Bot"),
        status: "pending",
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      }}
    />
  );
  await using screen = await render(renderDraft(baselineDigest), { router: false });
  await expect.element(screen.getByText("-Original line", { exact: false })).toBeVisible();
  await expect.element(screen.getByText("+Proposed line", { exact: false })).toBeVisible();
  await screen.getByRole("button", { name: "Accept", exact: true }).click();
  expect(onReviewDraft).toHaveBeenCalledExactlyOnceWith("draft-fixture", "apply");
  await screen.rerender(renderDraft("b".repeat(64)));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This draft is based on a file revision that has changed.");
  await expect
    .element(screen.getByRole("button", { name: "Accept", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Reject", exact: true }).click();
  expect(onReviewDraft).toHaveBeenLastCalledWith("draft-fixture", "reject");
});

it("renders the new source revision at the same path instead of a cached prior revision", async () => {
  const file = (text: string, digest: string) => (
    <FilesExplorerWorkspace
      entries={[{ path: "hello.ts", kind: "file" }]}
      selectedPath="hello.ts"
      fileStatus="ready"
      cwd="/project"
      previewContent={{ text, digest }}
      onSelectFile={vi.fn()}
    />
  );
  await using screen = await render(file("// source before", "a".repeat(64)), { router: false });
  await expect.element(screen.getByText("// source before", { exact: true })).toBeVisible();
  await screen.rerender(file("// source after", "b".repeat(64)));
  await expect.element(screen.getByText("// source after", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("// source before", { exact: true })).not.toBeInTheDocument();
});
