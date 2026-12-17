import { RegistryContext } from "@effect/atom-react";
import { AuthDiagnosticsReadScope, AuthOrchestrationReadScope } from "@exodus/contracts/access";
import type { HostResourcesSnapshot } from "@exodus/contracts/host";
import {
  EntityVersion,
  EnvironmentId,
  ObservationSubscriptionId,
  ProjectId,
} from "@exodus/contracts/protocol/identity";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import { emptyDomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { AtomRegistry } from "effect/reactivity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { ConnectedSettingsOverlay } from "~/domains/settings/connected/ConnectedSettingsOverlay";
import { contrastRatio, parseRgbString, rgbToHex } from "~/ui/color-picker/colorMath";
import { resolveExodusThemeAttributes, type ExodusThemeId } from "~/ui/theme";
import "~/index.css";

import { render } from "../../../../render";

const studio = EnvironmentId.make("trend-first-host");
const fallbackHost = EnvironmentId.make("trend-second-host");
const restricted = EnvironmentId.make("trend-restricted-host");
const emptyHost = EnvironmentId.make("trend-empty-host");
const projectId = ProjectId.make("trend-example");
const watchId = ObservationSubscriptionId.make("trend-watch");
const revisionAt = "2026-12-14T07:10:00.000Z";
const end = Date.parse(revisionAt);
const windowMs = 15 * 60_000;
const bucketMs = 30_000;
const GiB = 1024 ** 3;
const watched = {
  subscriptionId: watchId,
  sourceKind: "builtin.workspace-files",
  projectId,
  ownerKind: "project",
  ownerId: projectId,
  exclusiveBotId: null,
  targetKey: JSON.stringify({ projectId, directory: "/demo/exodus/apps" }),
  filterDigest: "{}",
  credentialScopeKey: projectId,
  schedule: null,
  nextDueAt: null,
  status: "active",
  version: EntityVersion.make(1),
  createdAt: revisionAt,
  updatedAt: revisionAt,
};

const recordedRss = [
  1.52,
  1.63,
  1.86,
  2.12,
  2.35,
  2.18,
  2.22,
  null,
  null,
  2.51,
  2.63,
  2.88,
  3.14,
  4.01,
  3.51,
  3.33,
  3.5,
  3.42,
  3.77,
  4.31,
  4.72,
  4.2,
  3.91,
  3.62,
  3.41,
  3.6,
  4.09,
  3.93,
  3.55,
  3.74,
] as const;

const recordedCpu = [
  12.1, 11.7, 14.8, 16.1, 13.6, 18.9, 17.4, 0, 0, 19.1, 22.6, 18.8, 26.8, 29.4, 24.8, 20.2, 18.3,
  19.9, 22.8, 37.8, 41.2, 33.6, 26.3, 22.7, 21.7, 24.5, 32.4, 30.7, 27.6, 37.2,
];
const controls = vi.hoisted(() => ({
  reads: [] as { readonly method: "tracked" | "backend"; readonly environmentId: string }[],
  unexpected: [] as string[],
  writes: [] as unknown[],
  change: 0,
}));
function resetControls() {
  controls.reads.length = 0;
  controls.unexpected.length = 0;
  controls.writes.length = 0;
  controls.change = 0;
}

function label(id: EnvironmentId) {
  if (id === studio) return "Exodus Studio · fixture";
  if (id === fallbackHost) return "Exodus Lab · fixture";
  if (id === emptyHost) return "Exodus Empty · fixture";
  return "Restricted · fixture";
}
function environment(environmentId: EnvironmentId | null) {
  return environmentId === null
    ? null
    : {
        environmentId,
        label: label(environmentId),
        displayUrl: null,
        relayManaged: false,
        connection: { phase: "connected" },
        serverConfig: {
          observability: { logsDirectoryPath: null },
          environment: {
            label: label(environmentId),
            serverVersion: "0.1.0",
            platform: { os: "linux", arch: "x64" },
          },
        },
      };
}

function hostResourceSample(id: EnvironmentId): HostResourcesSnapshot {
  return {
    epoch: "trend-proof",
    revision: 1,
    sampledAt: end - 450,
    freshness: { status: "stale", maxStalenessMs: 6000 },
    measurementScope: {
      containment: "host_only",
      cgroupPath: null,
      memoryDomain: "host_mem_available",
    },
    provenance: {
      cpuUtilization: "os_sysinfo",
      cpuCount: "os_sysinfo",
      availableMemoryBytes: "proc_meminfo",
      totalMemoryBytes: "proc_meminfo",
      cgroupHeadroom: "unknown",
    },
    cpuUtilization: 0.128,
    cpuCount: 8,
    availableMemoryBytes: Math.round(6.53 * GiB),
    totalMemoryBytes: 16 * GiB,
    ...(id === studio ? { gpuAvailableBytes: 3 * GiB, gpuProvenance: "nvidia_smi" } : {}),
  };
}

function history(awaitedBy: EnvironmentId, method: "tracked" | "backend") {
  controls.reads.push({ method, environmentId: awaitedBy });
  const isTracked = awaitedBy === studio && method === "tracked";
  const isBackend = awaitedBy === fallbackHost && method === "backend";
  const buckets = recordedRss.map((value, index, values) => {
    const isLatest = index === values.length - 1;
    const amount = isTracked
      ? isLatest
        ? 3.74 + controls.change
        : value
      : isBackend && index >= 20
        ? 2
        : null;
    const start = end - windowMs + index * bucketMs;
    return {
      startedAt: DateTime.makeUnsafe(start),
      endedAt: DateTime.makeUnsafe(start + bucketMs),
      sampleCount: amount === null ? 0 : 5,
      avgCpuPercent: amount === null ? 0 : isBackend && isLatest ? 0 : (recordedCpu[index] ?? 0),
      maxRssBytes: amount === null ? 0 : Math.round(amount * GiB),
    };
  });
  return {
    readAt: DateTime.makeUnsafe(end),
    windowMs,
    bucketMs,
    retainedSampleCount: buckets.reduce((sum, b) => sum + b.sampleCount, 0),
    buckets,
    error: Option.none(),
    health: { native: { status: "running" } },
  };
}

vi.mock("~/environments/environments", async (original) => ({
  ...(await original<typeof import("~/environments/environments")>()),
  useEnvironments: () => ({
    environments: [
      environment(studio),
      environment(fallbackHost),
      environment(emptyHost),
      environment(restricted),
    ],
  }),
  useEnvironment: (id: EnvironmentId | null) => environment(id),
  usePrimaryEnvironmentId: () => studio,
  readPrimaryEnvironmentId: () => studio,
  useEnvironmentProviders: () => new Map(),
}));
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: (id: EnvironmentId | null, scope: string) =>
    id !== null &&
    (scope === AuthOrchestrationReadScope ||
      (scope === AuthDiagnosticsReadScope && id !== restricted)),
  readEnvironmentScope: (id: EnvironmentId | null, scope: string) =>
    id !== null &&
    (scope === AuthOrchestrationReadScope ||
      (scope === AuthDiagnosticsReadScope && id !== restricted)),
}));
vi.mock("~/environments/entities", async (original) => ({
  ...(await original<typeof import("~/environments/entities")>()),
  useProjects: () =>
    [studio, fallbackHost, emptyHost, restricted].map((environmentId) => ({
      environmentId,
      id: projectId,
      title: "Exodus workspace",
      workspaceRoot: "/demo/exodus",
    })),
}));
vi.mock("~/domains/environment/observation/observationQueries", async (original) => ({
  ...(await original<typeof import("~/domains/environment/observation/observationQueries")>()),
  useObservationSourceCatalog: () => ({
    status: "ready",
    sources: [{ kind: "builtin.workspace-files" }],
  }),
}));
vi.mock("~/environments/exodus", async (original) => {
  const real = await original<typeof import("~/environments/exodus")>();
  return {
    ...real,
    exodusStreams: {
      ...real.exodusStreams,
      physicalResourceSnapshotQuery: () => {
        controls.unexpected.push("admission-snapshot");
        throw Error("Unexpected admission read");
      },
      physicalResource: () => {
        controls.unexpected.push("admission-subscribe");
        throw Error("Unexpected admission subscription");
      },
    },
    useExodusDomainProjection: () => ({
      status: "ready",
      state: emptyDomainProjectionState,
      error: null,
    }),
    useExodusObservationProjection: () => ({
      status: "ready",
      state: { ...emptyObservationProjectionState, subscriptions: { [watchId]: watched } },
      error: null,
    }),
    useExodusDispatchCommand:
      () =>
      (...args: unknown[]) => {
        controls.writes.push(args);
        throw Error("Unexpected write");
      },
  };
});
vi.mock("~/environments/server", async (original) => {
  const real = await original<typeof import("~/environments/server")>();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const { DEFAULT_SERVER_SETTINGS } = await import("@exodus/contracts/host");
  const settings = Atom.make(DEFAULT_SERVER_SETTINGS);
  const sample = Atom.family((id: EnvironmentId) =>
    Atom.make(() => AsyncResult.success(hostResourceSample(id))),
  );
  const telemetry = Atom.family((id: EnvironmentId) =>
    Atom.make(() => AsyncResult.success(history(id, "tracked"))),
  );
  const backend = Atom.family((id: EnvironmentId) =>
    Atom.make(() => AsyncResult.success(history(id, "backend"))),
  );
  return {
    ...real,
    serverEnvironment: {
      ...real.serverEnvironment,
      settingsValueAtom: () => settings,
      hostResources: ({ environmentId }: { environmentId: EnvironmentId }) => sample(environmentId),
      resourceTelemetryHistory: ({ environmentId }: { environmentId: EnvironmentId }) =>
        telemetry(environmentId),
      processResourceHistory: ({ environmentId }: { environmentId: EnvironmentId }) =>
        backend(environmentId),
      processDiagnostics: () => {
        controls.unexpected.push("process-diagnostics");
        throw Error("Unexpected active sample");
      },
      resourceTelemetry: () => {
        controls.unexpected.push("telemetry-subscribe");
        throw Error("Unexpected live sampling");
      },
    },
  };
});
vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: (command: { label: string }) => async () => {
    if (command.label === "environment-data:account:get-google-profile")
      return {
        _tag: "Success",
        value: { signedIn: false, configured: false, clientIdConfigured: false },
      };
    if (/retry-resource-telemetry|signal-process/.test(command.label))
      controls.unexpected.push(command.label);
    return { _tag: "Failure" };
  },
}));

