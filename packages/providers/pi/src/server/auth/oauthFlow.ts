import { loadPinnedPiPackage } from "../execution/pinnedPiPackage.ts";
import { ProviderSetupError } from "@exodus/contracts/execution";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { sanitizeAuthErrorDetail, sanitizeWebUrl } from "./authCatalog.ts";
import {
  deletePiCredential,
  ensureSecureAgentDir,
  PiAuthStorageError,
  readPiAuthFile,
  readPiAuthMetadata,
  writePiAuthFile,
} from "./authStorage.ts";

type PiCodingAgentModule = typeof import("@earendil-works/pi-coding-agent");
type PiCreateModelRuntimeOptions = NonNullable<
  Parameters<PiCodingAgentModule["ModelRuntime"]["create"]>[0]
>;
type PiCredentialStore = NonNullable<PiCreateModelRuntimeOptions["credentials"]>;
type PiCredential = NonNullable<Awaited<ReturnType<PiCredentialStore["read"]>>>;
type PiAuthInteraction = Parameters<PiCodingAgentModule["ModelRuntime"]["prototype"]["login"]>[2];
type PiAuthPrompt = Parameters<PiAuthInteraction["prompt"]>[0];
type PiAuthEvent = Parameters<PiAuthInteraction["notify"]>[0];

export class PiOAuthFlowError extends Schema.TaggedError<PiOAuthFlowError>()("PiOAuthFlowError", {
  detail: Schema.String,
  cancelled: Schema.Boolean,
}) {
  override get message(): string {
    return this.detail;
  }
}

const isProviderSetupError = Schema.is(ProviderSetupError);
const isPiAuthStorageError = Schema.is(PiAuthStorageError);
const isPiOAuthFlowError = Schema.is(PiOAuthFlowError);

export type PiOAuthLoginUiEvent =
  | {
      readonly type: "browser";
      readonly url: string;
      readonly message: string;
      readonly acceptsCallback: boolean;
    }
  | {
      readonly type: "deviceCode";
      readonly url: string;
      readonly userCode: string;
      readonly expiresInSeconds?: number;
      readonly message: string;
    }
  | {
      readonly type: "prompt";
      readonly promptKind: "text" | "secret" | "manual_code" | "select";
      readonly message: string;
      readonly placeholder?: string;
      readonly options?: ReadonlyArray<{
        readonly id: string;
        readonly label: string;
        readonly description?: string;
      }>;
      readonly resolve: (value: string) => void;
      readonly reject: (error: Error) => void;
    }
  | {
      readonly type: "progress";
      readonly message: string;
    };

export interface PiOAuthLoginRequest {
  readonly agentDir: string;
  readonly probeCwd: string;
  readonly providerId: string;
  readonly variant: "browser" | "copy_code" | "device_code" | "default" | "enterprise";
  readonly writeLock?: Semaphore.Semaphore;
  readonly onEvent: (event: PiOAuthLoginUiEvent) => void;
  readonly onBeforeCommit: Effect.Effect<void, ProviderSetupError>;
  readonly commitCredentialWrite?: (
    write: Effect.Effect<
      void,
      PiAuthStorageError | PiOAuthFlowError,
      FileSystem.FileSystem | Path.Path
    >,
  ) => Effect.Effect<
    void,
    ProviderSetupError | PiAuthStorageError | PiOAuthFlowError,
    FileSystem.FileSystem | Path.Path
  >;
  readonly onAuthFileWritten?: () => void;
  readonly getExtraSecrets?: () => ReadonlyArray<string>;
}

export type PiOAuthLoginRunner = (
  request: PiOAuthLoginRequest,
) => Effect.Effect<void, PiOAuthFlowError, FileSystem.FileSystem | Path.Path>;

function combineAbortSignal(
  flowSignal: AbortSignal,
  callSignal: AbortSignal | undefined,
): AbortSignal {
  return callSignal ? AbortSignal.any([flowSignal, callSignal]) : flowSignal;
}

