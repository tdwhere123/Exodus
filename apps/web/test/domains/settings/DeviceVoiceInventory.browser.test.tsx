import type { EnvironmentSpeechModel } from "@exodus/contracts/content";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { IDLE_SPEECH_CATALOG } from "~/domains/interaction/voice/speechCatalog";
import { GeneralSettingsSection } from "~/domains/settings/GeneralSettingsSection";
import "~/index.css";
import { render } from "../../render";

const commands = vi.hoisted(() => ({
  download: vi.fn(),
  cancel: vi.fn(),
  loadCloudKeys: vi.fn(),
}));

vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => true,
}));

function model(id: string, state: EnvironmentSpeechModel["state"] = "downloadable") {
  return {
    id,
    name: id,
    description: "",
    size: 32 * 1024 * 1024,
    languages: [id === "model-204" ? "en" : "zh"],
    accuracy: 1,
    speed: 1,
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: false,
    supportsTranslation: false,
    active: id === "chosen",
    state,
  } satisfies EnvironmentSpeechModel;
}

vi.mock("~/domains/interaction/voice/useSpeechCatalog", () => ({
  useSpeechCatalog: () => ({
    snapshot: {
      ...IDLE_SPEECH_CATALOG,
      phase: "ready",
      models: [
        model("chosen", "installed"),
        model("another-installed", "installed"),
        model("in-progress", "verifying"),
        ...Array.from({ length: 205 }, (_, i) => model(`model-${i}`)),
      ],
      download: { modelId: "in-progress", progress: 100, verifying: true },
    },
    controller: commands,
  }),
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("keeps the complete voice catalog searchable at 320px without embedding keyboard settings", async () => {
  await page.viewport(336, 692);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <div
        data-testid="device-audit-frame"
        data-exodus-shell=""
        data-exodus-theme="dark"
        data-text-scale="comfortable"
        data-slot="settings-surface"
        style={{ width: 320, height: 676, overflowY: "auto", paddingInline: 16 }}
      >
        <GeneralSettingsSection
          environmentId={EnvironmentId.make("fixture-host")}
          devices={{
            hostName: "Fixture host",
            hostAddress: "127.0.0.1",
            hostStatus: "online",
            pairedDevices: [],
            speechEnabled: true,
          }}
        />
      </div>
    </GTProvider>,
    { router: false },
  );

  const frame = screen.getByTestId("device-audit-frame");
  const size = frame.element() as HTMLElement;
  const count = () =>
    screen.container.querySelectorAll('[data-slot="speech-model-actions"]').length;
  expect(count()).toBe(3);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1);
  expect(screen.container.textContent).not.toContain("Keyboard shortcuts");
  expect(commands.download).not.toHaveBeenCalled();
  expect(commands.cancel).not.toHaveBeenCalled();

  const show = screen.getByText("Models available to download (205)", { exact: true });
  await show.click();
  await expect.poll(count).toBe(15);
  await screen.getByRole("button", { name: "Show more models" }).click();
  await expect.poll(count).toBe(27);
  const search = screen.getByRole("searchbox", { name: "Search models" });
  await search.fill("model-204 en");
  await expect.poll(count).toBe(4);
  expect(size.scrollWidth).toBeLessThanOrEqual(size.clientWidth + 1);
  expect(commands.download).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Download", exact: true }).click();
  expect(commands.download).toHaveBeenCalledExactlyOnceWith("model-204");
  const cancel = screen.getByRole("button", { name: "Cancel download" });
  await expect.element(cancel).toBeVisible();
  await cancel.click();
  expect(commands.cancel).toHaveBeenCalledExactlyOnceWith("in-progress");
  await show.click();
  await expect.poll(count).toBe(3);
});
