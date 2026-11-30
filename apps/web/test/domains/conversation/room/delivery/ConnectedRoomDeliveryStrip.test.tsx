import {
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { EnvironmentId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { Atom } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { ConnectedRoomDeliveryStrip } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import type { RoomDeliveryRun } from "~/domains/conversation/room/delivery/roomDeliveryController";
import {
  adaId,
  coordinatorId,
  linId,
  makeDelivery,
  makeRoomMember,
  makeRoomMessage,
  makeRoomState,
  makeRun,
  message,
  renId,
  roomId,
} from "./roomDeliveryFixtures";

const mock = vi.hoisted(() => ({
  state: undefined as DomainProjectionState | undefined,
  runs: new Map<ThreadId, readonly RoomDeliveryRun[]>(),
}));

vi.mock("~/state/exodus", () => ({
  newExodusRequestId: vi.fn(),
  useExodusDispatchCommand: vi.fn(),
  useExodusDomainProjection: () => ({ status: "ready", state: mock.state, error: null }),
}));

vi.mock("~/state/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: ({ threadId }: { threadId: ThreadId }) =>
      Atom.make(() => ({ projection: { runs: mock.runs.get(threadId) ?? [] } })),
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("environment");

beforeEach(() => mock.runs.clear());

function render(
  node: ReactNode = (
    <ConnectedRoomDeliveryStrip
      {...{ environmentId, roomId }}
      messageId={message.messageId}
      defaultExpanded
    />
  ),
) {
  return renderToStaticMarkup(
    <GTProvider locale="en" translations={{ en: {} }}>
      {node}
    </GTProvider>,
  );
}

it("shows unknown delivery as checking and offers retry only for the rejected recipient", () => {
  mock.state = makeRoomState([
    makeDelivery(adaId, "unknown"),
    makeDelivery(linId, "rejected"),
    makeDelivery(renId, "accepted"),
  ]);
  const html = render();
  expect(html).toContain('data-status="unknown"');
  expect(html).toContain("Checking status…");
  expect(html).not.toContain("Retry delivery to Ada");
  expect(html).not.toContain("Retry delivery to Ren");
  expect(html).toContain("Retry delivery to Lin");
});

it("supersedes an earlier rejected delivery with the newer server status", () => {
  mock.state = makeRoomState([makeDelivery(adaId, "rejected", 1)]);
  expect(render()).toContain("Retry delivery to Ada");

  mock.state = makeRoomState([makeDelivery(adaId, "accepted", 2)]);
  const html = render();
  expect(html).toContain('data-status="accepted"');
  expect(html).not.toContain("Retry delivery to Ada");
});

it("shows Stop for the running member and no retry for a failed native run", () => {
  const ada = makeRun(adaId);
  const lin = makeRun(linId, "failed");
  mock.runs.set(ada.threadId, [ada]);
  mock.runs.set(lin.threadId, [lin]);
  mock.state = makeRoomState([
    makeDelivery(adaId, "native_accepted"),
    makeDelivery(linId, "native_accepted"),
  ]);
  const html = render();
  expect(html).toContain('data-status="running"');
  expect(html).toContain('data-status="failed"');
  expect(html).toContain("Stop Ada");
  expect(html).not.toContain("Stop Lin");
  expect(html).not.toContain("Retry delivery to Lin");
});

it("keeps a removed author's reply visible as Interrupted", () => {
  const state = makeRoomState();
  const reply = makeRoomMessage(2, {
    author: { kind: "bot", botId: adaId },
    publicationStatus: "publishing",
  });
  mock.state = {
    ...state,
    roomMembers: {
      ...state.roomMembers,
      [roomMemberKey(roomId, adaId)]: makeRoomMember(adaId, "removed"),
    },
    roomMessages: { ...state.roomMessages, [reply.messageId]: reply },
  };
  const html = render(
    <ConnectedRoomDeliveryStrip {...{ environmentId, roomId }} messageId={reply.messageId} />,
  );
  expect(html).toContain("Interrupted");
});

it("shows the Coordinator default, explicit chips and unavailable-recipient feedback", () => {
  const state = makeRoomState();
  mock.state = state;
  const show = (selectedBotIds: readonly (typeof adaId)[]) =>
    render(
      <ConnectedRoomRecipientBar
        {...{ environmentId, roomId, selectedBotIds }}
        onSelectedBotIdsChange={() => {}}
      />,
    );
  expect(show([])).toContain('aria-label="Coordinator: Coordinator"');
  const explicit = show([adaId, linId]);
  expect(explicit).toContain("Remove Ada from recipients");
  expect(explicit).toContain("Remove Lin from recipients");

  mock.state = {
    ...state,
    roomMembers: {
      ...state.roomMembers,
      [roomMemberKey(roomId, coordinatorId)]: makeRoomMember(coordinatorId, "removed"),
      [roomMemberKey(roomId, linId)]: makeRoomMember(linId, "removed"),
    },
  };
  const invalid = show([linId]);
  expect(invalid).toContain("Choose an active recipient to send.");
  expect(invalid).toContain("Remove unavailable recipient");
  expect(show([])).toContain("No coordinator. Choose a recipient.");
});
