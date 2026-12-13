import type { ServerConfig } from "@exodus/contracts/host";
import * as Context from "effect/Context";

// Composition publishes only declarative metadata; reading it must not wake a lazy service.
export class BundledApps extends Context.Reference<ServerConfig["bundledApps"]>(
  "@exodus/server/host/settings/bundledApps/BundledApps",
  { defaultValue: () => undefined },
) {}
