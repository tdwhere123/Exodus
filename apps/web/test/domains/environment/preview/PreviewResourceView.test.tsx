// @effect-diagnostics nodeBuiltinImport:off - verifies preview stylesheet token contract on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { GTProvider, initializeGT } from "gt-react";
import { renderToStaticMarkup } from "react-dom/server";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import type { PreviewResourceRef } from "@exodus/contracts/protocol/resource-ref";
import { PREVIEW_VIEWPORT_PRESETS } from "@exodus/shared/previewViewport";
import PreviewResourceView, {
  ConnectedPreviewWorkspace,
} from "~/domains/environment/preview/PreviewResourceView";

const mockPreviewHooks = vi.hoisted(() => ({
  environmentId: null as EnvironmentId | null,
  commandSpy: vi.fn(async () => ({ _tag: "Success" as const, value: undefined })),
}));

vi.mock("~/environments/environments", () => ({
  usePrimaryEnvironmentId: () => mockPreviewHooks.environmentId,
}));

vi.mock("~/environments/exodus", () => ({
  useExodusDomainProjection: () => ({
    state: emptyDomainProjectionState,
    status: "ready" as const,
    error: null,
  }),
}));

vi.mock("~/domains/interaction/target/useInteractionTarget", () => ({
  useActiveInteractionTarget: () => null,
}));

vi.mock("~/environments/entities", () => ({
  useQuietThreadShells: () => [],
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => mockPreviewHooks.commandSpy,
}));

vi.mock("~/environments/workspace/previewStream", () => ({
  usePreviewStreamAccess: () => null,
  refreshPreviewStreamAccess: vi.fn(),
}));

initializeGT({
  defaultLocale: "en",
  locales: ["en"],
  loadTranslations: async () => ({}),
});

const resource = { kind: "preview" as const, sessionId: "preview-tab-1" };

function renderSsr(element: React.ReactNode): string {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {element}
    </GTProvider>,
  );
}

