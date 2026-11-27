import * as Layer from "effect/Layer";

import * as RelayDeliveryProof from "../../legacy-ade/scheduled-tasks/webhook/RelayDeliveryProof.ts";
import * as WebhookRoute from "../../legacy-ade/scheduled-tasks/webhook/webhookRoute.ts";

export const layerWebhookApiGroup = WebhookRoute.layer.pipe(
  Layer.provide(RelayDeliveryProof.layer),
);
