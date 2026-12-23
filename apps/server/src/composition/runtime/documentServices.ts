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
  reason: Schema.Literals(["missing", "incompatible", "unavailable", "changed", "busy", "failed"]),
  cause: Schema.optionalKey(Schema.Unknown),
}) {}

type Instance = DocumentServiceManifest & { readonly instanceId: string };
interface Stage {
  readonly manifest: Instance;
  readonly upstream: Stage | undefined;
  readonly transform: ReturnType<DocumentExtension<unknown>["activate"]>;
  readonly current: () => boolean;
}

const isBusyCause = (cause: unknown): boolean =>
  typeof cause === "object" && cause !== null && "reason" in cause && cause.reason === "busy";

const serviceKey = ({ name, major }: DocumentServiceRef) => `document.service:${major}:${name}`;
const providerKey = (instanceId: string) => `document.instance:${instanceId}`;

export function makeDocumentServices(
  host: Pick<Effect.Success<ReturnType<typeof makeSourceExtensions>>, "register">,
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

  // A Cordis service name is occupied until its dependants finish disposal.
  const changing = new Set<string>();
  async function change(service: DocumentServiceRef, apply: (key: string) => Promise<void>) {
    const key = serviceKey(service);
    if (changing.has(key))
      throw new DocumentServiceError({ service: service.name, reason: "changed" });
    changing.add(key);
    try {
      await apply(key);
    } finally {
      changing.delete(key);
    }
  }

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
        await change(provides, async () => {
          if (installed.get(instanceId)?.manifest !== manifest)
            throw new DocumentServiceError({ service: provides.name, reason: "changed" });
          await provider.update(extension.configure(raw));
        });
      },
      async stop() {
        await change(provides, async (key) => {
          if (installed.get(instanceId)?.manifest !== manifest) return;
          const binding = selected.get(key);
          if (binding?.manifest === manifest) {
            selected.delete(key);
            await binding.stop();
          }
          await provider.stop();
          installed.delete(instanceId);
        });
      },
    };
  }

  // Cordis withdraws and rebuilds dependants through this stable service key.
  // Installing another compatible provider never publishes to it.
  async function select(service: DocumentServiceRef, id: string, instanceId = id) {
    await change(service, async (key) => {
      const candidate = installed.get(instanceId);
      if (!candidate || candidate.manifest.id !== id) {
        throw new DocumentServiceError({ service: service.name, reason: "missing" });
      }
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
      if (previous?.manifest === candidate.manifest) {
        await previous.ready();
        return;
      }
      if (previous) {
        selected.delete(key);
        await previous.stop();
      }
      if (!stage.current()) {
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
      try {
        await binding.ready();
      } catch (cause) {
        selected.delete(key);
        await binding.stop();
        throw new DocumentServiceError({ service: service.name, reason: "unavailable", cause });
      }
    });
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
      // An upstream grant can be revoked while its transform is running. Recheck
      // the whole delegation before forwarding that material to the next provider.
      for (const member of chain) yield* access.authorize(member.manifest);
      if (changed())
        return yield* new DocumentServiceError({ service: service.name, reason: "changed" });
      const result = yield* Effect.try({
        try: () => stage.transform(text),
        catch: (cause) =>
          new DocumentServiceError({
            service: stage.manifest.provides.name,
            reason: "failed",
            cause,
          }),
      });
      text =
        typeof result === "string"
          ? result
          : yield* result.pipe(
              Effect.mapError(
                (cause) =>
                  new DocumentServiceError({
                    service: stage.manifest.provides.name,
                    reason: isBusyCause(cause) ? "busy" : "failed",
                    cause,
                  }),
              ),
            );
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
