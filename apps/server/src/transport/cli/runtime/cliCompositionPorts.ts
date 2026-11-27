import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import type * as DatabaseMaintenance from "../../../host/diagnostics/maintenancePorts.ts";
import type * as ServerConfig from "../../../platform/config/ServerConfig.ts";
import type * as ProjectService from "../../../workspace/project/store/ProjectService.ts";

export class CliCompositionRuntimeError extends Schema.TaggedError<CliCompositionRuntimeError>()(
  "CliCompositionRuntimeError",
  {
    operation: Schema.String,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return this.cause instanceof Error ? this.cause.message : String(this.cause);
  }
}

export const CliDatabaseMaintenanceLayer = Context.Reference<
  () => Effect.Effect<Layer.Layer<DatabaseMaintenance.DatabaseMaintenance>>
>(
  "@exodus/server/transport/cli/runtime/cliCompositionPorts/CliDatabaseMaintenanceLayer",
  {
    defaultValue: () => () =>
      Effect.die("Database maintenance layer is not configured in this CLI runtime."),
  },
);

export const CliRunServer = Context.Reference<
  Effect.Effect<void, CliCompositionRuntimeError, ServerConfig.ServerConfig>
>(
  "@exodus/server/transport/cli/runtime/cliCompositionPorts/CliRunServer",
  {
    defaultValue: () => Effect.die("Server runtime is not configured in this CLI runtime."),
  },
);

export const CliProjectServiceLayer = Context.Reference<
  (
    config: ServerConfig.ServerConfig["Service"],
  ) => Effect.Effect<Layer.Layer<ProjectService.ProjectService, CliCompositionRuntimeError>>
>(
  "@exodus/server/transport/cli/runtime/cliCompositionPorts/CliProjectServiceLayer",
  {
    defaultValue: () => () =>
      Effect.die("Project service layer is not configured in this CLI runtime."),
  },
);
