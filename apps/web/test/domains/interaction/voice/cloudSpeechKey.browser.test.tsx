import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider, initializeGT } from "gt-react";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import {
  CloudSpeechKeyField,
  EnvironmentSpeechSettings,
} from "~/domains/interaction/voice/environmentSpeechSettings";
import { render } from "../../../render";

const loads = vi.hoisted(() => ({
  loadCloudKeys: vi.fn(async () => {}),
  loadCloudModels: vi.fn(async () => {}),
}));
vi.mock("~/domains/interaction/voice/useSpeechCatalog", async () => {
  const { IDLE_SPEECH_CATALOG } = await import("~/domains/interaction/voice/speechCatalog");
  return {
    useSpeechCatalog: () => ({
      snapshot: {
        ...IDLE_SPEECH_CATALOG,
        phase: "ready",
        cloudModels: [{ id: "test/model", name: "Test model" }],
      },
      controller: loads,
    }),
  };
});
vi.mock("~/environments/access", () => ({ useEnvironmentScope: () => true }));

await initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

function KeyHarness(props: { readonly saved: string[] }) {
  const [configured, setConfigured] = useState(false);
  return (
    <CloudSpeechKeyField
      configured={configured}
      disabled={false}
      onSave={async (key) => {
        props.saved.push(key);
        setConfigured(true);
        return true;
      }}
      onClear={async () => {
        setConfigured(false);
        return true;
      }}
    />
  );
}

it("does not keep a saved cloud speech key in the field", async () => {
  const secret = "sk-live-secret";
  const saved: string[] = [];
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <KeyHarness saved={saved} />
    </GTProvider>,
    { router: false },
  );

  const field = screen.getByRole("textbox", { name: "Cloud speech API key" });
  await userEvent.fill(field, secret);
  await userEvent.click(screen.getByRole("button", { name: "Save key" }));

  expect(saved).toEqual([secret]);
  await expect.element(field).toHaveValue("");
  expect(screen.container.textContent ?? "").not.toContain(secret);
  expect(screen.container.textContent ?? "").toContain("Key saved");
});

function CatalogHarness() {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  return (
    <>
      <button type="button" onClick={() => setOpen((value) => !value)}>
        Toggle cloud picker
      </button>
      <EnvironmentSpeechSettings
        environmentId={EnvironmentId.make("test-environment")}
        environmentLabel="Local"
        showOpenRouterModels={open}
        openRouterModel={selected}
        onOpenRouterModel={setSelected}
      />
      <p data-testid="selected-model">{selected}</p>
    </>
  );
}

it("makes no OpenRouter catalog request from local speech settings", async () => {
  loads.loadCloudKeys.mockClear();
  loads.loadCloudModels.mockClear();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <CatalogHarness />
    </GTProvider>,
    { router: false },
  );
  const toggle = screen.getByRole("button", { name: "Toggle cloud picker" });
  await expect.poll(() => loads.loadCloudKeys.mock.calls.length).toBe(1);
  expect(loads.loadCloudModels).not.toHaveBeenCalled();
  await userEvent.click(toggle);
  await expect.poll(() => loads.loadCloudModels.mock.calls.length).toBe(1);
  await userEvent.click(screen.getByRole("combobox", { name: "OpenRouter model" }));
  await userEvent.click(screen.getByRole("option", { name: "Test model" }));
  await expect.element(screen.getByTestId("selected-model")).toHaveTextContent("test/model");
  await userEvent.click(toggle);
  await expect
    .element(screen.getByRole("combobox", { name: "OpenRouter model" }))
    .not.toBeInTheDocument();
  expect(loads.loadCloudModels).toHaveBeenCalledTimes(1);
});
