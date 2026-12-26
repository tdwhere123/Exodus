import { makeDecideRoomInvitationEnvelope } from "@exodus/client-runtime/conversation";
import type { RoomMessage } from "@exodus/contracts/conversation";
import { CommandError } from "@exodus/contracts/protocol/command";
import type { EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { T, Var } from "gt-react";
import { useState } from "react";

import { newExodusRequestId, useExodusDispatchCommand } from "~/environments/exodus";
import { Button } from "~/ui/primitives/button";
import { useRoomDeliveryProjection } from "../delivery/roomDeliveryProjection";
import "../room.css";

type Attempt = ReturnType<typeof makeDecideRoomInvitationEnvelope>;
const isCommandError = Schema.is(CommandError);

export function ConnectedRoomInvitation({
  environmentId,
  message,
}: {
  readonly environmentId: EnvironmentId;
  readonly message: RoomMessage;
}) {
  const { state, status } = useRoomDeliveryProjection(environmentId, message.roomId);
  const suggestion = state.rooms[message.roomId]?.invitationSuggestions?.find(
    (item) => item.messageId === message.messageId,
  );
  if (!suggestion) return null;
  const { recipientBotId, question, allowReply } = suggestion;
  return (
    <div data-slot="connected-room-callout">
      <div data-slot="connected-room-callout-body">
        <strong>
          <T>
            Invite <Var>{state.bots[recipientBotId]?.name ?? recipientBotId}</Var> to answer?
          </T>
        </strong>
        <span>{question}</span>
        {allowReply && (
          <span>
            <T>The member may also send one public reply back to the coordinator.</T>
          </span>
        )}
        <DecisionButtons
          key={JSON.stringify([environmentId, message.roomId, message.messageId])}
          environmentId={environmentId}
          ready={status === "ready"}
          target={{ roomId: message.roomId, messageId: message.messageId, recipientBotId }}
        />
      </div>
    </div>
  );
}

function DecisionButtons({
  environmentId,
  ready,
  target,
}: {
  readonly environmentId: EnvironmentId;
  readonly ready: boolean;
  readonly target: Omit<Attempt["payload"], "decision">;
}) {
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [feedback, setFeedback] = useState<"sending" | "unknown" | "error" | "syncing" | null>(
    null,
  );
  const disabled = !ready || feedback === "sending" || feedback === "syncing";
  async function submit(envelope: Attempt) {
    setAttempt(envelope);
    setFeedback("sending");
    try {
      const result = await dispatch(environmentId, envelope);
      if (result._tag === "Failure") {
        const error = Cause.squash(result.cause);
        setFeedback(
          isCommandError(error) && error._tag !== "unknown_outcome" ? "error" : "unknown",
        );
        return;
      }
      const { outcome } = result.value;
      setFeedback(
        outcome.kind === "success"
          ? "syncing"
          : outcome.error._tag === "unknown_outcome"
            ? "unknown"
            : "error",
      );
    } catch {
      setFeedback("unknown");
    }
  }
  function decide(decision: "invite" | "skip") {
    void submit(
      makeDecideRoomInvitationEnvelope({ ...target, requestId: newExodusRequestId(), decision }),
    );
  }
  return (
    <>
      <div data-slot="connected-room-inline-row">
        {feedback === "unknown" && attempt ? (
          <Button
            type="button"
            size="xs"
            variant="secondary"
            disabled={!ready}
            onClick={() => void submit(attempt)}
          >
            <T>Check the original decision</T>
          </Button>
        ) : (
          <>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={disabled}
              onClick={() => decide("invite")}
            >
              <T>Invite</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={disabled}
              onClick={() => decide("skip")}
            >
              <T>Skip</T>
            </Button>
          </>
        )}
      </div>
      {feedback === "unknown" && (
        <span role="status">
          <T>Decision not yet confirmed.</T>
        </span>
      )}
      {feedback === "error" && (
        <span role="alert">
          <T>Decision declined. Check the original message, member access and budget.</T>
        </span>
      )}
      {feedback === "syncing" && (
        <span role="status">
          <T>Syncing latest Room state…</T>
        </span>
      )}
    </>
  );
}
