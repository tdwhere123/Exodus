import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { act, render } from "../../render";
import { ProjectFileEditor } from "~/domains/editing/ProjectFileEditor";
import type { ProjectFileEditorIo, ProjectFileEditorProps } from "~/domains/editing/editingTypes";

const original = "# Original\n";
const local = "# Unsaved draft\n";
const external = "# Disk revision\n";
const loadedDigest = "a".repeat(64);
const loadedMtimeNs = "1000";
const externalDigest = "b".repeat(64);
const externalMtimeNs = "2000";

function fixture() {
  const projectId = ProjectId.make("project");
  const relativePath = "docs/README.md";
  let disk = original;
  let diskDigest = loadedDigest;
  let diskMtimeNs = loadedMtimeNs;
  const file = (contents: string): ProjectReadFileResult => ({
    relativePath,
    contents,
    byteLength: new TextEncoder().encode(contents).length,
    truncated: false,
    exists: true,
    digest: diskDigest,
    mtimeNs: diskMtimeNs,
  });
  const readFile = vi.fn<ProjectFileEditorIo["readFile"]>(async () => file(disk));
  const writeFile = vi.fn<ProjectFileEditorIo["writeFile"]>(async (input) => {
    if (
      input.expectedDigest !== undefined &&
      (input.expectedDigest !== diskDigest || input.expectedMtimeNs !== diskMtimeNs)
    ) {
      throw { failure: "file_conflict", exists: true, digest: diskDigest, mtimeNs: diskMtimeNs };
    }
    disk = input.contents;
    diskDigest = "c".repeat(64);
    diskMtimeNs = "3000";
    return { relativePath: input.relativePath, digest: diskDigest, mtimeNs: diskMtimeNs };
  });
  const onReferenceInChat = vi.fn();
  const onStopWriter = vi.fn();
  const view = (overrides?: Partial<ProjectFileEditorProps>) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <ProjectFileEditor
        environmentId={EnvironmentId.make("editor")}
        projectId={projectId}
        cwd="/project"
        relativePath={relativePath}
        io={{ readFile, writeFile }}
        onReferenceInChat={onReferenceInChat}
        onStopWriter={onStopWriter}
        {...overrides}
      />
    </GTProvider>
  );
  return {
    view,
    file,
    readFile,
    writeFile,
    onStopWriter,
    onReferenceInChat,
    projectId,
    relativePath,
    setDisk(contents: string) {
      disk = contents;
      diskDigest = externalDigest;
      diskMtimeNs = externalMtimeNs;
    },
  };
}

