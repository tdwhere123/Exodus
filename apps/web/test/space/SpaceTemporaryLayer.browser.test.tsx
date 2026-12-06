import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../render";
import zh from "~/i18n/translations/zh.json";
import { ExodusShell } from "~/shell/ExodusShell";
import { useWorkspaceSettingsShortcut } from "~/shell/workspace/useExodusWorkspaceActions";
import { createSpaceStore } from "~/space/spaceStore";
import { defineViewManifest, type ViewProps } from "~/space/viewRegistry";
import { File } from "~/ui/icons";

initializeGT({
  defaultLocale: "en",
  locales: ["en", "zh"],
  loadTranslations: async (locale) => (locale === "zh" ? zh : {}),
});

function FileView({ resource }: ViewProps<"file">) {
  return <div data-testid={`file-scroll-${resource.path}`}>{resource.path}</div>;
}

function createDisposableSpaceStore() {
  const store = createSpaceStore({
    storage: null,
    viewManifests: [
      defineViewManifest({
        kind: "file",
        domain: "files",
        title: (ref) => ref.path,
        icon: File,
        containers: ["resources", "focus"],
        identityKey: resourceRefIdentityKey,
        persistenceKey: resourceRefIdentityKey,
        keepAlive: true,
        load: async () => ({ default: FileView }),
        defaultEnabled: true,
        disableable: true,
      }),
    ],
  });
  return { store, [Symbol.dispose]: () => store.dispose() };
}

function fullViewportContainer() {
  const container = document.createElement("div");
  container.style.width = "100vw";
  container.style.height = "100vh";
  return container;
}

it.each([
  {
    locale: "en",
    focus: "Focus mode",
    unsaved: "Not saved in this Space",
    back: "Back",
    pin: "Pin to Space",
  },
  {
    locale: "zh",
    focus: "Focus mode",
    unsaved: "未保存在此 Space",
    back: "返回",
    pin: "固定到 Space",
  },
])(
  "names the focused resource and hides the entire temporary bar in Settings ($locale)",
  async (labels) => {
    await page.viewport(1280, 800);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    expect(
      store.addViewToResources({
        kind: "file",
        projectId: "proj-1" as ProjectId,
        path: "src/plan.ts",
      }),
    ).toBe(true);
    const savedBeforeFocus = store.getSnapshot().activeSpace.saved;

    function Workspace() {
      const [settingsOpen, setSettingsOpen] = useState(false);
      useWorkspaceSettingsShortcut(() => setSettingsOpen(true));
      return (
        <GTProvider
          locale={labels.locale}
          translations={labels.locale === "zh" ? { zh } : { en: {} }}
        >
          <ExodusShell
            store={store}
            settingsOpen={settingsOpen}
            onSettingsOpenChange={setSettingsOpen}
            renderSettingsOverlay={() => (
              <button type="button" onClick={() => setSettingsOpen(false)}>
                Return from Settings
              </button>
            )}
          />
        </GTProvider>
      );
    }

    await using screen = await render(<Workspace />, { container: fullViewportContainer() });
    const bar = screen.getByTestId("shell-temporary-layer-bar");
    await expect.element(bar).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: labels.focus }));
    const file = screen.getByTestId("file-scroll-src/plan.ts");
    await expect.element(file).toBeVisible();
    const view = file.element();
    await expect.element(bar.getByText("src/plan.ts", { exact: true })).toBeVisible();
    await expect.element(bar.getByText(labels.unsaved)).toBeVisible();
    await expect.element(bar.getByRole("button", { name: labels.pin })).toBeVisible();

    await userEvent.keyboard("{Control>},{/Control}");
    const close = screen.getByRole("button", { name: "Return from Settings" });
    await expect.element(close).toBeVisible();
    await expect.element(bar).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("temp-layer-pin")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("temp-layer-back")).not.toBeInTheDocument();
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);

    await userEvent.click(close);
    await expect.element(bar.getByText("src/plan.ts", { exact: true })).toBeVisible();
    expect(file.element()).toBe(view);
    await userEvent.click(bar.getByRole("button", { name: labels.back }));
    await expect.element(bar).not.toBeInTheDocument();
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);
  },
);
