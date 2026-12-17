import type { PreparedConnection } from "@exodus/client-runtime/host/connection";
import type { EnvironmentSpeechModel, EnvironmentSpeechStatus } from "@exodus/contracts/content";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { describe, expect, it } from "vite-plus/test";

import {
  SpeechCatalogController,
  environmentNeedsSpeechSetup,
  suggestedSpeechModel,
} from "~/domains/interaction/voice/speechCatalog";
import type { EnvironmentSpeechCommands } from "~/domains/interaction/voice/speechCommands";

const prepared = {
  environmentId: EnvironmentId.make("environment-1"),
} as PreparedConnection;

const readyStatus: EnvironmentSpeechStatus = {
  supported: true,
  state: "ready",
  modelId: "vox",
  model: "Vox",
  size: 100,
  supportsStreaming: false,
  supportsTranslation: false,
  acceleration: "auto",
  benchmarkTier: "cpu",
  modelUnloadTimeout: "min_15",
  gpuDevices: [],
};

function speechModel(
  patch: Partial<EnvironmentSpeechModel> & Pick<EnvironmentSpeechModel, "state">,
): EnvironmentSpeechModel {
  return {
    id: "vox",
    name: "Vox",
    description: "",
    size: 100,
    languages: ["en"],
    accuracy: 1,
    speed: 1,
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: false,
    supportsTranslation: false,
    active: false,
    ...patch,
  };
}

function commands(overrides: Partial<EnvironmentSpeechCommands> = {}): EnvironmentSpeechCommands {
  return {
    status: async () => readyStatus,
    models: async () => ({ models: [] }),
    install: async () => ({ models: [] }),
    select: async () => ({ models: [] }),
    cancel: async () => ({ models: [] }),
    remove: async () => ({ models: [] }),
    link: async () => ({ models: [] }),
    prepare: async () => undefined,
    setAcceleration: async () => readyStatus,
    setUnloadTimeout: async () => readyStatus,
    cloudKeys: async () => ({ openai: false, xai: false }),
    setCloudKey: async () => undefined,
    cloudModels: async () => ({ models: [] }),
    postProcess: async () => "",
    ...overrides,
  };
}

function controllerFor(next: EnvironmentSpeechCommands) {
  const controller = new SpeechCatalogController(() => next);
  controller.bind(prepared);
  return controller;
}

