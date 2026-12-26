import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectReadFileResult } from "@exodus/contracts/workspace";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { act, render } from "../../render";
import { FormatConversionDialog } from "~/domains/editing/conversion/FormatConversionDialog";
import { ProjectFileEditor } from "~/domains/editing/ProjectFileEditor";
import type { ProjectFileEditorIo, ProjectFileEditorProps } from "~/domains/editing/editingTypes";
import "~/index.css";

const original = "# Original\n";
const local = "# Unsaved draft\n";
const external = "# Disk revision\n";
const loadedDigest = "a".repeat(64);
const loadedMtimeNs = "1000";
const externalDigest = "b".repeat(64);
const externalMtimeNs = "2000";

async function expectDraft(value: string) {
  await expect
    .poll(() =>
      document
        .querySelector("[data-slot='project-file-editor-source']")
        ?.getAttribute("data-draft"),
    )
    .toBe(value);
}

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
        io={{ readFile, writeFile: (input) => writeFile(input) }}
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
    setDisk(contents: string, digest = externalDigest, mtimeNs = externalMtimeNs) {
      disk = contents;
      diskDigest = digest;
      diskMtimeNs = mtimeNs;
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
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
  await expect
    .element(veil.getByText("Indexer is editing this file", { exact: true }))
    .toBeVisible();

  await screen.getByRole("button", { name: "Stop", exact: true }).first().click();
  expect(editor.onStopWriter).toHaveBeenCalledExactlyOnceWith(writer);
  await expect.element(source).toHaveAttribute("aria-readonly", "true");

  await screen.getByRole("button", { name: "Edit anyway" }).last().click();
  await expect.element(source).not.toHaveAttribute("aria-readonly");
  await expect
    .element(screen.getByText("Indexer is editing this file", { exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Re-lock" }).click();
  await expect.element(source).toHaveAttribute("aria-readonly", "true");

  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  await screen.rerender(editor.view({ ...writerProps, activeWriter: { ...writer } }));
  await expect.element(source).not.toHaveAttribute("aria-readonly");
  await screen.rerender(editor.view({ ...writerProps, activeWriterId: "worker-two" }));
  await expect.element(source).toHaveAttribute("aria-readonly", "true");

  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  await screen.rerender(
    editor.view({ ...writerProps, activeWriterId: "worker-two", relativePath: "notes.md" }),
  );
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
});

it("does not write while a writer already holds the file", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  await screen.rerender(editor.view({ activeWriter: { kind: "bot", name: "Writer" } }));
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
  await expectDraft(local);
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("preserves a local draft when releasing a writer and refreshing the disk baseline", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  const release = vi.fn(async () => {
    editor.setDisk(external);
    return true;
  });
  await screen.rerender(
    editor.view({ activeWriter: { kind: "bot", name: "Writer" }, onTakeover: release }),
  );
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
  await screen.getByRole("button", { name: "Interrupt and take over" }).click();
  expect(release).toHaveBeenCalledTimes(1);
  await expect.poll(() => editor.readFile.mock.calls.length).toBeGreaterThanOrEqual(2);
  await screen.rerender(editor.view());
  await expect.element(source).not.toHaveAttribute("aria-readonly");
  await expectDraft(local);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(screen.getByText("File changed on disk")).toBeVisible();
  await expectDraft(local);
});

it("discards a CRLF edit back to a clean file and saves without rewriting other lines", async () => {
  const editor = fixture();
  const originalCrlf = "alpha\r\nbeta\r\n";
  editor.setDisk(originalCrlf);
  await using screen = await render(editor.view({ relativePath: "src/main.ts" }));
  const source = screen.getByRole("textbox", { name: "File contents" });
  await expectDraft(originalCrlf);
  await source.fill("alpha!\nbeta\n");
  await expect.element(screen.getByRole("img", { name: "Unsaved changes" })).toBeVisible();
  await screen.getByRole("button", { name: "Discard", exact: true }).click();
  await expectDraft(originalCrlf);
  await expect
    .element(screen.getByRole("img", { name: "Unsaved changes" }))
    .not.toBeInTheDocument();

  await source.fill("alpha!\nbeta\n");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: "alpha!\r\nbeta\r\n" }),
  );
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
  await expectDraft(external);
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
  await expectDraft(local);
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
  await expectDraft(local);
  expect(editor.writeFile).toHaveBeenCalledTimes(3);
});

