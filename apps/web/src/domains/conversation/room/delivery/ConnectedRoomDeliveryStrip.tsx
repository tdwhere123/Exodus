import { useAtomValue } from "@effect/atom-react";
import { createTimelineCommands } from "@exodus/client-runtime/conversation/timeline";
import { parseThreadKey, threadKey } from "@exodus/client-runtime/protocol/identity";
import type {
  MessageId,
  RecipientDelivery,
  RoomMessage,
  TimelineRoomHistoryResponse,
} from "@exodus/contracts/conversation";
import type { EnvironmentId, RoomId, ThreadId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { T, useGT, useLocale } from "gt-react";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { RoomDeliveryAction } from "./RoomDeliveryAction";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/rpc/atomHooks";
import { InlineButton } from "~/ui/primitives/button";
import { environmentThreadDetails } from "~/environments/threads";
import { ThinkingDots } from "~/ui/motion/ActivityShimmer";
import { CaretDown, DotsThree } from "~/ui/icons";
import { Popover, PopoverTrigger, PopoverPopup } from "~/ui/overlays/popover";

import { useRoomDeliveryProjection } from "./roomDeliveryProjection";
import { selectRoomMessageDeliveries } from "./roomDeliverySource";
import { RoomPendingApprovals } from "./RoomPendingApprovals";
import { DeliveryRow, namedDeliveryStatus } from "../RoomDeliveryStrip";
import type { RoomDelivery } from "../roomTypes";
import { makeCancelRoomDeliveryEnvelope } from "@exodus/client-runtime/conversation";
import {
  buildRetryFailedRecipientsEnvelope,
  buildStopRoomMemberEnvelope,
  projectRoomDeliveryRuns,
  projectRoomDeliveryRows,
  projectRoomMessageDeliveries,
  roomDeliveryActionKey,
  type RoomDeliveryAttemptAction,
  unresolvedRoomDeliveryAttempt,
  type RoomDeliveryRun,
  type RoomMemberDelivery,
} from "./roomDeliveryController";
import "./roomDelivery.css";

// oxlint-disable-next-line exodus/no-em-dash-copy -- numeric placeholder for unreported token usage
const UNKNOWN_USAGE_PLACEHOLDER = "—";
const { readRoomHistory } = createTimelineCommands(connectionAtomRuntime);

const deliveryRunsAtom = Atom.family((keys: string) => {
  const [inspectUsage, refs] = JSON.parse(keys) as [boolean, string[]];
  const threads = refs.map(parseThreadKey);
  return Atom.make((get) => {
    const runs = new Map<ThreadId, readonly RoomDeliveryRun[]>();
    for (const ref of threads) {
      const thread = get(environmentThreadDetails.quietThreadAtom(ref));
      if (thread !== null)
        runs.set(ref.threadId, projectRoomDeliveryRuns(thread.projection, inspectUsage));
    }
    return runs;
  });
});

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
  readonly placement?: "history";
  readonly replies?: readonly RoomMessage[];
  readonly activity?: {
    readonly rows: readonly RoomMemberDelivery[];
    readonly runs: ReadonlyMap<ThreadId, readonly RoomDeliveryRun[]>;
  };
  readonly multiple?: boolean;
}

export function RoomDeliveryHistory(props: ConnectedRoomDeliveryStripProps) {
  const gt = useGT();
  return (
    <Popover>
      <PopoverTrigger data-slot="room-history-trigger" aria-label={gt("Delivery details")}>
        <DotsThree size={15} aria-hidden="true" />
      </PopoverTrigger>
      <PopoverPopup padding="compact" side="top" aria-label={gt("Delivery details")}>
        <ConnectedRoomDeliveryStrip {...props} placement="history" />
      </PopoverPopup>
    </Popover>
  );
}

