import { GTProvider, initializeGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  HostResourcePanel,
  HostResourcePanelView,
} from "~/domains/settings/sections/HostResourcePanel";
import type { HostResourcePanelModel } from "~/domains/settings/connected/diagnosticsProjection";
import { render } from "../../render";
import "~/ui/tokens.css";

const mounts = vi.hoisted(() => ({ live: 0, canReadDiagnostics: true }));

vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => mounts.canReadDiagnostics,
}));

vi.mock("~/rpc/environmentQuery", async () => {
  const React = await import("react");
  return {
    useEnvironmentQuery: (atom: { label: string } | null) => {
      const label = atom?.label;
      React.useEffect(() => {
        if (!label) return;
        mounts.live += 1;
        return () => {
          mounts.live -= 1;
        };
      }, [label]);
      return {
        data: null,
        dataUpdatedAt: 0,
        error: null,
        failure: null,
        isPending: false,
        isSuccess: true,
        refresh: () => undefined,
      };
    },
  } as never;
});

vi.mock(
  "~/environments/server",
  () =>
    ({
      serverEnvironment: {
        resourceTelemetryHistory: () => ({ label: "history" }),
        processResourceHistory: () => ({ label: "process-history" }),
        processDiagnostics: () => ({ label: "processes" }),
        retryResourceTelemetry: { label: "retry" },
        signalProcess: { label: "signal" },
      },
    }) as never,
);

vi.mock("~/environments/exodus", async (original) => ({
  ...(await original<typeof import("~/environments/exodus")>()),
  exodusStreams: {
    physicalResourceSnapshotQuery: () => ({ label: "admission-snapshot" }),
  },
}));

vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => async () => ({
    _tag: "Success",
    value: { signaled: true, message: { _tag: "None" } },
  }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function localized(ui: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {ui}
    </GTProvider>
  );
}

const readAtMs = Date.parse("2026-12-14T01:15:00Z");
const MiB = 1024 ** 2;
const rssHistory = {
  readAtMs,
  windowMs: 900_000,
  bucketMs: 30_000,
  buckets: [
    { startMs: readAtMs - 900_000, endMs: readAtMs - 870_000, bytes: 50 * MiB },
    { startMs: readAtMs - 90_000, endMs: readAtMs - 60_000, bytes: 100 * MiB },
    { startMs: readAtMs - 60_000, endMs: readAtMs - 30_000, bytes: null },
    { startMs: readAtMs - 30_000, endMs: readAtMs, bytes: 200 * MiB },
  ],
} as const;

const model: HostResourcePanelModel = {
  historyState: "ready",
  historySource: "tracked-processes",
  cpuSeries: [0, 8],
  rssHistory,
  processState: "ready",
  processes: [
    {
      pid: 77,
      startTimeMs: 5,
      command: "worker-a",
      cpuPercent: 0,
      rssBytes: 1024,
      depth: 1,
      signalable: true,
    },
  ],
  botShareState: "unknown",
  queueState: "ready",
  queue: [
    {
      id: "op-1",
      phase: "waiting",
      waitReason: "workspace_conflict",
      queuePosition: 0,
      botLabel: null,
    },
  ],
  alertState: "ready",
  alerts: [
    {
      id: "n1",
      kind: "oom",
      summary: "worker oom",
      occurredAtLabel: "2026-12-04T01:02:03.000Z",
    },
  ],
};

