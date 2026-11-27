import type { ServerSettings } from "@exodus/contracts/host";
import {
  ProviderInstanceId,
  type ProviderInstanceConfigMap,
  type ProviderInstanceEnvironment,
} from "@exodus/contracts/protocol/identity";
import {
  TerminalProviderEnvironmentError,
  TerminalProviderInstanceNotFoundError,
} from "@exodus/contracts/workspace";
import * as Effect from "effect/Effect";
import type * as Path from "effect/Path";
import type { ServerSettingsService } from "../../host/settings/serverSettings.ts";

export interface TerminalProviderEnvironmentConfig {
  readonly deriveProviderInstanceConfigMap: (settings: ServerSettings) => ProviderInstanceConfigMap;
  readonly resolveInstanceTerminalEnvironment: (
    driver: string,
    instanceEnvironment: ProviderInstanceEnvironment | undefined,
    baseDir: string,
    path: Path.Path,
    overlay?: Record<string, string>,
  ) => Effect.Effect<NodeJS.ProcessEnv>;
}

export const resolveProviderInstanceTerminalEnvironment = Effect.fn(
  "terminal.resolveProviderInstanceTerminalEnvironment",
)(function* (input: {
  readonly providerEnvironment: TerminalProviderEnvironmentConfig;
  readonly serverSettings: ServerSettingsService["Service"];
  readonly path: Path.Path;
  readonly rawProviderInstanceId: string;
  readonly env: Record<string, string> | undefined;
  readonly baseDir: string;
}) {
  const providerInstanceId = ProviderInstanceId.make(input.rawProviderInstanceId);
  const settings = yield* input.serverSettings.getSettings.pipe(
    Effect.mapError((cause) => new TerminalProviderEnvironmentError({ providerInstanceId, cause })),
  );
  const instance =
    input.providerEnvironment.deriveProviderInstanceConfigMap(settings)[providerInstanceId];
  if (instance === undefined) {
    return yield* new TerminalProviderInstanceNotFoundError({ providerInstanceId });
  }

  const resolved = yield* input.providerEnvironment.resolveInstanceTerminalEnvironment(
    instance.driver,
    instance.environment,
    input.baseDir,
    input.path,
    input.env,
  );

  return Object.fromEntries(
    Object.entries(resolved).filter((entry): entry is [string, string] => entry[1] !== undefined),
  );
});