it("does not replace newer disk edits when confirming a previously reviewed conflict", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  await screen.getByRole("textbox", { name: "File contents" }).fill(local);
  editor.setDisk(external);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  const overwrite = screen.getByRole("button", { name: "Overwrite", exact: true });
  await expect.element(overwrite).toBeVisible();

  const newerDigest = "d".repeat(64);
  const newerMtimeNs = "2200";
  editor.setDisk("# Another window saved this\n", newerDigest, newerMtimeNs);
  await overwrite.click();
  await expect.poll(() => editor.readFile.mock.calls.length).toBe(3);
  await expect.element(overwrite).toBeVisible();
  await expectDraft(local);
  expect(editor.writeFile).toHaveBeenLastCalledWith({
    cwd: "/project",
    relativePath: editor.relativePath,
    contents: local,
    expectedDigest: externalDigest,
    expectedMtimeNs: externalMtimeNs,
  });

  await overwrite.click();
  await expect.element(overwrite).not.toBeInTheDocument();
  expect(editor.writeFile).toHaveBeenLastCalledWith({
    cwd: "/project",
    relativePath: editor.relativePath,
    contents: local,
    expectedDigest: newerDigest,
    expectedMtimeNs: newerMtimeNs,
  });
});

it("retries a read, previews the draft, and sends only a structured citation", async () => {
  const editor = fixture();
  editor.readFile.mockRejectedValueOnce(new Error("Read failed"));
  await using screen = await render(editor.view());
  await expect.element(screen.getByText("Could not read this file.")).toBeVisible();
  await screen.getByRole("button", { name: "Retry" }).click();
  const source = screen.getByRole("textbox", { name: "File contents" });
  await expectDraft(original);
  await source.click();
  // Exercise Tab without replacing the existing line or removing its newline.
  await userEvent.keyboard("{Control>}{Home}{/Control}{End}{Tab}");
  await expectDraft("# Original  \n");
  await screen.getByRole("button", { name: "Discard" }).click();
  await expectDraft(original);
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

it("highlights TypeScript keywords and opens find", async () => {
  const editor = fixture();
  editor.setDisk("const value = 1;\n");
  await using screen = await render(editor.view({ relativePath: "src/note.ts" }));
  await expect.poll(() => document.querySelector(".ex-cm-keyword") !== null).toBe(true);
  await screen.getByRole("textbox", { name: "File contents" }).click();
  await userEvent.keyboard("{Control>}f{/Control}");
  await expect.element(screen.getByRole("textbox", { name: "Find" })).toBeVisible();
});

it("keeps the original markdown when rich text is opened and closed without an edit", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  await screen.getByRole("button", { name: "Rich text", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "Rich text" })).toBeVisible();
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expectDraft(original);
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("adds a paragraph after a fenced Markdown example, saves, and reopens without changing it", async () => {
  const editor = fixture();
  const contents = ["~~~md", "```", "## not a heading", "~~~", "", "Notes", ""].join("\r\n");
  editor.setDisk(contents);
  await using screen = await render(editor.view());
  await screen.getByRole("button", { name: "Rich text", exact: true }).click();
  const rich = screen.getByRole("textbox", { name: "Rich text" });
  await rich.getByText("Notes", { exact: true }).click();
  await userEvent.keyboard("{End}{Enter}More notes");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      contents: contents + "\r\nMore notes\r\n",
      expectedDigest: externalDigest,
      expectedMtimeNs: externalMtimeNs,
    }),
  );
  await screen.unmount();
  await using reopened = await render(editor.view());
  await reopened.getByRole("button", { name: "Rich text", exact: true }).click();
  const reopenedRich = reopened.getByRole("textbox", { name: "Rich text" });
  await expect.element(reopenedRich.getByText("More notes", { exact: true })).toBeVisible();
  expect(document.querySelector(".tiptap pre code")?.textContent).toBe("```\n## not a heading");
  expect(document.querySelector(".tiptap h2")).toBeNull();
});