describe("host resource panel", () => {
  it("renders the telemetry curve and confirms before signaling a process", async () => {
    const onConfirmSignal = vi.fn();
    await using screen = await render(
      localized(
        <HostResourcePanelView
          model={model}
          onConfirmSignal={onConfirmSignal}
          onRetry={() => undefined}
        />,
      ),
    );

    await expect.element(screen.getByRole("img", { name: "CPU history" })).toBeVisible();
    await expect
      .element(screen.getByRole("img", { name: "Peak resident memory history" }))
      .toBeVisible();
    await expect
      .element(screen.getByText("Tracked Exodus processes only, not the whole host."))
      .toBeVisible();
    await expect.element(page.getByText("Bot CPU and memory share is unknown")).toBeVisible();
    await expect.element(page.getByText("Out of memory")).toBeVisible();

    await screen.getByRole("button", { name: "Interrupt" }).click();
    await expect.element(page.getByText("Interrupt process 77?")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();
    expect(onConfirmSignal).not.toHaveBeenCalled();

    await screen.getByRole("button", { name: "Interrupt" }).click();
    await page.getByRole("button", { name: "Send SIGINT" }).click();
    expect(onConfirmSignal).toHaveBeenCalledTimes(1);
    expect(onConfirmSignal).toHaveBeenCalledWith(
      expect.objectContaining({ pid: 77, command: "worker-a" }),
    );
  });

  it("labels the backend-only fallback without implying Bot attribution", async () => {
    await using screen = await render(
      localized(<HostResourcePanelView model={{ ...model, historySource: "backend-processes" }} />),
    );
    await expect
      .element(screen.getByText("Backend processes only, not the whole host."))
      .toBeVisible();
    await expect.element(screen.getByText("Bot CPU and memory share is unknown")).toBeVisible();
  });

  it("labels measured Pi roots separately without inventing first-sample CPU", async () => {
    await using screen = await render(
      localized(
        <HostResourcePanelView
          model={{
            ...model,
            botShareState: "local-roots",
            localPiRoots: [{ botLabel: "Ada", pid: 883, cpuPercent: null, rssBytes: 1024 }],
          }}
        />,
      ),
    );
    await expect.element(screen.getByText("Local Pi root processes")).toBeVisible();
    await expect.element(screen.getByText("Ada")).toBeVisible();
    await expect.element(screen.getByText("PID 883")).toBeVisible();
    await expect.element(screen.getByText("RSS 1.00 KB")).toBeVisible();
    await expect.element(screen.getByText("CPU —")).toBeVisible();
    await expect.element(screen.getByText("CPU 0.0%")).not.toBeInTheDocument();
    await expect
      .element(screen.getByText("Bot CPU and memory share is unknown"))
      .not.toBeInTheDocument();
  });

  it("shows a rejected interrupt after the confirmation dialog closes", async () => {
    const rejected = "The process has already exited.";
    function RejectingProcess() {
      const [error, setError] = useState<string | null>(null);
      return (
        <HostResourcePanelView
          model={model}
          signalError={error}
          onConfirmSignal={() => queueMicrotask(() => setError(rejected))}
        />
      );
    }
    await using screen = await render(localized(<RejectingProcess />));

    await screen.getByRole("button", { name: "Interrupt" }).click();
    await page.getByRole("button", { name: "Send SIGINT" }).click();
    await expect.element(page.getByRole("alertdialog")).not.toBeInTheDocument();
    await expect.element(screen.getByRole("alert")).toHaveTextContent(rejected);
  });

  it("draws bucket gaps, supports keyboard inspection and shows a newly read history", async () => {
    function Fixture() {
      const [current, setCurrent] = useState(rssHistory as HostResourcePanelModel["rssHistory"]);
      return (
        <>
          <button
            onClick={() =>
              setCurrent({
                ...rssHistory,
                readAtMs: readAtMs + 30_000,
                buckets: [
                  ...rssHistory.buckets,
                  { startMs: readAtMs, endMs: readAtMs + 30_000, bytes: 250 * MiB },
                ],
              })
            }
          >
            Refresh history fixture
          </button>
          <HostResourcePanelView model={{ ...model, rssHistory: current }} />
        </>
      );
    }
    await using screen = await render(localized(<Fixture />));
    const chart = screen.container.querySelector("[data-slot='host-rss-history']")!;
    const peak = () => chart.querySelector("[data-slot='rss-peak']")!.textContent;
    const series = () => Array.from(chart.querySelectorAll("[data-rss-segment]"));
    expect(peak()).toBe("200");
    expect(series()).toHaveLength(3);
    expect(chart.querySelectorAll("[data-rss-gap]")).toHaveLength(2);

    const slider = screen.getByRole("slider", { name: "Inspect memory samples" });
    (chart.querySelector("input") as HTMLInputElement).focus();
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(slider)
      .toHaveAttribute("aria-valuetext", "01:14:00–01:14:30 UTC: No sample");
    await userEvent.keyboard("{ArrowLeft}");
    await expect
      .element(slider)
      .toHaveAttribute("aria-valuetext", "01:13:30–01:14:00 UTC: 100 MiB");

    await screen.getByRole("button", { name: "5 min" }).click();
    expect(series()).toHaveLength(2);
    const originalPaths = series().map((node) => node.innerHTML);
    expect(peak()).toBe("200");
    await screen.getByRole("button", { name: "Refresh history fixture" }).click();
    expect(peak()).toBe("250");
    expect(series().map((node) => node.innerHTML)).not.toEqual(originalPaths);
    await expect.element(screen.getByText("History read at 01:15:30 UTC")).toBeVisible();
  });

  it("does not request diagnostics or expose samples on a connection without diagnostics access", async () => {
    mounts.canReadDiagnostics = false;
    try {
      await using screen = await render(
        localized(
          <HostResourcePanel
            environmentId={EnvironmentId.make("env-1")}
            botNames={new Map()}
            runBotIds={new Map()}
          />,
        ),
        { router: false },
      );
      await screen.getByRole("button", { name: "Open host resources" }).click();
      await expect
        .element(screen.getByText("A connected session with diagnostics access is required."))
        .toBeVisible();
      expect(mounts.live).toBe(0);
      expect(screen.container.querySelector("[data-slot='host-resource-live']")).toBeNull();
    } finally {
      mounts.canReadDiagnostics = true;
    }
  });

  it("releases telemetry subscriptions when the panel closes", async () => {
    mounts.live = 0;
    await using screen = await render(
      localized(
        <HostResourcePanel
          environmentId={EnvironmentId.make("env-1")}
          botNames={new Map()}
          runBotIds={new Map()}
        />,
      ),
      { router: false },
    );

    expect(screen.container.querySelector("[data-slot='host-resource-live']")).toBeNull();
    expect(mounts.live).toBe(0);

    await screen.getByRole("button", { name: "Open host resources" }).click();
    await expect.element(screen.getByText("Telemetry history is unknown")).toBeVisible();
    expect(mounts.live).toBe(3);
    await expect
      .element(screen.getByText("The process list is sampled only when you request it."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Read processes" }).click();
    expect(mounts.live).toBe(4);

    await screen.getByRole("button", { name: "Close host resources" }).click();
    expect(screen.container.querySelector("[data-slot='host-resource-live']")).toBeNull();
    expect(mounts.live).toBe(0);
  });
});
