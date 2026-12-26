import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ConnectedRoomDeliveryStrip } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import { render } from "../../../../render";
import {
  adaId,
  makeDelivery,
  makeInvitationState,
  makeRoomState,
  makeRun,
  renId,
  roomId,
  message,
} from "./roomDeliveryFixtures";
import { MobileRoomDeliveries } from "~/mobile/components/MobileRoomDeliveries";

const calls = vi.hoisted(() => ({
  history: vi.fn(),
  dispatch: vi.fn(
    async (_environmentId: EnvironmentId, { command, requestId }: CommandEnvelope) => ({
      _tag: "Success" as const,
      value: {
        command,
        requestId,
        outcome: { kind: "success" as const, value: makeDelivery(adaId, "unknown", 3) },
      },
    }),
  ),
}));

vi.mock("~/rpc/atomHooks", () => ({
  useAtomCommand: () => calls.history,
}));

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => "req-cancel",
  useExodusDispatchCommand: () => calls.dispatch,
}));
vi.mock("~/domains/conversation/room/delivery/roomDeliveryProjection", () => ({
  useRoomDeliveryProjection: () => ({
    status: "ready" as const,
    state: { ...makeRoomState([makeDelivery(renId, "accepted")]), currentBindings: {} },
    error: null,
  }),
}));
vi.mock("~/environments/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: () =>
      Atom.make({
        projection: {
          runs: [makeRun(adaId, "completed")],
          runtimeRequests: [],
          nodes: [],
          providerTurns: [],
        },
      }),
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("cancels a delivery that has not started", async () => {
  vi.clearAllMocks();
  const environmentId = EnvironmentId.make("env-room");
  await using screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedRoomDeliveryStrip
          environmentId={environmentId}
          roomId={roomId}
          messageId={message.messageId}
          defaultExpanded
        />
      </GTProvider>
    </RegistryContext.Provider>,
  );
  await screen.getByRole("button", { name: "Cancel delivery to Ren" }).click();
  expect(calls.dispatch).toHaveBeenCalledTimes(1);
  const envelope = (
    calls.dispatch.mock.calls as unknown as ReadonlyArray<
      readonly [unknown, { payload?: { deliveryId?: string } }]
    >
  )[0]?.[1];
  expect(envelope?.payload?.deliveryId).toContain("delivery-");
  await expect.element(screen.getByText("Request accepted.")).toBeVisible();
});

it("checks a single mobile recipient without retrying until its rejection is projected", async () => {
  vi.clearAllMocks();
  const environmentId = EnvironmentId.make("mobile-room");
  const show = (status: "unknown" | "rejected", version: number) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <MobileRoomDeliveries
        item={{
          id: message.messageId,
          kind: "user",
          roomDeliveryScope: { environmentId, roomId },
          deliveries: [
            {
              ...makeDelivery(adaId, status, version),
              recipientName: "Ada",
              canRetry: status === "rejected",
            },
            { ...makeDelivery(renId, "accepted"), recipientName: "Ren", canRetry: false },
          ],
        }}
      />
    </GTProvider>
  );
  await using screen = await render(show("unknown", 3));
  await screen.getByRole("button", { name: "Check delivery to Ada" }).click();
  await expect.element(screen.getByText("Delivery is still unconfirmed.")).toBeVisible();
  expect(calls.dispatch.mock.calls[0]).toMatchObject([
    environmentId,
    {
      command: "room.reconcileDelivery",
      payload: { roomId, deliveryId: "delivery-ada", expectedVersion: 3 },
    },
  ]);
  expect(screen.container.textContent).not.toContain("Retry");
  await screen.rerender(show("rejected", 4));
  await screen.getByRole("button", { name: "Retry delivery to Ada" }).click();
  expect(calls.dispatch.mock.calls[1]).toMatchObject([
    environmentId,
    {
      command: "room.retryDelivery",
      payload: { roomId, deliveryId: "delivery-ada", expectedVersion: 4 },
    },
  ]);
  expect(calls.dispatch).toHaveBeenCalledTimes(2);
});

const environmentId = EnvironmentId.make("history-room");
const details = (
  <RegistryContext.Provider value={AtomRegistry.make()}>
    <GTProvider locale="en" translations={{ en: {} }}>
      <ConnectedRoomDeliveryStrip
        {...{ environmentId, roomId }}
        messageId={message.messageId}
        placement="history"
      />
    </GTProvider>
  </RegistryContext.Provider>
);

it("fetches a complete anchored history row and shows a completed recipient without actions", async () => {
  vi.clearAllMocks();
  calls.history.mockResolvedValueOnce({
    _tag: "Success",
    value: {
      roomId,
      messages: [message],
      recipientDeliveries: [makeDelivery(adaId, "native_accepted")],
    },
  });
  await using screen = await render(details);
  await expect.element(screen.getByText("Completed")).toBeVisible();
  expect(calls.history.mock.calls[0]?.[0]).toEqual({
    environmentId,
    input: { roomId, messageId: message.messageId, beforeCount: 0, afterCount: 0 },
  });
  expect(screen.container.textContent).not.toContain("Ren");
  expect(screen.container.querySelector("[data-slot='room-delivery-action']")).toBeNull();
});

it("reads an older invitation outside the window after its member binding changed", async () => {
  vi.clearAllMocks();
  const { invitation, receipt } = makeInvitationState();
  calls.history.mockResolvedValueOnce({
    _tag: "Success",
    value: { roomId, messages: [invitation], recipientDeliveries: [receipt] },
  });
  await using screen = await render(
    <RegistryContext.Provider value={AtomRegistry.make()}>
      <GTProvider locale="en" translations={{ en: {} }}>
        <ConnectedRoomDeliveryStrip
          {...{ environmentId, roomId }}
          messageId={invitation.messageId}
          placement="history"
        />
      </GTProvider>
    </RegistryContext.Provider>,
  );
  await expect.element(screen.getByText("Ada")).toBeVisible();
  expect(screen.container.textContent).not.toContain("No deliveries");
  expect(screen.container.querySelector("[data-slot='room-delivery-action']")).toBeNull();
});

it.each([
  [
    "Message unavailable",
    { _tag: "Success", value: { roomId, messages: [], recipientDeliveries: [] } },
  ],
  [
    "No deliveries",
    { _tag: "Success", value: { roomId, messages: [message], recipientDeliveries: [] } },
  ],
  ["Could not load delivery status", { _tag: "Failure" }],
] as const)("distinguishes %s from an incomplete projection", async (label, result) => {
  calls.history.mockResolvedValueOnce(result);
  await using screen = await render(details);
  await expect.element(screen.getByText(label)).toBeVisible();
});