it("edits a csv cell and saves the table through the existing write", async () => {
  const editor = fixture();
  editor.setDisk("name,city\nAda,Taipei\n");
  await using screen = await render(editor.view({ relativePath: "data.csv" }));
  await screen.getByRole("gridcell", { name: "Ada" }).dblClick();
  await screen.getByRole("gridcell", { name: "Row 2, column 1" }).fill("Grace");
  await userEvent.keyboard("{Enter}");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: "name,city\nGrace,Taipei\n" }),
  );
});

it("appends a visible CSV row and saves original bytes and the new row through CAS", async () => {
  const editor = fixture();
  const source = '\uFEFF"Name"\r\n"Ada"';
  editor.setDisk(source);
  await using screen = await render(editor.view({ relativePath: "data.csv" }));
  await screen.getByRole("button", { name: "Add row", exact: true }).click();
  await expect
    .poll(() => document.querySelectorAll('[data-slot="table-structure"] [role="row"]').length)
    .toBe(3);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      contents: source + '\r\n""',
      expectedDigest: externalDigest,
      expectedMtimeNs: externalMtimeNs,
    }),
  );
  await screen.unmount();
  await using reopened = await render(editor.view({ relativePath: "data.csv" }));
  await expect.element(reopened.getByRole("gridcell", { name: "Ada" })).toBeVisible();
  await expect
    .poll(() => document.querySelectorAll('[data-slot="table-structure"] [role="row"]').length)
    .toBe(3);
});

it("keeps literal-like strings as strings while a nested boolean can be toggled", async () => {
  const editor = fixture();
  editor.setDisk('{"name":"Ada","nested":{"enabled":false},"id":9007199254740993}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Tree", exact: true }).click();
  await screen.getByRole("textbox", { name: "name", exact: true }).fill("true");
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await screen.getByRole("checkbox", { name: "enabled" }).click();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect
    .poll(() => editor.writeFile.mock.calls[0]?.[0].contents)
    .toBe('{"name":"true","nested":{"enabled":true},"id":9007199254740993}\n');
});

it("directs duplicate JSON keys to Source instead of exposing ambiguous fields", async () => {
  const editor = fixture();
  editor.setDisk('{"name":"first","name":"second"}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("This JSON object has duplicate keys. Use Source to edit it.");
  await expect
    .element(screen.getByRole("textbox", { name: "name", exact: true }))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "File contents" })).toBeVisible();
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("edits a JSON number from the form without rounding it", async () => {
  const editor = fixture();
  editor.setDisk('{"id":1,"huge":0}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  const id = screen.getByRole("textbox", { name: "id" });
  await id.fill("abc");
  await expect.element(id).toHaveValue("abc");
  await userEvent.tab();
  await expect.element(id).toHaveValue("abc");
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await screen
    .getByRole("button", { name: 'Discard unfinished number at ["id"]', exact: true })
    .click();
  await expect.element(id).toHaveValue("1");
  await id.fill("9007199254740993");
  await expect.element(id).toHaveValue("9007199254740993");
  await screen.getByRole("textbox", { name: "huge" }).fill("1e309");
  await userEvent.tab();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: '{"id":9007199254740993,"huge":1e309}\n' }),
  );
});

it("keeps a partial number while typing and commits the raw token", async () => {
  const editor = fixture();
  editor.setDisk('{"neg":1,"sci":0}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  const neg = screen.getByRole("textbox", { name: "neg" });
  await neg.fill("");
  await userEvent.keyboard("-");
  await expect.element(neg).toHaveValue("-");
  await userEvent.keyboard("8");
  await expect.element(neg).toHaveValue("-8");
  const sci = screen.getByRole("textbox", { name: "sci" });
  await sci.fill("");
  await userEvent.keyboard("1");
  await userEvent.keyboard("e");
  await expect.element(sci).toHaveValue("1e");
  await userEvent.keyboard("309");
  await expect.element(sci).toHaveValue("1e309");
  await userEvent.tab();
  await expect.element(sci).toHaveValue("1e309");
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: '{"neg":-8,"sci":1e309}\n' }),
  );
});

