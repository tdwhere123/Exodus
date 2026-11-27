import { assert, it } from "@effect/vitest";
import * as Schema from "effect/Schema";

import {
  DomainProjectionChange,
  DomainProjectionSnapshot,
  DomainProjectionStreamItem,
} from "@exodus/contracts/protocol/projection";

const decodeStreamItem = Schema.decodeUnknownSync(DomainProjectionStreamItem);
const encodeStreamItem = Schema.encodeSync(DomainProjectionStreamItem);
const decodeChange = Schema.decodeUnknownSync(DomainProjectionChange);
const encodeChange = Schema.encodeSync(DomainProjectionChange);
const decodeSnapshot = Schema.decodeUnknownSync(DomainProjectionSnapshot);

const timestamp = "2026-11-26T00:00:00.000Z";

it("round-trips keyed versioned bot_readiness upserts and removals in domain projection deltas", () => {
  const readyChange = {
    kind: "upsert",
    entity: {
      entity: "bot_readiness",
      version: 2,
      value: {
        botId: "bot-1",
        status: "ready",
        model: { instanceId: "pi", model: "claude-sonnet-4-5", effort: "medium" },
        reason: null,
      },
    },
  } as const;
  assert.deepEqual(encodeChange(decodeChange(readyChange)), readyChange);

  const removeChange = {
    kind: "remove",
    key: { entity: "bot_readiness", botId: "bot-1" },
    version: 3,
  } as const;
  assert.deepEqual(encodeChange(decodeChange(removeChange)), removeChange);

  const streamItem = {
    kind: "delta",
    delta: {
      cursor: { streamId: "exodus", sequence: 7 },
      event: {
        eventId: "evt-readiness-2",
        requestId: null,
        occurredAt: timestamp,
        change: readyChange,
      },
    },
  } as const;
  assert.deepEqual(encodeStreamItem(decodeStreamItem(streamItem)), streamItem);

  assert.throws(() =>
    decodeChange({
      kind: "upsert",
      entity: {
        entity: "bot_readiness",
        version: 0,
        value: readyChange.entity.value,
      },
    }),
  );

  const snapshot = decodeSnapshot({
    cursor: { streamId: "exodus", sequence: 7 },
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
    botReadiness: [readyChange.entity.value],
  });
  assert.equal(snapshot.botReadiness?.length, 1);
});
