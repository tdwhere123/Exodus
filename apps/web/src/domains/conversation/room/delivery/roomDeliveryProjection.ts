import { useAtomValue } from "@effect/atom-react";
import {
  mergeRoomHistoryIntoProjection,
  sameRoomTimelineRecords,
} from "@exodus/client-runtime/conversation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { RecipientDelivery, RoomMessage } from "@exodus/contracts/conversation";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import {
  exodusDomainProjectionAtom,
  type ExodusProjectionStatus,
  mapAsyncResultToProjectionStatus,
} from "~/environments/exodus";
import { appAtomRegistry } from "~/rpc/atomRegistry";

export interface RoomHistoryOverlay {
  readonly messages: ReadonlyArray<RoomMessage>;
  readonly recipientDeliveries: ReadonlyArray<RecipientDelivery>;
  readonly mode: "live" | "anchored";
}

const roomHistoryOverlay = Atom.family((_key: string) =>
  Atom.make<RoomHistoryOverlay | null>(null).pipe(Atom.setIdleTTL(0)),
);

export function publishRoomHistoryOverlay(
  environmentId: EnvironmentId,
  roomId: RoomId,
  overlay: RoomHistoryOverlay | null,
) {
  appAtomRegistry.set(roomHistoryOverlay(JSON.stringify([environmentId, roomId])), overlay);
}

// The composer and any open history popovers share one comparison per room.
const roomDeliveryProjection = Atom.family((key: string) => {
  const [environmentId, roomId] = JSON.parse(key) as [EnvironmentId, RoomId];
  const projection = Atom.make((get) => {
    const base = mapAsyncResultToProjectionStatus(
      get(exodusDomainProjectionAtom(environmentId)),
      emptyDomainProjectionState,
    );
    const overlay = get(roomHistoryOverlay(key));
    if (overlay === null) return base;
    return {
      ...base,
      state: mergeRoomHistoryIntoProjection(base.state, roomId, overlay),
    };
  });
  return projection.pipe(
    Atom.withEquality<ExodusProjectionStatus<DomainProjectionState>>(
      (a, b) =>
        a.status === b.status &&
        a.error === b.error &&
        sameRoomTimelineRecords(a.state, b.state, roomId),
    ),
    Atom.setIdleTTL(0),
  );
});

export function useRoomDeliveryProjection(
  environmentId: EnvironmentId,
  roomId: RoomId,
): ExodusProjectionStatus<DomainProjectionState> {
  return useAtomValue(roomDeliveryProjection(JSON.stringify([environmentId, roomId])));
}
