// @effect-diagnostics nodeBuiltinImport:off - verifies the Linux window radius selector on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

const shellCss = NodeFS.readFileSync(
  NodePath.resolve(
    NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
    "../../src/shell/shell.css",
  ),
  "utf8",
);

describe("linux window radius", () => {
  it("clips the painting shell and keeps the window fills transparent", () => {
    expect(shellCss).toContain(
      'html[data-ex-window-radius="floating"] [data-testid="exodus-shell"]',
    );
    expect(shellCss).toContain("border-radius: var(--ex-radius-floating);");
    expect(shellCss).toContain('html[data-ex-window-radius="floating"] #root');
    expect(shellCss).toContain("background: transparent !important;");
    expect(shellCss).not.toContain(
      'html[data-ex-window-radius="floating"][data-exodus-shell]:not([data-slot="settings-theme-swatch"])',
    );
    expect(shellCss).not.toContain('html[data-ex-window-radius="floating"]\n  [data-exodus-shell]');
  });
});
