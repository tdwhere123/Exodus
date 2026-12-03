import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { File, TerminalWindow } from "~/ui/icons";
import { GenericResourceCard } from "~/space/GenericResourceCard";
import { createViewRef } from "~/space/spaceLayout";
import {
  createViewRegistry,
  defineViewManifest,
  resolvePreferredResourcesWidth,
  type ViewProps,
} from "~/space/viewRegistry";

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

function MockTerminalView({ resource }: ViewProps<"terminal">) {
  return <div>{resource.terminalId}</div>;
}

describe("viewRegistry and GenericResourceCard", () => {
  it("never invokes load() when a view kind is disabled and caches after enabling", async () => {
    const loadSpy = vi.fn(async () => ({ default: MockTerminalView }));
    const manifest = defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => ref.terminalId,
      icon: TerminalWindow,
      containers: ["resources", "sheet", "focus"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      keepAlive: true,
      load: loadSpy,
      defaultEnabled: false,
      disableable: true,
    });

    let enabled: boolean | undefined;
    const registry = createViewRegistry([manifest], () => enabled);
    expect(registry.isEnabled("terminal")).toBe(false);

    const disabledResult = await registry.loadView("terminal");
    expect(disabledResult).toBeNull();
    expect(loadSpy).not.toHaveBeenCalled();

    enabled = true;
    expect(registry.isEnabled("terminal")).toBe(true);
    const firstLoad = await registry.loadView("terminal");
    const secondLoad = await registry.loadView("terminal");
    expect(firstLoad).toBe(MockTerminalView);
    expect(secondLoad).toBe(MockTerminalView);
    expect(loadSpy).toHaveBeenCalledTimes(1);
    enabled = false;
    expect(await registry.loadView("terminal")).toBeNull();
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  it("resolves preferred resource width from ViewManifest.widthHint while clamping bounds", () => {
    const fileManifest = defineViewManifest({
      kind: "file",
      domain: "files",
      title: (ref) => ref.path,
      icon: File,
      containers: ["resources"],
      identityKey: resourceRefIdentityKey,
      persistenceKey: resourceRefIdentityKey,
      widthHint: { preferredPx: 540, minPx: 400, maxPx: 680 },
      load: async () => ({ default: () => null }),
      defaultEnabled: true,
      disableable: true,
    });
    const registry = createViewRegistry([fileManifest]);
    const fileView = createViewRef({
      kind: "file",
      projectId: "proj-1" as ProjectId,
      path: "src/index.ts",
    });

    // Widens from default 360px up to preferredPx 540px.
    expect(resolvePreferredResourcesWidth(fileView, registry, 360)).toBe(540);
    // Preserves wider user preference up to maxPx.
    expect(resolvePreferredResourcesWidth(fileView, registry, 620)).toBe(620);
    // Clamps to maxPx.
    expect(resolvePreferredResourcesWidth(fileView, registry, 900)).toBe(680);
    // Clamps to available workspace floor when workspace width is tight.
    expect(resolvePreferredResourcesWidth(fileView, registry, 360, 900)).toBe(479);
    // Unregistered view keeps current width.
    expect(resolvePreferredResourcesWidth(null, registry, 380)).toBe(380);
  });

  it("renders GenericResourceCard with enable action for disabled views and fallback for unimplemented views", () => {
    const manifest = defineViewManifest({
      kind: "terminal",
      domain: "environment",
      title: (ref) => `Shell ${ref.terminalId}`,
      icon: TerminalWindow,
      containers: ["resources"],
      identityKey: (ref) => resourceRefIdentityKey(ref),
      persistenceKey: (ref) => resourceRefIdentityKey(ref),
      load: async () => ({ default: MockTerminalView }),
      defaultEnabled: false,
      disableable: true,
    });

    const disabledHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <GenericResourceCard
          resource={{ kind: "terminal", terminalId: "term-9" }}
          manifest={manifest}
          reason="disabled"
          onEnable={() => {}}
        />
      </GTProvider>,
    );
    expect(disabledHtml).toContain("Shell term-9");
    expect(disabledHtml).toContain("term-9");
    expect(disabledHtml).toContain('data-ex-resource-identity="terminal:term-9"');
    expect(disabledHtml).not.toContain("<code");
    expect(disabledHtml).toContain("Disabled");
    expect(disabledHtml).toContain("This view is turned off. Enable it to open it here.");
    expect(disabledHtml).toContain('data-slot="button"');
    expect(disabledHtml).toContain("Enable view");

    const unimplementedHtml = renderToStaticMarkup(
      <GTProvider locale="en" translations={{ en: {} }}>
        <GenericResourceCard
          resource={{
            kind: "file",
            projectId: "proj-2" as ProjectId,
            path: "README.md",
          }}
          reason="unimplemented"
        />
      </GTProvider>,
    );
    expect(unimplementedHtml).toContain("README.md");
    expect(unimplementedHtml).toContain('data-ex-resource-identity="file:proj-2:README.md"');
    expect(unimplementedHtml).not.toContain("<code");
    expect(unimplementedHtml).toContain("Unavailable");
    expect(unimplementedHtml).toContain("This item cannot be opened in this view.");
    expect(unimplementedHtml).not.toContain("Enable view");
  });
});
