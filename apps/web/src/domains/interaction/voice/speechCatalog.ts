import { errorDisplayMessage } from "@exodus/client-runtime/host/diagnostics";
import type {
  CloudSpeechKeys,
  CloudSpeechModel,
  CloudSpeechProvider,
  EnvironmentSpeechModel,
  EnvironmentSpeechStatus,
  SpeechAcceleration,
  SpeechModelUnloadTimeout,
} from "@exodus/contracts/content";
import type { PreparedConnection } from "@exodus/client-runtime/host/connection";

import { createEnvironmentSpeechCommands, type EnvironmentSpeechCommands } from "./speechCommands";

/** Shown by the UI in the active language. Server text is passed through as `message`. */
export const SPEECH_ACTION_FAILED = "speech-action-failed";

export type SpeechCatalogError =
  | { readonly kind: "offline" }
  | { readonly kind: "message"; readonly text: string };

export type SpeechCatalogIntent =
  | { readonly kind: "download" | "cancel" | "remove" | "select"; readonly modelId: string }
  | { readonly kind: "link" | "prepare" | "acceleration" | "unload" | "cloud-key" };

export interface SpeechDownload {
  readonly modelId: string;
  readonly progress: number | null;
  readonly verifying: boolean;
}

export interface SpeechCatalogSnapshot {
  readonly phase: "idle" | "loading" | "ready" | "failed";
  readonly models: readonly EnvironmentSpeechModel[];
  readonly status: EnvironmentSpeechStatus | null;
  readonly error: SpeechCatalogError | null;
  readonly intent: SpeechCatalogIntent | null;
  readonly cloudKeys: CloudSpeechKeys | null;
  readonly cloudModels: readonly CloudSpeechModel[] | null;
  readonly cloudModelsError: string | null;
  readonly download: SpeechDownload | null;
}

export const IDLE_SPEECH_CATALOG: SpeechCatalogSnapshot = {
  phase: "idle",
  models: [],
  status: null,
  error: null,
  intent: null,
  cloudKeys: null,
  cloudModels: null,
  cloudModelsError: null,
  download: null,
};

function deriveSpeechDownload(
  models: readonly EnvironmentSpeechModel[],
  intent: SpeechCatalogIntent | null,
): SpeechDownload | null {
  const active = models.find(
    (model) => model.state === "downloading" || model.state === "verifying",
  );
  const requested =
    intent?.kind === "download"
      ? (models.find((model) => model.id === intent.modelId) ?? null)
      : null;
  const model = active ?? requested;
  if (!model) {
    return intent?.kind === "download"
      ? { modelId: intent.modelId, progress: null, verifying: false }
      : null;
  }
  const progress =
    model.downloaded === undefined || !Number.isFinite(model.size) || model.size <= 0
      ? null
      : Math.max(0, Math.min(100, Math.round((model.downloaded / model.size) * 100)));
  return {
    modelId: model.id,
    progress,
    verifying: model.state === "verifying",
  };
}

export function suggestedSpeechModel(
  models: readonly EnvironmentSpeechModel[],
  language: string | null,
): EnvironmentSpeechModel | null {
  const waiting = models.filter((model) => model.state !== "installed");
  const pool = waiting.length > 0 ? waiting : models;
  const languageCode = language && language !== "auto" ? language.toLowerCase() : null;
  if (languageCode) {
    const match = pool.find(
      (model) =>
        model.recommended &&
        model.languages.some((item) => item.toLowerCase().startsWith(languageCode)),
    );
    if (match) return match;
  }
  return pool.find((model) => model.recommended) ?? pool[0] ?? null;
}

export function environmentNeedsSpeechSetup(status: EnvironmentSpeechStatus | null): boolean {
  return status?.supported === true && status.state === "missing-model";
}

function speechFailureMessage(error: unknown): string {
  return errorDisplayMessage(error) ?? SPEECH_ACTION_FAILED;
}

function withoutSecret(message: string, secret: string | null): string {
  if (!secret) return message;
  const redacted = message.split(secret).join("");
  return redacted.trim().length > 0 ? redacted : SPEECH_ACTION_FAILED;
}

export class SpeechCatalogController {
  private prepared: PreparedConnection | null = null;
  private snapshot: SpeechCatalogSnapshot = IDLE_SPEECH_CATALOG;
  private readonly listeners = new Set<() => void>();
  private loadToken = 0;
  private actionToken = 0;