function unwrapOAuthError(error: unknown): unknown {
  let current: unknown = error;
  for (let depth = 0; depth < 6; depth += 1) {
    if (
      isProviderSetupError(current) ||
      isPiAuthStorageError(current) ||
      isPiOAuthFlowError(current)
    ) {
      return current;
    }
    if (!(current instanceof Error) || current.cause === undefined) {
      return current;
    }
    const next = current.cause;
    if (
      isProviderSetupError(next) ||
      isPiAuthStorageError(next) ||
      isPiOAuthFlowError(next) ||
      next instanceof Error ||
      (typeof next === "string" && next.trim().length > 0)
    ) {
      current = next;
      continue;
    }
    return current;
  }
  return current;
}

function asStoredCredential(value: unknown): PiCredential | undefined {
  if (!Predicate.isObject(value)) return undefined;
  if (value.type === "api_key") {
    return value as unknown as PiCredential;
  }
  if (
    value.type === "oauth" &&
    typeof value.access === "string" &&
    typeof value.refresh === "string" &&
    typeof value.expires === "number"
  ) {
    return value as unknown as PiCredential;
  }
  return undefined;
}

const ensureNotAborted = (signal: AbortSignal): Effect.Effect<void, PiOAuthFlowError> =>
  signal.aborted
    ? Effect.fail(new PiOAuthFlowError({ detail: "Sign-in cancelled.", cancelled: true }))
    : Effect.void;

function createPiCredentialStore(input: {
  readonly agentDir: string;
  readonly flowSignal: AbortSignal;
  readonly writeLock: Semaphore.Semaphore;
  readonly onBeforeCommit: Effect.Effect<void, ProviderSetupError>;
  readonly commitCredentialWrite?: PiOAuthLoginRequest["commitCredentialWrite"];
  readonly onAuthFileWritten?: () => void;
  readonly runPromise: <A, E>(
    effect: Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
    options?: Effect.RunOptions,
  ) => Promise<A>;
}): PiCredentialStore {
  return {
    read: (providerId, options) => {
      const signal = combineAbortSignal(input.flowSignal, options?.signal);
      signal.throwIfAborted();
      return input.runPromise(
        readPiAuthFile(input.agentDir).pipe(
          Effect.map((record) =>
            asStoredCredential(Object.hasOwn(record, providerId) ? record[providerId] : undefined),
          ),
        ),
        { signal },
      );
    },
    list: (options) => {
      const signal = combineAbortSignal(input.flowSignal, options?.signal);
      signal.throwIfAborted();
      return input.runPromise(readPiAuthMetadata(input.agentDir), { signal });
    },
    modify: (providerId, fn, options) => {
      const signal = combineAbortSignal(input.flowSignal, options?.signal);
      signal.throwIfAborted();
      return input.runPromise(
        input.writeLock.withPermits(1)(
          Effect.gen(function* () {
            yield* ensureNotAborted(signal);
            const currentRecord = yield* readPiAuthFile(input.agentDir);
            const currentCred = asStoredCredential(
              Object.hasOwn(currentRecord, providerId) ? currentRecord[providerId] : undefined,
            );
            const nextCred = yield* Effect.tryPromise({
              try: () => fn(currentCred),
              catch: (cause) =>
                new PiOAuthFlowError({
                  detail: sanitizeAuthErrorDetail(unwrapOAuthError(cause)),
                  cancelled: false,
                }),
            });
            if (nextCred === undefined) return currentCred;
            yield* ensureNotAborted(signal);
            const nextRecord = { ...currentRecord };
            Object.defineProperty(nextRecord, providerId, {
              value: nextCred as unknown as Record<string, unknown>,
              enumerable: true,
              writable: true,
              configurable: true,
            });
            const writeEffect = Effect.gen(function* () {
              yield* ensureNotAborted(signal);
              yield* writePiAuthFile(input.agentDir, nextRecord);
              input.onAuthFileWritten?.();
            });
            if (input.commitCredentialWrite) {
              yield* input.commitCredentialWrite(writeEffect);
            } else {
              yield* Effect.uninterruptibleMask((restore) =>
                Effect.gen(function* () {
                  yield* restore(input.onBeforeCommit);
                  yield* writeEffect;
                }),
              );
            }
            return nextCred;
          }),
        ),
        { signal },
      );
    },
    delete: (providerId, options) => {
      const signal = combineAbortSignal(input.flowSignal, options?.signal);
      signal.throwIfAborted();
      return input.runPromise(
        input.writeLock.withPermits(1)(
          Effect.gen(function* () {
            yield* ensureNotAborted(signal);
            yield* deletePiCredential(input.agentDir, providerId);
          }),
        ),
        { signal },
      );
    },
  };
}

