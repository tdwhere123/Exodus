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

function expectNarrowStripGeometry({
  bar,
  title,
  status,
  back,
  pin,
}: Record<"bar" | "title" | "status" | "back" | "pin", Element>) {
  const barBounds = bar.getBoundingClientRect();
  const titleBounds = title.getBoundingClientRect();
  const statusBounds = status.getBoundingClientRect();
  const backBounds = back.getBoundingClientRect();
  const pinBounds = pin.getBoundingClientRect();

  expect(barBounds.width).toBe(420);
  expect(titleBounds.width).toBeGreaterThan(0);
  expect(title.scrollWidth).toBeGreaterThan(title.clientWidth);
  expect(status.scrollWidth).toBeLessThanOrEqual(status.clientWidth);
  expect(status.scrollHeight).toBeLessThanOrEqual(status.clientHeight);
  expect(titleBounds.right).toBeLessThanOrEqual(statusBounds.left);
  expect(statusBounds.right).toBeLessThanOrEqual(backBounds.left);
  expect(backBounds.right).toBeLessThanOrEqual(pinBounds.left);
  for (const bounds of [titleBounds, statusBounds, backBounds, pinBounds]) {
    expect(bounds.left).toBeGreaterThanOrEqual(barBounds.left);
    expect(bounds.right).toBeLessThanOrEqual(barBounds.right);
    expect(bounds.top).toBeGreaterThanOrEqual(barBounds.top);
    expect(bounds.bottom).toBeLessThanOrEqual(barBounds.bottom);
  }
  for (const [button, bounds] of [
    [back, backBounds],
    [pin, pinBounds],
  ] as const) {
    expect(
      button.contains(
        document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2),
      ),
    ).toBe(true);
  }
}

const longFileName = `src/${"WorkspaceReportRevision".repeat(5)}.ts`;
const layouts = [
  { width: 1280, height: 800, path: "src/plan.ts", narrow: false },
  { width: 420, height: 650, path: longFileName, narrow: true },
] as const;
const localeLabels = [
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
] as const;

it.each(layouts.flatMap((layout) => localeLabels.map((labels) => ({ ...layout, ...labels }))))(
  "names the focused resource and hides the entire temporary bar in Settings ($locale, $width px)",
  async (labels) => {
    await page.viewport(labels.width, labels.height);
    using fixture = createDisposableSpaceStore();
    const { store } = fixture;
    expect(
      store.addViewToResources({
        kind: "file",
        projectId: "proj-1" as ProjectId,
        path: labels.path,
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
    const focus = screen.getByRole("button", { name: labels.focus });
    const title = bar.getByText(labels.path, { exact: true });
    const status = bar.getByText(labels.unsaved, { exact: true });
    const back = bar.getByRole("button", { name: labels.back, exact: true });
    const pin = bar.getByRole("button", { name: labels.pin, exact: true });
    const checkNarrowStrip = () =>
      expectNarrowStripGeometry({
        bar: bar.element(),
        title: title.element(),
        status: status.element(),
        back: back.element(),
        pin: pin.element(),
      });

    await expect.element(bar).not.toBeInTheDocument();
    await userEvent.click(focus);
    const file = screen.getByTestId(`file-scroll-${labels.path}`);
    await expect.element(file).toBeVisible();
    const view = file.element();
    await expect.element(title).toBeVisible();
    await expect.element(status).toBeVisible();
    await expect.element(pin).toBeVisible();
    await document.fonts.ready;
    if (labels.narrow) checkNarrowStrip();

    await userEvent.keyboard("{Control>},{/Control}");
    const close = screen.getByRole("button", { name: "Return from Settings" });
    await expect.element(close).toBeVisible();
    await expect.element(bar).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("temp-layer-pin")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("temp-layer-back")).not.toBeInTheDocument();
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);

    await userEvent.click(close);
    await expect.element(title).toBeVisible();
    expect(file.element()).toBe(view);
    if (labels.narrow) {
      checkNarrowStrip();
      (back.element() as HTMLElement).focus();
      await expect.element(back).toHaveFocus();
      await userEvent.keyboard("{Tab}");
      await expect.element(pin).toHaveFocus();
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await expect.element(back).toHaveFocus();
      await userEvent.keyboard("{Enter}");
    } else {
      await userEvent.click(back);
    }
    await expect.element(bar).not.toBeInTheDocument();
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);

    if (labels.narrow) {
      await userEvent.click(focus);
      await expect.element(pin).toBeVisible();
      checkNarrowStrip();
      await userEvent.click(pin);
      await expect.element(bar).not.toBeInTheDocument();
      expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    }
  },
);