function view(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  theme: ExodusThemeId = "ember",
) {
  return (
    <RegistryContext.Provider value={registry}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <div
          {...resolveExodusThemeAttributes(theme)}
          data-testid="trend-settings-shell"
          style={{
            display: "flex",
            flexDirection: "column",
            width: "100%",
            height: "100dvh",
            background: "var(--ex-canvas)",
            color: "var(--ex-text)",
          }}
        >
          <ConnectedSettingsOverlay
            environmentId={environmentId}
            defaultSection="observation"
            onClose={() => {}}
          />
        </div>
      </GTProvider>
    </RegistryContext.Provider>
  );
}

it("reads retained resource history on the actual monitoring page without subscribing or crossing Hosts", async () => {
  await page.viewport(1120, 940);
  resetControls();
  const registry = AtomRegistry.make();
  try {
    await using screen = await render(view(registry, studio), { router: false });
    const card = screen.getByRole("region", { name: "Process resource history", exact: true });
    await expect.element(card.getByText("Tracked Exodus processes · not host-wide")).toBeVisible();
    const settings = screen.getByRole("region", {
      name: "Local workspace monitoring",
      exact: true,
    });
    const details = settings
      .element()
      .querySelector<HTMLDetailsElement>('[data-slot="local-watch-host-details"]')!;
    const hostSummary = details.querySelector("summary")!;
    const fileHeading = settings.getByRole("heading", { name: "File listeners", exact: true });
    await expect
      .element(settings.getByText("Exodus Studio · fixture", { exact: true }))
      .toBeVisible();
    expect(
      hostSummary.compareDocumentPosition(card.element()) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      card.element().compareDocumentPosition(fileHeading.element()) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(details.open).toBe(false);
    await expect
      .element(settings.getByText("Measurement scope", { exact: true }))
      .not.toBeVisible();
    (hostSummary as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(settings.getByText("Measurement scope", { exact: true })).toBeVisible();
    await expect.element(settings.getByText("Stale", { exact: false }).first()).toBeVisible();
    expect(controls.reads).toHaveLength(1);
    (hostSummary as HTMLElement).focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(settings.getByText("Measurement scope", { exact: true }))
      .not.toBeVisible();
    await expect.element(settings.getByText("Read-only", { exact: true })).toBeVisible();
    await expect
      .element(settings.getByRole("button", { name: "Add listener", exact: true }))
      .toBeDisabled();

    const rss = card.getByRole("img", { name: "Retained process memory trend" });
    await expect.element(rss).toBeVisible();
    expectTrendPaint(card.element(), rss.element(), "16px");
    await expect.element(card.getByText("3.74", { exact: true })).toBeVisible();
    expect(rss.element().querySelectorAll("[data-host-trend-segment]").length).toBe(2);
    expect(rss.element().querySelectorAll("[data-host-trend-gap]").length).toBe(1);
    expect(controls.reads).toEqual([{ method: "tracked", environmentId: studio }]);

    const slider = card.getByRole("slider", { name: "Process RSS peak" });
    (slider.element() as HTMLInputElement).focus();
    await userEvent.keyboard("{Home}");
    expect(slider.element().getAttribute("aria-valuetext")).toContain("1.52 GiB");
    await userEvent.keyboard("{ArrowRight}".repeat(7));
    expect(slider.element().getAttribute("aria-valuetext")).toContain("No sample");
    (slider.element() as HTMLInputElement).blur();
    await expect.element(card.getByText("3.74", { exact: true })).toBeVisible();
    const trendDetails = card
      .element()
      .querySelector<HTMLDetailsElement>('[data-slot="host-trend-details"]')!;
    expect(trendDetails.open).toBe(false);
    await expect.element(card.getByText("Window peak", { exact: true })).not.toBeVisible();
    await page.elementLocator(trendDetails.querySelector("summary")!).click();
    await expect.element(card.getByText("Window peak", { exact: true })).toBeVisible();
    await expect.element(card.getByText("4.72 GiB", { exact: true })).toBeVisible();
    expect(controls.reads).toHaveLength(1);
    await page.elementLocator(trendDetails.querySelector("summary")!).click();

    const cpu = card.getByRole("button", { name: "CPU", exact: true });
    await userEvent.click(cpu);
    await expect
      .element(card.getByRole("img", { name: "Retained process CPU trend" }))
      .toBeVisible();
    await expect.element(card.getByText("37.2", { exact: true })).toBeVisible();
    await userEvent.click(card.getByRole("button", { name: "GPU", exact: true }));
    await expect.element(card.getByText("GPU history is not available")).toBeVisible();
    await expect.element(card.getByText(/3 GiB/)).toBeVisible();
    await expect.element(card.getByRole("img")).not.toBeInTheDocument();
    await expect
      .element(card.getByRole("button", { name: "Refresh history" }))
      .not.toBeInTheDocument();
    expect(controls.reads).toHaveLength(1);

    await userEvent.click(card.getByRole("button", { name: "Memory", exact: true }));
    controls.change = 1;
    await userEvent.click(card.getByRole("button", { name: "Refresh history", exact: true }));
    await expect.element(card.getByText("4.74", { exact: true })).toBeVisible();
    expect(controls.reads).toEqual([
      { method: "tracked", environmentId: studio },
      { method: "tracked", environmentId: studio },
    ]);

    await screen.rerender(view(registry, fallbackHost));
    await expect.element(card.getByText("Backend processes · not host-wide")).toBeVisible();
    await expect.element(card.getByText("4.74", { exact: true })).not.toBeInTheDocument();
    await userEvent.click(cpu);
    await expect
      .element(card.getByRole("img", { name: "Retained process CPU trend" }))
      .toBeVisible();
    await expect.element(card.getByText("0", { exact: true })).toBeVisible();
    expect(controls.reads.slice(2)).toEqual([
      { method: "tracked", environmentId: fallbackHost },
      { method: "backend", environmentId: fallbackHost },
    ]);

    await screen.rerender(view(registry, emptyHost));
    await expect.element(card.getByText("No telemetry samples yet", { exact: true })).toBeVisible();
    await expect.element(card.getByRole("img")).not.toBeInTheDocument();
    expect(controls.reads.slice(4)).toEqual([
      { method: "tracked", environmentId: emptyHost },
      { method: "backend", environmentId: emptyHost },
    ]);

    await screen.rerender(view(registry, restricted));
    await expect
      .element(card.getByText("This session cannot read this Host's resource history."))
      .toBeVisible();
    await expect.element(card.getByRole("img")).not.toBeInTheDocument();
    expect(controls.reads).toHaveLength(6);
    expect(controls.unexpected).toEqual([]);
    expect(controls.writes).toEqual([]);
  } finally {
    registry.dispose();
  }
});

function expectTrendPaint(card: Element, plot: Element, padding: string) {
  const surface = getComputedStyle(card);
  const stroke = getComputedStyle(plot.querySelector('[data-slot="host-trend-line"]')!);
  expect(surface.display).toBe("grid");
  expect(surface.paddingBlockStart).toBe(padding);
  expect(getComputedStyle(plot).height).toBe("84px");
  expect(stroke.fill).toBe("none");
  expect(stroke.strokeWidth).toBe("1.6px");
  expect(stroke.stroke).toBe(getComputedStyle(plot).color);
  const surfaceColor = rgbToHex(parseRgbString(surface.backgroundColor)!);
  expect(contrastRatio(rgbToHex(parseRgbString(stroke.stroke)!), surfaceColor)).toBeGreaterThan(3);
  const cadence = card.querySelector('[data-slot="host-trend-cadence"]')!;
  expect(
    contrastRatio(rgbToHex(parseRgbString(getComputedStyle(cadence).color)!), surfaceColor),
  ).toBeGreaterThan(4.5);
}

it("keeps the narrow dark chart legible and the metric controls keyboard-visible", async () => {
  await page.viewport(420, 880);
  resetControls();
  const registry = AtomRegistry.make();
  try {
    await using screen = await render(view(registry, studio, "dark"), { router: false });
    const card = screen.getByRole("region", { name: "Process resource history", exact: true });
    const plot = card.getByRole("img", { name: "Retained process memory trend" });
    await expect.element(plot).toBeVisible();
    expectTrendPaint(card.element(), plot.element(), "14px");
    expect(card.element().getBoundingClientRect().right).toBeLessThanOrEqual(420);

    const memory = card.getByRole("button", { name: "Memory", exact: true });
    const cpu = card.getByRole("button", { name: "CPU", exact: true });
    (memory.element() as HTMLButtonElement).focus();
    await userEvent.keyboard("{Tab}");
    await expect.element(cpu).toHaveFocus();
    expect(getComputedStyle(cpu.element()).outlineStyle).toBe("solid");
    expect(getComputedStyle(cpu.element()).outlineWidth).toBe("2px");
    await userEvent.keyboard("{Enter}");
    await expect.element(cpu).toHaveAttribute("aria-pressed", "true");
    await expect.element(memory).toHaveAttribute("aria-pressed", "false");
    await expect
      .element(card.getByRole("img", { name: "Retained process CPU trend" }))
      .toBeVisible();
    expect(getComputedStyle(cpu.element()).backgroundColor).toBe(
      getComputedStyle(card.element()).backgroundColor,
    );
  } finally {
    registry.dispose();
  }
});
