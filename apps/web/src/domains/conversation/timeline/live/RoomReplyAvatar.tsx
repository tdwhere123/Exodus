import { useAtomValue } from "@effect/atom-react";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";

import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { exodusStreams } from "~/environments/exodus";

const EMPTY_INPUT: Record<string, never> = {};

const botAvatarAtomFamily = Atom.family((compoundKey: string) => {
  const [environmentId, botId] = JSON.parse(compoundKey) as readonly [EnvironmentId, BotId];
  return Atom.make((get): string | null => {
    const result = get(exodusStreams.domainProjection({ environmentId, input: EMPTY_INPUT }));
    const nextAvatar =
      result._tag === "Success"
        ? (result.value.bots[botId]?.avatar ?? null)
        : result._tag === "Failure"
          ? Option.match(result.previousSuccess, {
              onNone: () => null,
              onSome: (previous) => previous.value.bots[botId]?.avatar ?? null,
            })
          : null;
    const previousAvatar = Option.getOrNull(get.self<string | null>());
    return previousAvatar === nextAvatar ? previousAvatar : nextAvatar;
  }).pipe(Atom.withLabel(`room-reply-avatar:${environmentId}:${botId}`), Atom.setIdleTTL(30_000));
});

function SubscribedRoomReplyAvatar({
  botId,
  environmentId,
  displayName,
}: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId;
  readonly displayName: string;
}) {
  const avatar = useAtomValue(botAvatarAtomFamily(JSON.stringify([environmentId, botId])));
  return <NeighborAvatar avatar={avatar} name={displayName} size={24} />;
}

/** Subscribes only to the target bot's avatar field within domainProjection. */
export function RoomReplyAvatar({
  botId,
  environmentId,
  displayName,
}: {
  readonly botId: BotId;
  readonly environmentId: EnvironmentId | null;
  readonly displayName: string;
}) {
  if (environmentId === null || typeof exodusStreams?.domainProjection !== "function") {
    return <NeighborAvatar avatar={null} name={displayName} size={24} />;
  }
  return (
    <SubscribedRoomReplyAvatar
      botId={botId}
      environmentId={environmentId}
      displayName={displayName}
    />
  );
}
