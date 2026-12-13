import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@exodus/client-runtime/protocol/identity";
import type { MessageId } from "@exodus/contracts/conversation";
import { CommandError, type CommandEnvelope } from "@exodus/contracts/protocol/command";
import type { EnvironmentId, RoomId, ThreadId } from "@exodus/contracts/protocol/identity";
import * as Cause from "effect/Cause";
import * as Schema from "effect/Schema";
import { Atom } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { useRef, useState, type ReactNode } from "react";

import { resolveNeighborPortrait } from "~/domains/relations/avatar/NeighborAvatar";
import {
  newExodusRequestId,
  useExodusDispatchCommand,
  useExodusDomainProjection,
} from "~/environments/exodus";
import { environmentThreadDetails } from "~/environments/threads";
import { InlineButton } from "~/ui/primitives/button";

import { selectRoomMessageDeliveries } from "./roomDeliverySource";
import { RoomPendingApprovals } from "./RoomPendingApprovals";
import { RoomDeliveryStrip } from "../RoomDeliveryStrip";
import type { RoomDelivery } from "../roomTypes";
import { makeCancelRoomDeliveryEnvelope } from "@exodus/client-runtime/conversation";
import {
  buildRetryFailedRecipientsEnvelope,
  buildStopRoomMemberEnvelope,
  clearRoomDeliveryAttempt,
  projectRoomDeliveryRuns,
  projectRoomMessageDeliveries,
  readRoomDeliveryAttempt,
  rememberRoomDeliveryAttempt,
  resolveRoomReplyStatus,
  roomDeliveryActionKey,
  roomDeliveryAttemptSettled,
  unresolvedRoomDeliveryAttempt,
  type RoomDeliveryRun,
  type RoomMemberDelivery,
} from "./roomDeliveryController";
import "./roomDelivery.css";

const deliveryRunsAtom = Atom.family((keys: string) => {
  const threads = (JSON.parse(keys) as string[]).map(parseThreadKey);
  return Atom.make((get) => {
    const runs = new Map<ThreadId, readonly RoomDeliveryRun[]>();
    for (const ref of threads) {
      const thread = get(environmentThreadDetails.quietThreadAtom(ref));
      if (thread !== null) runs.set(ref.threadId, projectRoomDeliveryRuns(thread.projection));
    }
    return runs;
  });
});

type Action = "retry" | "stop" | "cancel";
type Feedback = "pending" | "accepted" | "unknown" | "error";
const isCommandError = Schema.is(CommandError);

