import { RegistryContext } from "@effect/atom-react";
import { selectRoomTimelineMessages } from "@exodus/client-runtime/conversation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import {
  MessageId,
  type RecipientDelivery,
  type RoomMessage,
  type TimelineRoomHistoryRequest,
  type TimelineRoomHistoryResponse,
} from "@exodus/contracts/conversation";
import {
  EnvironmentId,
  PositiveInt,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { useRoomDeliveryProjection } from "~/domains/conversation/room/delivery/roomDeliveryProjection";
import {
  useRoomHistoryWindow,
  type RoomHistoryWindowResult,
} from "~/domains/conversation/room/delivery/useRoomHistoryWindow";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render } from "../../../../render";
import { makeDelivery, makeRoomMessage, renId } from "./roomDeliveryFixtures";

const baseProjectionAtom = Atom.make<{
  readonly _tag: "Success";
  readonly value: DomainProjectionState;
}>({
  _tag: "Success",
  value: emptyDomainProjectionState,
});

vi.mock("~/environments/exodus", () => ({
  exodusDomainProjectionAtom: () => baseProjectionAtom,
  mapAsyncResultToProjectionStatus: (
    result: { readonly _tag: "Success"; readonly value: DomainProjectionState },
    empty: DomainProjectionState,
  ) => ({
    status: "ready" as const,
    state: result._tag === "Success" ? result.value : empty,
    error: null,
  }),
}));

const environmentId = EnvironmentId.make("env-hook-test");
const roomA = RoomId.make("room-hook-a");
const roomB = RoomId.make("room-hook-b");

function makeSeqMessage(roomId: RoomId, seq: number, bodyText = `Message ${seq}`): RoomMessage {
  return makeRoomMessage(seq, {
    messageId: MessageId.make(`${roomId}-msg-${seq}`),
    roomId,
    sourceId: SourceId.make(`${roomId}-src-${seq}`),
    revision: Revision.make(1),
    bodyText,
  });
}

function makeResponse(
  roomId: RoomId,
  nextSeq: number,
  messages: ReadonlyArray<RoomMessage>,
  recipientDeliveries: ReadonlyArray<RecipientDelivery> = [],
): TimelineRoomHistoryResponse {
  return {
    roomId,
    nextSeq: PositiveInt.make(nextSeq),
    messages,
    recipientDeliveries,
    hasOlder: false,
    hasNewer: false,
    oldestSeq: messages[0]?.seq ?? null,
    newestSeq: messages.at(-1)?.seq ?? null,
  };
}

interface ProbeProps {
  readonly roomId: RoomId | null;
  readonly roomNextSeq: number | null;
  readonly liveRoomMessages?: Readonly<Record<string, RoomMessage>> | undefined;
  readonly streamId?: string | null;
  readonly retentionKey?: string | null;
  readonly visible?: boolean;
  readonly readRoomHistory: (
    request: TimelineRoomHistoryRequest,
    signal?: AbortSignal,
  ) => Promise<TimelineRoomHistoryResponse>;
  readonly onResult?: (result: RoomHistoryWindowResult) => void;
}

function HookProbe({
  roomId,
  roomNextSeq,
  liveRoomMessages,
  streamId = "stream-1",
  retentionKey = "ret-1",
  visible = true,
  readRoomHistory,
  onResult,
}: ProbeProps) {
  const result = useRoomHistoryWindow({
    environmentId,
    roomId,
    roomNextSeq,
    liveRoomMessages,
    streamId,
    retentionKey,
    visible,
    readRoomHistory,
  });
  onResult?.(result);
  return (
    <output aria-label="Window status">
      {`${result.settled}:${result.mode}:${result.failed?.kind ?? "ok"}:${result.messages.map((m) => m.seq).join(",")}`}
    </output>
  );
}

function OverlayObserver({ roomId, label }: { readonly roomId: RoomId; readonly label: string }) {
  const projection = useRoomDeliveryProjection(environmentId, roomId);
  const seqs = selectRoomTimelineMessages(projection.state, roomId)
    .map((m) => m.seq)
    .join(",");
  const deliveries = Object.keys(projection.state.recipientDeliveries).toSorted().join(",");
  return <output aria-label={label}>{`${seqs}|${deliveries}`}</output>;
}

function withBaseProjection(state: DomainProjectionState = emptyDomainProjectionState): Disposable {
  appAtomRegistry.set(baseProjectionAtom, {
    _tag: "Success",
    value: state,
  });
  return {
    [Symbol.dispose]() {
      appAtomRegistry.set(baseProjectionAtom, {
        _tag: "Success",
        value: emptyDomainProjectionState,
      });
    },
  };
}

