import { RegistryContext } from "@effect/atom-react";
import { emptyObservationProjectionState } from "@exodus/client-runtime/observation";
import {
  AutomationGrant,
  type AutomationGrant as AutomationGrantValue,
} from "@exodus/contracts/automation";
import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@exodus/contracts/host";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import * as Schema from "effect/Schema";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AdmissionSettingsPanel } from "~/domains/environment/resources/AdmissionSettingsPanel";
import { useHostBudgetControls } from "~/domains/settings/hostBudgetControls";
import { UsageSettingsSection } from "~/domains/settings/UsageSettingsSection";
import type { UsageSettingsData } from "~/domains/settings/settingsTypes";
import { act, render, type Screen } from "../../../render";

const botId = "bot-ada";
const grantId = "grant-ada";
const decodeGrant = Schema.decodeUnknownSync(AutomationGrant);

const controls = vi.hoisted(() => ({
  grants: {} as Record<string, AutomationGrantValue>,
  grantsAtom: null as unknown,
  commands: [] as Array<{ readonly expectedVersion: unknown; readonly maxCostUnits: unknown }>,
  failNext: false,
  afterFailure: null as null | (() => void),
  savedSettings: [] as unknown[],
  settingsWritable: true,
}));

vi.mock("~/environments/access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/access")>();
  return { ...actual, useEnvironmentScope: () => controls.settingsWritable };
});

