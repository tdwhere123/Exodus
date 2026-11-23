import * as Layer from "effect/Layer";

import * as SourceAuthorization from "../exodus/authorization/SourceAuthorization.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

export const layer = ScheduledTaskService.layer.pipe(Layer.provide(SourceAuthorization.layer));
