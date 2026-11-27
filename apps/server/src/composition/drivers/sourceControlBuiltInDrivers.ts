import * as SourceControlRateLimit from "@exodus/source-control-core/server/SourceControlRateLimit";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import {
  SourceControlDrivers,
  type SourceControlDriverEntry,
} from "../../workspace/source-control/forge/SourceControlDrivers.ts";
import * as ServerSourceControlHost from "../../workspace/source-control/forge/ServerSourceControlHost.ts";
import { BUILT_IN_SOURCE_CONTROL_DRIVER_LIST } from "./sourceControlDefinitions.ts";

export { SourceControlDrivers, type SourceControlDriverEntry };

const make = Effect.forEach(BUILT_IN_SOURCE_CONTROL_DRIVER_LIST, (driver) =>
  driver.make.pipe(Effect.map((instance) => ({ driver, instance }))),
);

export const layer = Layer.effect(SourceControlDrivers, make).pipe(
  Layer.provideMerge(ServerSourceControlHost.layer),
  Layer.provideMerge(SourceControlRateLimit.layer),
);