export function RoomComposerActivity({
  environmentId,
  roomId,
}: Pick<ConnectedRoomDeliveryStripProps, "environmentId" | "roomId">) {
  const { state } = useRoomDeliveryProjection(environmentId, roomId);
  const gt = useGT();
  const groups = new Map<MessageId, RecipientDelivery[]>();
  const keys = new Set<string>();
  for (const d of Object.values(state.recipientDeliveries)) {
    const source = state.roomMessages[d.messageId];
    if (
      source?.roomId !== roomId ||
      source.publicationStatus === "deleted" ||
      (d.roomId !== undefined && d.roomId !== roomId)
    )
      continue;
    const group = groups.get(d.messageId);
    if (group) group.push(d);
    else groups.set(d.messageId, [d]);
    if (d.status === "native_accepted" && d.nativeAcceptance.runId !== null)
      keys.add(threadKey({ environmentId, threadId: d.nativeAcceptance.threadId }));
  }
  const runs = useAtomValue(deliveryRunsAtom(JSON.stringify([false, [...keys].sort()])));
  const byThread = new Map(
    [...runs].map(([thread, list]) => [thread, new Map(list.map((run) => [run.id, run]))]),
  );
  const ids = [...groups.keys()].sort(
    (a, b) => state.roomMessages[b]!.seq - state.roomMessages[a]!.seq,
  );
  const pending = new Map<MessageId, readonly RoomMemberDelivery[]>();
  const older = new Set<MessageId>();
  const counts = { failed: 0, unknown: 0, accepted: 0 };
  for (const id of ids) {
    const group = groups.get(id)!;
    const matching = new Map<ThreadId, RoomDeliveryRun[]>();
    for (const d of group) {
      const source = d.nativeAcceptance;
      if (!source?.runId) continue;
      const run = byThread.get(source.threadId)?.get(source.runId);
      if (run) matching.set(source.threadId, [...(matching.get(source.threadId) ?? []), run]);
    }
    // Scope only the read selector. Command construction always uses the full live state.
    const recipientDeliveries = Object.fromEntries(group.map((d) => [d.deliveryId, d]));
    const rows = projectRoomMessageDeliveries(
      { ...state, recipientDeliveries },
      roomId,
      id,
      matching,
    ).filter((row) => {
      const status = stripStatus(row, true);
      if (status === "failed" && !row.canRetry && id !== ids[0]) return false;
      return status !== "completed" && status !== "cancelled" && status !== "stopped";
    });
    if (!rows.length) continue;
    pending.set(id, rows);
    if (
      id !== ids[0] &&
      rows.every(
        (row) =>
          ["failed", "unknown", "accepted"].includes(stripStatus(row, true)) && !row.canCancel,
      )
    ) {
      older.add(id);
      for (const row of rows) {
        const status = stripStatus(row, true);
        if (status === "failed" || status === "unknown" || status === "accepted") counts[status]++;
      }
    }
  }
  if (!pending.size) return null;
  const replies = new Map<MessageId, RoomMessage[]>();
  for (const message of Object.values(state.roomMessages)) {
    const parent = message.replyToMessageId;
    if (
      !parent ||
      !pending.has(parent) ||
      message.roomId !== roomId ||
      message.publicationStatus === "deleted" ||
      !message.bodyText.trim()
    )
      continue;
    const list = replies.get(parent) ?? [];
    list.push(message);
    replies.set(parent, list);
  }
  function renderRound(messageId: MessageId) {
    return (
      <ConnectedRoomDeliveryStrip
        key={messageId}
        environmentId={environmentId}
        roomId={roomId}
        messageId={messageId}
        activity={{ rows: pending.get(messageId)!, runs }}
        replies={replies.get(messageId) ?? []}
        multiple={pending.size > 1 || older.has(messageId)}
      />
    );
  }
  return (
    <div data-slot="room-composer-activity">
      {[...pending.keys()].filter((id) => !older.has(id)).map(renderRound)}
      {older.size > 0 && (
        <details>
          <summary>
            {[
              counts.failed && gt("{count} failed", { count: counts.failed }),
              counts.unknown && gt("{count} checking", { count: counts.unknown }),
              counts.accepted && gt("{count} accepted", { count: counts.accepted }),
            ]
              .filter(Boolean)
              .join(" · ")}
          </summary>
          {[...older].map(renderRound)}
        </details>
      )}
    </div>
  );
}

