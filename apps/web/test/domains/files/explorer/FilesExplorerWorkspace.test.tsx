// @effect-diagnostics nodeBuiltinImport:off - verifies explorer stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { ConversationId, EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectEntry } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import { insertFileReferenceIntoDraft } from "~/domains/files/explorer/fileExplorerProjection";
import {
  FilesExplorerWorkspace,
  type FilesExplorerWorkspaceProps,
} from "~/domains/files/explorer/FilesExplorerWorkspace";

vi.mock("@pierre/diffs/worker/worker.js?worker", () => ({ default: vi.fn() }));

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const ENV_LOCAL = EnvironmentId.make("local");
const PROJECT_ALPHA = ProjectId.make("project-alpha");
const CONVERSATION_MAIN = ConversationId.make("conv-alpha");

const SAMPLE_ENTRIES: ReadonlyArray<ProjectEntry> = [
  { path: "README.md", kind: "file" },
  { path: "src/index.ts", kind: "file" },
];

function renderExplorer(overrides: Partial<FilesExplorerWorkspaceProps> = {}): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      <FilesExplorerWorkspace
        entries={SAMPLE_ENTRIES}
        selectedPath="README.md"
        fileStatus="ready"
        projectName="Exodus"
        environmentId={ENV_LOCAL}
        projectId={PROJECT_ALPHA}
        cwd="/repo/exodus"
        previewContent={{ text: "# Hello Workspace\n\nMarkdown body" }}
        onSelectFile={vi.fn()}
        {...overrides}
      />
    </GTProvider>,
  );
}

describe("FilesExplorerWorkspace", () => {
  it("renders folder-first file tree, Markdown preview, and Edit/Reference buttons when ready", () => {
    const html = renderExplorer();

    expect(html).toContain("src");
    expect(html).toContain("README.md");
    expect(html).toContain("Hello Workspace");
    expect(html).toContain("Preview");
    expect(html).toContain("Edit");
    expect(html).toContain("Reference in chat");
  });

  it("keeps decoded legacy files in read-only preview even when the editor was selected", () => {
    const html = renderExplorer({
      defaultEditing: true,
      previewContent: { text: "# 中文", readOnly: "gb18030" },
    });
    expect(html).toContain("中文");
    expect(html).toContain("GB18030 · Read only");
    expect(html).not.toContain('data-mode="editor"');
    expect(html).not.toContain('data-slot="file-explorer-segmented-button"');
  });
  it("renders Editor pane directly when editing is active on Markdown files", () => {
    const html = renderExplorer({ editing: true });

    expect(html).toContain('data-slot="file-explorer-preview-shell"');
    expect(html).toContain('data-mode="editor"');
    expect(html).toContain('aria-pressed="true"');
  });

  it("renders explicit loading, empty selection, empty tree, and entries error states", () => {
    const loadingEntriesHtml = renderExplorer({
      entries: [],
      entriesLoading: true,
      selectedPath: null,
    });
    expect(loadingEntriesHtml).toContain("Loading project files...");

    const emptyTreeHtml = renderExplorer({ entries: [], selectedPath: null });
    expect(emptyTreeHtml).toContain("No files in this project.");
    expect(emptyTreeHtml).toContain("Select a file");

    const errorTreeHtml = renderExplorer({ entries: [], entriesError: "Directory unreadable" });
    expect(errorTreeHtml).toContain("Directory unreadable");

    const loadingFileHtml = renderExplorer({ fileLoading: true });
    expect(loadingFileHtml).toContain("Loading");
  });

  it("renders explicit missing, revoked, no_project, and changed (with Reload) status views", () => {
    expect(renderExplorer({ fileStatus: "missing" })).toContain("File missing on disk");
    expect(renderExplorer({ fileStatus: "revoked" })).toContain("Project access revoked");
    expect(renderExplorer({ fileStatus: "no_project" })).toContain("Project workspace required");

    const changedHtml = renderExplorer({
      fileStatus: "changed",
      onReloadFile: vi.fn(),
    });
    expect(changedHtml).toContain("File changed on disk");
    expect(changedHtml).toContain("Reload");
  });

  it("keeps only an active editor visible when a readable file changes on disk", () => {
    expect(renderExplorer({ editing: true, fileStatus: "changed" })).toContain(
      'data-mode="editor"',
    );
    expect(renderExplorer({ editing: false, fileStatus: "changed" })).not.toContain(
      'data-mode="editor"',
    );
    for (const fileStatus of ["revoked", "missing", "no_project"] as const) {
      expect(renderExplorer({ editing: true, fileStatus })).not.toContain('data-mode="editor"');
    }
  });

  it("uses the preview veil instead of a duplicate writer banner", () => {
    const html = renderExplorer({
      activeWriter: { kind: "bot", name: "Ada" },
      onStopWriter: vi.fn(),
    });

    expect(html).toContain("Ada is editing this file");
    expect(html).not.toContain('data-slot="file-writer-banner"');
    expect(html).toContain('data-slot="active-writer-veil"');
  });

  it("does not mutate InteractionTarget when inserting a file reference in chat", () => {
    const store = createInteractionTargetStore({ storage: null });
    const target = { conversationId: CONVERSATION_MAIN };
    store.setExplicitTarget(target, "user-select");

    insertFileReferenceIntoDraft(store, {
      projectId: ProjectId.make("project-other"),
      path: "docs/notes.md",
      revealLine: 9,
      excerpt: "Heading",
    });

    expect(store.getActiveTarget()).toEqual(target);
    expect(store.getDraft(CONVERSATION_MAIN)?.selection?.resource).toEqual({
      kind: "file",
      projectId: ProjectId.make("project-other"),
      path: "docs/notes.md",
      revealLine: 9,
    });
  });

  it("keeps file-explorer.css free of hardcoded hex, rgb, or hsl colors", () => {
    const explorerCss = NodeFS.readFileSync(
      NodePath.resolve(
        import.meta.dirname,
        "../../../../src/domains/files/explorer/file-explorer.css",
      ),
      "utf8",
    );
    expect(explorerCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(explorerCss).not.toMatch(/\b(?:rgb|rgba|hsl|hsla)\s*\(/i);
    expect(explorerCss).toContain("@container file-explorer (width < 480px)");
  });
});