it("saves a focused number with the shortcut", async () => {
  const editor = fixture();
  editor.setDisk('{"huge":0,"name":"Ada"}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  const huge = screen.getByRole("textbox", { name: "huge" });
  await huge.fill("1e309");
  await expect.element(huge).toHaveValue("1e309");
  await expect.element(screen.getByRole("img", { name: "Unsaved changes" })).toBeVisible();
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: '{"huge":1e309,"name":"Ada"}\n' }),
  );

  await expect
    .element(screen.getByRole("img", { name: "Unsaved changes" }))
    .not.toBeInTheDocument();
  await screen.getByRole("textbox", { name: "name" }).fill("Grace");
  await huge.fill("9007199254740993");
  await expect.element(huge).toHaveValue("9007199254740993");
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).toHaveBeenLastCalledWith(
    expect.objectContaining({ contents: '{"huge":9007199254740993,"name":"Grace"}\n' }),
  );
});

it("does not save an unfinished number while focus stays in the field", async () => {
  const editor = fixture();
  editor.setDisk('{"huge":0,"name":"Ada"}\n');
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await screen.getByRole("textbox", { name: "name" }).fill("Grace");
  const huge = screen.getByRole("textbox", { name: "huge" });
  await huge.fill("");
  await userEvent.keyboard("1");
  await userEvent.keyboard("e");
  await expect.element(huge).toHaveValue("1e");
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("Finish this number before saving.");
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).not.toHaveBeenCalled();
  await expect.element(huge).toHaveValue("1e");
  await userEvent.tab();
  await expect.element(huge).toHaveValue("1e");
  await screen.getByRole("button", { name: "Source", exact: true }).click();
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Tree", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "huge" })).toHaveValue("1e");
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await screen.getByRole("textbox", { name: "huge" }).click();
  await userEvent.keyboard("309");
  await expect.element(huge).toHaveValue("1e309");
  await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();
  await userEvent.keyboard("{Control>}s{/Control}");
  expect(editor.writeFile).toHaveBeenCalledWith(
    expect.objectContaining({ contents: '{"huge":1e309,"name":"Grace"}\n' }),
  );
});