it("lets the owner stop a writer or unlock editing, and re-locks for a replacement or file switch", async () => {
  const editor = fixture();
  const writer = { kind: "worker", name: "Indexer" } as const;
  const writerProps = { activeWriter: writer, activeWriterId: "worker-one" };
  await using screen = await render(editor.view(writerProps));
  const source = screen.getByRole("textbox", { name: "File contents" });
  const veil = screen.getByRole("status").filter({ hasText: "Indexer is editing this file" });
  await expect.element(source).toHaveAttribute("readonly");
  await expect
    .element(veil.getByText("Indexer is editing this file", { exact: true }))
    .toBeVisible();

  await screen.getByRole("button", { name: "Stop", exact: true }).first().click();
  expect(editor.onStopWriter).toHaveBeenCalledExactlyOnceWith(writer);
  await expect.element(source).toHaveAttribute("readonly");

  await screen.getByRole("button", { name: "Edit anyway" }).last().click();
  await expect.element(source).not.toHaveAttribute("readonly");
  await expect
    .element(screen.getByText("Indexer is editing this file", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Re-lock" }).click();
  await expect.element(source).toHaveAttribute("readonly");

  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  await screen.rerender(editor.view({ ...writerProps, activeWriter: { ...writer } }));
  await expect.element(source).not.toHaveAttribute("readonly");
  await screen.rerender(editor.view({ ...writerProps, activeWriterId: "worker-two" }));
  await expect.element(source).toHaveAttribute("readonly");

  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  await screen.rerender(
    editor.view({ ...writerProps, activeWriterId: "worker-two", relativePath: "notes.md" }),
  );
  await expect.element(source).toHaveAttribute("readonly");
});

it("does not write while a writer already holds the file", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  await screen.rerender(editor.view({ activeWriter: { kind: "bot", name: "Writer" } }));
  await expect.element(source).toHaveAttribute("readonly");
  await expect.element(source).toHaveValue(local);
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("opens and closes the shared disk comparison, then reloads the external content as clean", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  editor.setDisk(external);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Compare diff" })).toBeVisible();
  expect(editor.writeFile).toHaveBeenCalledTimes(1);

  const comparison = screen.getByRole("region", { name: "Disk compared with unsaved edits" });
  const compare = screen.getByRole("button", { name: "Compare diff" });
  await compare.click();
  await expect.element(comparison.getByText("Disk revision", { exact: false })).toBeVisible();
  await expect.element(comparison.getByText("Unsaved draft", { exact: false })).toBeVisible();
  await compare.click();
  await expect.element(comparison).not.toBeInTheDocument();

  await screen.getByRole("button", { name: "Reload latest" }).click();
  await expect.element(source).toHaveValue(external);
  await expect
    .element(screen.getByRole("img", { name: "Unsaved changes" }))
    .not.toBeInTheDocument();
  await source.fill("# New draft\n");
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).toHaveBeenLastCalledWith({
    cwd: "/project",
    relativePath: editor.relativePath,
    contents: "# New draft\n",
    expectedDigest: externalDigest,
    expectedMtimeNs: externalMtimeNs,
  });
});

it("retains a conflict and draft after a failed overwrite and clears them only on acknowledgment", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  editor.setDisk(external);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  const overwrite = screen.getByRole("button", { name: "Overwrite", exact: true });
  editor.writeFile.mockRejectedValueOnce(new Error("Disk full"));
  await overwrite.click();
  await expect
    .element(screen.getByText("Could not save this file. Your edits are still here."))
    .toBeVisible();
  await expect.element(source).toHaveValue(local);
  await expect.element(screen.getByRole("img", { name: "Unsaved changes" })).toBeVisible();

  const write = Promise.withResolvers<{ relativePath: string }>();
  editor.writeFile.mockReturnValueOnce(write.promise);
  await overwrite.click();
  await expect.element(screen.getByText("File changed on disk")).toBeVisible();
  await expect.element(screen.getByRole("img", { name: "Unsaved changes" })).toBeVisible();
  await act(async () => write.resolve({ relativePath: editor.relativePath }));
  await expect.element(screen.getByText("File changed on disk")).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("img", { name: "Unsaved changes" }))
    .not.toBeInTheDocument();
  await expect.element(source).toHaveValue(local);
  expect(editor.writeFile).toHaveBeenCalledTimes(3);
});

it("retries a read, previews the draft, and sends only a structured citation", async () => {
  const editor = fixture();
  editor.readFile.mockRejectedValueOnce(new Error("Read failed"));
  await using screen = await render(editor.view());
  await expect.element(screen.getByText("Could not read this file.")).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill("indented");
  await userEvent.keyboard("{End}{Tab}");
  await expect.element(source).toHaveValue("indented  ");
  await screen.getByRole("button", { name: "Discard" }).click();
  await expect.element(source).toHaveValue(original);
  await source.fill(local);
  await screen.getByRole("button", { name: "Split", exact: true }).click();
  await expect.element(source).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Unsaved draft" })).toBeVisible();
  await screen.getByRole("button", { name: "Preview", exact: true }).click();
  await expect.element(source).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Reference in chat" }).click();
  expect(editor.onReferenceInChat).toHaveBeenCalledExactlyOnceWith({
    resource: { kind: "file", projectId: editor.projectId, path: editor.relativePath },
    label: editor.relativePath,
    excerpt: "",
  });
  expect(editor.writeFile).not.toHaveBeenCalled();
});