async function flushEffects() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

it("does not loop RPCs when the latest message is soft-deleted (roomNextSeq > newestSeq + 1)", async () => {
  const msg9 = makeSeqMessage(roomA, 9);
  const readRoomHistory = vi.fn(
    async (request: TimelineRoomHistoryRequest): Promise<TimelineRoomHistoryResponse> => {
      if (request.afterSeq !== undefined) {
        // Seq 10 and 11 are soft-deleted, so tail sync returns empty.
        return makeResponse(roomA, 12, []);
      }
      return makeResponse(roomA, 11, [msg9]);
    },
  );

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe roomId={roomA} roomNextSeq={11} readRoomHistory={readRoomHistory} />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByLabelText("Window status")).toHaveTextContent("true:live:ok:9");
  await flushEffects();
  expect(readRoomHistory).toHaveBeenCalledTimes(1);

  // Another message (seq 11) is created and soft-deleted: roomNextSeq advances to 12.
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe roomId={roomA} roomNextSeq={12} readRoomHistory={readRoomHistory} />
    </RegistryContext.Provider>,
  );
  await vi.waitFor(() => {
    expect(readRoomHistory).toHaveBeenCalledTimes(2);
  });
  await flushEffects();
  // Must stop after one attempt for roomNextSeq=12 instead of looping forever.
  expect(readRoomHistory).toHaveBeenCalledTimes(2);
});

it("does not loop RPCs when tail sync fails and recovers on explicit retry", async () => {
  const msg9 = makeSeqMessage(roomA, 9);
  const msg10 = makeSeqMessage(roomA, 10);
  let failTail = true;
  let latestResult: RoomHistoryWindowResult | null = null;
  const readRoomHistory = vi.fn(
    async (request: TimelineRoomHistoryRequest): Promise<TimelineRoomHistoryResponse> => {
      if (request.afterSeq !== undefined) {
        if (failTail) throw new Error("RPC unavailable");
        return makeResponse(roomA, 11, [msg10]);
      }
      return makeResponse(roomA, 10, [msg9]);
    },
  );

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={10}
        readRoomHistory={readRoomHistory}
        onResult={(result) => {
          latestResult = result;
        }}
      />
    </RegistryContext.Provider>,
  );

  await expect.element(screen.getByLabelText("Window status")).toHaveTextContent("true:live:ok:9");
  expect(readRoomHistory).toHaveBeenCalledTimes(1);

  // Advance roomNextSeq with a gap while tail RPC fails.
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={11}
        readRoomHistory={readRoomHistory}
        onResult={(result) => {
          latestResult = result;
        }}
      />
    </RegistryContext.Provider>,
  );

  await expect
    .element(screen.getByLabelText("Window status"))
    .toHaveTextContent("true:live:newer:9");
  await flushEffects();
  expect(readRoomHistory).toHaveBeenCalledTimes(2);

  // Explicit retry recovers once the RPC succeeds.
  failTail = false;
  await act(() => {
    latestResult?.retry();
  });
  await expect
    .element(screen.getByLabelText("Window status"))
    .toHaveTextContent("true:live:ok:9,10");
  expect(readRoomHistory).toHaveBeenCalledTimes(3);
});

it("fetches initial history when an empty Room advances nextSeq via snapshot resync, and skips RPCs for contiguous online live deltas", async () => {
  const msg1 = makeSeqMessage(roomA, 1);
  const msg2 = makeSeqMessage(roomA, 2);
  const msg3 = makeSeqMessage(roomA, 3);
  const msg4 = makeSeqMessage(roomA, 4);
  let empty = true;
  const readRoomHistory = vi.fn(async (): Promise<TimelineRoomHistoryResponse> =>
    empty ? makeResponse(roomA, 1, []) : makeResponse(roomA, 4, [msg1, msg2, msg3]),
  );

  // Open an initially empty room (roomNextSeq = 1).
  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={1}
        liveRoomMessages={{}}
        readRoomHistory={readRoomHistory}
      />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByLabelText("Window status")).toHaveTextContent("true:live:ok:");
  expect(readRoomHistory).toHaveBeenCalledTimes(1);

  // Snapshot resync advances roomNextSeq to 4 with only preview seq 3 (missing seq 1..2).
  empty = false;
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={4}
        liveRoomMessages={{ [msg3.messageId]: msg3 }}
        readRoomHistory={readRoomHistory}
      />
    </RegistryContext.Provider>,
  );
  await expect
    .element(screen.getByLabelText("Window status"))
    .toHaveTextContent("true:live:ok:1,2,3");
  expect(readRoomHistory).toHaveBeenCalledTimes(2);

  // Online new message (seq 4) arrives via live delta: contiguous with newestSeq=3 -> NO extra RPC.
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={5}
        liveRoomMessages={{ [msg3.messageId]: msg3, [msg4.messageId]: msg4 }}
        readRoomHistory={readRoomHistory}
      />
    </RegistryContext.Provider>,
  );
  await flushEffects();
  expect(readRoomHistory).toHaveBeenCalledTimes(2);
});