it("blocks save while json is not valid", async () => {
  const editor = fixture();
  editor.setDisk("{");
  await using screen = await render(editor.view({ relativePath: "data.json" }));
  await expect.element(screen.getByRole("alert")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("saves a converted file and reports a missing converter", async () => {
  const onProjectSaved = vi.fn();
  const convert = vi.fn(async () => ({
    from: "markdown" as const,
    to: "html" as const,
    engine: "builtin" as const,
    bytes: 5,
    outputRelativePath: "docs/README.html",
  }));
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="docs/README.md"
        cwd="/project"
        onProjectSaved={onProjectSaved}
        conversion={{
          convert,
          readOutput: async () => ({
            relativePath: "docs/README.html",
            contents: "",
            byteLength: 0,
            truncated: false,
            exists: false,
          }),
          probeConverters: async () => ({
            tools: [
              { tool: "pandoc", available: true },
              { tool: "ffmpeg", available: true },
              { tool: "libreoffice", available: true },
              { tool: "chrome", available: true },
            ],
          }),
        }}
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Convert", exact: true }).click();
  expect(convert).toHaveBeenCalledOnce();
  expect(convert).toHaveBeenCalledWith(
    expect.objectContaining({ outputRelativePath: "docs/README.html", createOnly: true }),
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Saved docs/README.html");
  await page.getByRole("textbox", { name: "Output path", exact: true }).fill("docs/other.html");
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  expect(onProjectSaved).toHaveBeenCalledExactlyOnceWith();
});

it("does not replace a conversion failure with a delayed optional tool check", async () => {
  let failProbe!: (cause: Error) => void;
  type ConverterProbe = NonNullable<ProjectFileEditorIo["conversion"]>["probeConverters"];
  const probe = new Promise<Awaited<ReturnType<ConverterProbe>>>((_resolve, reject) => {
    failProbe = reject;
  });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="docs/README.md"
        cwd="/project"
        conversion={{
          probeConverters: () => probe,
          readOutput: async () => {
            throw new Error("Connection interrupted");
          },
          convert: vi.fn(),
        }}
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Convert", exact: true }).click();
  await expect
    .poll(() => document.querySelector('[role="alert"]')?.textContent)
    .toContain("Could not convert this file.");
  await act(async () => {
    failProbe(new Error("Tool check failed"));
  });
  expect(page.getByRole("alert").element().textContent).toContain("Could not convert this file.");
  await expect.element(page.getByRole("button", { name: "Convert", exact: true })).toBeEnabled();
});

it("keeps bytes created after the absence check when conversion is create-only", async () => {
  let contents = "";
  const convert = vi.fn(
    async (input: { readonly createOnly?: boolean; readonly outputRelativePath?: string }) => {
      expect(input.createOnly).toBe(true);
      contents = "<p>kept</p>";
      throw { code: "CONVERSION_FAILED", detail: "The output file already exists." };
    },
  );
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="docs/README.md"
        cwd="/project"
        conversion={{
          convert,
          readOutput: async () => ({
            relativePath: "docs/README.html",
            contents: "",
            byteLength: 0,
            truncated: false,
            exists: false,
          }),
          probeConverters: async () => ({
            tools: [
              { tool: "pandoc", available: true },
              { tool: "ffmpeg", available: true },
              { tool: "libreoffice", available: true },
              { tool: "chrome", available: true },
            ],
          }),
        }}
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Convert", exact: true }).click();
  expect(contents).toBe("<p>kept</p>");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("CONVERSION_FAILED The output file already exists.");
  await expect.element(page.getByRole("status")).not.toBeInTheDocument();
});

it("leaves an existing conversion target unchanged until its version is confirmed", async () => {
  const digest = "d".repeat(64);
  let currentDigest = digest;
  let contents = "<p>keep</p>";
  const convert = vi.fn(async () => {
    contents = "<p>replaced</p>";
    return {
      from: "markdown" as const,
      to: "html" as const,
      engine: "builtin" as const,
      bytes: contents.length,
      outputRelativePath: "docs/README.html",
    };
  });
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="docs/README.md"
        cwd="/project"
        conversion={{
          convert,
          readOutput: async () => ({
            relativePath: "docs/README.html",
            contents,
            byteLength: contents.length,
            truncated: false,
            exists: true,
            digest: currentDigest,
            mtimeNs: "50",
          }),
          probeConverters: async () => ({
            tools: [
              { tool: "pandoc", available: true },
              { tool: "ffmpeg", available: true },
              { tool: "libreoffice", available: true },
              { tool: "chrome", available: true },
            ],
          }),
        }}
      />
    </GTProvider>,
  );
  await screen.getByRole("button", { name: "Convert", exact: true }).click();
  expect(convert).not.toHaveBeenCalled();
  expect(contents).toBe("<p>keep</p>");
  await expect.element(page.getByRole("button", { name: "Overwrite", exact: true })).toBeVisible();

  currentDigest = "e".repeat(64);
  await page.getByRole("button", { name: "Overwrite", exact: true }).click();
  expect(convert).not.toHaveBeenCalled();
  expect(contents).toBe("<p>keep</p>");
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("CONVERSION_FAILED That file changed, so it was left unchanged.");
});

it.each([
  { activation: "pointer", width: 360, height: 640 },
  { activation: "keyboard", width: 1280, height: 800 },
])(
  "preserves the custom conversion path and version prompt on $activation reselection",
  async ({ activation, width, height }) => {
    await page.viewport(width, height);
    const path = "docs/personal-export.html";
    const digest = "d".repeat(64);
    let contents = "<p>keep</p>";
    const convert = vi.fn(async () => ({
      from: "markdown" as const,
      to: "html" as const,
      engine: "builtin" as const,
      bytes: 11,
      inlineText: "<p>next</p>",
    }));
    const readOutput = vi.fn(async ({ relativePath }: { readonly relativePath: string }) => ({
      relativePath,
      contents,
      byteLength: contents.length,
      truncated: false,
      exists: true,
      digest,
      mtimeNs: "50",
    }));
    const writeOutput = vi.fn(
      async (input: { readonly contents: string; readonly relativePath: string }) => {
        contents = input.contents;
        return { relativePath: input.relativePath, digest: "e".repeat(64), mtimeNs: "51" };
      },
    );
    await using screen = await render(
      <GTProvider locale="en" translations={{ en: {} }}>
        <FormatConversionDialog
          open
          onOpenChange={() => undefined}
          relativePath="docs/README.md"
          cwd="/project"
          conversion={{
            convert,
            readOutput,
            writeOutput,
            probeConverters: async () => ({ tools: [] }),
          }}
        />
      </GTProvider>,
    );
    const output = page.getByRole("textbox", { name: "Output path", exact: true });
    const html = page.getByRole("option", { name: /^html/ });
    const plainText = page.getByRole("option", { name: /^text/ });
    const overwrite = page.getByRole("button", { name: "Overwrite", exact: true });
    const activateCurrent = async () => {
      if (activation === "pointer") {
        await html.click();
      } else {
        (html.element() as HTMLElement).focus();
        await userEvent.keyboard("{Enter}");
        await expect.element(html).toHaveFocus();
      }
      await expect.element(html).toHaveAttribute("aria-selected", "true");
      await expect.element(output).toHaveValue(path);
    };

    await output.fill(path);
    await activateCurrent();
    expect(readOutput).not.toHaveBeenCalled();

    const convertButton = screen.getByRole("button", { name: "Convert", exact: true });
    await convertButton.click();
    await expect.element(overwrite).toBeVisible();
    expect(readOutput).toHaveBeenCalledExactlyOnceWith({ cwd: "/project", relativePath: path });

    // Selecting another format invalidates the held revision and resets the proposed file name.
    await plainText.click();
    await expect.element(plainText).toHaveAttribute("aria-selected", "true");
    await expect.element(output).toHaveValue("docs/README.txt");
    await expect.element(overwrite).not.toBeInTheDocument();
    expect(readOutput).toHaveBeenCalledOnce();

    await html.click();
    await output.fill(path);
    await convertButton.click();
    await expect.element(overwrite).toBeVisible();
    await activateCurrent();
    await expect.element(overwrite).toBeVisible();
    expect(readOutput).toHaveBeenCalledTimes(2);
    expect(convert).not.toHaveBeenCalled();
    expect(writeOutput).not.toHaveBeenCalled();
    expect(contents).toBe("<p>keep</p>");

    await overwrite.click();
    await expect.element(page.getByRole("status")).toHaveTextContent(`Saved ${path}`);
    expect(readOutput).toHaveBeenNthCalledWith(3, { cwd: "/project", relativePath: path });
    expect(convert).toHaveBeenCalledExactlyOnceWith({
      workspaceRoot: "/project",
      sourceRelativePath: "docs/README.md",
      from: "markdown",
      to: "html",
      inline: true,
    });
    expect(writeOutput).toHaveBeenCalledExactlyOnceWith({
      cwd: "/project",
      relativePath: path,
      contents: "<p>next</p>",
      expectedDigest: digest,
      expectedMtimeNs: "50",
    });
    expect(contents).toBe("<p>next</p>");
  },
);

it("reports UNSUPPORTED_IN_ENV when LibreOffice is missing", async () => {
  await using _denied = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FormatConversionDialog
        open
        onOpenChange={() => undefined}
        relativePath="slides.ppt"
        cwd="/project"
        conversion={{
          convert: async () => {
            throw new Error("should not convert");
          },
          probeConverters: async () => ({
            tools: [
              { tool: "pandoc", available: true },
              { tool: "ffmpeg", available: false },
              { tool: "libreoffice", available: false },
              { tool: "chrome", available: true },
            ],
          }),
        }}
      />
    </GTProvider>,
  );
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "UNSUPPORTED_IN_ENV LibreOffice (soffice) is not installed. Exodus does not bundle LibreOffice.",
    );
  await expect.element(page.getByRole("button", { name: "Convert", exact: true })).toBeDisabled();
  await expect
    .element(page.getByText("Cross-platform LibreOffice and ffmpeg conversion is not verified."))
    .toBeVisible();
});

it("restores an uncommitted draft after A → B → A and resolves conflicts against the original revision", async () => {
  const editor = fixture();
  await using screen = await render(editor.view());
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  await screen.rerender(editor.view({ relativePath: "notes.md" }));
  await expectDraft(original);
  editor.setDisk(external);
  await screen.rerender(editor.view());
  await expectDraft(local);
  expect(editor.writeFile).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.element(screen.getByText("File changed on disk")).toBeVisible();
  expect(editor.writeFile).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      expectedDigest: loadedDigest,
      expectedMtimeNs: loadedMtimeNs,
      contents: local,
    }),
  );
  await expectDraft(local);
});

