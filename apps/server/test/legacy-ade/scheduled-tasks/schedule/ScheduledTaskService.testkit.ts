import * as Layer from "effect/Layer";

import * as SourceAuthorization from "../../../../src/access/disclosure/SourceAuthorization.ts";
import { layerWebhookObservationConnector } from "../../../../src/composition/connectors/webhookObservationConnector.ts";
import * as ScheduledTaskService from "../../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";

export const layer = ScheduledTaskService.layer.pipe(
  Layer.provide(SourceAuthorization.layer),
  Layer.provide(layerWebhookObservationConnector),
);