it("publishes Room history overlay under React 19, avoids live-mode history gaps, and clears overlay on reconnect, room switch, and unmount", async () => {
  const oldOutOfWindow = makeSeqMessage(roomA, 5, "Old pending message");
  const msg51 = makeSeqMessage(roomA, 51, "Window start");
  const msg60 = makeSeqMessage(roomA, 60, "Latest preview");
  const msgB1 = makeSeqMessage(roomB, 1, "Room B message");
  const historicalDelivery: RecipientDelivery = {
    ...makeDelivery(renId, "native_accepted"),
    roomId: roomA,
    messageId: msg51.messageId,
  };

  using _base = withBaseProjection({
    ...emptyDomainProjectionState,
    roomMessages: {
      [oldOutOfWindow.messageId]: oldOutOfWindow,
      [msg60.messageId]: msg60,
    },
  });

  let pendingResolve: ((value: TimelineRoomHistoryResponse) => void) | null = null;
  let holdNext = false;
  const readRoomHistory = vi.fn(
    async (request: TimelineRoomHistoryRequest): Promise<TimelineRoomHistoryResponse> => {
      if (holdNext) {
        return await new Promise<TimelineRoomHistoryResponse>((resolve) => {
          pendingResolve = resolve;
        });
      }
      if (request.roomId === roomB) {
        return makeResponse(roomB, 2, [msgB1]);
      }
      return makeResponse(roomA, 61, [msg51, msg60], [historicalDelivery]);
    },
  );

  await using screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={61}
        streamId="stream-1"
        readRoomHistory={readRoomHistory}
      />
      <OverlayObserver roomId={roomA} label="Room A overlay" />
      <OverlayObserver roomId={roomB} label="Room B overlay" />
    </RegistryContext.Provider>,
  );

  // React 19 overlay is published and visible via useRoomDeliveryProjection;
  // out-of-window old message (seq 5) is excluded in live mode (no silent gap).
  await expect
    .element(screen.getByLabelText("Room A overlay"))
    .toHaveTextContent(`51,60|${historicalDelivery.deliveryId}`);

  // Reconnect (streamId changes): overlay clears back to base projection while new RPC is pending.
  holdNext = true;
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomA}
        roomNextSeq={61}
        streamId="stream-2"
        readRoomHistory={readRoomHistory}
      />
      <OverlayObserver roomId={roomA} label="Room A overlay" />
      <OverlayObserver roomId={roomB} label="Room B overlay" />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByLabelText("Room A overlay")).toHaveTextContent("5,60|");

  // Resolve reconnect fetch -> overlay is republished.
  await act(() => {
    pendingResolve?.(makeResponse(roomA, 61, [msg51, msg60], [historicalDelivery]));
  });
  await expect
    .element(screen.getByLabelText("Room A overlay"))
    .toHaveTextContent(`51,60|${historicalDelivery.deliveryId}`);

  // Switch room (roomA -> roomB): roomA overlay is cleared, roomB overlay is published.
  holdNext = false;
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <HookProbe
        roomId={roomB}
        roomNextSeq={2}
        streamId="stream-2"
        readRoomHistory={readRoomHistory}
      />
      <OverlayObserver roomId={roomA} label="Room A overlay" />
      <OverlayObserver roomId={roomB} label="Room B overlay" />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByLabelText("Room A overlay")).toHaveTextContent("5,60|");
  await expect.element(screen.getByLabelText("Room B overlay")).toHaveTextContent("1|");

  // Unmount HookProbe -> roomB overlay is cleared.
  await screen.rerender(
    <RegistryContext.Provider value={appAtomRegistry}>
      <OverlayObserver roomId={roomA} label="Room A overlay" />
      <OverlayObserver roomId={roomB} label="Room B overlay" />
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByLabelText("Room B overlay")).toHaveTextContent("|");
});
