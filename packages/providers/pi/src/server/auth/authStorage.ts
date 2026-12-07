import { writeFileStringAtomically } from "@exodus/shared/atomicWrite";
import * as HostProcess from "@exodus/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import {
  isValidPiProviderId,
  sanitizeAuthErrorDetail,
  type PiCustomModelEntry,
  type PiCustomProviderEntry,
  type PiStoredCredentialMeta,
} from "./authCatalog.ts";

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export class PiAuthStorageError extends Schema.TaggedError<PiAuthStorageError>()(
  "PiAuthStorageError",
  {
    operation: Schema.String,
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

export type PiAuthFileRecord = Record<string, Record<string, unknown>>;

export interface PiCustomEndpointUpsertInput {
  readonly providerId: string;
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly model: PiCustomModelEntry;
}

function stripBom(raw: string): string {
  return raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
}

function formatPrettyJson(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

function parseJsonRecord(raw: string): Record<string, unknown> | null {
  const trimmed = stripBom(raw).trim();
  const decoded = decodeUnknownJsonOption(trimmed);
  if (Option.isNone(decoded) || !isJsonRecord(decoded.value)) return null;
  return decoded.value;
}

function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return Predicate.isObject(value) && !Array.isArray(value);
}

function toAuthRecord(parsed: Record<string, unknown>): PiAuthFileRecord | null {
  const result: PiAuthFileRecord = {};
  for (const [providerId, entry] of Object.entries(parsed)) {
    if (!isJsonRecord(entry)) return null;
    Object.defineProperty(result, providerId, {
      value: entry,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return result;
}

function extractAuthMetadata(record: PiAuthFileRecord): ReadonlyArray<PiStoredCredentialMeta> {
  const metadata: Array<PiStoredCredentialMeta> = [];
  for (const [providerId, credential] of Object.entries(record)) {
    if (!isValidPiProviderId(providerId)) continue;
    const type = credential.type;
    if (type === "api_key" || type === "oauth") {
      metadata.push({ providerId, type });
    }
  }
  return metadata;
}

function extractCustomModel(raw: unknown): PiCustomModelEntry | null {
  if (!Predicate.isObject(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (id.length === 0) return null;
  const name = typeof raw.name === "string" && raw.name.trim().length > 0 ? raw.name.trim() : undefined;
  const reasoning = typeof raw.reasoning === "boolean" ? raw.reasoning : undefined;
  const supportsImages = Array.isArray(raw.input) ? raw.input.includes("image") : undefined;
  const contextWindow =
    typeof raw.contextWindow === "number" && Number.isFinite(raw.contextWindow) && raw.contextWindow > 0
      ? raw.contextWindow
      : undefined;
  const maxTokens =
    typeof raw.maxTokens === "number" && Number.isFinite(raw.maxTokens) && raw.maxTokens > 0
      ? raw.maxTokens
      : undefined;
  return {
    id,
    ...(name === undefined ? {} : { name }),
    ...(reasoning === undefined ? {} : { reasoning }),
    ...(supportsImages === undefined ? {} : { supportsImages }),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(maxTokens === undefined ? {} : { maxTokens }),
  };
}

function extractModelsSummary(
  providers: Record<string, unknown>,
): ReadonlyArray<PiCustomProviderEntry> {
  const summary: Array<PiCustomProviderEntry> = [];
  for (const [providerId, rawConfig] of Object.entries(providers)) {
    if (!isValidPiProviderId(providerId) || !Predicate.isObject(rawConfig)) continue;
    const baseUrl = typeof rawConfig.baseUrl === "string" ? rawConfig.baseUrl.trim() : "";
    if (baseUrl.length === 0) continue;
    const rawModels = Array.isArray(rawConfig.models) ? rawConfig.models : [];
    const models = rawModels.flatMap((entry) => {
      const model = extractCustomModel(entry);
      return model === null ? [] : [model];
    });
    summary.push({
      providerId,
      ...(typeof rawConfig.name === "string" && rawConfig.name.trim().length > 0
        ? { name: rawConfig.name.trim() }
        : {}),
      baseUrl,
      api:
        typeof rawConfig.api === "string" && rawConfig.api.trim().length > 0
          ? rawConfig.api.trim()
          : "openai-completions",
      hasInlineApiKey: typeof rawConfig.apiKey === "string" && rawConfig.apiKey.trim().length > 0,
      models,
    });
  }
  return summary;
}

const readFileIfExists = Effect.fn("PiAuthStorage.readFileIfExists")(function* (filePath: string) {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.readFileString(filePath).pipe(
    Effect.catchIf(
      (error) => error.reason._tag === "NotFound",
      () => Effect.undefined,
    ),
    Effect.mapError(
      () =>
        new PiAuthStorageError({
          operation: "read",
          detail: "Could not read Pi authentication configuration.",
        }),
    ),
  );
});

export const ensureSecureAgentDir = Effect.fn("PiAuthStorage.ensureSecureAgentDir")(function* (
  agentDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  yield* fs.makeDirectory(agentDir, { recursive: true, mode: 0o700 }).pipe(
    Effect.andThen(
      platform === "win32"
        ? Effect.void
        : fs.chmod(agentDir, 0o700).pipe(Effect.ignore),
    ),
    Effect.mapError(
      (cause) =>
        new PiAuthStorageError({
          operation: "mkdir",
          detail: sanitizeAuthErrorDetail(cause),
        }),
    ),
  );
});

export const readPiAuthFile = Effect.fn("PiAuthStorage.readPiAuthFile")(function* (
  agentDir: string,
) {
  const path = yield* Path.Path;
  const raw = yield* readFileIfExists(path.join(agentDir, "auth.json"));
  if (raw === undefined) return {} satisfies PiAuthFileRecord;
  const parsed = parseJsonRecord(raw);
  const record = parsed === null ? null : toAuthRecord(parsed);
  if (record === null) {
    return yield* new PiAuthStorageError({
      operation: "readAuth",
      detail: "Existing Pi auth.json is malformed.",
    });
  }
  return record;
});

export const writePiAuthFile = Effect.fn("PiAuthStorage.writePiAuthFile")(function* (
  agentDir: string,
  record: PiAuthFileRecord,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const authPath = path.join(agentDir, "auth.json");
  yield* ensureSecureAgentDir(agentDir);
  yield* writeFileStringAtomically({
    filePath: authPath,
    contents: formatPrettyJson(record),
  }).pipe(
    Effect.andThen(platform === "win32" ? Effect.void : fs.chmod(authPath, 0o600)),
    Effect.mapError(
      (cause) =>
        new PiAuthStorageError({
          operation: "writeAuth",
          detail: sanitizeAuthErrorDetail(cause),
        }),
    ),
  );
});

export const readPiAuthMetadata = Effect.fn("PiAuthStorage.readPiAuthMetadata")(function* (
  agentDir: string,
) {
  return extractAuthMetadata(yield* readPiAuthFile(agentDir));
});

export const readPiModelsSummary = Effect.fn("PiAuthStorage.readPiModelsSummary")(function* (
  agentDir: string,
) {
  const path = yield* Path.Path;
  const parsed = yield* readPiModelsFile(path.join(agentDir, "models.json"));
  const providers = yield* validateModelsProviders(parsed);
  if (Object.values(providers).some((provider) => !isJsonRecord(provider))) {
    return yield* new PiAuthStorageError({
      operation: "readModels",
      detail: "Existing Pi models.json provider entry is malformed.",
    });
  }
  return extractModelsSummary(providers);
});

function requireValidProviderId(
  providerId: string,
  operation: string,
): Effect.Effect<string, PiAuthStorageError> {
  return isValidPiProviderId(providerId)
    ? Effect.succeed(providerId.trim())
    : Effect.fail(
        new PiAuthStorageError({
          operation,
          detail: "Invalid Pi provider ID.",
        }),
      );
}

function validateModelsProviders(
  parsed: Record<string, unknown>,
): Effect.Effect<Record<string, unknown>, PiAuthStorageError> {
  if (
    Object.hasOwn(parsed, "providers") &&
    parsed.providers !== undefined &&
    !isJsonRecord(parsed.providers)
  ) {
    return Effect.fail(
      new PiAuthStorageError({
        operation: "readModels",
        detail: "Existing Pi models.json providers section is malformed.",
      }),
    );
  }
  return Effect.succeed(isJsonRecord(parsed.providers) ? { ...parsed.providers } : {});
}

export const readPiModelsProviderIds = Effect.fn("PiAuthStorage.readPiModelsProviderIds")(
  function* (agentDir: string) {
    const path = yield* Path.Path;
    const raw = yield* readFileIfExists(path.join(agentDir, "models.json"));
    if (raw === undefined) return new Set<string>();
    const parsed = parseJsonRecord(raw);
    if (parsed === null) {
      return yield* new PiAuthStorageError({
        operation: "readModels",
        detail: "Existing Pi models.json is malformed.",
      });
    }
    const providers = yield* validateModelsProviders(parsed);
    return new Set(Object.keys(providers));
  },
);

export const savePiApiKey = Effect.fn("PiAuthStorage.savePiApiKey")(function* (
  agentDir: string,
  providerId: string,
  apiKey: string,
) {
  const validId = yield* requireValidProviderId(providerId, "writeAuth");
  const current = yield* readPiAuthFile(agentDir);
  const next: PiAuthFileRecord = {
    ...current,
    [validId]: { type: "api_key", key: apiKey },
  };
  yield* writePiAuthFile(agentDir, next);
});

export const deletePiCredential = Effect.fn("PiAuthStorage.deletePiCredential")(function* (
  agentDir: string,
  providerId: string,
) {
  const validId = yield* requireValidProviderId(providerId, "writeAuth");
  const current = yield* readPiAuthFile(agentDir);
  if (!Object.hasOwn(current, validId)) return false;
  const next = { ...current };
  delete next[validId];
  yield* writePiAuthFile(agentDir, next);
  return true;
});

export const clearAllPiCredentials = Effect.fn("PiAuthStorage.clearAllPiCredentials")(function* (
  agentDir: string,
) {
  yield* writePiAuthFile(agentDir, {});
});

const readPiModelsFile = Effect.fn("PiAuthStorage.readPiModelsFile")(function* (
  modelsPath: string,
) {
  const raw = yield* readFileIfExists(modelsPath);
  if (raw === undefined) return { providers: {} } as Record<string, unknown>;
  const parsed = parseJsonRecord(raw);
  if (parsed === null) {
    return yield* new PiAuthStorageError({
      operation: "readModels",
      detail: "Existing Pi models.json is malformed.",
    });
  }
  return parsed;
});

export const upsertPiCustomEndpoint = Effect.fn("PiAuthStorage.upsertPiCustomEndpoint")(function* (
  agentDir: string,
  input: PiCustomEndpointUpsertInput,
) {
  const providerId = yield* requireValidProviderId(input.providerId, "writeModels");
  const path = yield* Path.Path;
  const modelsPath = path.join(agentDir, "models.json");
  yield* ensureSecureAgentDir(agentDir);
  const [root, authRecord] = yield* Effect.all([
    readPiModelsFile(modelsPath),
    readPiAuthFile(agentDir),
  ]);
  const existingProviders = yield* validateModelsProviders(root);
  if (
    Object.hasOwn(existingProviders, providerId) &&
    existingProviders[providerId] !== undefined &&
    !Predicate.isObject(existingProviders[providerId])
  ) {
    return yield* new PiAuthStorageError({
      operation: "readModels",
      detail: "Existing Pi models.json provider entry is malformed.",
    });
  }
  const existingProvider = Predicate.isObject(existingProviders[providerId])
    ? ({ ...(existingProviders[providerId] as Record<string, unknown>) } as Record<
        string,
        unknown
      >)
    : {};
  const existingModels = Array.isArray(existingProvider.models) ? existingProvider.models : [];
  const previousModel = existingModels.find(
    (entry): entry is Record<string, unknown> => Predicate.isObject(entry) && entry.id === input.model.id,
  );
  // An endpoint credential refresh must not erase an input capability already set for this model.
  const modelInput =
    input.model.supportsImages === undefined
      ? previousModel?.input
      : input.model.supportsImages
        ? ["text", "image"]
        : ["text"];
  const nextModel: Record<string, unknown> = {
    id: input.model.id,
    name: input.model.name ?? input.model.id,
    ...(Array.isArray(modelInput) ? { input: modelInput } : {}),
    ...(input.model.reasoning === undefined ? {} : { reasoning: input.model.reasoning }),
    ...(input.model.contextWindow === undefined ? {} : { contextWindow: input.model.contextWindow }),
    ...(input.model.maxTokens === undefined ? {} : { maxTokens: input.model.maxTokens }),
  };
  const updatedModels = [
    ...existingModels.filter(
      (entry) => !Predicate.isObject(entry) || entry.id !== input.model.id,
    ),
    nextModel,
  ];
  // Keep credentials in auth.json (0o600) instead of models.json unless preserving an external config ref.
  if (input.apiKey !== undefined) {
    delete existingProvider.apiKey;
  }
  const hasInlineApiKey =
    typeof existingProvider.apiKey === "string" && existingProvider.apiKey.trim().length > 0;
  existingProviders[providerId] = {
    ...existingProvider,
    baseUrl: input.baseUrl,
    api:
      typeof existingProvider.api === "string" && existingProvider.api.trim().length > 0
        ? existingProvider.api.trim()
        : "openai-completions",
    models: updatedModels,
  };
  const hasStoredCred = Object.hasOwn(authRecord, providerId);
  if (input.apiKey !== undefined) {
    yield* writePiAuthFile(agentDir, {
      ...authRecord,
      [providerId]: { type: "api_key", key: input.apiKey },
    });
  } else if (!hasStoredCred && !hasInlineApiKey) {
    // Pi omits custom models from get_available_models unless an auth key is configured.
    yield* writePiAuthFile(agentDir, {
      ...authRecord,
      [providerId]: { type: "api_key", key: "local" },
    });
  }
  const nextRoot = { ...root, providers: existingProviders };
  yield* writeFileStringAtomically({
    filePath: modelsPath,
    contents: formatPrettyJson(nextRoot),
  }).pipe(
    Effect.mapError(
      (cause) =>
        new PiAuthStorageError({
          operation: "writeModels",
          detail: sanitizeAuthErrorDetail(cause),
        }),
    ),
  );
});

export const removePiCustomEndpoint = Effect.fn("PiAuthStorage.removePiCustomEndpoint")(function* (
  agentDir: string,
  providerId: string,
) {
  const validId = yield* requireValidProviderId(providerId, "writeModels");
  const path = yield* Path.Path;
  const modelsPath = path.join(agentDir, "models.json");
  const [rawModels, authRecord] = yield* Effect.all([
    readFileIfExists(modelsPath),
    readPiAuthFile(agentDir),
  ]);
  let parsedModels: Record<string, unknown> | null = null;
  let modelsProviders: Record<string, unknown> | null = null;
  if (rawModels !== undefined) {
    parsedModels = parseJsonRecord(rawModels);
    if (parsedModels === null) {
      return yield* new PiAuthStorageError({
        operation: "readModels",
        detail: "Existing Pi models.json is malformed.",
      });
    }
    modelsProviders = yield* validateModelsProviders(parsedModels);
    if (
      Object.hasOwn(modelsProviders, validId) &&
      modelsProviders[validId] !== undefined &&
      !Predicate.isObject(modelsProviders[validId])
    ) {
      return yield* new PiAuthStorageError({
        operation: "readModels",
        detail: "Existing Pi models.json provider entry is malformed.",
      });
    }
  }
  let removedModelConfig = false;
  if (parsedModels !== null && modelsProviders !== null && Object.hasOwn(modelsProviders, validId)) {
    const nextProviders = { ...modelsProviders };
    delete nextProviders[validId];
    yield* writeFileStringAtomically({
      filePath: modelsPath,
      contents: formatPrettyJson({ ...parsedModels, providers: nextProviders }),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new PiAuthStorageError({
            operation: "writeModels",
            detail: sanitizeAuthErrorDetail(cause),
          }),
      ),
    );
    removedModelConfig = true;
  }
  let removedCredential = false;
  if (Object.hasOwn(authRecord, validId)) {
    const nextAuth = { ...authRecord };
    delete nextAuth[validId];
    yield* writePiAuthFile(agentDir, nextAuth);
    removedCredential = true;
  }
  return { removedModelConfig, removedCredential };
});
