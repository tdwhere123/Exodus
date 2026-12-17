import {
  ObservationSourceKind,
  type ObservationEvent,
  type ObservationSubscription,
  type WorkspaceFileWatchPreviewResponse,
  type WorkspaceFileWatchStatusResponse,
} from "@exodus/contracts/observation";
import {
  EntityVersion,
  ObservationEventId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { LocalWorkspaceMonitoring } from "~/domains/work/automation/monitoring/LocalWorkspaceMonitoring";
import type { WorkspaceWatchPorts } from "~/domains/work/automation/monitoring/workspaceWatchModel";
import "~/index.css";
import zh from "~/i18n/translations/zh.json";

import { render } from "../../../../render";

initializeGT({ defaultLocale: "en", locales: ["en", "zh"], loadTranslations: async () => ({}) });

const projectId = ProjectId.make("watched-project");
const subscriptionId = ObservationSubscriptionId.make("saved-watch");
const checked = "2026-12-14T03:02:03.101Z";
const project = { id: projectId, title: "Registered work" };
const ports = () => ({
  listFolders: vi.fn<WorkspaceWatchPorts["listFolders"]>(async () => [
    { name: "Registered source", path: "/project/source", state: "plain" },
    { name: "Discovered checkout", path: "/project/discovered", state: "git", discovered: true },
    { name: "Missing folder", path: "/project/missing", state: "missing" },
  ]),
  preview: vi.fn<WorkspaceWatchPorts["preview"]>(async () => ({ verdict: "matches" })),
  status: vi.fn<WorkspaceWatchPorts["status"]>(async () => ({
    state: "waiting",
    subscriptionVersion: EntityVersion.make(2),
    mount: null,
    failure: null,
    coverage: null,
  })),
  dispatch: vi.fn<WorkspaceWatchPorts["dispatch"]>(),
});
function fixtureSubscription(
  overrides: Partial<ObservationSubscription> = {},
): ObservationSubscription {
  return {
    subscriptionId,
    sourceKind: ObservationSourceKind.make("builtin.workspace-files"),
    targetKey: JSON.stringify({ projectId }),
    credentialScopeKey: projectId,
    filterDigest: "{}",
    ownerKind: "project",
    ownerId: projectId,
    projectId,
    exclusiveBotId: null,
    schedule: null,
    nextDueAt: null,
    status: "active",
    version: EntityVersion.make(2),
    createdAt: checked,
    updatedAt: checked,
    ...overrides,
  };
}
function fixtureView(
  properties: Partial<Parameters<typeof LocalWorkspaceMonitoring>[0]> = {},
  options: { readonly locale?: "en" | "zh"; readonly hostKey?: string } = {},
) {
  return (
    <GTProvider locale={options.locale ?? "en"} translations={{ en: {}, zh }}>
      <main data-testid="monitor-frame" style={{ width: 324, padding: 10 }}>
        <LocalWorkspaceMonitoring
          key={options.hostKey}
          host={{ label: "Fixture Host", platform: "Linux · x64", sample: null }}
          readiness="ready"
          canConfigure
          projects={[project]}
          subscriptions={[]}
          events={[]}
          ports={ports()}
          openSource={() => true}
          openActivity={() => true}
          {...properties}
        />
      </main>
    </GTProvider>
  );
}

it("uses registered choices and verifies an exact path with the keyboard without a save or trigger", async () => {
  await page.viewport(344, 800);
  const api = ports();
  const settled: Array<(value: WorkspaceFileWatchPreviewResponse) => void> = [];
  api.preview.mockImplementation(() => new Promise((resolve) => settled.push(resolve)));
  await using screen = await render(fixtureView({ ports: api }), { router: false });
  await screen.getByRole("button", { name: "Add listener" }).click();
  const projectSelect = screen.getByRole("combobox", { name: "Registered project" });
  await projectSelect.selectOptions(projectId);
  expect(api.listFolders).toHaveBeenCalledWith(projectId, expect.any(AbortSignal));
  const directory = screen.getByRole("combobox", { name: "Managed directory" });
  await expect.element(directory).toBeEnabled();
  expect(
    Array.from((directory.element() as HTMLSelectElement).options).map(({ text }) => text),
  ).toEqual(["Project root", "Registered source"]);
  await directory.selectOptions("/project/source");
  await screen.getByRole("textbox", { name: "Include globs" }).fill("src/**, src/**");
  const sample = screen.getByRole("textbox", { name: "Sample file path" });
  await sample.fill("../relative.ts");
  await expect.element(screen.getByRole("button", { name: "Verify path" })).toBeDisabled();
  (sample.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.dispatch).not.toHaveBeenCalled();

  await sample.fill("src/old.ts");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => settled.length).toBe(1);
  expect(api.preview).toHaveBeenLastCalledWith(
    {
      config: {
        projectId,
        directory: "/project/source",
        includeGlobs: ["src/**"],
        excludeGlobs: [],
        respectGitignore: true,
        debounceMs: 400,
      },
      relativePath: "src/old.ts",
    },
    expect.any(AbortSignal),
  );
  await sample.fill("src/current.ts");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => settled.length).toBe(2);
  settled[1]!({ verdict: "not_included" });
  settled[0]!({ verdict: "matches" });
  await expect.element(screen.getByText("No inclusion rule matches this file.")).toBeVisible();
  await expect
    .element(screen.getByText("This file matches the current filters."))
    .not.toBeInTheDocument();
  expect(api.preview.mock.calls[0]?.[1].aborted).toBe(true);
  expect(api.dispatch).not.toHaveBeenCalled();
  expect(api.status).not.toHaveBeenCalled();
  const frame = screen.getByTestId("monitor-frame").element();
  expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth);
});

