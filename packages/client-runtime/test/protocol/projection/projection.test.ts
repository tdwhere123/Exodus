import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import { BotId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import { BotModelReadiness } from "@exodus/contracts/bot";
import {
  selectBotReadiness,
  selectBotReadinessMap,
} from "@exodus/client-runtime/protocol/projection";
import {
  selectBotReadiness as selectBotReadinessFromModule,
  selectBotReadinessMap as selectBotReadinessMapFromModule,
} from "../../../src/protocol/projection/projection.ts";
import { emptyDomainProjectionState } from "../../../src/protocol/projection/projectionReducer.ts";

const decodeReadiness = Schema.decodeUnknownSync(BotModelReadiness);
const mina = BotId.make("bot-mina");
const nora = BotId.make("bot-nora");
const readyMina = decodeReadiness({
  botId: mina,
  status: "ready",
  model: {
    instanceId: ProviderInstanceId.make("pi-1"),
    model: "local/a",
    effort: "medium",
  },
  reason: null,
});
const unreadyNora = decodeReadiness({
  botId: nora,
  status: "unready",
  model: null,
  reason: "unconfigured",
});

describe("bot readiness selectors", () => {
  it("exposes the same bindings from the projection entrypoint and module", () => {
    expect(selectBotReadinessMap).toBe(selectBotReadinessMapFromModule);
    expect(selectBotReadiness).toBe(selectBotReadinessFromModule);
  });

  it("returns an empty map and missing readiness from an empty snapshot", () => {
    expect(selectBotReadinessMap(emptyDomainProjectionState)).toEqual({});
    expect(selectBotReadiness(emptyDomainProjectionState, mina)).toBeUndefined();
  });

  it("selects ready, unready, and missing bots from a populated map", () => {
    const state = {
      ...emptyDomainProjectionState,
      botReadiness: {
        [mina]: readyMina,
        [nora]: unreadyNora,
      },
    };

    expect(selectBotReadinessMap(state)).toEqual(state.botReadiness);
    expect(selectBotReadiness(state, mina)).toEqual(readyMina);
    expect(selectBotReadiness(state, nora)).toEqual(unreadyNora);
    expect(selectBotReadiness(state, BotId.make("bot-absent"))).toBeUndefined();
  });
});
