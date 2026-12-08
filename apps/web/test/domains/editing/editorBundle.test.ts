import { describe, expect, it } from "vite-plus/test";

import hostSource from "~/domains/editing/codeEditorHost.tsx?raw";
import editorSource from "~/domains/editing/ProjectFileEditor.tsx?raw";

describe("editor bundle boundary", () => {
  it("loads CodeMirror and the rich-text editor only through a dynamic import", () => {
    expect(hostSource).toContain('import("./codeMirrorSurface")');
    expect(hostSource).not.toContain("@codemirror/");
    expect(editorSource).toContain('import("./markdownWysiwyg")');
    expect(editorSource).not.toContain("@codemirror/");
    expect(editorSource).not.toContain("@tiptap/");
  });
});