it("shares edits between panes, not writer consent or another project, and forgets a revoked draft", async () => {
  const editor = fixture();
  let authority: object | null = {};
  const checks = new Set<() => void>();
  const access = {
    current: () => authority,
    subscribe: (check: () => void) => {
      checks.add(check);
      return () => {
        checks.delete(check);
      };
    },
  };
  const io = { readFile: editor.readFile, writeFile: editor.writeFile, draftAccess: () => access };
  const both = () => (
    <>
      {editor.view({ io })}
      {editor.view({ io, activeWriter: { kind: "bot", name: "Writer" } })}
    </>
  );
  await using screen = await render(both());
  const sources = screen.getByRole("textbox", { name: "File contents" });
  await expect.element(sources.nth(1)).toHaveAttribute("aria-readonly", "true");
  await sources.first().fill(local);
  await expect
    .poll(() =>
      Array.from(document.querySelectorAll("[data-slot='project-file-editor-source']"), (e) =>
        e.getAttribute("data-draft"),
      ),
    )
    .toEqual([local, local]);
  await screen.rerender(editor.view({ io, projectId: ProjectId.make("different") }));
  await expectDraft(original);
  await screen.rerender(editor.view({ io }));
  await expectDraft(local);
  authority = null;
  await act(async () => {
    for (const check of checks) check();
  });
  await expect
    .element(screen.getByRole("textbox", { name: "File contents" }))
    .not.toBeInTheDocument();
  authority = {};
  await act(async () => {
    for (const check of checks) check();
  });
  await expectDraft(original);
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("does not dispatch a queued save after its writer consent is replaced", async () => {
  const editor = fixture();
  const queued = Promise.withResolvers<void>();
  const send = Promise.withResolvers<void>();
  const io: ProjectFileEditorIo = {
    readFile: editor.readFile,
    async writeFile(input, canDispatch?: () => boolean) {
      queued.resolve();
      await send.promise;
      if (canDispatch?.() === false) throw new Error("not dispatched");
      return editor.writeFile(input);
    },
  };
  const writer = { kind: "bot", name: "Writer" } as const;
  await using screen = await render(
    editor.view({ io, activeWriter: writer, activeWriterId: "one" }),
  );
  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  const source = screen.getByRole("textbox", { name: "File contents" });
  await source.fill(local);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await queued.promise;
  await screen.rerender(editor.view({ io, activeWriter: writer, activeWriterId: "two" }));
  await expect.element(source).toHaveAttribute("aria-readonly", "true");
  send.resolve();
  await expect.element(screen.getByRole("button", { name: "Saving…" })).not.toBeInTheDocument();
  expect(editor.writeFile).not.toHaveBeenCalled();
  await expectDraft(local);
  await screen.getByRole("button", { name: "Edit anyway" }).first().click();
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(() => editor.writeFile.mock.calls.length).toBe(1);
});

it("settles an explicit pending save exactly once after closing its last editor", async () => {
  const editor = fixture();
  const pending = Promise.withResolvers<Awaited<ReturnType<ProjectFileEditorIo["writeFile"]>>>();
  editor.writeFile.mockReturnValueOnce(pending.promise);
  await using screen = await render(editor.view());
  // CodeMirror can restore its own selection between fill()'s DOM selection and insertion.
  await screen.getByRole("textbox", { name: "File contents" }).click();
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}# Unsaved draft{Enter}");
  await expectDraft(local);
  await screen.getByRole("button", { name: "Save", exact: true }).click();
  expect(editor.writeFile).toHaveBeenCalledWith(expect.objectContaining({ contents: local }));
  await screen.unmount();
  await using reopened = await render(editor.view());
  await expect.element(reopened.getByRole("button", { name: "Saving…" })).toBeDisabled();
  await expectDraft(local);
  pending.resolve({
    relativePath: editor.relativePath,
    digest: externalDigest,
    mtimeNs: externalMtimeNs,
  });
  await expect
    .element(reopened.getByRole("img", { name: "Unsaved changes" }))
    .not.toBeInTheDocument();
  expect(editor.writeFile).toHaveBeenCalledTimes(1);
});

it("queries disk metadata only on demand and discards a late read after switching files", async () => {
  await page.viewport(360, 640);
  const editor = fixture();
  const pending = Promise.withResolvers<{ state: "unavailable" }>();
  const currentFile = vi
    .fn<NonNullable<ProjectFileEditorIo["currentFile"]>>()
    .mockResolvedValueOnce({
      state: "available",
      byteSize: 42,
      modifiedAt: "2026-01-02T03:04:05.000Z",
    })
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ state: "not_authorized" });
  const io = { currentFile, readFile: editor.readFile, writeFile: editor.writeFile };
  await using screen = await render(editor.view({ io }));
  const trigger = screen.getByRole("button", { name: "File on disk" });
  await expect.element(trigger).toBeVisible();
  expect(currentFile).not.toHaveBeenCalled();
  await trigger.click();
  await expect.element(page.getByText("42 bytes")).toBeVisible();
  expect(currentFile.mock.calls[0]?.[0]).toEqual({
    projectId: editor.projectId,
    directory: "/project",
    relativePath: editor.relativePath,
  });
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await screen.rerender(editor.view({ io, relativePath: "other.md" }));
  expect(currentFile.mock.calls[1]?.[1].aborted).toBe(true);
  pending.resolve({ state: "unavailable" });
  await trigger.click();
  await expect.element(page.getByText("Access denied")).toBeVisible();
  expect(currentFile.mock.calls[2]?.[0].relativePath).toBe("other.md");
  expect(editor.writeFile).not.toHaveBeenCalled();
});

