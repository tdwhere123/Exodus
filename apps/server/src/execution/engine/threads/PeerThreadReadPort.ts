import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadManagement from "./ThreadManagementService.ts";

export interface PeerThreadReadPortShape {
  readonly getThreadShell: ThreadManagement.ThreadManagementService["Service"]["getThreadShell"];
  readonly getThreadHistoryPage: ThreadManagement.ThreadManagementService["Service"]["getThreadHistoryPage"];
  readonly getTurnItem: ThreadManagement.ThreadManagementService["Service"]["getTurnItem"];
}

export class PeerThreadReadPort extends Context.Service<
  PeerThreadReadPort,
  PeerThreadReadPortShape
>()("@exodus/server/execution/engine/threads/PeerThreadReadPort") {}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagement.ThreadManagementService;
  return PeerThreadReadPort.of({
    getThreadShell: threads.getThreadShell,
    getThreadHistoryPage: threads.getThreadHistoryPage,
    getTurnItem: threads.getTurnItem,
  });
});

export const layer = Layer.effect(PeerThreadReadPort, make);