describe("speech catalog", () => {
  it("tracks download progress, then drops it when cancel returns the model as downloadable", async () => {
    let models = [speechModel({ state: "downloading", downloaded: 40, size: 100 })];
    let releaseInstall: (models: { models: readonly EnvironmentSpeechModel[] }) => void = () => {};
    const install = new Promise<{ models: readonly EnvironmentSpeechModel[] }>((resolve) => {
      releaseInstall = resolve;
    });
    const calls: string[] = [];
    const controller = controllerFor(
      commands({
        models: async () => ({ models }),
        install: () => {
          calls.push("download");
          return install;
        },
        cancel: async () => {
          calls.push("cancel");
          models = [speechModel({ state: "downloadable" })];
          return { models };
        },
      }),
    );

    const pending = controller.download("vox");
    expect(controller.getSnapshot().intent?.kind).toBe("download");
    await controller.refreshModels();
    expect(controller.getSnapshot().download).toEqual({
      modelId: "vox",
      progress: 40,
      verifying: false,
    });

    await controller.cancel("vox");
    expect(controller.getSnapshot().models[0]?.state).toBe("downloadable");
    expect(controller.getSnapshot().download).toBeNull();
    expect(calls).toEqual(["download", "cancel"]);

    releaseInstall({
      models: [speechModel({ state: "downloading", downloaded: 80, size: 100 })],
    });
    await pending;
    expect(controller.getSnapshot().intent).toBeNull();
    expect(controller.getSnapshot().models[0]?.state).toBe("downloadable");
    expect(controller.getSnapshot().download).toBeNull();
  });

  it("replaces the catalog when a model is removed or selected", async () => {
    const calls: string[] = [];
    const controller = controllerFor(
      commands({
        remove: async () => {
          calls.push("remove");
          return { models: [speechModel({ state: "downloadable" })] };
        },
        select: async () => {
          calls.push("select");
          return { models: [speechModel({ state: "installed", active: true })] };
        },
      }),
    );

    await controller.remove("vox");
    expect(controller.getSnapshot().models).toEqual([speechModel({ state: "downloadable" })]);
    await controller.select("vox");
    expect(controller.getSnapshot().models[0]).toMatchObject({ state: "installed", active: true });
    expect(calls).toEqual(["remove", "select"]);
  });

  it("keeps a cloud speech key out of the catalog after save and after a rejected save", async () => {
    const secret = "sk-live-secret";
    const saved: Array<string | null> = [];
    const controller = controllerFor(
      commands({
        setCloudKey: async (_provider, key) => {
          saved.push(key);
        },
        cloudKeys: async () => ({ openai: true, xai: false, openrouter: false }),
      }),
    );

    await expect(controller.saveCloudKey("openai", secret)).resolves.toBe(true);
    expect(saved).toEqual([secret]);
    expect(controller.getSnapshot().cloudKeys).toEqual({
      openai: true,
      xai: false,
      openrouter: false,
    });
    expect(JSON.stringify(controller.getSnapshot())).not.toContain(secret);

    const rejected = controllerFor(
      commands({
        setCloudKey: async () => {
          throw new Error(`rejected ${secret}`);
        },
      }),
    );
    await expect(rejected.saveCloudKey("openai", secret)).resolves.toBe(false);
    expect(JSON.stringify(rejected.getSnapshot())).not.toContain(secret);
    expect(rejected.getSnapshot().error).toEqual({ kind: "message", text: "rejected " });
  });

  it("suggests a recommended model for the requested language and asks for setup only when none is installed", () => {
    const english = speechModel({
      id: "en",
      state: "downloadable",
      recommended: true,
      languages: ["en"],
    });
    const mandarin = speechModel({
      id: "zh",
      state: "downloadable",
      recommended: true,
      languages: ["zh"],
    });
    expect(suggestedSpeechModel([english, mandarin], "zh")?.id).toBe("zh");
    expect(environmentNeedsSpeechSetup({ ...readyStatus, state: "missing-model" })).toBe(true);
    expect(environmentNeedsSpeechSetup({ ...readyStatus, state: "ready" })).toBe(false);
    expect(environmentNeedsSpeechSetup({ supported: false, reason: "unavailable" })).toBe(false);
  });
});

it("keeps the installed model when an earlier progress request finishes late", async () => {
  const progress = Promise.withResolvers<{ models: EnvironmentSpeechModel[] }>();
  const installed = speechModel({ state: "installed", active: true });
  const controller = controllerFor(
    commands({
      models: () => progress.promise,
      install: async () => ({ models: [installed] }),
    }),
  );
  const install = controller.download("vox");
  const poll = controller.refreshModels();
  await install;
  progress.resolve({ models: [speechModel({ state: "downloading", downloaded: 40 })] });
  await poll;
  expect(controller.getSnapshot().models).toEqual([installed]);
  expect(controller.getSnapshot().download).toBeNull();
});

it("retains a confirmed install but drops stale capabilities when the host status fails", async () => {
  const installed = speechModel({ state: "installed", active: true });
  let online = true;
  const controller = controllerFor(
    commands({
      status: async () => {
        if (!online) throw new Error("Host unavailable");
        return { ...readyStatus, state: "missing-model" };
      },
      install: async () => ({ models: [installed] }),
    }),
  );
  await controller.reload();
  online = false;
  await controller.download("vox");
  expect(controller.getSnapshot()).toMatchObject({
    models: [installed],
    status: null,
    error: { kind: "message", text: "Host unavailable" },
  });
});
