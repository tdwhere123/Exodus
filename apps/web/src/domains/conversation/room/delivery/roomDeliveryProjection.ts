import { useAtomValue } from "@effect/atom-react";
import { sameRoomTimelineRecords } from "@exodus/client-runtime/conversation";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import type { EnvironmentId, RoomId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";

import {
  exodusDomainProjectionAtom,
  type ExodusProjectionStatus,
  mapAsyncResultToProjectionStatus,
} from "~/environments/exodus";

// The composer and any open history popovers share one comparison per room.
const roomDeliveryProjection = Atom.family((key: string) => {
  const [environmentId, roomId] = JSON.parse(key) as [EnvironmentId, RoomId];
  const projection = Atom.make((get) =>
    mapAsyncResultToProjectionStatus(
      get(exodusDomainProjectionAtom(environmentId)),
      emptyDomainProjectionState,
    ),
  );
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
