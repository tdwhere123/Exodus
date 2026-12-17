import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { resourceRefIdentityKey } from "@exodus/client-runtime/protocol/resource-ref";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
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

function createDisposableSpaceStore(load = async () => ({ default: FileView })) {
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
        load,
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

function expectReachableMenuActions(buttons: Element[]) {
  for (const button of buttons) {
    const bounds = button.getBoundingClientRect();
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(window.innerWidth);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeLessThanOrEqual(window.innerHeight);
    expect(button.scrollWidth).toBeLessThanOrEqual(button.clientWidth);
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
    create: "Save as new space",
    back: "Back to previous layout",
    update: "Update current space",
  },
  {
    locale: "zh",
    focus: "专注模式",
    create: "存为新空间",
    back: "返回上一布局",
    update: "更新当前空间",
  },
] as const;

it.each(layouts.flatMap((layout) => localeLabels.map((labels) => ({ ...layout, ...labels }))))(
  "offers localized layout actions in the space menu and preserves focus mode through Settings ($locale, $width px)",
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
    const menu = screen.getByTestId("space-switcher-trigger");
    const create = page.getByRole("menuitem", { name: labels.create, exact: true });
    const update = page.getByRole("menuitem", { name: labels.update, exact: true });
    const back = page.getByRole("menuitem", { name: labels.back, exact: true });

    await expect.element(bar).not.toBeInTheDocument();
    if (labels.narrow) {
      await expect.element(focus).not.toBeInTheDocument();
      expect(screen.container.querySelector("[data-ex-sheet-panel]")).toBeNull();
      store.setResourcesCollapsed(false);
    }
    await userEvent.click(focus);
    const file = screen.getByTestId(`file-scroll-${labels.path}`);
    await expect.element(file).toBeVisible();
    const view = file.element();
    await expect.element(bar).not.toBeInTheDocument();
    expect(store.getSnapshot().effectivePresentation).toBe("focus");

    await userEvent.keyboard("{Control>},{/Control}");
    const close = screen.getByRole("button", { name: "Return from Settings" });
    await expect.element(close).toBeVisible();
    await expect.element(bar).not.toBeInTheDocument();
    await expect.element(menu).not.toBeInTheDocument();
    expect(store.getSnapshot().temporaryStack).toHaveLength(1);
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);

    await userEvent.click(close);
    await expect.element(file).toBeVisible();
    expect(file.element()).toBe(view);
    if (labels.narrow) {
      (menu.element() as HTMLElement).focus();
      await userEvent.keyboard("{Enter}");
    } else {
      await menu.click();
    }
    await expect.element(create).toBeVisible();
    await expect.element(update).toBeVisible();
    await expect.element(back).toBeVisible();
    await document.fonts.ready;
    await vi.waitFor(() => {
      expectReachableMenuActions([create.element(), update.element(), back.element()]);
    });
    if (labels.narrow) {
      await expect.element(page.getByTestId("space-option-default")).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(create).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(update).toHaveFocus();
      await userEvent.keyboard("{ArrowDown}");
      await expect.element(back).toHaveFocus();
      await userEvent.keyboard("{Enter}");
      await expect.element(menu).toHaveFocus();
      await expect.poll(() => screen.container.querySelector("[data-ex-sheet-panel]")).toBeNull();
    } else {
      await userEvent.click(back);
    }
    await expect.element(bar).not.toBeInTheDocument();
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().effectivePresentation).toBe("dock");
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);

    expect(
      store.openResourceInTemporaryLayer({
        kind: "file",
        projectId: "proj-1" as ProjectId,
        path: "src/revision.ts",
      }),
    ).toBe(true);
    await expect.element(screen.getByTestId("file-scroll-src/revision.ts")).toBeVisible();
    const changed = store.getSnapshot().effectiveLayout;
    expect(changed).not.toEqual(savedBeforeFocus);
    expect(store.getSnapshot().activeSpace.saved).toEqual(savedBeforeFocus);
    await menu.click();
    await update.click();
    await expect.element(menu).toHaveFocus();
    expect(store.getSnapshot().temporaryStack).toHaveLength(0);
    expect(store.getSnapshot().spaces).toHaveLength(1);
    expect(store.getSnapshot().activeSpace.saved).toEqual(changed);
    await menu.click();
    await expect.element(create).toBeVisible();
    await expect.element(update).not.toBeInTheDocument();
    await expect.element(back).not.toBeInTheDocument();
  },
);

it("bounds softness to a lazy target view without waiting to activate its space", async () => {
  await page.viewport(1280, 800);
  const ready = Promise.withResolvers<{ default: typeof FileView }>();
  using fixture = createDisposableSpaceStore(() => ready.promise);
  const { store } = fixture;
  const target = store.createSpace({ name: "Reading", mode: "current" });
  store.addViewToResources({ kind: "file", projectId: "proj-1" as ProjectId, path: "notes.md" });
  store.setResourcesCollapsed(false);
  store.switchSpace("default");
  await using screen = await render(<ExodusShell store={store} theme="dark" />, {
    container: fullViewportContainer(),
  });
  store.switchSpace(target.id);
  await expect.element(screen.getByTestId("space-switcher-trigger")).toHaveTextContent("Reading");
  const wave = screen.container.querySelector("[data-ex-space-wave]")!.getAnimations()[0]!;
  wave.pause();
  const loadingSlot = () =>
    screen.container.querySelector<HTMLElement>(
      '[data-ex-empty-slot][role="status"]:not([inert] *)',
    );
  await expect
    .poll(() => loadingSlot() !== null && getComputedStyle(loadingSlot()!).filter !== "none", {
      timeout: 2000,
    })
    .toBe(true);
  const slot = loadingSlot()!;
  expect(wave.effect?.getComputedTiming().endTime).toBeLessThanOrEqual(320);
  wave.finish();
  await expect.poll(() => getComputedStyle(slot).filter, { timeout: 1000 }).toBe("none");
  ready.resolve({ default: FileView });
  await expect.element(screen.getByTestId("file-scroll-notes.md")).toBeVisible();
  expect(slot.isConnected).toBe(false);
});