vi.mock("~/rpc/atomHooks", async (original) => ({
  ...(await original<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => async (value: unknown) => {
    controls.savedSettings.push(value);
    return { _tag: "Success" as const, value: {} };
  },
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  const { Atom } = await import("effect/reactivity");
  const { useAtomValue } = await import("@effect/atom-react");
  const grantsAtom = Atom.writable(
    () => controls.grants,
    (ctx, next: Record<string, AutomationGrantValue>) => {
      controls.grants = next;
      ctx.setSelf(next);
    },
  );
  controls.grantsAtom = grantsAtom;
  return {
    ...actual,
    useExodusObservationProjection: () => {
      const automationGrants = useAtomValue(grantsAtom);
      return {
        status: "ready" as const,
        error: null,
        state: { ...emptyObservationProjectionState, automationGrants },
      };
    },
  };
});

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function grant(revision: number, maxCostUnits: number): AutomationGrantValue {
  return decodeGrant({
    grantId,
    botId,
    projectId: null,
    ceiling: {
      schemaVersion: 1,
      sourceSelectors: [{ ownerKind: "user_private" }],
      triggers: ["webhook"],
      allowedActions: [
        {
          schemaVersion: 1,
          executorKind: "bot_worker",
          toolIds: [],
          audience: { kind: "user_private" },
        },
      ],
      allowedToolIds: [],
      runtimeCeiling: { maxRuntimeMode: "approval-required", allowNetwork: false },
      allowedAudiences: [{ kind: "user_private" }],
      minIntervalMs: 0,
      quotaWindowMs: 3_600_000,
      maxRunsPerWindow: 1,
      maxCostUnitsPerWindow: maxCostUnits,
      maxConcurrency: 1,
      maxDepth: 0,
      maxFanOut: 1,
      allowWebhook: false,
      allowOfflineCatchup: false,
    },
    revision,
    revokedAt: null,
    commandRequestId: "grant-command",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  });
}

const usageShell: UsageSettingsData = {
  windowDays: 90,
  completeness: "unavailable",
  totalTokens: null,
  estimatedCostUsd: null,
  totalRecords: null,
  totalSessions: null,
  byModel: [],
  byProvider: [],
  byBot: [],
  byRun: [],
  byAttempt: [],
  trend: [],
  providerQuotas: [],
  pricing: { status: "unknown", source: null, fetchedAt: null, knownModels: null },
  botAttributionAvailable: false,
  attributionStatus: "idle",
};

function BudgetHost({
  environmentId,
  settings,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: ServerSettings | null;
}) {
  const [error, setError] = useState("");
  const host = useHostBudgetControls({
    environmentId,
    settings,
    bots: { [botId]: { botId, name: "Ada" } },
    host: null,
    dispatchCommand: async (_environmentId, envelope) => {
      const command = envelope as {
        readonly expectedVersion?: unknown;
        readonly payload?: { readonly ceiling?: { readonly maxCostUnitsPerWindow?: unknown } };
      };
      controls.commands.push({
        expectedVersion: command.expectedVersion,
        maxCostUnits: command.payload?.ceiling?.maxCostUnitsPerWindow,
      });
      if (controls.failNext) {
        controls.failNext = false;
        controls.afterFailure?.();
        return { _tag: "Failure" as const };
      }
      const live = Object.values(controls.grants)[0]?.revision;
      return command.expectedVersion === live
        ? { _tag: "Success" as const }
        : { _tag: "Failure" as const };
    },
    markSaved: () => setError(""),
    markError: setError,
    setSaving: () => undefined,
  });
  return (
    <>
      <output data-slot="budget-save-error">{error}</output>
      <UsageSettingsSection usage={{ ...usageShell, budgets: host.budgets }} />
      <AdmissionSettingsPanel
        savedKey={host.admission.savedKey}
        disk={host.admission.disk}
        gpu={host.admission.gpu}
        safetyWatermarkMiB={host.admission.safetyWatermarkMiB}
        heavyMemoryEstimateMiB={host.admission.heavyMemoryEstimateMiB}
        linuxOperationLimitMiB={host.admission.linuxOperationLimitMiB}
        maxConcurrentHeavy={host.admission.maxConcurrentHeavy}
        maxQueue={host.admission.maxQueue}
        savedWatermarkBytes={host.admission.savedWatermarkBytes}
        settingsRead={host.admission.settingsRead}
        canSave={host.admission.canSave}
        onSave={host.admission.onSave}
      />
    </>
  );
}

function ceilingInput(screen: Screen): HTMLInputElement {
  const input = screen.container.querySelector(
    'input[aria-label="Automation cost ceiling for Ada"]',
  );
  if (!(input instanceof HTMLInputElement)) throw new Error("missing Automation ceiling");
  return input;
}

async function mount(environmentId: EnvironmentId) {
  const stack = new AsyncDisposableStack();
  const registry = stack.adopt(AtomRegistry.make(), (current) => current.dispose());
  controls.commands.length = 0;
  controls.savedSettings.length = 0;
  controls.settingsWritable = true;
  controls.failNext = false;
  controls.afterFailure = null;
  let screen: Screen | undefined;
  const show = async (nextEnvironmentId: EnvironmentId) => {
    const tree = (
      <RegistryContext.Provider value={registry}>
        <GTProvider locale="en" translations={{ en: {} }}>
          <BudgetHost environmentId={nextEnvironmentId} settings={DEFAULT_SERVER_SETTINGS} />
        </GTProvider>
      </RegistryContext.Provider>
    );
    if (screen) await screen.rerender(tree);
    else screen = stack.use(await render(tree, { router: false }));
  };
  await show(environmentId);
  await userEvent.click(screen!.getByText("Budgets and spending limits", { exact: true }));
  return {
    registry,
    screen: screen!,
    show,
    [Symbol.asyncDispose]: () => stack.disposeAsync(),
  };
}

describe("budget drafts follow the host they belong to", () => {
  it("follows a server ceiling that this window has not edited", async () => {
    controls.grants = { [grantId]: grant(4, 10) };
    await using fixture = await mount(EnvironmentId.make("budget-host-a"));
    expect(ceilingInput(fixture.screen).value).toBe("10");
    await act(() => {
      fixture.registry.set(
        controls.grantsAtom as Atom.Writable<Record<string, AutomationGrantValue>>,
        { [grantId]: grant(5, 1) },
      );
    });
    expect(ceilingInput(fixture.screen).value).toBe("1");
  });

  it("refuses a known-stale ceiling, then saves a new edit from the host revision", async () => {
    controls.grants = { [grantId]: grant(4, 10) };
    await using fixture = await mount(EnvironmentId.make("budget-host-edited"));
    await userEvent.fill(page.elementLocator(ceilingInput(fixture.screen)), "12");
    await act(() => {
      fixture.registry.set(
        controls.grantsAtom as Atom.Writable<Record<string, AutomationGrantValue>>,
        { [grantId]: grant(5, 1) },
      );
    });
    expect(ceilingInput(fixture.screen).value).toBe("12");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Save ceiling" }));
    await act(async () => {});
    expect(controls.commands).toEqual([]);
    expect(
      fixture.screen.container
        .querySelector("[data-host-ceiling]")
        ?.getAttribute("data-host-ceiling"),
    ).toBe("1");
    await userEvent.fill(page.elementLocator(ceilingInput(fixture.screen)), "13");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Save ceiling" }));
    await act(async () => {});
    expect(controls.commands).toEqual([]);
    await userEvent.click(fixture.screen.getByRole("button", { name: "Discard edit" }));
    expect(ceilingInput(fixture.screen).value).toBe("1");
    await userEvent.fill(page.elementLocator(ceilingInput(fixture.screen)), "7");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Save ceiling" }));
    await act(async () => {});
    expect(controls.commands).toEqual([{ expectedVersion: 5, maxCostUnits: 7 }]);
  });

  it("adopts the host ceiling after a server conflict and saves the current revision", async () => {
    controls.grants = { [grantId]: grant(4, 10) };
    await using fixture = await mount(EnvironmentId.make("budget-host-conflict"));
    controls.afterFailure = () => {
      fixture.registry.set(
        controls.grantsAtom as Atom.Writable<Record<string, AutomationGrantValue>>,
        { [grantId]: grant(5, 1) },
      );
    };
    controls.failNext = true;
    await userEvent.fill(page.elementLocator(ceilingInput(fixture.screen)), "12");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Save ceiling" }));
    await act(async () => {});
    expect(controls.commands).toEqual([{ expectedVersion: 4, maxCostUnits: 12 }]);
    expect(
      fixture.screen.container
        .querySelector("[data-host-ceiling]")
        ?.getAttribute("data-host-ceiling"),
    ).toBe("1");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Discard edit" }));
    expect(ceilingInput(fixture.screen).value).toBe("1");
    await userEvent.fill(page.elementLocator(ceilingInput(fixture.screen)), "9");
    await userEvent.click(fixture.screen.getByRole("button", { name: "Save ceiling" }));
    await act(async () => {});
    expect(controls.commands).toEqual([
      { expectedVersion: 4, maxCostUnits: 12 },
      { expectedVersion: 5, maxCostUnits: 9 },
    ]);
  });

  it("drops an unsaved admission draft when the host changes", async () => {
    controls.grants = {};
    const first = EnvironmentId.make("admission-host-a");
    const second = EnvironmentId.make("admission-host-b");
    await using fixture = await mount(first);
    const watermark = fixture.screen.getByRole("textbox", { name: "Safety watermark in MiB" });
    const heavy = fixture.screen.getByRole("textbox", { name: "Heavy concurrency slots" });
    const queue = fixture.screen.getByRole("textbox", { name: "Admission queue limit" });
    expect((watermark.element() as HTMLInputElement).value).toBe("2048");
    await userEvent.fill(watermark, "512");
    await userEvent.fill(heavy, "3");
    await userEvent.fill(queue, "8");
    await userEvent.fill(
      fixture.screen.getByRole("textbox", { name: "Estimated memory per heavy task in MiB" }),
      "512",
    );
    await userEvent.fill(
      fixture.screen.getByRole("textbox", { name: "Linux limit per heavy task in MiB" }),
      "2048",
    );
    await fixture.show(second);
    const valueOf = (name: string) =>
      (fixture.screen.getByRole("textbox", { name }).element() as HTMLInputElement).value;
    expect(valueOf("Safety watermark in MiB")).toBe("2048");
    expect(valueOf("Heavy concurrency slots")).toBe("1");
    expect(valueOf("Admission queue limit")).toBe("32");
    expect(valueOf("Estimated memory per heavy task in MiB")).toBe("1024");
    expect(valueOf("Linux limit per heavy task in MiB")).toBe("1024");
  });
  it("validates both admission memory values and saves only the complete authorized patch", async () => {
    controls.grants = {};
    const host = EnvironmentId.make("admission-memory-host");
    await using fixture = await mount(host);
    const estimate = fixture.screen.getByRole("textbox", {
      name: "Estimated memory per heavy task in MiB",
    });
    const limit = fixture.screen.getByRole("textbox", {
      name: "Linux limit per heavy task in MiB",
    });
    const save = fixture.screen.getByRole("button", { name: "Save admission", exact: true });
    await userEvent.fill(estimate, "255");
    await userEvent.fill(limit, "1.5");
    await userEvent.click(save);
    expect(estimate.element().getAttribute("aria-invalid")).toBe("true");
    expect(limit.element().getAttribute("aria-invalid")).toBe("true");
    expect(controls.savedSettings).toEqual([]);
    await userEvent.fill(estimate, "256");
    await userEvent.fill(limit, "65536");
    await userEvent.click(save);
    await act(async () => {});
    expect(controls.savedSettings).toEqual([
      {
        environmentId: host,
        input: {
          patch: {
            resourceAdmission: {
              safetyWatermarkBytes: 2048 * 1024 * 1024,
              maxConcurrentHeavy: 1,
              maxQueue: 32,
              heavyMemoryEstimateBytes: 256 * 1024 * 1024,
              linuxOperationLimitBytes: 65536 * 1024 * 1024,
            },
          },
        },
      },
    ]);
    controls.settingsWritable = false;
    await fixture.show(host);
    await expect.element(estimate).toBeDisabled();
    await expect.element(limit).toBeDisabled();
    await expect.element(save).toBeDisabled();
  });
});
