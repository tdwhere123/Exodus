import { VoiceSettingsSection } from "~/domains/interaction/voice/voiceSettings";
import { setSpeechEngine } from "~/domains/interaction/voice/speechRoute";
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
  streaming: true,
  canManage: true,
  download: vi.fn(),
  listModels: false,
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
        models: loads.listModels
          ? [
              {
                id: "vox",
                name: "Vox",
                state: "downloadable",
                recommended: true,
                size: 32 * 1024 * 1024,
                languages: ["en"],
              },
            ]
          : [],
        status: {
          supported: true,
          state: "ready",
          supportsStreaming: loads.streaming,
          supportsTranslation: !loads.streaming,
          acceleration: "cpu",
          gpuDevices: [],
          modelUnloadTimeout: "never",
        },
        cloudModels: [{ id: "test/model", name: "Test model" }],
      },
      controller: loads,
    }),
  };
});
vi.mock("~/environments/access", async (original) => ({
  ...(await original<typeof import("~/environments/access")>()),
  useEnvironmentScope: () => loads.canManage,
}));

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
        provider={open ? "openrouter" : null}
        language="auto"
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
  expect(loads.loadCloudKeys).not.toHaveBeenCalled();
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

it("shows only supported local transcription options and leaves cleanup off", async ({
  onTestFinished,
}) => {
  const change = vi.fn();
  onTestFinished(() => {
    loads.streaming = true;
    setSpeechEngine({ kind: "environment" });
  });
  const settings = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <VoiceSettingsSection
        environmentId={EnvironmentId.make("test-environment")}
        devices={{
          hostName: "Local",
          hostAddress: "localhost",
          hostStatus: "online",
          pairedDevices: [],
          speechEnabled: true,
        }}
        onChangeSpeechSettings={change}
      />
    </GTProvider>
  );
  await using screen = await render(settings(), { router: false });
  const streaming = screen.getByRole("switch", { name: "Streaming transcription" });
  const translation = screen.getByRole("switch", { name: "Translate to English" });
  expect(translation.query()).toBeNull();
  await expect
    .element(screen.getByRole("switch", { name: "Clean up with a model" }))
    .not.toBeChecked();
  await screen.getByText("Advanced transcription").click();
  await streaming.click();
  expect(change).toHaveBeenCalledWith({ speechEnabled: false });
  loads.streaming = false;
  await screen.rerender(settings());
  expect(streaming.query()).toBeNull();
  await expect.element(translation).toBeInTheDocument();
  setSpeechEngine({ kind: "cloud", provider: "openai" });
  await expect.element(translation).not.toBeInTheDocument();
  loads.streaming = true;
  await screen.rerender(settings());
  expect(streaming.query()).toBeNull();
});

it("preserves aliases and validates multiple vocabulary entries against the saved dictionary", async () => {
  const change = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <VoiceSettingsSection
        environmentId={EnvironmentId.make("test-environment")}
        devices={{
          hostName: "Local",
          hostAddress: "localhost",
          hostStatus: "online",
          pairedDevices: [],
          speechEnabled: true,
          speechCustomWords: [{ term: "Exodus", aliases: ["Ex odus"] }],
        }}
        onChangeSpeechSettings={change}
      />
    </GTProvider>,
    { router: false },
  );
  const field = screen.getByRole("textbox", { name: "Add custom word" });
  const add = screen.getByRole("button", { name: "Add", exact: true });
  await field.fill("EX ODUS");
  await expect.element(add).toBeDisabled();
  await field.fill("青禾，Alaya, Effect");
  await add.click();
  expect(change).toHaveBeenCalledWith({
    speechCustomWords: [
      { term: "Exodus", aliases: ["Ex odus"] },
      { term: "青禾", aliases: [] },
      { term: "Alaya", aliases: [] },
      { term: "Effect", aliases: [] },
    ],
  });
});

it("switches between host transcription, a single cloud provider and off without changing streaming", async ({
  onTestFinished,
}) => {
  onTestFinished(() => setSpeechEngine({ kind: "environment" }));
  const change = vi.fn();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <VoiceSettingsSection
        environmentId={EnvironmentId.make("test-environment")}
        environmentLabel="Studio"
        devices={{
          hostName: "Local",
          hostAddress: "localhost",
          hostStatus: "online",
          pairedDevices: [],
          speechEnabled: true,
        }}
        onChangeSpeechSettings={change}
      />
    </GTProvider>,
    { router: false },
  );
  const method = screen.getByRole("combobox", { name: "Transcription method" });
  await expect.element(method).toHaveTextContent("Local · Studio");
  await method.click();
  await screen.getByRole("option", { name: "OpenAI via Studio" }).click();
  await expect.element(screen.getByRole("textbox", { name: "Cloud speech API key" })).toBeVisible();
  expect(screen.getByText("Advanced transcription").query()).toBeNull();
  await method.click();
  await screen.getByRole("option", { name: "Off", exact: true }).click();
  await expect.element(method).toHaveTextContent("Off");
  expect(screen.getByRole("textbox", { name: "Cloud speech API key" }).query()).toBeNull();
  expect(screen.getByText("Custom vocabulary").query()).toBeNull();
  expect(change).not.toHaveBeenCalled();
});

it("shows the first local download with its size and respects host write permission", async ({
  onTestFinished,
}) => {
  loads.listModels = true;
  loads.canManage = false;
  onTestFinished(() => {
    loads.listModels = false;
    loads.canManage = true;
  });
  const settings = () => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <CatalogHarness />
    </GTProvider>
  );
  await using screen = await render(settings(), { router: false });
  await expect.element(screen.getByText("Vox")).toBeVisible();
  await expect.element(screen.getByText("32 MB", { exact: false })).toBeVisible();
  const download = screen.getByRole("button", { name: "Download", exact: true });
  await expect.element(download).toBeDisabled();
  loads.canManage = true;
  await screen.rerender(settings());
  await download.click();
  expect(loads.download).toHaveBeenCalledExactlyOnceWith("vox");
});