export function ConnectedRoomDeliveryStrip(props: ConnectedRoomDeliveryStripProps) {
  if (props.placement === "history") {
    return (
      <MessageDeliveryDetails
        key={JSON.stringify([props.environmentId, props.roomId, props.messageId])}
        {...props}
      />
    );
  }
  return <DeliveryStrip {...props} />;
}

function MessageDeliveryDetails(props: ConnectedRoomDeliveryStripProps) {
  const { environmentId, roomId, messageId } = props;
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const read = useAtomCommand(readRoomHistory, { reportFailure: false });
  const [page, setPage] = useState<TimelineRoomHistoryResponse | null>();
  const request = useEffectEvent((signal: AbortSignal) =>
    read(
      { environmentId, input: { roomId, messageId, beforeCount: 0, afterCount: 0 } },
      { signal },
    ),
  );
  // oxlint-disable-next-line exodus/no-unreasoned-state-sync -- A bounded timeline projection cannot prove an empty recipient list.
  useEffect(() => {
    const controller = new AbortController();
    void request(controller.signal).then(
      (result) => {
        if (!controller.signal.aborted) setPage(result._tag === "Success" ? result.value : null);
      },
      () => {
        if (!controller.signal.aborted) setPage(null);
      },
    );
    return () => controller.abort();
  }, []);
  if (page === undefined)
    return <span role="status">{zh ? gt("正在核对投递…") : gt("Checking status…")}</span>;
  if (
    page === null ||
    page.roomId !== roomId ||
    page.recipientDeliveries.some(
      (delivery) => delivery.roomId !== roomId || delivery.messageId !== messageId,
    )
  )
    return (
      <span role="alert">{zh ? gt("无法读取投递状态") : gt("Could not load delivery status")}</span>
    );
  const message = page.messages.find((m) => m.messageId === messageId && m.roomId === roomId);
  if (!message || message.publicationStatus === "deleted") {
    return <span role="status">{zh ? gt("消息不可见") : gt("Message unavailable")}</span>;
  }
  return <DeliveryStrip {...props} history={{ message, deliveries: page.recipientDeliveries }} />;
}