it("waits for the saved version, exposes degraded coverage, and returns through Activity", async () => {
  const api = ports();
  api.dispatch.mockImplementation(async (command) => ({
    command: command.command,
    requestId: command.requestId,
    outcome: { kind: "success", value: { subscription: fixtureSubscription() } },
  }));
  api.status.mockResolvedValueOnce({
    state: "watching",
    subscriptionVersion: EntityVersion.make(1),
    mount: "recursive",
    failure: null,
    coverage: null,
  });
  const openActivity = vi.fn(() => true);
  await using screen = await render(fixtureView({ ports: api, openActivity }), { router: false });
  await screen.getByRole("button", { name: "Add listener" }).click();
  await screen.getByRole("combobox", { name: "Registered project" }).selectOptions(projectId);
  await screen.getByRole("button", { name: "Save listener configuration" }).click();
  await expect
    .element(screen.getByText("Configuration saved. The listener is checked separately."))
    .toBeVisible();
  await expect.element(screen.getByText("Waiting for the listener")).toBeVisible();
  await expect.element(screen.getByText("Listener installed")).not.toBeInTheDocument();

  api.status.mockResolvedValue({
    state: "watching",
    subscriptionVersion: EntityVersion.make(2),
    mount: "directory_only",
    failure: null,
    coverage: {
      coverageMode: "latest_snapshot",
      coveredFromAt: null,
      coveredThroughAt: checked,
      syncedAt: checked,
      historyGap: {
        reason: "native coverage interrupted",
        gapFromAt: null,
        gapThroughAt: checked,
        detectedAt: checked,
      },
    },
  } satisfies WorkspaceFileWatchStatusResponse);
  await screen.getByRole("button", { name: "Check status" }).click();
  await expect.element(screen.getByText("Listener installed")).toBeVisible();
  await expect
    .element(screen.getByText("Only this directory is watched. Subfolders are not covered."))
    .toBeVisible();
  await expect
    .element(screen.getByText("Earlier file changes may be missing.", { exact: false }))
    .toBeVisible();
  const gap = screen.container.querySelector('[data-slot="local-watch-coverage-note"]')!;
  expect(gap.textContent).toContain("Earlier file changes may be missing.");
  expect(gap.querySelector("time")?.dateTime).toBe(checked);
  await screen.getByRole("button", { name: "Open in Activity" }).click();
  expect(openActivity).toHaveBeenCalledExactlyOnceWith(subscriptionId);
  expect(api.dispatch).toHaveBeenCalledTimes(1);
  expect(api.preview).not.toHaveBeenCalled();
});

it("keeps a failed native watcher stopped until the owner uses Pause and Resume", async () => {
  const api = ports();
  api.status.mockResolvedValue({
    state: "failed",
    subscriptionVersion: EntityVersion.make(2),
    mount: null,
    failure: "watch_unavailable",
    coverage: null,
  });
  api.dispatch.mockImplementation(async (command) => {
    const pauses = command.command === "observation.subscription.pause";
    const version = EntityVersion.make(pauses ? 3 : 4);
    api.status.mockResolvedValue({
      state: pauses ? "paused" : "waiting",
      subscriptionVersion: version,
      mount: null,
      failure: null,
      coverage: null,
    });
    return {
      command: command.command,
      requestId: command.requestId,
      outcome: {
        kind: "success",
        value: {
          subscription: fixtureSubscription({
            status: pauses ? "paused" : "active",
            version,
          }),
        },
      },
    };
  });
  await using screen = await render(
    fixtureView({ ports: api, subscriptions: [fixtureSubscription()] }),
    { router: false },
  );
  await screen.getByRole("button", { name: /Registered work/ }).click();
  await expect.element(screen.getByText("Listener not running")).toBeVisible();
  await expect
    .element(screen.getByText("Pause, then resume this listener to try again."))
    .toBeVisible();
  await screen.getByRole("button", { name: "Check status" }).click();
  await expect.element(screen.getByText("Listener not running")).toBeVisible();
  expect(api.dispatch).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Pause listener" }).click();
  await expect.element(screen.getByText("Listening paused")).toBeVisible();
  await screen.getByRole("button", { name: "Resume listener" }).click();
  await expect.element(screen.getByText("Waiting for the listener")).toBeVisible();
  expect(api.dispatch.mock.calls.map(([command]) => command)).toEqual([
    expect.objectContaining({
      command: "observation.subscription.pause",
      payload: { subscriptionId },
      expectedVersion: 2,
    }),
    expect.objectContaining({
      command: "observation.subscription.resume",
      payload: { subscriptionId },
      expectedVersion: 3,
    }),
  ]);
});