  constructor(
    private readonly createCommands: (
      prepared: PreparedConnection,
    ) => EnvironmentSpeechCommands = createEnvironmentSpeechCommands,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SpeechCatalogSnapshot => this.snapshot;

  bind(prepared: PreparedConnection | null) {
    this.prepared = prepared;
  }

  ensureLoaded() {
    if (!this.prepared || this.snapshot.phase === "loading" || this.snapshot.phase === "ready") {
      return;
    }
    void this.reload();
  }

  reload() {
    return this.loadCatalog(true);
  }

  refreshModels() {
    return this.loadCatalog(false);
  }

  download(modelId: string) {
    return this.replaceModels({ kind: "download", modelId }, (commands) =>
      commands.install(modelId),
    );
  }

  cancel(modelId: string) {
    return this.replaceModels({ kind: "cancel", modelId }, (commands) => commands.cancel(modelId));
  }

  remove(modelId: string) {
    return this.replaceModels({ kind: "remove", modelId }, (commands) => commands.remove(modelId));
  }

  select(modelId: string) {
    return this.replaceModels({ kind: "select", modelId }, (commands) => commands.select(modelId));
  }

  link(path: string) {
    const trimmed = path.trim();
    if (!trimmed) return Promise.resolve();
    return this.replaceModels({ kind: "link" }, (commands) => commands.link(trimmed));
  }

  async prepare() {
    const commands = this.commands();
    if (!commands || this.snapshot.intent) return;
    this.publish({ intent: { kind: "prepare" }, error: null });
    try {
      await commands.prepare();
      const status = await commands.status();
      this.publish({ status, intent: null });
    } catch (error) {
      this.publish({ intent: null, error: { kind: "message", text: speechFailureMessage(error) } });
    }
  }

  async setAcceleration(acceleration: SpeechAcceleration) {
    const commands = this.commands();
    if (!commands || this.snapshot.intent) return;
    this.publish({ intent: { kind: "acceleration" }, error: null });
    try {
      const status = await commands.setAcceleration(acceleration);
      this.publish({ status, intent: null });
    } catch (error) {
      this.publish({ intent: null, error: { kind: "message", text: speechFailureMessage(error) } });
    }
  }

  async setUnloadTimeout(timeout: SpeechModelUnloadTimeout) {
    const commands = this.commands();
    if (!commands || this.snapshot.intent) return;
    this.publish({ intent: { kind: "unload" }, error: null });
    try {
      const status = await commands.setUnloadTimeout(timeout);
      this.publish({ status, intent: null });
    } catch (error) {
      this.publish({ intent: null, error: { kind: "message", text: speechFailureMessage(error) } });
    }
  }

  async loadCloudKeys() {
    const commands = this.commands();
    if (!commands) return;
    try {
      const cloudKeys = await commands.cloudKeys();
      this.publish({ cloudKeys });
    } catch (error) {
      this.publish({ error: { kind: "message", text: speechFailureMessage(error) } });
    }
  }

  async loadCloudModels() {
    const commands = this.commands();
    if (!commands) return;
    try {
      const cloudModels = await commands.cloudModels();
      this.publish({ cloudModels: cloudModels.models, cloudModelsError: null });
    } catch (error) {
      this.publish({ cloudModelsError: speechFailureMessage(error) });
    }
  }

  /** Sends a key once. The catalog keeps only the server's configured/not-configured flag. */
  async saveCloudKey(provider: CloudSpeechProvider, key: string | null): Promise<boolean> {
    const commands = this.commands();
    if (!commands) {
      this.publish({ error: { kind: "offline" } });
      return false;
    }
    if (this.snapshot.intent) return false;
    this.publish({ intent: { kind: "cloud-key" }, error: null });
    try {
      await commands.setCloudKey(provider, key);
      const cloudKeys = await commands.cloudKeys();
      this.publish({ cloudKeys, intent: null });
      return true;
    } catch (error) {
      this.publish({
        intent: null,
        error: { kind: "message", text: withoutSecret(speechFailureMessage(error), key) },
      });
      return false;
    }
  }

  private commands(): EnvironmentSpeechCommands | null {
    return this.prepared ? this.createCommands(this.prepared) : null;
  }

  private async loadCatalog(includeStatus: boolean) {
    const commands = this.commands();
    if (!commands) {
      this.publish({ phase: "idle", error: { kind: "offline" } });
      return;
    }
    const token = ++this.loadToken;
    if (this.snapshot.phase === "idle" || this.snapshot.phase === "failed") {
      this.publish({ phase: "loading", error: null });
    }
    try {
      const models = await commands.models();
      const status = includeStatus ? await commands.status() : this.snapshot.status;
      if (token !== this.loadToken) return;
      this.publish({
        phase: "ready",
        models: models.models,
        status,
        error: includeStatus ? null : this.snapshot.error,
      });
    } catch (error) {
      if (token !== this.loadToken) return;
      this.publish({
        phase: this.snapshot.models.length > 0 ? "ready" : "failed",
        error: { kind: "message", text: speechFailureMessage(error) },
      });
    }
  }

  private async replaceModels(
    intent: SpeechCatalogIntent,
    work: (
      commands: EnvironmentSpeechCommands,
    ) => Promise<{ readonly models: readonly EnvironmentSpeechModel[] }>,
  ) {
    const commands = this.commands();
    if (!commands) {
      this.publish({ error: { kind: "offline" } });
      return;
    }
    if (this.snapshot.intent && intent.kind !== "cancel") return;
    const token = ++this.actionToken;
    this.publish({ intent, error: null });
    try {
      const result = await work(commands);
      if (token !== this.actionToken) return;
      let status: EnvironmentSpeechStatus | null = null;
      let error: SpeechCatalogError | null = null;
      try {
        status = await commands.status();
      } catch (cause) {
        error = { kind: "message", text: speechFailureMessage(cause) };
      }
      if (token !== this.actionToken) return;
      // A progress poll begun before the receipt cannot replace its final model list.
      ++this.loadToken;
      this.publish({ phase: "ready", models: result.models, status, error, intent: null });
    } catch (error) {
      if (token !== this.actionToken) return;
      this.publish({
        intent: null,
        error: { kind: "message", text: speechFailureMessage(error) },
      });
    }
  }

  private publish(patch: Partial<Omit<SpeechCatalogSnapshot, "download">>) {
    const next = { ...this.snapshot, ...patch };
    this.snapshot = {
      ...next,
      download: deriveSpeechDownload(next.models, next.intent),
    };
    for (const listener of this.listeners) listener();
  }
}

const controllers = new Map<string, SpeechCatalogController>();

export function speechCatalogController(environmentId: string): SpeechCatalogController {
  let controller = controllers.get(environmentId);
  if (!controller) {
    controller = new SpeechCatalogController();
    controllers.set(environmentId, controller);
  }
  return controller;
}
