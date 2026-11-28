import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

import { TerminalWindow } from "~/ui/icons";
import { GenericResourceCard } from "./GenericResourceCard";
import { createViewRegistry, defineViewManifest, type ViewProps } from "./viewRegistry";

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

    const registry = createViewRegistry([manifest]);
    expect(registry.isEnabled("terminal", {})).toBe(false);

    const disabledResult = await registry.loadView("terminal", registry.isEnabled("terminal", {}));
    expect(disabledResult).toBeNull();
    expect(loadSpy).not.toHaveBeenCalled();

    expect(registry.isEnabled("terminal", { terminal: true })).toBe(true);
    const firstLoad = await registry.loadView(
      "terminal",
      registry.isEnabled("terminal", { terminal: true }),
    );
    const secondLoad = await registry.loadView(
      "terminal",
      registry.isEnabled("terminal", { terminal: true }),
    );
    expect(firstLoad).toBe(MockTerminalView);
    expect(secondLoad).toBe(MockTerminalView);
    expect(loadSpy).toHaveBeenCalledTimes(1);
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
    expect(disabledHtml).toContain("terminal:term-9");
    expect(disabledHtml).toContain("Disabled");
    expect(disabledHtml).toContain("Enable component");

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
    expect(unimplementedHtml).toContain("file:proj-2:README.md");
    expect(unimplementedHtml).toContain("Unavailable");
    expect(unimplementedHtml).not.toContain("Enable component");
  });
});
