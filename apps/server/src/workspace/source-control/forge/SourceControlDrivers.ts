import type {
  SourceControlDriver,
  SourceControlDriverInstance,
} from "@exodus/source-control-core/server/driver";
import * as Context from "effect/Context";

export interface SourceControlDriverEntry {
  readonly driver: Pick<SourceControlDriver, "kind" | "definition">;
  readonly instance: SourceControlDriverInstance;
}

/** Every driver's instance, in registry order. Everything that reads a host reads it here. */
export class SourceControlDrivers extends Context.Service<
  SourceControlDrivers,
  ReadonlyArray<SourceControlDriverEntry>
>()("@exodus/server/workspace/source-control/forge/SourceControlDrivers") {}