it("keeps existing source access when setup is read-only", async () => {
  await page.viewport(344, 800);
  const api = ports();
  const openSource = vi.fn(() => true);
  const event = {
    eventId: ObservationEventId.make("file-event"),
    subscriptionId,
    summaryTitle: "src/demo.ts changed",
    occurredAt: checked,
    receivedAt: checked,
  } as ObservationEvent;
  await using screen = await render(
    fixtureView({
      ports: api,
      subscriptions: [fixtureSubscription()],
      events: [event],
      canConfigure: false,
      openSource,
    }),
    { router: false },
  );
  const listeners = screen.getByRole("region", { name: "File listeners" });
  const explanation = "This connection can inspect saved listeners but cannot configure new ones.";
  await expect.element(listeners.getByText("Read-only", { exact: true })).toBeVisible();
  await expect.element(listeners.getByText(explanation)).toBeVisible();
  await expect.element(listeners).toHaveAccessibleDescription(explanation);

  await expect.element(screen.getByRole("button", { name: "Add listener" })).toBeDisabled();
  await screen.getByRole("button", { name: /Registered work/ }).click();
  await screen.getByRole("button", { name: "src/demo.ts changed" }).click();
  expect(openSource).toHaveBeenCalledExactlyOnceWith(subscriptionId, event);
  await expect.element(screen.getByRole("button", { name: "Pause listener" })).toBeDisabled();
  expect(api.dispatch).not.toHaveBeenCalled();
  const frame = screen.getByTestId("monitor-frame").element();
  expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth);
});

it("cancels a previous Host read and shows unavailable status rather than reusing its receipt", async () => {
  const previous = ports();
  const next = ports();
  let finish: ((value: WorkspaceFileWatchStatusResponse) => void) | undefined;
  previous.status.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  next.status.mockRejectedValue(new Error("old Host without the status method"));
  const subscriptions = [fixtureSubscription()];
  await using screen = await render(
    fixtureView({ ports: previous, subscriptions }, { hostKey: "previous" }),
    { router: false },
  );
  await screen.getByRole("button", { name: /Registered work/ }).click();
  await expect.poll(() => Boolean(finish)).toBe(true);
  await screen.rerender(fixtureView({ ports: next, subscriptions }, { hostKey: "next" }));
  expect(previous.status.mock.calls[0]?.[1].aborted).toBe(true);
  await screen.getByRole("button", { name: /Registered work/ }).click();
  finish?.({
    state: "watching",
    subscriptionVersion: EntityVersion.make(2),
    failure: null,
    coverage: null,
    mount: "recursive",
  });
  await expect.element(screen.getByText("Listener status unavailable")).toBeVisible();
  await expect.element(screen.getByText("Listener installed")).not.toBeInTheDocument();
});

it("labels the read-only check and lands keyboard focus inside a Chinese narrow editor", async () => {
  await page.viewport(344, 780);
  await using screen = await render(fixtureView({}, { locale: "zh" }), { router: false });
  await expect.element(screen.getByRole("heading", { name: "文件监听" })).toBeVisible();
  (screen.getByRole("button", { name: "添加监听" }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  const projectSelect = screen.getByRole("combobox", { name: "已登记项目" });
  await expect.element(projectSelect).toBeVisible();
  expect(document.activeElement).toBe(projectSelect.element());
  await expect.element(screen.getByText("只读验证，不启动监听")).toBeVisible();
  const frame = screen.getByTestId("monitor-frame").element();
  expect(frame.scrollWidth).toBeLessThanOrEqual(frame.clientWidth);
});

it("opens a projected source from the overview and leaves missing CPU unknown", async () => {
  const openSource = vi.fn(() => true);
  await using screen = await render(
    fixtureView({ subscriptions: [fixtureSubscription()], openSource }),
  );
  await screen.getByText("Source details").click();
  await screen.getByRole("button", { name: /Workspace files ·/ }).click();
  expect(openSource).toHaveBeenCalledWith(subscriptionId);
  await screen.getByText("Host details").click();
  await expect.element(screen.getByText("No measured Host sample available.")).toBeVisible();
});
