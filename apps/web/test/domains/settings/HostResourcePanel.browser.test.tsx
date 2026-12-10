import { GTProvider, initializeGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import {
  HostResourcePanel,
  HostResourcePanelView,
} from "~/domains/settings/sections/HostResourcePanel";
import type { HostResourcePanelModel } from "~/domains/settings/connected/diagnosticsProjection";
import { render } from "../../render";
import "~/ui/tokens.css";

const mounts = vi.hoisted(() => ({ live: 0 }));

vi.mock("~/rpc/environmentQuery", async () => {
  const React = await import("react");
  return {
    useEnvironmentQuery: () => {
      React.useEffect(() => {
        mounts.live += 1;
        return () => {
          mounts.live -= 1;
        };
      }, []);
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

vi.mock(
  "~/environments/exodus",
  () =>
    ({
      useExodusPhysicalResource: () => ({
        admission: { status: "idle", state: null, error: null },
        hostResources: { status: "idle", state: null, error: null },
        telemetry: { status: "idle", state: null, error: null },
        waitSummary: {
          status: "unknown",
          containment: "unknown",
          memoryDomain: "unknown",
          freshnessStatus: "unknown",
          availableBytes: null,
          totalBytes: null,
          limitingHeadroomBytes: null,
          cpuUtilization: null,
          cpuQuotaPercent: null,
          trackedProcessCount: 0,
        },
      }),
    }) as never,
);

vi.mock(
  "~/rpc/atomHooks",
  () =>
    ({
      useAtomCommand: () => async () => ({
        _tag: "Success",
        value: { signaled: true, message: { _tag: "None" } },
      }),
    }) as never,
);

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function localized(ui: ReactNode) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      {ui}
    </GTProvider>
  );
}

const model: HostResourcePanelModel = {
  historyState: "ready",
  historySource: "tracked-processes",
  cpuSeries: [0, 8],
  memorySeries: [1024, 2048],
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

    await screen.getByRole("button", { name: "Close host resources" }).click();
    expect(screen.container.querySelector("[data-slot='host-resource-live']")).toBeNull();
    expect(mounts.live).toBe(0);
  });
});
