import { describe, expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope } from "@exodus/contracts/access";
import {
  RuntimeRequestId,
  ThreadId,
  DeliveryId,
  EntityVersion,
  WorkAttemptId,
  WorkItemId,
} from "@exodus/contracts/protocol/identity";
import { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  WorkAnswerRuntimeRequestCommand,
  WorkCancelCommand,
  WorkMarkUiDeliveredCommand,
  WorkMarkUserViewedCommand,
  WorkRetryCommand,
} from "@exodus/contracts/work";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";

import * as EnvironmentRegistry from "../../../src/host/connection/supervisor/registry.ts";
import { createExodusDispatchCommand } from "../../../src/protocol/command/command.ts";
import {
  makeAnswerWorkRuntimeRequestEnvelope,
  makeCancelWorkEnvelope,
  makeMarkWorkUiDeliveredEnvelope,
  makeMarkWorkUserViewedEnvelope,
  makeRetryWorkEnvelope,
} from "../../../src/work/item/envelopes.ts";

const t2 = "2026-11-26T00:01:00.000Z";
const t3 = "2026-11-26T00:02:00.000Z";

const decodeEnvelope = Schema.decodeSync(CommandEnvelope);

const work1 = WorkItemId.make("work-1");
const att2 = WorkAttemptId.make("att-2");
const del1 = DeliveryId.make("del-1");
const childThread2 = ThreadId.make("thread-worker-2");

describe("Work client-runtime envelopes and selectors", () => {
  it("builds valid command envelopes and binds dispatch to operate permission", () => {
    const dispatch = createExodusDispatchCommand(
      Atom.runtime(
        Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.die("Only validates work dispatch metadata"),
        ),
      ),
    );
    const envelopes = [
      makeCancelWorkEnvelope({
        requestId: "req-cancel",
        workItemId: work1,
        expectedVersion: EntityVersion.make(1),
      }),
      makeRetryWorkEnvelope({
        requestId: "req-retry",
        workItemId: work1,
        expectedVersion: EntityVersion.make(2),
        prompt: "Retry with full logs.",
      }),
      makeMarkWorkUiDeliveredEnvelope({
        requestId: "req-ui-delivered",
        deliveryId: del1,
        expectedVersion: EntityVersion.make(1),
        deliveredAt: t2,
      }),
      makeMarkWorkUserViewedEnvelope({
        requestId: "req-user-viewed",
        deliveryId: del1,
        expectedVersion: EntityVersion.make(2),
        viewedAt: t3,
      }),
      makeAnswerWorkRuntimeRequestEnvelope({
        requestId: "req-answer",
        workItemId: work1,
        attemptId: att2,
        childThreadId: childThread2,
        runtimeRequestId: RuntimeRequestId.make("rt-req-1"),
        response: { kind: "approval", decision: "accept" },
      }),
    ];

    expect(envelopes.map((item) => item.command)).toEqual([
      WorkCancelCommand,
      WorkRetryCommand,
      WorkMarkUiDeliveredCommand,
      WorkMarkUserViewedCommand,
      WorkAnswerRuntimeRequestCommand,
    ]);
    for (const envelope of envelopes) {
      expect(decodeEnvelope(envelope)).toEqual(envelope);
      expect(dispatch.requiredScopes(envelope)).toEqual([AuthOrchestrationOperateScope]);
    }
    expect("actor" in (envelopes[4]?.payload ?? {})).toBe(false);
  });
});
