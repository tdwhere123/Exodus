import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import { TrimmedNonEmptyString } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../render";
import { FilesExplorerWorkspace } from "~/domains/files/explorer/FilesExplorerWorkspace";
import zh from "~/i18n/translations/zh.json";
import "~/index.css";

describe("file tree resource actions", () => {
  it("resizes the tree without hiding the file extension or resetting project tools", async () => {
    await page.viewport(1180, 760);
    const name = "meeting-notes-for-the-lake-trip.md";
    await using screen = await render(
      <FilesExplorerWorkspace
        projectName="Lake"
        onSelectFile={vi.fn()}
        entries={[{ path: name, kind: "file" }]}
        selectedPath={name}
        fileStatus="ready"
        previewContent={{ text: "Morning" }}
        sidebarExtra={<input aria-label="Query" />}
      />,
      { router: false },
    );
    const tree = screen.getByRole("separator", { name: "File tree width" });
    await tree.click();
    tree.element().focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tree).toHaveAttribute("aria-valuenow", "268");
    await expect.element(screen.getByRole("treeitem", { name })).toHaveTextContent(name);
    const open = screen.getByText("Project tools");
    await open.click();
    const query = screen.getByRole("textbox", { name: "Query" });
    await query.fill("notes");
    await open.click();
    await open.click();
    await expect.element(query).toHaveValue("notes");
  });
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

it("opens a legacy file in preview without reusing the UTF-8 file's editor", async () => {
  const writeFile = vi.fn();
  function Fixture() {
    const [path, setPath] = useState("utf8.txt");
    return (
      <FilesExplorerWorkspace
        entries={[
          { path: "utf8.txt", kind: "file" },
          { path: "legacy.md", kind: "file" },
        ]}
        selectedPath={path}
        fileStatus="ready"
        environmentId={EnvironmentId.make("fixture")}
        projectId={ProjectId.make("project")}
        cwd="/project"
        previewContent={
          path === "legacy.md" ? { text: "# 中文", readOnly: "gb18030" } : { text: "UTF-8" }
        }
        onSelectFile={setPath}
        editorIo={{
          readFile: async () => ({
            relativePath: "utf8.txt",
            contents: "UTF-8",
            byteLength: 5,
            truncated: false,
          }),
          writeFile,
        }}
      />
    );
  }
  await using screen = await render(<Fixture />, { router: false });
  await screen.getByRole("button", { name: "Edit", exact: true }).click();
  await screen.getByRole("treeitem", { name: "legacy.md" }).click();
  await expect.element(screen.getByRole("heading", { name: "中文" })).toBeVisible();
  await expect.element(screen.getByText("GB18030 · Read only")).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: "Edit", exact: true }))
    .not.toBeInTheDocument();
  expect(writeFile).not.toHaveBeenCalled();
});

it("keeps an unsaved file session across Preview without preserving it after access is revoked", async () => {
  const writeFile = vi.fn();
  const renderWorkspace = (fileStatus: "ready" | "revoked") => (
    <FilesExplorerWorkspace
      entries={[{ path: "note.txt", kind: "file" }]}
      selectedPath="note.txt"
      fileStatus={fileStatus}
      environmentId={EnvironmentId.make("fixture")}
      projectId={ProjectId.make("project")}
      cwd="/project"
      previewContent={{ text: "disk content" }}
      editorIo={{
        readFile: async () => ({
          relativePath: "note.txt",
          contents: "disk content",
          byteLength: 12,
          truncated: false,
          exists: true,
          digest: "a".repeat(64),
          mtimeNs: "1000",
        }),
        writeFile,
      }}
      onSelectFile={vi.fn()}
    />
  );
  await using screen = await render(renderWorkspace("ready"), { router: false });
  const preview = screen.getByRole("button", { name: "Preview", exact: true });
  const edit = screen.getByRole("button", { name: "Edit", exact: true });
  const source = screen.getByRole("textbox", { name: "File contents" });
  await edit.click();
  await expect.element(source).toHaveTextContent("disk content");
  await source.click();
  await userEvent.keyboard("{Control>}{End}{/Control} unsaved draft");
  await expect.element(source).toHaveTextContent("disk content unsaved draft");
  await preview.click();
  expect(document.querySelector('[data-mode="editor"]')).toHaveProperty("hidden", true);
  expect(document.querySelector('[data-mode="preview"]')).not.toBeNull();
  await edit.click();
  await expect.element(source).toHaveTextContent("disk content unsaved draft");
  await preview.click();
  await screen.rerender(renderWorkspace("revoked"));
  await expect.element(screen.getByText("Project access revoked", { exact: true })).toBeVisible();
  expect(document.querySelector('[data-mode="editor"]')).toBeNull();
  expect(writeFile).not.toHaveBeenCalled();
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
  await expect
    .element(screen.getByText("// source before", { exact: true }))
    .not.toBeInTheDocument();
});