it("shares unfinished numbers across panes and file switches and retires them with draft authority", async () => {
  const editor = fixture();
  editor.setDisk('{"n":0,"name":"Ada"}');
  let authority: object | null = {};
  const checks = new Set<() => void>();
  const io = {
    readFile: editor.readFile,
    writeFile: editor.writeFile,
    draftAccess: () => ({
      current: () => authority,
      subscribe: (check: () => void) => {
        checks.add(check);
        return () => {
          checks.delete(check);
        };
      },
    }),
  };
  await using screen = await render(
    <>
      {editor.view({ io, relativePath: "data.json" })}
      {editor.view({ io, relativePath: "data.json" })}
    </>,
  );
  await screen.getByRole("button", { name: "Form", exact: true }).first().click();
  await screen.getByRole("textbox", { name: "name", exact: true }).fill("Grace");
  await screen.getByRole("textbox", { name: "n", exact: true }).fill("1e");
  await expect
    .element(screen.getByRole("button", { name: "Save", exact: true }).nth(1))
    .toBeDisabled();
  await screen.rerender(editor.view({ io, relativePath: "other.json" }));
  await screen.rerender(editor.view({ io, relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "n", exact: true })).toHaveValue("1e");
  await expect
    .element(screen.getByRole("textbox", { name: "name", exact: true }))
    .toHaveValue("Grace");
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  authority = null;
  await act(async () => {
    for (const check of checks) check();
  });
  authority = {};
  await act(async () => {
    for (const check of checks) check();
  });
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "n", exact: true })).toHaveValue("0");
  await screen.getByRole("textbox", { name: "n", exact: true }).fill("-");
  await screen.rerender(editor.view({ io, relativePath: "other.json" }));
  await screen.rerender(editor.view({ io, relativePath: "data.json" }));
  await screen.getByRole("button", { name: "Form", exact: true }).click();
  await expect.element(screen.getByRole("textbox", { name: "n", exact: true })).toHaveValue("-");
  await expect.element(screen.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  expect(editor.writeFile).not.toHaveBeenCalled();
});