function DeliveryAction({
  action,
  name,
  unresolved,
  locked,
  submit,
}: {
  readonly action: Action;
  readonly name: string;
  readonly unresolved: boolean;
  readonly locked: boolean;
  readonly submit: () => Promise<Exclude<Feedback, "pending">>;
}) {
  const gt = useGT();
  const inFlight = useRef(false);
  const [feedback, setFeedback] = useState<Feedback | null>(unresolved ? "unknown" : null);
  const [trackedUnresolved, setTrackedUnresolved] = useState(unresolved);
  if (unresolved !== trackedUnresolved) {
    setTrackedUnresolved(unresolved);
    if (!unresolved && feedback === "unknown") setFeedback("accepted");
  }
  const isRetry = action === "retry";
  const isCancel = action === "cancel";

  async function handleClick() {
    if (inFlight.current) return;
    inFlight.current = true;
    setFeedback("pending");
    let outcome: Exclude<Feedback, "pending">;
    try {
      outcome = await submit();
    } catch {
      outcome = "unknown";
    }
    inFlight.current = false;
    setFeedback(outcome);
  }

  return (
    <>
      <InlineButton
        data-slot="room-delivery-action"
        tone={isRetry ? "muted" : "destructive"}
        aria-label={
          isRetry
            ? gt("Retry delivery to {name}", { name })
            : isCancel
              ? gt("Cancel delivery to {name}", { name })
              : gt("Stop {name}", { name })
        }
        disabled={locked || feedback === "pending" || feedback === "accepted"}
        onClick={() => void handleClick()}
      >
        {isRetry ? <T>Retry</T> : isCancel ? <T>Cancel</T> : <T>Stop</T>}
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
          <T>The same request is still unresolved.</T>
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

function stripStatus(
  { delivery, run }: RoomMemberDelivery,
  current: boolean,
): RoomDelivery["status"] {
  if (delivery.status === "rejected") return "failed";
  if (delivery.status !== "native_accepted") return delivery.status;
  if (run?.approvalRequestIds?.length) return "awaiting_approval";
  if (current && run?.activity && run.status === "running") return run.activity;
  if (run?.steerDeliveryStatus !== undefined) return run.steerDeliveryStatus;
  switch (run?.status) {
    case "preparing":
    case "starting":
      return "dispatching";
    case "running":
    case "completed":
    case "failed":
    case "cancelled":
      return run.status;
    case "interrupted":
    case "rolled_back":
      return "stopped";
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case undefined:
      return delivery.nativeAcceptance.runId == null ? "accepted" : "unknown";
  }
}

interface ConnectedRoomDeliveryStripProps {
  readonly environmentId: EnvironmentId;
  readonly roomId: RoomId;
  readonly messageId: MessageId;
  readonly defaultExpanded?: boolean;
}

export function ConnectedRoomDeliveryStrip({
  environmentId,
  roomId,
  messageId,
  defaultExpanded,
}: ConnectedRoomDeliveryStripProps) {
  const gt = useGT();
  const projection = useExodusDomainProjection(environmentId);
  const { state } = projection;
  const dispatch = useExodusDispatchCommand({ reportFailure: false });
  const threadKeys = new Set<string>();
  for (const delivery of selectRoomMessageDeliveries(state, roomId, messageId)) {
    if (delivery.status === "native_accepted" && delivery.nativeAcceptance.runId !== null) {
      threadKeys.add(threadKey({ environmentId, threadId: delivery.nativeAcceptance.threadId }));
    }
  }
  const runsByThread = useAtomValue(deliveryRunsAtom(JSON.stringify([...threadKeys].sort())));
  const rows = projectRoomMessageDeliveries(state, roomId, messageId, runsByThread);
  const message = state.roomMessages[messageId];
  if (message?.roomId !== roomId) return null;

  async function submit(envelope: CommandEnvelope | undefined | null) {
    if (envelope == null) return "error";
    const result = await dispatch(environmentId, envelope);
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      return isCommandError(error) && error._tag !== "unknown_outcome" ? "error" : "unknown";
    }
    const { outcome } = result.value;
    if (outcome.kind === "success") return "accepted";
    return outcome.error._tag === "unknown_outcome" ? "unknown" : "error";
  }

  const allowActions = projection.status === "ready" && state.resync === null;
  const presented = rows.map((row) => {
    const portrait = resolveNeighborPortrait(row.bot?.avatar);
    return {
      row,
      display: {
        botId: row.botId ?? row.delivery.deliveryId,
        name: row.bot?.name ?? gt("Unavailable member"),
        status: stripStatus(row, allowActions),
        ...(portrait.src === null ? {} : { portraitSrc: portrait.src }),
        ...(portrait.opticalCenter === null ? {} : { opticalCenter: portrait.opticalCenter }),
      },
    };
  });
  const interrupted = resolveRoomReplyStatus(state, message) === "interrupted";
  if (!interrupted && presented.length === 0) return null;

  const details = new Map<string, ReactNode>();
  for (const entry of presented) {
    const { row, display } = entry;
    const { botId, name } = display;
    const { delivery, run } = row;
    const { deliveryId } = delivery;
    const saved = unresolvedRoomDeliveryAttempt(environmentId, deliveryId);
    const offered =
      allowActions && saved === null
        ? row.canRetry
          ? "retry"
          : row.canStop
            ? "stop"
            : row.canCancel
              ? "cancel"
              : null
        : null;
    const action = saved?.action ?? offered;
    const waiting =
      delivery.status === "native_accepted" &&
      run?.status === "waiting" &&
      !run.approvalRequestIds?.length;
    if (action === null && !waiting) continue;

    details.set(
      botId,
      <div data-slot="room-delivery-detail">
        {waiting && <T>Waiting</T>}
        {action !== null && (
          <DeliveryAction
            key={roomDeliveryActionKey(environmentId, action, row)}
            action={action}
            name={name}
            locked={!allowActions}
            unresolved={saved?.action === action}
            submit={() => {
              const remembered = readRoomDeliveryAttempt(environmentId, action, deliveryId);
              const envelope =
                remembered?.envelope ??
                (action === "retry"
                  ? buildRetryFailedRecipientsEnvelope({
                      state,
                      roomId,
                      messageId,
                      deliveryIds: [deliveryId],
                      createRequestId: () => remembered?.requestId ?? newExodusRequestId(),
                    })[0]
                  : action === "cancel"
                    ? makeCancelRoomDeliveryEnvelope({
                        requestId: remembered?.requestId ?? newExodusRequestId(),
                        roomId,
                        deliveryId,
                        ...(delivery.version === undefined
                          ? {}
                          : { expectedVersion: delivery.version }),
                      })
                    : buildStopRoomMemberEnvelope({
                        state,
                        roomId,
                        messageId,
                        deliveryId,
                        runsByThread,
                        createRequestId: () => remembered?.requestId ?? newExodusRequestId(),
                      }));
              if (envelope == null) return Promise.resolve("error" as const);
              if (remembered === null) {
                rememberRoomDeliveryAttempt(environmentId, {
                  action,
                  deliveryId,
                  requestId: envelope.requestId,
                  envelope,
                });
              }
              return submit(envelope).then((outcome) => {
                if (roomDeliveryAttemptSettled(outcome)) {
                  clearRoomDeliveryAttempt(environmentId, action, deliveryId);
                }
                return outcome;
              });
            }}
          />
        )}
      </div>,
    );
  }
  return (
    <div>
      {interrupted && (
        <span data-slot="room-delivery-detail">
          <T>Interrupted</T>
        </span>
      )}
      {allowActions &&
        presented.map(({ row, display }) =>
          row.run?.approvalRequestIds?.length ? (
            <RoomPendingApprovals
              key={row.delivery.deliveryId}
              environmentId={environmentId}
              threadId={row.run.threadId}
              name={display.name}
              requestIds={row.run.approvalRequestIds}
            />
          ) : null,
        )}
      <RoomDeliveryStrip
        deliveries={presented.map(({ display }) => display)}
        recipientDetail={(botId) => details.get(botId)}
        {...(defaultExpanded === undefined ? {} : { defaultExpanded })}
      />
    </div>
  );
}
