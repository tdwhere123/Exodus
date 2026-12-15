import type {
  DocumentExtension,
  DocumentServiceManifest,
  DocumentServiceRef,
} from "@exodus/observation-core/extension";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { makeSourceExtensions } from "./sourceExtensions.ts";

export class DocumentServiceError extends Schema.TaggedError<
  DocumentServiceError,
  { readonly brand: unique symbol }
>()("DocumentServiceError", {
  service: Schema.String,
  reason: Schema.Literals(["missing", "incompatible", "unavailable", "changed", "failed"]),
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

type Instance = DocumentServiceManifest & { readonly instanceId: string };
interface Stage {
  readonly manifest: Instance;
  readonly upstream: Stage | undefined;
  readonly transform: (text: string) => string;
  readonly current: () => boolean;
}

const serviceKey = ({ name, major }: DocumentServiceRef) => `document.service:${major}:${name}`;
const providerKey = (instanceId: string) => `document.instance:${instanceId}`;

export function makeDocumentServices(
  host: Effect.Success<ReturnType<typeof makeSourceExtensions>>,
) {
  const installed = new Map<string, { manifest: Instance; ready: () => Promise<Stage> }>();
  const selected = new Map<
    string,
    {
      manifest: Instance;
      ready: () => Promise<Stage>;
      stop: () => Promise<void>;
    }
  >();

  function install<Config>(
    extension: DocumentExtension<Config>,
    config: unknown,
    instanceId = extension.id,
  ) {
    if (installed.has(instanceId)) throw new Error("Document instance already installed");
    const { apiVersion, id, version, provides, input } = extension;
    const manifest = { apiVersion, id, version, provides, input, instanceId };
    const upstream = input === "document" ? undefined : serviceKey(input);
    const provider = host.register<Config, Stage>(
      {
        id: providerKey(instanceId),
        apiVersion,
        requires: upstream === undefined ? [] : [upstream],
        activate(settings, { services, onDispose }) {
          const transform = extension.activate(settings, { onDispose });
          let active = true;
          onDispose(() => {
            active = false;
          });
          return {
            manifest,
            transform,
            upstream: upstream === undefined ? undefined : (services.get(upstream) as Stage),
            current: () => active && installed.get(instanceId)?.manifest === manifest,
          };
        },
      },
      extension.configure(config),
    );
    installed.set(instanceId, { manifest, ready: provider.ready });
    return {
      async ready() {
        await provider.ready();
      },
      async update(raw: unknown) {
        await provider.update(extension.configure(raw));
      },
      async stop() {
        if (installed.get(instanceId)?.manifest !== manifest) return;
        installed.delete(instanceId);
        const binding = selected.get(serviceKey(provides));
        if (binding?.manifest === manifest) {
          selected.delete(serviceKey(provides));
          await binding.stop();
        }
        await provider.stop();
      },
    };
  }

  // Cordis withdraws and rebuilds dependants through this stable service key.
  // Installing another compatible provider never publishes to it.
  async function select(service: DocumentServiceRef, id: string, instanceId = id) {
    const candidate = installed.get(instanceId);
    if (!candidate || candidate.manifest.id !== id) {
      throw new DocumentServiceError({ service: service.name, reason: "missing" });
    }
    const key = serviceKey(service);
    if (serviceKey(candidate.manifest.provides) !== key) {
      throw new DocumentServiceError({ service: service.name, reason: "incompatible" });
    }
    const stage = await candidate.ready();
    // A candidate may only be ready because it consumes the service it would replace.
    for (let input = stage.upstream; input; input = input.upstream) {
      if (serviceKey(input.manifest.provides) === key) {
        throw new DocumentServiceError({ service: service.name, reason: "incompatible" });
      }
    }
    if (!stage.current())
      throw new DocumentServiceError({ service: service.name, reason: "changed" });
    const previous = selected.get(key);
    if (previous?.manifest === candidate.manifest) return;
    if (previous) {
      selected.delete(key);
      await previous.stop();
    }
    if (installed.get(instanceId) !== candidate || selected.has(key)) {
      throw new DocumentServiceError({ service: service.name, reason: "changed" });
    }
    const provider = providerKey(instanceId);
    const binding = host.register<Record<string, never>, Stage>(
      {
        apiVersion: 1,
        id: key,
        requires: [provider],
        activate(_, { services }) {
          const stage = services.get(provider) as Stage;
          return {
            ...stage,
            current: (): boolean => selected.get(key) === bindingHandle && stage.current(),
          };
        },
      },
      {},
    );
    const bindingHandle = { manifest: candidate.manifest, ...binding };
    selected.set(key, bindingHandle);
    await binding.ready();
  }

  const call = Effect.fn("DocumentServices.call")(function* <E, R, ReadError, ReadServices>(
    service: DocumentServiceRef,
    access: {
      readonly authorize: (manifest: Instance) => Effect.Effect<void, E, R>;
      readonly read: Effect.Effect<string, ReadError, ReadServices>;
    },
  ) {
    const binding = selected.get(serviceKey(service));
    if (!binding)
      return yield* new DocumentServiceError({ service: service.name, reason: "missing" });
    const consumer = yield* Effect.tryPromise({
      try: binding.ready,
      catch: (cause) =>
        new DocumentServiceError({ service: service.name, reason: "unavailable", cause }),
    });
    const chain: Stage[] = [];
    for (let stage: Stage | undefined = consumer; stage; stage = stage.upstream) {
      chain.unshift(stage);
      yield* access.authorize(stage.manifest);
    }
    const changed = () => chain.some((stage) => !stage.current());
    if (changed())
      return yield* new DocumentServiceError({ service: service.name, reason: "changed" });
    let text = yield* access.read;
    for (const stage of chain) {
      yield* access.authorize(stage.manifest);
      if (changed())
        return yield* new DocumentServiceError({ service: service.name, reason: "changed" });
      text = yield* Effect.try({
        try: () => stage.transform(text),
        catch: (cause) =>
          new DocumentServiceError({
            service: stage.manifest.provides.name,
            reason: "failed",
            cause,
          }),
      });
    }
    for (const stage of chain) yield* access.authorize(stage.manifest);
    if (changed())
      return yield* new DocumentServiceError({ service: service.name, reason: "changed" });
    return text;
  });

  return {
    install,
    select,
    call,
    discover: () => Array.from(installed.values(), ({ manifest }) => manifest),
  };
}
