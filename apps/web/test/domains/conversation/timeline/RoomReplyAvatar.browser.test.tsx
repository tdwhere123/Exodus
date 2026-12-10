import { RegistryContext } from "@effect/atom-react";
import {
  emptyDomainProjectionState,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

const hoisted = vi.hoisted(() => ({
  domainProjectionAtom: null as ReturnType<
    typeof Atom.make<AsyncResult.AsyncResult<DomainProjectionState>>
  > | null,
  avatarRenders: [] as Array<{ readonly name: string; readonly avatar: string | null }>,
}));

vi.mock("~/environments/exodus", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/exodus")>();
  return {
    ...actual,
    exodusStreams: {
      ...actual.exodusStreams,
      domainProjection: () => hoisted.domainProjectionAtom!,
    },
  };
});

vi.mock("~/domains/relations/avatar/NeighborAvatar", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/domains/relations/avatar/NeighborAvatar")>();
  return {
    ...actual,
    NeighborAvatar: (props: Parameters<typeof actual.NeighborAvatar>[0]) => {
      hoisted.avatarRenders.push({ name: props.name, avatar: props.avatar ?? null });
      return <actual.NeighborAvatar {...props} />;
    },
  };
});

import { RoomReplyAvatar } from "~/domains/conversation/timeline/live/RoomReplyAvatar";
import { act, render } from "../../../render";

it("re-renders only the target botId avatar when domainProjection updates unrelated bots or room state", async () => {
  const botA = BotId.make("bot-a");
  const botB = BotId.make("bot-b");
  const writableProjection = Atom.make<AsyncResult.AsyncResult<DomainProjectionState>>(
    AsyncResult.success({
      ...emptyDomainProjectionState,
      bots: {
        [botA]: {
          botId: botA,
          name: "Alpha",
          avatar: "avatar-1",
        } as unknown as DomainProjectionState["bots"][BotId],
        [botB]: {
          botId: botB,
          name: "Beta",
          avatar: "avatar-2",
        } as unknown as DomainProjectionState["bots"][BotId],
      },
    }),
  );
  hoisted.domainProjectionAtom = writableProjection;
  hoisted.avatarRenders = [];

  const registry = AtomRegistry.make();
  const envId = EnvironmentId.make("env-avatar-test");

  try {
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <RoomReplyAvatar botId={botA} environmentId={envId} displayName="Alpha" />
        <RoomReplyAvatar botId={botB} environmentId={envId} displayName="Beta" />
      </RegistryContext.Provider>,
      { router: false },
    );

    expect(hoisted.avatarRenders).toEqual([
      { name: "Alpha", avatar: "avatar-1" },
      { name: "Beta", avatar: "avatar-2" },
    ]);

    const current = registry.get(writableProjection);
    const baseState = current._tag === "Success" ? current.value : emptyDomainProjectionState;

    // Unrelated projection update (conversationReadStates / roomMessages): 0 avatar re-renders.
    await act(() => {
      registry.set(
        writableProjection,
        AsyncResult.success({
          ...baseState,
          conversationReadStates: { ...baseState.conversationReadStates },
        }),
      );
    });
    expect(hoisted.avatarRenders).toHaveLength(2);

    // Updating only bot-b avatar re-renders only Beta and never Alpha.
    await act(() => {
      registry.set(
        writableProjection,
        AsyncResult.success({
          ...baseState,
          bots: {
            ...baseState.bots,
            [botB]: {
              ...baseState.bots[botB]!,
              avatar: "avatar-3",
            },
          },
        }),
      );
    });

    await vi.waitFor(() => {
      expect(hoisted.avatarRenders).toEqual([
        { name: "Alpha", avatar: "avatar-1" },
        { name: "Beta", avatar: "avatar-2" },
        { name: "Beta", avatar: "avatar-3" },
      ]);
    });
  } finally {
    registry.dispose();
  }
});
