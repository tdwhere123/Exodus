import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { ConnectedRoomInvitation } from "~/domains/conversation/room/connected/ConnectedRoomInvitation";
import { RoomManageDialog } from "~/domains/conversation/room/connected/RoomManageDialog";
import { render } from "../../../../render";
import {
  adaId,
  linId,
  makeRoomMessage,
  makeRoomState,
  message,
  roomId,
} from "../delivery/roomDeliveryFixtures";

const fixture = vi.hoisted(() => ({
  dispatch: vi.fn(),
  state: undefined as DomainProjectionState | undefined,
}));
vi.mock("~/domains/conversation/room/delivery/roomDeliveryProjection", () => ({
  useRoomDeliveryProjection: () => ({ status: "ready", state: fixture.state }),
}));
vi.mock("~/environments/exodus", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/exodus")>()),
  useExodusDispatchCommand: () => fixture.dispatch,
}));

it.each(["Invite", "Skip"])(
  "shows %s only on the original question and retries its lost receipt",
  async (choice) => {
    const state = makeRoomState();
    const question = "Which test would you run first?";
    fixture.state = {
      ...state,
      rooms: {
        [roomId]: {
          ...state.rooms[roomId]!,
          invitationSuggestions: [
            { messageId: message.messageId, recipientBotId: adaId, question, allowReply: true },
          ],
        },
      },
    };
    fixture.dispatch
      .mockReset()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        _tag: "Success",
        value: { outcome: { kind: "success" } },
      });
    const environmentId = EnvironmentId.make("local");
    await using screen = await render(
      <>
        <ConnectedRoomInvitation environmentId={environmentId} message={makeRoomMessage(2)} />
        <ConnectedRoomInvitation environmentId={environmentId} message={message} />
      </>,
      { router: false },
    );
    await expect.element(page.getByText(question)).toBeVisible();
    await expect.element(page.getByText("Invite Ada to answer?")).toBeVisible();
    expect(fixture.dispatch).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: choice, exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Check the original decision" }));
    expect(fixture.dispatch).toHaveBeenCalledTimes(2);
    expect(fixture.dispatch.mock.calls[1]).toEqual(fixture.dispatch.mock.calls[0]);
    expect(fixture.dispatch).toHaveBeenCalledWith(
      environmentId,
      expect.objectContaining({
        command: "room.decideInvitation",
        payload: {
          roomId,
          messageId: message.messageId,
          recipientBotId: adaId,
          decision: choice.toLowerCase(),
        },
      }),
    );
    fixture.state = state;
    await screen.rerender(
      <ConnectedRoomInvitation environmentId={environmentId} message={message} />,
    );
    await expect.element(page.getByText(question)).not.toBeInTheDocument();
  },
);

it("explains earlier history before adding members and requires an explicit member and allowance", async () => {
  const state = makeRoomState();
  const dispatch = vi.fn(async () => ({ outcome: { kind: "success" } }));
  await using screen = await render(
    <RoomManageDialog
      open
      roomId={roomId}
      state={{
        ...state,
        roomMembers: Object.fromEntries(
          Object.entries(state.roomMembers).filter(([, member]) => member.botId !== linId),
        ),
      }}
      projects={[]}
      onOpenChange={() => {}}
      onDispatchCommand={dispatch}
    />,
    { router: false },
  );
  await expect.element(page.getByText(/New members can read earlier Room messages/)).toBeVisible();
  await userEvent.click(page.getByText("Automatic invitations"));
  const allow = page.getByRole("button", { name: "Allow", exact: true });
  await expect.element(allow).toBeDisabled();
  await userEvent.click(page.getByRole("combobox", { name: "Member for automatic invitations" }));
  await userEvent.click(page.getByRole("option", { name: "Ada" }));
  await expect.element(allow).toBeDisabled();
  await userEvent.fill(page.getByRole("spinbutton", { name: "Delivery limit" }), "2");
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.click(allow);
  expect(dispatch).toHaveBeenCalledWith(
    expect.objectContaining({
      command: "room.setInvitationGrant",
      payload: { roomId, botId: adaId, allowance: 2, expectedRevision: 1 },
    }),
  );
  await screen.unmount();
});
