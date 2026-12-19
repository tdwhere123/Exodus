import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { ConnectedRoomDeliveryStrip } from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import { render } from "../../../../render";
import { makeDelivery, makeRoomState, renId, roomId, message } from "./roomDeliveryFixtures";

const calls = vi.hoisted(() => ({
  dispatch: vi.fn(async () => ({
    _tag: "Success" as const,
    value: { outcome: { kind: "success" as const } },
  })),
}));

vi.mock("~/environments/exodus", () => ({
  newExodusRequestId: () => "req-cancel",
  useExodusDispatchCommand: () => calls.dispatch,
}));
vi.mock("~/domains/conversation/room/delivery/roomDeliveryProjection", () => ({
  useRoomDeliveryProjection: () => ({
    status: "ready" as const,
    state: makeRoomState([makeDelivery(renId, "accepted")]),
    error: null,
  }),
}));
vi.mock("~/environments/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: () => null,
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

it("cancels a delivery that has not started", async () => {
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
