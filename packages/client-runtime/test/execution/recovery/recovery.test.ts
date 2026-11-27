import { EventId, NodeId, RuntimeRequestId, BotId } from "@exodus/contracts/protocol/identity";
import type { OrchestrationV2RuntimeRequest } from "@exodus/contracts/execution";
import {
  ProjectionCursor,
  type DomainProjectionSnapshot,
  type DomainProjectionStreamItem,
} from "@exodus/contracts/protocol/projection";
import * as DateTime from "effect/DateTime";
import { expect, it } from "vite-plus/test";

import {
  applySnapshotReset,
  applyStreamDeltaAfterSnapshot,
  createRecoverySyncState,
  isRuntimeRequestExpiredAfterRestart,
  selectExpiredApprovals,
} from "../../../src/execution/recovery/recovery.ts";

const at = "2026-11-26T00:00:00.000Z";
const cursor = (sequence: number) => ProjectionCursor.make({ streamId: "server", sequence });
const botId = BotId.make("bot:restored");

it("replaces projection state and rejects deltas at or before the snapshot cursor", () => {
  const snapshot: DomainProjectionSnapshot = {
    cursor: cursor(5),
    bots: [],
    grants: [],
    conversations: [],
    bindings: [],
    currentBindings: [],
  };
  const removal = (sequence: number): Extract<DomainProjectionStreamItem, { kind: "delta" }> => ({
    kind: "delta",
    delta: {
      cursor: cursor(sequence),
      event: {
        eventId: EventId.make(`event:${sequence}`),
        requestId: null,
        occurredAt: at,
        change: { kind: "remove", key: { entity: "bot", botId }, version: 4 },
      },
    },
  });
  const initial = createRecoverySyncState();
  expect(applyStreamDeltaAfterSnapshot(initial, removal(3))).toBe(initial);
  const beforeRestart = applyStreamDeltaAfterSnapshot(applySnapshotReset(snapshot), removal(9));
  expect(beforeRestart.cursor).toEqual(cursor(9));
  const recovered = applySnapshotReset({ ...snapshot, cursor: cursor(8) });
  expect(recovered.cursor).toEqual(cursor(8));
  expect(recovered.watermarks).toEqual({});
  expect(applyStreamDeltaAfterSnapshot(recovered, removal(7))).toBe(recovered);
  expect(applyStreamDeltaAfterSnapshot(recovered, removal(8))).toBe(recovered);
  expect(applyStreamDeltaAfterSnapshot(recovered, removal(10)).cursor).toEqual(cursor(10));
});

it("selects expired approvals from the authoritative request statuses", () => {
  const expired: OrchestrationV2RuntimeRequest = {
    id: RuntimeRequestId.make("request:lost"),
    nodeId: NodeId.make("node:lost"),
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "permission",
    status: "expired",
    responseCapability: { type: "not_resumable", reason: "Server restarted" },
    createdAt: DateTime.makeUnsafe(at),
    resolvedAt: DateTime.makeUnsafe(at),
  };
  const pending = { ...expired, status: "pending" as const, resolvedAt: null };
  const expiredQuestion = { ...expired, kind: "user_input" as const };
  expect(isRuntimeRequestExpiredAfterRestart(expired)).toBe(true);
  expect(isRuntimeRequestExpiredAfterRestart(pending)).toBe(false);
  expect(selectExpiredApprovals([pending, expired, expiredQuestion])).toEqual([expired]);
});
