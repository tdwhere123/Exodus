import type { AgentRuntimeHostPorts } from "@exodus/provider-core/server/AgentRuntimeProtocol";
import type { AnyProviderDriver } from "@exodus/provider-core/server/driver";
import type * as IdAllocator from "@exodus/provider-core/server/IdAllocator";
import type * as McpProviderSessions from "@exodus/provider-core/server/McpProviderSessions";
import type * as ProviderHost from "@exodus/provider-core/server/ProviderHost";
import type * as ProviderLatestVersions from "@exodus/provider-core/server/ProviderLatestVersions";
import * as Context from "effect/Context";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type * as HttpClient from "effect/http/HttpClient";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

export type ProviderDriverEnv =
  | IdAllocator.IdAllocatorV2
  | AgentRuntimeHostPorts
  | McpProviderSessions.McpProviderSessions
  | ProviderHost.ProviderHost
  | ProviderLatestVersions.ProviderLatestVersions
  | ChildProcessSpawner.ChildProcessSpawner
  | FileSystem.FileSystem
  | HttpClient.HttpClient
  | Path.Path;

export type ProviderUsageDriverEnv = Path.Path;

export type RegisteredProviderDriver = AnyProviderDriver<ProviderDriverEnv>;
export type RegisteredUsageDriver = AnyProviderDriver<ProviderDriverEnv, ProviderUsageDriverEnv>;

let defaultProviderDrivers: ReadonlyArray<RegisteredProviderDriver> = [];
let defaultUsageDrivers: ReadonlyArray<RegisteredUsageDriver> = [];

export function registerDefaultProviderDrivers(
  drivers: ReadonlyArray<RegisteredProviderDriver>,
  usageDrivers: ReadonlyArray<RegisteredUsageDriver>,
): void {
  defaultProviderDrivers = drivers;
  defaultUsageDrivers = usageDrivers;
}

export function getDefaultProviderDrivers(): ReadonlyArray<RegisteredProviderDriver> {
  return defaultProviderDrivers;
}

export class ProviderDriversRef extends Context.Reference<ReadonlyArray<RegisteredProviderDriver>>(
  "@exodus/server/execution/provider/registry/ProviderDrivers/ProviderDriversRef",
  {
    defaultValue: () => defaultProviderDrivers,
  },
) {}

export class UsageDriversRef extends Context.Reference<ReadonlyArray<RegisteredUsageDriver>>(
  "@exodus/server/execution/provider/registry/ProviderDrivers/UsageDriversRef",
  {
    defaultValue: () => defaultUsageDrivers,
  },
) {}
