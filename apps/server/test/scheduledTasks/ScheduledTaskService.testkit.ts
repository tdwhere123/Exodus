import * as Layer from "effect/Layer";

import * as SourceAuthorization from "../../src/exodus/authorization/SourceAuthorization.ts";
import * as ScheduledTaskService from "../../src/scheduledTasks/ScheduledTaskService.ts";

export const layer = ScheduledTaskService.layer.pipe(Layer.provide(SourceAuthorization.layer));