it.each([
  {
    locale: "en",
    basename: "Monthly-notes.md",
    controls: [
      "Preview",
      "Edit",
      "Export / convert format…",
      "Reference in chat",
      "Refresh project files",
    ],
  },
  {
    locale: "zh",
    basename: "每月项目观察.md",
    controls: ["预览", "编辑", "导出 / 转换格式…", "在对话中引用", "刷新项目文件"],
  },
] as const)(
  "keeps file identity, viewing modes and named actions available at each $locale workbench width",
  async ({ locale, basename, controls }) => {
    await page.viewport(1280, 850);
    const frame = document.createElement("div");
    frame.style.width = "620px";
    frame.style.height = "520px";
    const path = `workspaces/research/archive/${basename}`;
    const onRefresh = vi.fn();
    const onReferenceInChat = vi.fn();
    const onEditingChange = vi.fn();
    await using screen = await render(
      <GTProvider locale={locale} translations={{ en: {}, zh }}>
        <FilesExplorerWorkspace
          entries={[{ path, kind: "file" }]}
          selectedPath={path}
          fileStatus="ready"
          environmentId={EnvironmentId.make("layout-env")}
          projectId={ProjectId.make("layout-project")}
          cwd="/project"
          previewContent={{ text: "# Workbench\n\nA saved document." }}
          onSelectFile={vi.fn()}
          onRefresh={onRefresh}
          onReferenceInChat={onReferenceInChat}
          editing={false}
          onEditingChange={onEditingChange}
        />
      </GTProvider>,
      { container: frame, router: false },
    );
    const toolbar = frame.querySelector<HTMLElement>('[data-slot="file-explorer-toolbar"]')!;
    const filename = toolbar.querySelector<HTMLElement>('[data-slot="document-breadcrumb-file"]')!;
    const actions = toolbar.querySelector<HTMLElement>(
      '[data-slot="file-explorer-toolbar-actions"]',
    )!;
    const getButton = (name: string) => screen.getByRole("button", { name, exact: true });

    for (const width of [620, 462, 390, 345, 280]) {
      frame.style.width = `${width}px`;
      const rect = toolbar.getBoundingClientRect();
      const nameRect = filename.getBoundingClientRect();
      const actionsRect = actions.getBoundingClientRect();
      expect(filename.textContent).toBe(basename);
      expect(filename.clientWidth, `full filename at ${width}px`).toBeGreaterThanOrEqual(
        filename.scrollWidth - 1,
      );
      expect(toolbar.scrollWidth, `no horizontal spill at ${width}px`).toBeLessThanOrEqual(
        toolbar.clientWidth + 1,
      );
      if (width < 520) expect(actionsRect.top).toBeGreaterThanOrEqual(nameRect.bottom);
      else expect(actionsRect.top).toBeLessThan(nameRect.bottom);
      for (const label of controls) {
        const action = getButton(label);
        await expect.element(action).toBeVisible();
        const bounds = action.element().getBoundingClientRect();
        expect(bounds.left, `${label} left edge at ${width}px`).toBeGreaterThanOrEqual(rect.left);
        expect(bounds.right, `${label} right edge at ${width}px`).toBeLessThanOrEqual(rect.right);
        if (label === controls[2] || label === controls[3])
          expect(bounds.width).toBeLessThanOrEqual(29);
      }
    }

    const preview = getButton(controls[0]);
    const edit = getButton(controls[1]);
    const convert = getButton(controls[2]);
    const reference = getButton(controls[3]);
    const refresh = getButton(controls[4]);
    (preview.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(edit).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onEditingChange).toHaveBeenCalledExactlyOnceWith(true);
    await userEvent.keyboard("{Tab}");
    await expect.element(convert).toHaveFocus();
    await userEvent.keyboard("{Tab}");
    await expect.element(reference).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onReferenceInChat).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ resource: expect.objectContaining({ path }) }),
    );
    await userEvent.keyboard("{Tab}");
    await expect.element(refresh).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(onRefresh).toHaveBeenCalledTimes(1);
  },
);

