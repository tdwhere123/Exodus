import type { TimelineRoomHistoryResponse } from "@exodus/contracts/conversation";
import { EnvironmentId } from "@exodus/contracts/protocol/identity";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";

import { RoomParentMessage } from "~/domains/conversation/timeline/message/RoomParentMessage";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { render } from "../../../render";
import { makeRoomMessage, roomId } from "../room/delivery/roomDeliveryFixtures";

const fixture = vi.hoisted(() => ({ read: vi.fn() }));
vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => fixture.read,
}));

const parent = makeRoomMessage(1);
const environmentId = EnvironmentId.make("parent-message-test");
const response: TimelineRoomHistoryResponse = {
  roomId,
  nextSeq: makeRoomMessage(80).seq,
  messages: [parent],
  recipientDeliveries: [],
  hasOlder: false,
  hasNewer: true,
  oldestSeq: parent.seq,
  newestSeq: parent.seq,
};

function subject(onOpenAnchor = vi.fn(), visible = true) {
  return (
    <GTProvider locale="en" translations={{ en: {} }}>
      <RoomParentMessage
        {...{ environmentId, roomId, onOpenAnchor }}
        messageId={parent.messageId}
        visible={visible}
      />
    </GTProvider>
  );
}

it("renders the Room row parent link with an explicit disconnected reason", async () => {
  fixture.read.mockReset();
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{
          kind: "room",
          key: "room-reply",
          message: makeRoomMessage(80, {
            author: { kind: "system" },
            bodyText: "",
            replyToMessageId: parent.messageId,
          }),
        }}
        environmentId={null}
        onOpenAnchor={vi.fn()}
      />
    </GTProvider>,
  );
  await expect.element(screen.getByRole("button", { name: "View parent message" })).toBeDisabled();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Connect to locate the parent message");
  expect(fixture.read).not.toHaveBeenCalled();
});

it("locates a parent outside the loaded window by its exact message identity without reading on mount", async () => {
  fixture.read.mockReset();
  fixture.read.mockResolvedValue({ _tag: "Success", value: response });
  const open = vi.fn();
  await using screen = await render(subject(open));
  expect(fixture.read).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View parent message" }).click();
  expect(fixture.read).toHaveBeenCalledWith(
    {
      environmentId,
      input: {
        roomId,
        messageId: parent.messageId,
        beforeCount: 0,
        afterCount: 0,
        includeDeleted: true,
      },
    },
    expect.objectContaining({ signal: expect.any(AbortSignal) }),
  );
  expect(open).toHaveBeenCalledWith({ roomMessageKey: JSON.stringify([roomId, 1]) });
});

it.each([
  { messages: [], reason: "Parent message is unavailable or no longer visible" },
  { messages: [{ ...parent, publicationStatus: "deleted" }], reason: "Parent message was deleted" },
])("explains why the parent cannot be opened: $reason", async ({ messages, reason }) => {
  fixture.read.mockReset();
  fixture.read.mockResolvedValue({ _tag: "Success", value: { ...response, messages } });
  const open = vi.fn();
  await using screen = await render(subject(open));
  await screen.getByRole("button", { name: "View parent message" }).click();
  await expect.element(screen.getByRole("status")).toHaveTextContent(reason);
  expect(open).not.toHaveBeenCalled();
});

it("keeps a read failure distinct from an absent parent and allows a fresh lookup", async () => {
  fixture.read.mockReset();
  fixture.read
    .mockResolvedValueOnce({ _tag: "Failure", cause: "offline" })
    .mockResolvedValueOnce({ _tag: "Success", value: response });
  const open = vi.fn();
  await using screen = await render(subject(open));
  await screen.getByRole("button", { name: "View parent message" }).click();
  await expect
    .element(screen.getByRole("status"))
    .toHaveTextContent("Could not read the parent message. Try again");
  await screen.getByRole("button", { name: "View parent message" }).click();
  expect(fixture.read).toHaveBeenCalledTimes(2);
  expect(open).toHaveBeenCalledOnce();
});

it("aborts a parked timeline lookup and ignores its late result before allowing another lookup", async () => {
  fixture.read.mockReset();
  const pending = Promise.withResolvers<{ _tag: "Success"; value: TimelineRoomHistoryResponse }>();
  fixture.read
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce({ _tag: "Success", value: response });
  const open = vi.fn();
  await using screen = await render(subject(open));
  await screen.getByRole("button", { name: "View parent message" }).click();
  const signal = fixture.read.mock.calls[0]![1].signal as AbortSignal;
  await screen.rerender(subject(open, false));
  expect(signal.aborted).toBe(true);
  pending.resolve({ _tag: "Success", value: response });
  await screen.rerender(subject(open));
  await expect.element(screen.getByRole("button", { name: "View parent message" })).toBeEnabled();
  expect(open).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "View parent message" }).click();
  expect(open).toHaveBeenCalledOnce();
});
