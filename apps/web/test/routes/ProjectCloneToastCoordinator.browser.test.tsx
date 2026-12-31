import "~/gallery/gallery.css";

import { EnvironmentId, ProjectId } from "@exodus/contracts/protocol/identity";
import type { ProjectCloneSnapshot } from "@exodus/contracts/workspace";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { ProjectCloneToastCoordinator } from "~/routes/-coordinators/ProjectCloneToastCoordinator";
import { ToastProvider, toastManager } from "~/ui/layout/toast";

import { act, render } from "../render";

const mocks = vi.hoisted(() => ({
  projectClones: vi.fn<() => readonly ProjectCloneSnapshot[]>(),
  retry: vi.fn(async () => ({ _tag: "Success" })),
  remove: vi.fn(async () => true),
}));

const environmentId = EnvironmentId.make("host"),
  projectId = ProjectId.make("clone");
const scope = { environmentId, projectId };
const error = "This host cannot start the clone because required process isolation is unavailable.";
const failed: ProjectCloneSnapshot = {
  projectId,
  remoteUrl: "/fixture/source",
  destinationPath: "/fixture/destination",
  repository: null,
  phase: "failed",
  stage: "connecting",
  percent: null,
  detail: null,
  error,
  startedAt: "2026-12-07T00:00:00.000Z",
  endedAt: "2026-12-07T00:00:01.000Z",
  sequence: 1,
};

vi.mock("~/environments/environments", () => ({
  useEnvironments: () => ({ environments: [{ environmentId }] }),
}));
vi.mock("~/routes/-coordinators/projectClones", () => ({
  useEnvironmentProjectClones: mocks.projectClones,
  isProjectCloneToastSilenced: () => false,
}));
vi.mock("~/environments/workspace/forge", () => ({
  sourceControlEnvironment: {
    cancelProjectClone: vi.fn(),
    retryProjectClone: mocks.retry,
  },
}));
vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("~/routes/-coordinators/useRemoveClonedProject", () => ({
  useRemoveClonedProject: () => mocks.remove,
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it.each([
  [1380, 850],
  [720, 480],
])(
  "keeps top Workbench controls and failed-clone recovery clickable at %sx%s",
  async (width, height) => {
    await page.viewport(width, height);
    mocks.projectClones.mockReturnValue([]);
    const onAdd = vi.fn();
    const top = width < 1000 ? 235 : 46;
    const ui = () => (
      <GTProvider locale="en" translations={{}}>
        <ToastProvider>
          <div
            data-ex-desktop=""
            data-exodus-shell=""
            data-ex-sheet-panel={width < 1000 ? "" : undefined}
          >
            <button
              type="button"
              style={{ position: "fixed", right: 24, top, width: 80, height: 24 }}
              onClick={onAdd}
            >
              Add view
            </button>
          </div>
          <ProjectCloneToastCoordinator />
        </ToastProvider>
      </GTProvider>
    );
    const container = document.createElement("div");
    container.id = "root";
    await using screen = await render(ui(), { container });
    const viewport = () => document.querySelector("[data-slot=toast-viewport]")!;
    const normal = await act(() =>
      toastManager.add({ type: "info", title: "Ordinary notification", timeout: 0 }),
    );
    await expect.element(page.getByText("Ordinary notification")).toBeVisible();
    const ordinaryTop = viewport().getBoundingClientRect().top;
    expect(ordinaryTop).toBeGreaterThan(38);
    if (width >= 1000) expect(ordinaryTop).toBeGreaterThan(top + 24);
    const ordinaryCard = document.querySelector<HTMLElement>('[data-slot="toast-root"]')!;
    expect(getComputedStyle(ordinaryCard).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
    await act(() => toastManager.close(normal));
    await expect.element(page.getByText("Ordinary notification")).not.toBeInTheDocument();

    mocks.projectClones.mockReturnValue([failed]);
    await screen.rerender(ui());
    await expect.element(page.getByText(error)).toBeVisible();
    const add = screen.getByRole("button", { name: "Add view" });
    const offset = viewport().getBoundingClientRect().top;
    if (width < 1000) {
      expect(offset).toBeGreaterThan(38);
      expect(offset).toBeLessThan(100);
    } else {
      expect(offset).toBeGreaterThan(add.element().getBoundingClientRect().bottom);
    }
    await add.click();
    expect(onAdd).toHaveBeenCalledOnce();
    await page.getByRole("button", { name: "Retry" }).click();
    expect(mocks.retry).toHaveBeenLastCalledWith({
      environmentId,
      input: { projectId },
    });
    await page.getByRole("button", { name: "Remove project" }).click();
    expect(mocks.remove).toHaveBeenLastCalledWith(scope);

    const dismiss = page.getByRole("button", { name: "Dismiss notification" }).element();
    if (!(dismiss instanceof HTMLButtonElement)) throw new Error("Expected a dismiss button");
    dismiss.focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText(error)).not.toBeInTheDocument();
  },
);
