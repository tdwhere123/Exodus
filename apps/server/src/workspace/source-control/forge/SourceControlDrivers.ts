import type { SourceControlProviderKind } from "@exodus/contracts/workspace";
import type {
  SourceControlDriver,
  SourceControlDriverInstance,
} from "@exodus/source-control-core/server/driver";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface SourceControlDriverEntry {
  readonly driver: Pick<SourceControlDriver, "kind" | "definition">;
  readonly instance: SourceControlDriverInstance;
}

export interface SourceControlDriverLookup {
  readonly get: (
    kind: SourceControlProviderKind,
  ) => Effect.Effect<SourceControlDriverEntry | undefined>;
  /** Already-built instance, or undefined when this host has not been used. */
  readonly peek: (kind: SourceControlProviderKind) => SourceControlDriverEntry | undefined;
  readonly loadAll: Effect.Effect<ReadonlyArray<SourceControlDriverEntry>>;
}

/** Test and isolated runtimes that already hold every instance. */
export const fromEntries = (
  entries: ReadonlyArray<SourceControlDriverEntry>,
): SourceControlDriverLookup => ({
  get: (kind) => Effect.succeed(entries.find((entry) => entry.driver.kind === kind)),
  peek: (kind) => entries.find((entry) => entry.driver.kind === kind),
  loadAll: Effect.succeed(entries),
});

/** Every driver's instance, loaded once per kind when that host is first used. */
export class SourceControlDrivers extends Context.Service<
  SourceControlDrivers,
  SourceControlDriverLookup
>()("@exodus/server/workspace/source-control/forge/SourceControlDrivers") {}
