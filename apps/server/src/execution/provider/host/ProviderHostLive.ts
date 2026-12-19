import {
  executionPermitPortDefaultLayer,
  McpEndpointPort,
  modelAuthPortDefaultLayer,
  ResourceTrackerPort,
} from "@exodus/provider-core/server/AgentRuntimeProtocol";
import * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import { ProviderCredentialError } from "@exodus/provider-core/server/errors";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { resolveAttachmentPath } from "../../../content/attachment/attachmentStore.ts";
import * as ServerSecretStore from "../../../access/secrets/ServerSecretStore.ts";
import * as LocalPiProcessResources from "../../../host/diagnostics/LocalPiProcessResources.ts";
import * as BackgroundPolicy from "../../../host/perception/BackgroundPolicy.ts";
import * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import * as PortScanner from "../../../workspace/preview/session/PortScanner.ts";
import * as ServerLifecycleEvents from "../../../platform/lifecycle/serverLifecycleEvents.ts";
import * as ServerSettings from "../../../host/settings/serverSettings.ts";
import * as DocumentText from "../../../content/attachment/DocumentText.ts";
import * as ModelManifest from "../catalog/ModelManifest.ts";
import * as ProviderCredentialStore from "../credentials/ProviderCredentialStore.ts";

const createCredentialAccessor =
  (secrets: ServerSecretStore.ServerSecretStore["Service"], digest: Digest.Digest["Service"]) =>
  (namespace: Parameters<typeof ProviderCredentialStore.make>[0], bindingId: string) =>
    ProviderCredentialStore.make(namespace, bindingId).pipe(
      Effect.map((store) => ({
        binding: store.binding,
        get: store.get.pipe(
          Effect.mapError((cause) => new ProviderCredentialError({ operation: "get", cause })),
        ),
        set: (credentials: Uint8Array) =>
          store
            .set(credentials)
            .pipe(
              Effect.mapError((cause) => new ProviderCredentialError({ operation: "set", cause })),
            ),
        remove: store.remove.pipe(
          Effect.mapError((cause) => new ProviderCredentialError({ operation: "remove", cause })),
        ),
      })),
      Effect.provideService(ServerSecretStore.ServerSecretStore, secrets),
      Effect.provideService(Digest.Digest, digest),
    );

const layerResourceTrackerPort = Layer.effect(
  ResourceTrackerPort,
  Effect.gen(function* () {
    const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
    const localPi = yield* Effect.serviceOption(LocalPiProcessResources.LocalPiProcessResources);
    return {
      trackAgent: Option.match(portDiscovery, {
        onNone: () => () => () => {},
        onSome: (discovery) => discovery.trackAgent,
      }),
      trackLocalPiRoot: Option.match(localPi, {
        onNone: () => () => Effect.succeed(Effect.void),
        onSome: (resources) => resources.acquire,
      }),
    } satisfies ResourceTrackerPort["Service"];
  }),
);

export const layerMcpEndpointPort = Layer.effect(
  McpEndpointPort,
  Effect.gen(function* () {
    const sess = yield* McpProviderSessions.McpProviderSessions;
    return {
      readActive: sess.read,
    } satisfies McpEndpointPort["Service"];
  }),
);

export const layerHostPorts = Layer.mergeAll(
  executionPermitPortDefaultLayer,
  layerResourceTrackerPort,
  modelAuthPortDefaultLayer,
  layerMcpEndpointPort,
);

export const layer = Layer.effect(
  ProviderHost.ProviderHost,
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig;
    const serverSettings = yield* ServerSettings.ServerSettingsService;
    const backgroundPolicy = yield* BackgroundPolicy.BackgroundPolicy;
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const digest = yield* Digest.Digest;
    const fileSystem = yield* FileSystem.FileSystem;
    const credentials = createCredentialAccessor(secrets, digest);
    // Optional so standalone provider layers in tests probe at once.
    const lifecycleEvents = yield* Effect.serviceOption(
      ServerLifecycleEvents.ServerLifecycleEvents,
    );
    // Optional so hosts built without the preview layer still construct.
    const portDiscovery = yield* Effect.serviceOption(PortScanner.PortDiscovery);
    const localPi = yield* Effect.serviceOption(LocalPiProcessResources.LocalPiProcessResources);
    // Optional like the services above; without it the bundled policy still applies.
    const manifest = yield* Effect.serviceOption(ModelManifest.ModelManifest);
    const currentManifest = Option.match(manifest, {
      onNone: () => Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
      onSome: (service) => service.current,
    });
    return ProviderHost.ProviderHost.of({
      compatibility: Effect.fn("ProviderHost.compatibility")(function* (driver, version) {
        return ModelManifest.providerCompatibility(yield* currentManifest, driver, version);
      }),
      paths: {
        cwd: config.cwd,
        baseDir: config.baseDir,
        stateDir: config.stateDir,
        providerStatusCacheDir: config.providerStatusCacheDir,
        attachmentsDir: config.attachmentsDir,
      },
      settings: {
        get: serverSettings.getSettings,
        withSnapshot: serverSettings.withSettingsSnapshot,
        changes: serverSettings.streamChanges,
        subscribe: serverSettings.subscribeChanges,
      },
      shouldRunBackgroundWork: backgroundPolicy.shouldRunScopeWork,
      ...Option.match(lifecycleEvents, {
        onNone: () => ({}),
        onSome: (events) => ({ awaitServerReady: events.awaitReady }),
      }),
      ...Option.match(portDiscovery, {
        onNone: () => ({}),
        onSome: (discovery) => ({ trackAgent: discovery.trackAgent }),
      }),
      ...Option.match(localPi, {
        onNone: () => ({}),
        onSome: (resources) => ({ trackLocalPiRoot: resources.acquire }),
      }),
      resolveAttachmentPath: (attachment) =>
        resolveAttachmentPath({ attachmentsDir: config.attachmentsDir, attachment }),
      // DocumentText owns the path-resolution span.
      resolveExtractedTextPath: Effect.fnUntraced(
        function* (path) {
          return yield* DocumentText.resolveExtractedTextPath(path);
        },
        Effect.provideService(FileSystem.FileSystem, fileSystem),
      ),
      credentials: Effect.fn("ProviderHost.credentials")(credentials),
    });
  }),
);