it("keeps an unsaved edit across file tree selections without writing either file", async () => {
  const io = {
    readFile: vi.fn(async ({ relativePath }: { relativePath: string }) => ({
      relativePath,
      contents: relativePath,
      byteLength: relativePath.length,
      truncated: false,
      exists: true,
      digest: "a".repeat(64),
      mtimeNs: "1000",
    })),
    writeFile: vi.fn(),
  };
  function Files() {
    const [selectedPath, setSelectedPath] = useState("alpha.txt");
    return (
      <FilesExplorerWorkspace
        entries={[
          { path: "alpha.txt", kind: "file" },
          { path: "beta.txt", kind: "file" },
        ]}
        environmentId={EnvironmentId.make("tree")}
        projectId={ProjectId.make("project")}
        cwd="/project"
        selectedPath={selectedPath}
        onSelectFile={setSelectedPath}
        fileStatus="ready"
        previewContent={{ text: selectedPath }}
        editorIo={io}
      />
    );
  }
  await page.viewport(1280, 800);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <Files />
    </GTProvider>,
    { router: false },
  );
  const edit = screen.getByRole("button", { name: "Edit", exact: true });
  const source = screen.getByRole("textbox", { name: "File contents" });
  await edit.click();
  await source.fill("alpha remains unsaved");
  await screen.getByRole("treeitem", { name: "beta.txt" }).click();
  await edit.click();
  await expect.element(source).toHaveTextContent("beta.txt");
  await screen.getByRole("treeitem", { name: "alpha.txt" }).click();
  await edit.click();
  await expect.element(source).toHaveTextContent("alpha remains unsaved");
  expect(io.writeFile).not.toHaveBeenCalled();
});

it("blocks explorer conversion menus and preview proposal acceptance while the shared editor has unfinished input", async () => {
  const projectId = ProjectId.make("draft-editor");
  const environmentId = EnvironmentId.make("draft-editor");
  const contents = '{"n":0,"name":"Ada"}';
  const digest = "a".repeat(64);
  const io = {
    readFile: vi.fn(async () => ({
      relativePath: "data.json",
      contents,
      byteLength: contents.length,
      exists: true,
      truncated: false,
      digest,
      mtimeNs: "1",
    })),
    writeFile: vi.fn(),
    conversion: { convert: vi.fn(), probeConverters: async () => ({ tools: [] }) },
  };
  const review = vi.fn();
  await using screen = await render(
    <FilesExplorerWorkspace
      entries={[{ path: "data.json", kind: "file" }]}
      selectedPath="data.json"
      fileStatus="ready"
      environmentId={environmentId}
      projectId={projectId}
      cwd="/project"
      defaultEditing
      editorIo={io}
      previewContent={{ text: contents, digest }}
      onSelectFile={vi.fn()}
      onReviewDraft={review}
      draftProposal={{
        proposalId: "draft",
        resource: { kind: "workspace_file", projectId, cwd: "/project", relativePath: "data.json" },
        baseDigest: digest,
        content: '{"n":2}',
        authorKind: "bot",
        authorLabel: TrimmedNonEmptyString.make("Bot"),
        status: "pending",
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:00:00.000Z",
      }}
    />,
    { router: false },
  );
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await screen.getByRole("textbox", { name: "n", exact: true }).fill("1e");
  await expect
    .element(screen.getByRole("button", { name: "Export / convert format…", exact: true }).first())
    .toBeDisabled();
  await screen.getByRole("treeitem", { name: "data.json", exact: true }).click({ button: "right" });
  await expect
    .element(page.getByRole("menuitem", { name: "Export / convert format…", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.keyboard("{Escape}");
  await screen.getByRole("button", { name: "Preview", exact: true }).click();
  await expect
    .element(screen.getByRole("button", { name: "Accept", exact: true }))
    .not.toBeInTheDocument();
  expect(review).not.toHaveBeenCalled();
  expect(io.conversion.convert).not.toHaveBeenCalled();
});
