import { grantKey, type DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { ProjectId, Revision } from "@exodus/contracts/protocol/identity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { RoomManageDialog } from "~/domains/conversation/room/connected/RoomManageDialog";
import { render } from "../../../../render";
import { makeRoomState, roomId } from "../delivery/roomDeliveryFixtures";

it("waits for projected read access and an explicit choice before linking a project", async () => {
  const state = makeRoomState();
  const projectId = ProjectId.make("book-club");
  const dispatch = vi.fn(async ({ command }: { command: string }) => ({
    command,
    receiptId: "received",
    outcome: { kind: "success" },
  }));
  const show = (snapshot: DomainProjectionState) => (
    <RoomManageDialog
      open
      roomId={roomId}
      initialIntent="mount_project"
      state={snapshot}
      projects={[{ id: projectId, title: "Book club" }]}
      onOpenChange={() => {}}
      onDispatchCommand={dispatch}
    />
  );
  const now = "2026-12-17T00:00:00.000Z";
  const denied: Record<string, DomainProjectionState["grants"][string]> = {};
  for (const { botId } of Object.values(state.bots)) {
    denied[grantKey(botId, projectId)] = {
      botId,
      projectId,
      access: "read",
      status: "revoked",
      revision: Revision.make(2),
      createdAt: now,
      updatedAt: now,
    };
  }
  await using screen = await render(show({ ...state, grants: denied }), { router: false });
  await userEvent.click(page.getByRole("combobox", { name: "Room project" }));
  await userEvent.click(page.getByRole("option", { name: "Book club" }));
  const apply = page.getByRole("button", { name: "Apply project" });
  expect(dispatch).not.toHaveBeenCalled();
  await userEvent.click(page.getByRole("button", { name: "Grant read-only access" }));
  await expect
    .element(page.getByRole("button", { name: "Waiting for permissions to update…" }))
    .toBeDisabled();
  await expect.element(apply).not.toBeInTheDocument();
  const grants: Record<string, DomainProjectionState["grants"][string]> = {};
  for (const { botId } of Object.values(state.bots)) {
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "bot.project.grant",
        payload: expect.objectContaining({ access: "read", projectId, botId }),
      }),
    );
    grants[grantKey(botId, projectId)] = {
      botId,
      projectId,
      access: "read",
      status: "active",
      revision: Revision.make(3),
      createdAt: now,
      updatedAt: now,
    };
  }
  await screen.rerender(show({ ...state, grants }));
  await expect.element(apply).toBeEnabled();
  expect(dispatch).toHaveBeenCalledTimes(Object.keys(grants).length);
  await userEvent.click(apply);
  expect(dispatch).toHaveBeenLastCalledWith(
    expect.objectContaining({
      command: "room.setProject",
      payload: expect.objectContaining({ projectId }),
    }),
  );
});