function selectAutoOptionId(
  variant: PiOAuthLoginRequest["variant"],
  options: ReadonlyArray<{ readonly id: string; readonly label: string }>,
): string | undefined {
  const preferredId =
    variant === "copy_code"
      ? "copy_code"
      : variant === "device_code"
        ? "device_code"
        : variant === "browser"
          ? "browser"
          : undefined;
  if (preferredId && options.some((option) => option.id === preferredId)) {
    return preferredId;
  }
  return options.length === 1 ? options[0]?.id : undefined;
}

function createOAuthPromptHandler(signal: AbortSignal, request: PiOAuthLoginRequest) {
  return (prompt: PiAuthPrompt) => {
    if (signal.aborted) {
      return Promise.reject(new Error("Login cancelled"));
    }
    if (prompt.type === "select") {
      const autoSelected = selectAutoOptionId(request.variant, prompt.options);
      if (autoSelected !== undefined) return Promise.resolve(autoSelected);
    }
    if (
      prompt.type === "text" &&
      request.providerId === "github-copilot" &&
      request.variant === "default" &&
      /enterprise/i.test(prompt.message)
    ) {
      return Promise.resolve("");
    }
    return new Promise<string>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        signal.removeEventListener("abort", onFlowAbort);
        prompt.signal?.removeEventListener("abort", onPromptAbort);
      };
      const onFlowAbort = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error("Login cancelled"));
      };
      // Per-prompt aborts happen after the localhost callback already won; avoid unhandled rejections.
      const onPromptAbort = () => {
        if (settled) return;
        if (signal.aborted) {
          onFlowAbort();
          return;
        }
        settled = true;
        cleanup();
      };
      signal.addEventListener("abort", onFlowAbort, { once: true });
      prompt.signal?.addEventListener("abort", onPromptAbort, { once: true });
      request.onEvent({
        type: "prompt",
        promptKind: prompt.type,
        message: prompt.message,
        ...(prompt.type !== "select" && prompt.placeholder !== undefined
          ? { placeholder: prompt.placeholder }
          : {}),
        ...(prompt.type === "select" ? { options: prompt.options } : {}),
        resolve: (value) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(value);
        },
        reject: (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(error);
        },
      });
    });
  };
}

function createOAuthNotifyHandler(request: PiOAuthLoginRequest) {
  return (event: PiAuthEvent) => {
    if (event.type === "auth_url") {
      const url = sanitizeWebUrl(event.url);
      if (!url) return;
      request.onEvent({
        type: "browser",
        url,
        message:
          event.instructions?.trim() ||
          "Open the sign-in URL in your browser to finish signing in.",
        acceptsCallback: true,
      });
    } else if (event.type === "device_code") {
      const url = sanitizeWebUrl(event.verificationUri);
      const userCode = event.userCode.trim();
      if (!url || userCode.length === 0 || userCode.length > 256) return;
      request.onEvent({
        type: "deviceCode",
        url,
        userCode,
        ...(event.expiresInSeconds === undefined
          ? {}
          : { expiresInSeconds: event.expiresInSeconds }),
        message: "Enter the verification code on the sign-in page.",
      });
    } else if (event.type === "progress" && event.message.trim().length > 0) {
      request.onEvent({ type: "progress", message: event.message.trim() });
    } else if (event.type === "info" && event.message.trim().length > 0) {
      request.onEvent({ type: "progress", message: event.message.trim() });
    }
  };
}

