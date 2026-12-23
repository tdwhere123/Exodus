// @effect-diagnostics nodeBuiltinImport:off - Resolves Vite config paths in Node.
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  applyFileNewlines,
  CodeMirrorSurface,
} from "~/platform/mobileStubs/codeMirrorSurface.mobile";
import { MarkdownWysiwyg } from "~/platform/mobileStubs/markdownWysiwyg.mobile";
import { TerminalSurface } from "~/platform/mobileStubs/terminalSurface.mobile";
import {
  getMobileStubMap,
  isTrimmedMobilePackage,
  mobileHeavyDepsStubPlugin,
  resolveAppBuildTarget,
  resolveMobileStubTarget,
} from "../../vite/mobileTarget";

const WEB_ROOT = NodePath.resolve(import.meta.dirname, "../..");

describe("VITE_APP_TARGET=mobile build configuration", () => {
  it("normalizes app build targets", () => {
    expect(resolveAppBuildTarget("mobile")).toBe("mobile");
    expect(resolveAppBuildTarget(" MOBILE ")).toBe("mobile");
    expect(resolveAppBuildTarget("desktop")).toBe("desktop");
    expect(resolveAppBuildTarget("web")).toBe("web");
    expect(resolveAppBuildTarget(undefined)).toBe("web");
  });

  it("resolves mobile stubs for heavy desktop surface modules", () => {
    const stubMap = getMobileStubMap(WEB_ROOT);
    expect(Object.keys(stubMap)).toHaveLength(3);

    const terminalImporter = NodePath.resolve(
      WEB_ROOT,
      "src/domains/environment/terminal/KeepAliveTerminalSurface.tsx",
    );
    expect(resolveMobileStubTarget("./terminalSurface", terminalImporter, WEB_ROOT)).toBe(
      NodePath.resolve(WEB_ROOT, "src/platform/mobileStubs/terminalSurface.mobile.ts"),
    );
    expect(
      resolveMobileStubTarget(
        "~/domains/environment/terminal/terminalSurface",
        terminalImporter,
        WEB_ROOT,
      ),
    ).toBe(NodePath.resolve(WEB_ROOT, "src/platform/mobileStubs/terminalSurface.mobile.ts"));

    const editorImporter = NodePath.resolve(WEB_ROOT, "src/domains/editing/codeEditorHost.tsx");
    expect(resolveMobileStubTarget("./codeMirrorSurface", editorImporter, WEB_ROOT)).toBe(
      NodePath.resolve(WEB_ROOT, "src/platform/mobileStubs/codeMirrorSurface.mobile.tsx"),
    );
    expect(resolveMobileStubTarget("./markdownWysiwyg", editorImporter, WEB_ROOT)).toBe(
      NodePath.resolve(WEB_ROOT, "src/platform/mobileStubs/markdownWysiwyg.mobile.tsx"),
    );
    expect(resolveMobileStubTarget("./editingTypes", editorImporter, WEB_ROOT)).toBeNull();
  });

  it("identifies and blocks direct imports of trimmed heavy packages", () => {
    expect(isTrimmedMobilePackage("@xterm/xterm")).toBe(true);
    expect(isTrimmedMobilePackage("@codemirror/view")).toBe(true);
    expect(isTrimmedMobilePackage("@tiptap/react")).toBe(true);
    expect(isTrimmedMobilePackage("@lezer/highlight")).toBe(true);
    expect(isTrimmedMobilePackage("react")).toBe(false);

    const plugin = mobileHeavyDepsStubPlugin(WEB_ROOT);
    const resolveId =
      typeof plugin.resolveId === "function" ? plugin.resolveId : plugin.resolveId?.handler;
    expect(resolveId).toBeTypeOf("function");

    const editorImporter = NodePath.resolve(WEB_ROOT, "src/domains/editing/codeEditorHost.tsx");
    expect(
      resolveId?.call({} as never, "./codeMirrorSurface", editorImporter, {
        attributes: {},
        isEntry: false,
      }),
    ).toBe(NodePath.resolve(WEB_ROOT, "src/platform/mobileStubs/codeMirrorSurface.mobile.tsx"));

    expect(() =>
      resolveId?.call({} as never, "@xterm/xterm", editorImporter, {
        attributes: {},
        isEntry: false,
      }),
    ).toThrow(/forbidden in VITE_APP_TARGET=mobile/);
  });

  it("provides deterministic runtime mobile stubs", () => {
    const surface = TerminalSurface.createHeadless({ cols: 60, rows: 20 });
    expect(surface.cols).toBe(60);
    expect(surface.rows).toBe(20);
    surface.write("hello\nworld");
    expect(surface.readLineText(0)).toBe("hello");
    expect(surface.readLineText(1)).toBe("world");
    surface.resetAndWrite("fresh");
    expect(surface.readLineText(0)).toBe("fresh");
    surface.dispose();

    expect(applyFileNewlines("a\r\nb\r\n", "a\nc\n")).toBe("a\r\nc\r\n");
    expect(applyFileNewlines("a\nb\n", "a\r\nc\r\n")).toBe("a\nc\n");

    expect(CodeMirrorSurface).toBeTypeOf("function");
    expect(MarkdownWysiwyg).toBeTypeOf("function");
  });
});
