import {
  makeReconcileRoomDeliveryEnvelope,
  makeRetryRoomDeliveryEnvelope,
} from "@exodus/client-runtime/conversation";
import {
  RoomReconcileDeliveryCommand,
  type RecipientDelivery,
} from "@exodus/contracts/conversation";
import { CommandError, type CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { T, useGT, useLocale } from "gt-react";
import { useRef, useState } from "react";

import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { InlineButton } from "~/ui/primitives/button";
import {
  clearRoomDeliveryAttempt,
  readRoomDeliveryAttempt,
  rememberRoomDeliveryAttempt,
  roomDeliveryAttemptSettled,
  type RoomDeliveryAttemptAction,
} from "./roomDeliveryController";

type Feedback = "pending" | "accepted" | "unknown" | "error";
const isCommandError = Schema.is(CommandError);

export function RoomDeliveryAction({
  environmentId,
  roomId,
  delivery: { deliveryId, version },
  action,
  name,
  locked = false,
  createEnvelope,
}: {
  readonly environmentId: EnvironmentId;
  readonly roomId: RoomId;
  readonly delivery: Pick<RecipientDelivery, "deliveryId" | "version">;
  readonly action: RoomDeliveryAttemptAction | "reconcile";
  readonly name: string;
  readonly locked?: boolean;
  readonly createEnvelope?: (requestId: string) => CommandEnvelope | null | undefined;
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const inFlight = useRef(false);
  const check = action === "reconcile";
  const unresolved = !check && readRoomDeliveryAttempt(environmentId, action, deliveryId) !== null;
  const [feedback, setFeedback] = useState<Feedback | null>(unresolved ? "unknown" : null);

  async function submit(envelope: CommandEnvelope) {
    const result = await dispatch(environmentId, envelope);
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      return isCommandError(error) && error._tag !== "unknown_outcome" ? "error" : "unknown";
    }
    const receipt = result.value;
    if (receipt.command !== envelope.command || receipt.requestId !== envelope.requestId)
      return "unknown";
    if (receipt.command === RoomReconcileDeliveryCommand && receipt.outcome.kind === "success") {
      const delivery = receipt.outcome.value;
      if (
        delivery.deliveryId !== deliveryId ||
        delivery.roomId !== roomId ||
        delivery.status === "unknown"
      )
        return "unknown";
    }
    if (receipt.outcome.kind === "success") return "accepted";
    return receipt.outcome.error._tag === "unknown_outcome" ? "unknown" : "error";
  }

  async function handleClick() {
    if (inFlight.current) return;
    inFlight.current = true;
    setFeedback("pending");
    try {
      // Checking never creates a new attempt. A fresh query can see a late receipt.
      const saved = check ? null : readRoomDeliveryAttempt(environmentId, action, deliveryId);
      const requestId = saved?.requestId ?? newExodusRequestId();
      const input = { requestId, roomId, deliveryId, expectedVersion: version };
      const envelope =
        saved?.envelope ??
        (check
          ? makeReconcileRoomDeliveryEnvelope(input)
          : createEnvelope
            ? createEnvelope(requestId)
            : action === "retry"
              ? makeRetryRoomDeliveryEnvelope(input)
              : null);
      if (!envelope) {
        setFeedback("error");
        inFlight.current = false;
        return;
      }
      if (!check && !saved)
        rememberRoomDeliveryAttempt(environmentId, { action, deliveryId, requestId, envelope });
      const outcome = await submit(envelope);
      if (!check && roomDeliveryAttemptSettled(outcome))
        clearRoomDeliveryAttempt(environmentId, action, deliveryId);
      setFeedback(outcome);
    } catch {
      setFeedback("unknown");
    }
    inFlight.current = false;
  }

  const isRetry = action === "retry";
  const isCancel = action === "cancel";
  return (
    <>
      <InlineButton
        data-slot="room-delivery-action"
        tone={isRetry || check ? "muted" : "destructive"}
        aria-label={
          check
            ? zh
              ? gt("核对给 {name} 的投递", { name })
              : gt("Check delivery to {name}", { name })
            : isRetry
              ? gt("Retry delivery to {name}", { name })
              : isCancel
                ? gt("Cancel delivery to {name}", { name })
                : gt("Stop {name}", { name })
        }
        disabled={locked || feedback === "pending" || feedback === "accepted"}
        onClick={() => void handleClick()}
      >
        {check ? (
          zh ? (
            gt("核对")
          ) : (
            gt("Check")
          )
        ) : isRetry ? (
          zh ? (
            gt("重试")
          ) : (
            gt("Retry")
          )
        ) : isCancel ? (
          <T>Cancel</T>
        ) : (
          <T>Stop</T>
        )}
      </InlineButton>
      {feedback === "pending" && (
        <span role="status">
          <T>Sending request…</T>
        </span>
      )}
      {feedback === "accepted" && (
        <span role="status">
          <T>Request accepted.</T>
        </span>
      )}
      {feedback === "unknown" && (
        <span role="status">
          {check ? (
            zh ? (
              gt("尚未确认投递结果")
            ) : (
              gt("Delivery is still unconfirmed.")
            )
          ) : (
            <T>The same request is still unresolved.</T>
          )}
        </span>
      )}
      {feedback === "error" && (
        <span role="alert">
          <T>Could not complete the request.</T>
        </span>
      )}
    </>
  );
}