describe("ConnectedPreviewWorkspace and PreviewResourceView", () => {
  it("renders loading, live desktop, live stream with viewport pill, disconnected, unavailable, and error states", () => {
    const loadingHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="loading"
        adapter={null}
      />,
    );
    expect(loadingHtml).toContain("Loading preview");
    expect(loadingHtml).not.toMatch(/\stitle=/);

    const samplePreset = PREVIEW_VIEWPORT_PRESETS[0];
    expect(samplePreset).toBeDefined();

    const liveStreamHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="live"
        url="http://localhost:3000/dashboard"
        viewport={
          samplePreset
            ? {
                _tag: "preset",
                presetId: samplePreset.id,
                width: samplePreset.width,
                height: samplePreset.height,
              }
            : { _tag: "freeform", width: 1024, height: 768 }
        }
        adapter={{
          kind: "stream",
          renderStream: (ref: PreviewResourceRef, visible: boolean) => (
            <div
              data-testid="mock-stream"
              data-session={ref.sessionId}
              data-visible={String(visible)}
            />
          ),
        }}
        onReload={() => {}}
        onOpenExternal={() => {}}
      />,
    );
    expect(liveStreamHtml).toContain("http://localhost:3000/dashboard");
    expect(liveStreamHtml).toContain('data-testid="mock-stream"');
    expect(liveStreamHtml).toContain('data-slot="preview-viewport-pill"');
    expect(liveStreamHtml).toContain("Reload preview");
    expect(liveStreamHtml).toContain("Open external link");
    expect(liveStreamHtml).not.toMatch(/\stitle=/);

    const liveDesktopHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="live"
        url="https://example.com"
        viewport={{ _tag: "fill" }}
        adapter={{ kind: "desktop", runtimeTabId: "desktop-runtime-1" }}
        onReload={() => {}}
        onOpenExternal={() => {}}
      />,
    );
    expect(liveDesktopHtml).toContain("https://example.com");
    expect(liveDesktopHtml).toContain("Responsive");

    const disconnectedHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="disconnected"
        adapter={null}
        onRetry={() => {}}
      />,
    );
    expect(disconnectedHtml).toContain("Preview disconnected");
    expect(disconnectedHtml).toContain("Retry");

    const unavailableHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="unavailable"
        adapter={null}
      />,
    );
    expect(unavailableHtml).toContain("Preview unavailable");

    const errorHtml = renderSsr(
      <ConnectedPreviewWorkspace
        resource={resource}
        visible={true}
        status="error"
        errorMessage="ERR_CONNECTION_REFUSED"
        adapter={null}
        onRetry={() => {}}
      />,
    );
    expect(errorHtml).toContain("Preview failed to load");
    expect(errorHtml).toContain("ERR_CONNECTION_REFUSED");
    expect(errorHtml).toContain("Retry");
  });

  it("shows the supplied browser profiles only when the launcher can clear them", () => {
    const launcher = {
      resource,
      visible: true,
      status: "idle" as const,
      adapter: null,
      browserProfiles: [{ id: "profile:research", name: "Research" }],
    };
    const clear = vi.fn();
    expect(
      renderSsr(<ConnectedPreviewWorkspace {...launcher} onClearBrowserProfile={clear} />),
    ).toContain("Clear Research");
    expect(renderSsr(<ConnectedPreviewWorkspace {...launcher} />)).not.toContain("Clear Research");
    expect(clear).not.toHaveBeenCalled();
  });

  it("renders unavailable notice from default export when no environment is connected", () => {
    mockPreviewHooks.environmentId = null;
    const html = renderSsr(
      <PreviewResourceView resource={resource} container="resources" visible={true} />,
    );
    expect(html).toContain("Preview unavailable");
    expect(html).toContain("Connect to an environment to open browser previews.");
  });

  it("keeps preview sources free of legacy imports, hardcoded colors, and manual memoization", () => {
    const dir = NodePath.resolve(
      NodePath.dirname(new URL(import.meta.url).pathname),
      "../../../../src/domains/environment/preview",
    );
    const tsFiles = [
      "PreviewResourceView.tsx",
      "PreviewWorkspaceView.tsx",
      "PreviewStreamSurface.tsx",
      "previewSessionAdapter.ts",
    ];
    for (const file of tsFiles) {
      const source = NodeFS.readFileSync(NodePath.join(dir, file), "utf8");
      expect(source).not.toMatch(/~\/components\//);
      expect(source).not.toMatch(/~\/index\.css/);
      expect(source).not.toMatch(/~\/previewStateStore/);
      // The connected boundary gets one selector for clear-profile controls, not general settings access.
      let withoutProfileRead = source;
      if (file === "PreviewResourceView.tsx") {
        const hookImport =
          /^import\s*\{\s*useClientSettings\s*\}\s*from\s*["']~\/environments\/settings\/clientSettings["'];?/mu;
        const profileSelector =
          /\buseClientSettings\s*\(\s*\(([\w$]+)\)\s*=>\s*\1\.browserProfiles\s*\)/u;
        expect(source).toMatch(hookImport);
        expect(source).toMatch(profileSelector);
        withoutProfileRead = source.replace(hookImport, "").replace(profileSelector, "");
      }
      expect(withoutProfileRead).not.toMatch(
        /~\/environments\/settings\/clientSettings|\buseClientSettings\b/u,
      );
      expect(source).not.toMatch(/~\/browser\/ServerBrowserSurface/);
      expect(source).not.toMatch(/\buseMemo\b|\buseCallback\b/);
      expect(source).not.toMatch(/\stitle=/);
      expect(source).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    }

    const css = NodeFS.readFileSync(NodePath.join(dir, "preview-view.css"), "utf8");
    expect(css).toContain("--ex-");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\s*\(|\bhsla?\s*\(|\boklch\s*\(/);
  });
});