function DeliveryStrip({
  environmentId,
  roomId,
  messageId,
  defaultExpanded,
  placement,
  history,
  replies,
  activity,
  multiple,
}: ConnectedRoomDeliveryStripProps & {
  readonly history?: {
    readonly message: RoomMessage;
    readonly deliveries: readonly RecipientDelivery[];
  };
}) {
  const gt = useGT();
  const zh = useLocale().startsWith("zh");
  const projection = useRoomDeliveryProjection(environmentId, roomId);
  const { state } = projection;
  // Preserve every returned recipient even when the current roster or binding has changed.
  const deliveries =
    history?.deliveries.map((delivery) => {
      const live = state.recipientDeliveries[delivery.deliveryId];
      return live &&
        live.roomId === roomId &&
        live.messageId === messageId &&
        live.version > delivery.version
        ? live
        : delivery;
    }) ?? (activity ? [] : selectRoomMessageDeliveries(state, roomId, messageId));
  const threadKeys = new Set<string>();
  for (const delivery of deliveries) {
    if (delivery.status === "native_accepted" && delivery.nativeAcceptance.runId !== null) {
      threadKeys.add(threadKey({ environmentId, threadId: delivery.nativeAcceptance.threadId }));
    }
  }
  const historyRuns = useAtomValue(
    deliveryRunsAtom(JSON.stringify([placement === "history", [...threadKeys].sort()])),
  );
  const runsByThread = activity?.runs ?? historyRuns;
  const rows = activity?.rows ?? projectRoomDeliveryRows(state, roomId, deliveries, runsByThread);
  const message = state.roomMessages[messageId] ?? history?.message;
  const [expanded, setExpanded] = useState(defaultExpanded ?? false);
  const [missingActivity, setMissingActivity] = useState(false);
  if (history && message?.publicationStatus === "deleted")
    return <span>{zh ? gt("消息不可见") : gt("Message unavailable")}</span>;
  if (message?.roomId !== roomId) return null;

  const allowActions =
    projection.status === "ready" &&
    state.resync === null &&
    !state.replaying &&
    state.pendingSnapshot === null;
  const presented = rows.map((row) => {
    return {
      row,
      display: {
        botId: row.botId ?? row.delivery.deliveryId,
        name: row.bot?.name ?? gt("Unavailable member"),
        status:
          history && row.delivery.status === "native_accepted" && !row.run
            ? ("accepted" as const)
            : stripStatus(row, allowActions),
      },
    };
  });
  if (placement === "history")
    return presented.length ? (
      <>
        <ul data-slot="room-activity-list" aria-label={gt("Delivery by recipient")}>
          {presented.map(({ row, display }) => (
            <DeliveryRow
              key={row.delivery.deliveryId}
              delivery={display}
              detail={
                <>
                  {display.status === "failed" &&
                    (row.delivery.errorMessage || (zh ? gt("投递失败") : gt("Delivery failed")))}
                  {row.delivery.status === "native_accepted" && (
                    <div className="grid w-full gap-1 tabular-nums">
                      {row.run?.turnUsage?.length ? (
                        row.run.turnUsage.map(({ id, turnTokenUsage: usage }) => (
                          <span key={id}>
                            {gt("Token usage")} · {zh ? gt("输入") : gt("Input")}{" "}
                            {usage?.inputTokens ?? UNKNOWN_USAGE_PLACEHOLDER} ·{" "}
                            {zh ? gt("输出") : gt("Output")}{" "}
                            {usage?.outputTokens ?? UNKNOWN_USAGE_PLACEHOLDER}
                            {usage?.usageStatus === "partial" && (
                              <> · {zh ? gt("部分用量") : gt("Partial")}</>
                            )}
                          </span>
                        ))
                      ) : (
                        <span>
                          {gt("Token usage")} · {UNKNOWN_USAGE_PLACEHOLDER}
                        </span>
                      )}
                    </div>
                  )}
                </>
              }
            />
          ))}
        </ul>
        {presented.some(
          ({ display }) => !["completed", "cancelled", "stopped"].includes(display.status),
        ) && (
          <InlineButton
            tone="muted"
            onClick={() => {
              const target = document.querySelector<HTMLElement>(
                `[data-room-activity="${CSS.escape(JSON.stringify([environmentId, roomId, messageId]))}"]`,
              );
              if (!target) {
                setMissingActivity(true);
                return;
              }
              const older = target.closest("details");
              if (older) older.open = true;
              target.scrollIntoView({ block: "nearest" });
              target.focus();
            }}
          >
            {zh ? gt("定位到投递活动") : gt("Show in activity")}
          </InlineButton>
        )}
        {missingActivity && (
          <span role="status">{zh ? gt("当前没有对应活动") : gt("No matching activity")}</span>
        )}
      </>
    ) : (
      <span>{zh ? gt("未投递给成员") : gt("No deliveries")}</span>
    );
  if (!presented.length) return null;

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
    const action =
      delivery.status === "unknown" || delivery.status === "dispatching"
        ? null
        : (saved?.action ?? offered);
    // A lost retry/cancel receipt must not block stopping the newly confirmed run.
    const actions: Array<RoomDeliveryAttemptAction | "reconcile"> = action ? [action] : [];
    if (allowActions && delivery.status === "unknown") actions.push("reconcile");
    if (allowActions && saved && saved.action !== "stop" && row.canStop) actions.push("stop");
    const waiting =
      delivery.status === "native_accepted" &&
      run?.status === "waiting" &&
      !run.approvalRequestIds?.length;
    if (!actions.length && !waiting) continue;

    details.set(
      botId,
      <div data-slot="room-delivery-detail">
        {waiting && <T>Waiting</T>}
        {actions.map((action) => (
          <RoomDeliveryAction
            key={roomDeliveryActionKey(environmentId, action, row)}
            environmentId={environmentId}
            roomId={roomId}
            delivery={delivery}
            action={action}
            name={name}
            locked={!allowActions}
            createEnvelope={(requestId) =>
              action === "retry"
                ? buildRetryFailedRecipientsEnvelope({
                    state,
                    roomId,
                    messageId,
                    deliveryIds: [deliveryId],
                    createRequestId: () => requestId,
                  })[0]
                : action === "cancel"
                  ? makeCancelRoomDeliveryEnvelope({
                      requestId,
                      roomId,
                      deliveryId,
                      expectedVersion: delivery.version,
                    })
                  : buildStopRoomMemberEnvelope({
                      state,
                      roomId,
                      messageId,
                      deliveryId,
                      runsByThread,
                      createRequestId: () => requestId,
                    })
            }
          />
        ))}
      </div>,
    );
  }
  const active = presented.filter(
    ({ display }) => !["completed", "stopped", "cancelled"].includes(display.status),
  );
  const pending = active.filter(({ row, display }) => {
    if (display.status !== "running" && display.status !== "replying") return true;
    const source = row.delivery.nativeAcceptance;
    return !replies?.some(
      (reply) =>
        reply.author.kind === "bot" &&
        reply.author.botId === row.botId &&
        source?.runId != null &&
        reply.nativeSource?.threadId === source.threadId &&
        reply.nativeSource.runId === source.runId,
    );
  });
  if (!active.length) return null;
  const thinking = pending.filter(({ display }) => allowActions && display.status === "running");
  const labels = pending
    .filter(({ display }) => !allowActions || display.status !== "running")
    .map(({ display }) => namedDeliveryStatus(display, gt));
  if (thinking.length)
    labels.push(
      thinking.map(({ display }) => display.name).join(" · ") + " " + gt("Thinking") + "…",
    );
  const summary = labels.join(" · ") || gt("Replying…");
  const singleThinking = !multiple && active.length === 1 ? thinking[0] : undefined;
  const singleAction = active.length === 1 ? active[0] : undefined;
  return (
    <div tabIndex={-1} data-room-activity={JSON.stringify([environmentId, roomId, messageId])}>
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
      {singleThinking ? (
        <div data-slot="room-activity-line">
          <ThinkingDots floating />
          <span aria-live="polite">{summary}</span>
          {details.get(singleThinking.display.botId)}
        </div>
      ) : (
        <>
          <div data-slot="room-activity-line">
            <button
              type="button"
              data-slot="room-activity-toggle"
              aria-expanded={expanded}
              onClick={() => setExpanded(!expanded)}
            >
              {multiple && (
                <span data-slot="room-activity-origin">
                  #{message.seq} {message.bodyText}
                </span>
              )}
              {thinking.length > 0 && <ThinkingDots floating />}
              <span aria-live="polite">{summary}</span>
              <CaretDown size={12} aria-hidden="true" />
            </button>
            {singleAction && details.get(singleAction.display.botId)}
          </div>
          <ul
            data-slot="room-activity-list"
            hidden={!expanded}
            aria-label={gt("Delivery by recipient")}
          >
            {active.map(({ row, display }) => (
              <DeliveryRow
                key={row.delivery.deliveryId}
                delivery={display}
                detail={
                  <>
                    {display.status === "failed" &&
                      (row.delivery.errorMessage || (zh ? gt("投递失败") : gt("Delivery failed")))}
                    {!singleAction && details.get(display.botId)}
                  </>
                }
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
export { RoomDeliveryAction } from "./RoomDeliveryAction";
