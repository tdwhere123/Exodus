import * as Layer from "effect/Layer";

import * as ScratchThreadPromotion from "../../legacy-ade/threads/ScratchThreadPromotion.ts";
import * as RuntimeLayer from "../runtime/runtimeLayer.ts";

const layerScratchThreadPromotionProvided = ScratchThreadPromotion.layer.pipe(
  Layer.provide(
    RuntimeLayer.layerThreadManagementProvided.pipe(
      Layer.provideMerge(RuntimeLayer.layerProjectService),
    ),
  ),
  RuntimeLayer.withRuntimeInfrastructure,
);

export const layerProductionWithLegacy = RuntimeLayer.layerProduction.pipe(
  Layer.provideMerge(layerScratchThreadPromotionProvided),
);
