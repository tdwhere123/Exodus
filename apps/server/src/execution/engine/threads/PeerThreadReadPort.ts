import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { ProjectionStoreV2 } from "../projection/ProjectionStore.ts";
import { makeTurnItemQuery } from "./ThreadHistory.ts";

export interface PeerThreadReadPortShape {
  readonly getThreadShell: ProjectionStoreV2["Service"]["getThreadShell"];
  readonly getThreadHistoryPage: ProjectionStoreV2["Service"]["getThreadHistoryPage"];
  readonly getTurnItem: ReturnType<typeof makeTurnItemQuery>;
}

export class PeerThreadReadPort extends Context.Service<
  PeerThreadReadPort,
  PeerThreadReadPortShape
>()("@exodus/server/execution/engine/threads/PeerThreadReadPort") {}

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStoreV2;
  return PeerThreadReadPort.of({
    getThreadShell: projections.getThreadShell,
    getThreadHistoryPage: projections.getThreadHistoryPage,
    getTurnItem: makeTurnItemQuery(projections.getTurnItem),
  });
});

export const layer = Layer.effect(PeerThreadReadPort, make);
