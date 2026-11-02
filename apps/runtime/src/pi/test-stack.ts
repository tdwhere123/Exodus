import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  fauxProvider,
  type FauxProviderHandle,
  type FauxResponseStep,
} from "@earendil-works/pi-ai/providers/faux";
import type { Extension, HarnessSettings, Registry } from "@earendil-works/pi-durable";
import { openPiHost, type PiHost, BACKGROUND_CONTEXT } from "./host.js";
import { buildRegistry } from "./extensions.js";

export { BACKGROUND_CONTEXT };

export async function shortDir(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix.slice(0, 12)));
}

export type Stack = {
  host: PiHost;
  faux: FauxProviderHandle;
  registry: Registry;
  dbPath?: string | undefined;
};

export async function openTestStack(options: {
  extensions?: readonly Extension[];
  responses?: FauxResponseStep[];
  sqlitePath?: string;
  modelId?: string;
  cwd?: string;
  settings?: HarnessSettings;
}): Promise<Stack> {
  const faux = fauxProvider({
    models: [
      { id: "faux-1", name: "faux-1" },
      { id: "faux-2", name: "faux-2" },
    ],
  });
  if (options.responses) faux.setResponses(options.responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = buildRegistry(options.extensions ?? []);
  const storage = options.sqlitePath
    ? ({ kind: "sqlite" as const, path: options.sqlitePath })
    : ({ kind: "memory" as const });
  const host = await openPiHost({
    storage,
    registry,
    harness: {
      models,
      ...(options.settings ? { settings: options.settings } : {}),
      ...(options.cwd
        ? {
            env: async (target: { cwd?: string }, context) => {
              const { createSecureEnvFactory } = await import("./secure-env.js");
              const factory = createSecureEnvFactory(options.cwd!);
              return factory(
                {
                  conversationId: 0 as never,
                  cwd: target.cwd ?? options.cwd!,
                  read: {} as never,
                },
                context,
              );
            },
          }
        : {}),
    },
  });
  const root = await host.root();
  await root.configure(
    {
      model: { provider: "faux", modelId: options.modelId ?? "faux-1" },
      thinkingLevel: "off",
      ...(options.extensions
        ? {
            extensions: [...options.extensions],
            tools: options.extensions.flatMap((e) => e.tools ?? []),
          }
        : {}),
    },
    BACKGROUND_CONTEXT,
  );
  return { host, faux, registry, dbPath: options.sqlitePath };
}
