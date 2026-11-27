import { resolveInstanceTerminalEnvironment } from "@exodus/provider-pi/server/usage";

import { deriveProviderInstanceConfigMap } from "../../execution/provider/registry/ProviderInstanceRegistryHydration.ts";
import type { TerminalProviderEnvironmentConfig } from "../../workspace/terminal/providerInstanceEnvironment.ts";

export const terminalProviderEnvironment: TerminalProviderEnvironmentConfig = {
  deriveProviderInstanceConfigMap,
  resolveInstanceTerminalEnvironment,
};
