import * as Layer from "effect/Layer";

import { layerSourceAuthorizationFromContext } from "../../../access/session/Authorization.testkit.ts";
import { layerWebhookObservationConnector } from "../../../../src/composition/connectors/webhookObservationConnector.ts";
import * as ScheduledTaskService from "../../../../src/legacy-ade/scheduled-tasks/schedule/ScheduledTaskService.ts";

export const layer = ScheduledTaskService.layer.pipe(
  Layer.provide(layerSourceAuthorizationFromContext),
  Layer.provide(layerWebhookObservationConnector),
);