async function runModelRuntimeOAuthPromise(
  signal: AbortSignal,
  request: PiOAuthLoginRequest,
  credentials: PiCredentialStore,
  paths: {
    readonly authPath: string;
    readonly modelsPath: string;
    readonly modelsStorePath: string;
  },
): Promise<void> {
  const { ModelRuntime, SettingsManager } = loadPinnedPiPackage();
  const runtime = await ModelRuntime.create({
    credentials,
    authPath: paths.authPath,
    modelsPath: paths.modelsPath,
    modelsStorePath: paths.modelsStorePath,
    allowModelNetwork: false,
    refreshOnCreate: false,
    signal,
  });
  const provider = runtime.getProvider(request.providerId);
  if (!provider) {
    throw new Error(`Unknown Pi provider "${request.providerId}".`);
  }
  if (!provider.auth.oauth) {
    throw new Error(`Pi provider "${request.providerId}" does not support OAuth sign-in.`);
  }
  const settingsManager = SettingsManager.create(request.probeCwd, request.agentDir, {
    projectTrusted: false,
  });
  await runtime.login(
    request.providerId,
    "oauth",
    {
      signal,
      prompt: createOAuthPromptHandler(signal, request),
      notify: createOAuthNotifyHandler(request),
    },
    {
      getDeviceId: () => settingsManager.getOrCreateDeviceId(),
      agentName: "Exodus",
    },
  );
}

export const runPiModelRuntimeOAuth: PiOAuthLoginRunner = Effect.fn("PiOAuthFlow.run")(function* (
  request: PiOAuthLoginRequest,
) {
  const path = yield* Path.Path;
  const ctx = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const runPromise = Effect.runPromiseWith(ctx);
  const writeLock = request.writeLock ?? (yield* Semaphore.make(1));
  yield* ensureSecureAgentDir(request.agentDir).pipe(
    Effect.mapError(
      (cause) =>
        new PiOAuthFlowError({
          detail: sanitizeAuthErrorDetail(cause, request.getExtraSecrets?.()),
          cancelled: false,
        }),
    ),
  );
  const paths = {
    authPath: path.join(request.agentDir, "auth.json"),
    modelsPath: path.join(request.agentDir, "models.json"),
    modelsStorePath: path.join(request.agentDir, "models-store.json"),
  };
  yield* Effect.tryPromise({
    try: (signal) => {
      const credentials = createPiCredentialStore({
        agentDir: request.agentDir,
        flowSignal: signal,
        writeLock,
        onBeforeCommit: request.onBeforeCommit,
        ...(request.commitCredentialWrite === undefined
          ? {}
          : { commitCredentialWrite: request.commitCredentialWrite }),
        ...(request.onAuthFileWritten === undefined
          ? {}
          : { onAuthFileWritten: request.onAuthFileWritten }),
        runPromise,
      });
      return runModelRuntimeOAuthPromise(signal, request, credentials, paths);
    },
    catch: (cause) => {
      const unwrapped = unwrapOAuthError(cause);
      const detail = sanitizeAuthErrorDetail(unwrapped, request.getExtraSecrets?.());
      const cancelled = isPiOAuthFlowError(unwrapped)
        ? unwrapped.cancelled
        : detail === "Login cancelled" ||
          detail === "Sign-in cancelled." ||
          detail === "All fibers interrupted without error" ||
          /aborted/i.test(detail);
      return new PiOAuthFlowError({
        detail: cancelled ? "Sign-in cancelled." : detail,
        cancelled,
      });
    },
  });
});
