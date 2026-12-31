import "~/index.css";

import { RoomMessage, type TimelineWindowItem } from "@exodus/contracts/conversation";
import {
  EnvironmentId,
  EntityVersion,
  PositiveInt,
  Revision,
  RoomId,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import type { ChatAttachment, RichReplayedView } from "@exodus/contracts/content";
import { GTProvider } from "gt-react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { RoomTimelineContent } from "~/domains/conversation/room/delivery/RoomTimelineContent";
import { renderTimelineRichContent } from "~/domains/conversation/rich-content/registry/RichContentHost";
import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import { render } from "../../../render";
import {
  conversationId,
  createdAt,
  firstBinding,
  secondBinding,
  timelineItem,
  timelineWindow,
  turnItemBase,
} from "./timeline.test-fixtures";

const fixtures = vi.hoisted(() => ({
  answer: vi.fn(async () => ({ _tag: "Success", value: undefined })),
  fileUrl: "data:text/plain,Historical%20attachment%20contents",
  imageUrl: "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
}));
vi.mock("~/assets/assetUrls", () => ({
  useAssetUrlState: (_environmentId: string, resource: { attachmentId: string }) =>
    resource.attachmentId === "room-html"
      ? { _tag: "Success", url: "data:text/html,<h1>Room preview</h1>" }
      : { _tag: "Success", url: fixtures.imageUrl },
  useAssetUrlRefresh:
    (_environmentId: string, resource: { attachmentId: string; mimeType?: string }) => async () => {
      if (resource.attachmentId === "broken") throw new Error("Attachment read failed.");
      return resource.mimeType?.startsWith("image/") ? fixtures.imageUrl : fixtures.fileUrl;
    },
}));
vi.mock("~/environments/entities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/environments/entities")>()),
  useAssistantMessageText: () => null,
}));
vi.mock("~/rpc/atomHooks", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/rpc/atomHooks")>()),
  useAtomCommand: () => fixtures.answer,
}));

const environmentId = EnvironmentId.make("environment-room-tests");
const image = {
  type: "image",
  id: "image",
  name: "chart.gif",
  mimeType: "image/gif",
  sizeBytes: 43,
} as const;
const ordinaryFile = {
  type: "file",
  id: "text",
  name: "report.txt",
  mimeType: "text/plain",
  sizeBytes: 30,
} as const;
const brokenFile = { ...ordinaryFile, id: "broken", name: "broken.txt" };

function nativeAttachmentRow(
  role: "user_message" | "assistant_message",
  attachments: readonly ChatAttachment[],
) {
  const row = timelineItem(role, role === "user_message" ? 0 : 1, firstBinding, {
    type: role,
    text: "",
  });
  if (row.item.type !== "user_message" && row.item.type !== "assistant_message")
    throw new Error("Expected message");
  return { ...row, item: { ...row.item, attachments } };
}

it("renders attachment-only native history, previews a file, and surfaces a read failure", async () => {
  const rows = [
    nativeAttachmentRow("user_message", [image, ordinaryFile]),
    nativeAttachmentRow("assistant_message", [brokenFile]),
  ];
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      {rows.map((item) => (
        <TimelineRow
          key={item.turnItemId}
          row={{ kind: "item", key: item.turnItemId, item }}
          environmentId={environmentId}
          onOpenAnchor={() => {}}
        />
      ))}
    </GTProvider>,
    { router: false },
  );
  await expect.element(screen.getByRole("img", { name: "chart.gif" })).toBeVisible();
  await screen.getByRole("button", { name: "Preview report.txt" }).click();
  const preview = page.getByRole("dialog", { name: "report.txt" });
  await expect.element(preview.getByText("Historical attachment contents")).toBeVisible();
  await preview.getByRole("button", { name: "Close" }).click();
  await expect.element(preview).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Preview broken.txt" }).click();
  const failedPreview = page.getByRole("dialog", { name: "broken.txt" });
  await expect.element(failedPreview.getByText("Attachment read failed.")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(failedPreview).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: "Preview broken.txt" })).toHaveFocus();
});

function toolRow(item: TimelineWindowItem["item"], bindingId = firstBinding): TimelineWindowItem {
  return {
    ...timelineItem(item.id, item.ordinal, bindingId),
    item,
    turnItemId: item.id,
    threadId: item.threadId,
  };
}

it("replays Room rich content and sends request answers to each original member thread", async () => {
  fixtures.answer.mockClear();
  const message: RoomMessage = {
    messageId: RoomMessage.fields.messageId.make("room-message"),
    roomId: RoomId.make("room-one"),
    seq: PositiveInt.make(1),
    sourceId: SourceId.make("room-source"),
    revision: Revision.make(1),
    publicationStatus: "committed",
    author: { kind: "user" },
    bodyText: "",
    mentions: [],
    nativeSource: null,
    replyToMessageId: null,
    createdAt,
    updatedAt: createdAt,
  };
  const secret = {
    ...turnItemBase("room-secret", 1, firstBinding, { status: "waiting", completedAt: null }),
    type: "secret_request",
    label: "Webhook secret",
    reason: "Verify webhook signatures.",
    secretStatus: "pending",
  } as const;
  const link = {
    ...turnItemBase("room-link", 2, secondBinding, { status: "waiting", completedAt: null }),
    type: "link_request",
    reason: "Connect staging.",
    linkStatus: "pending",
  } as const;
  const l2 = toolRow({
    ...turnItemBase("room-exodus-ui", 3),
    type: "dynamic_tool",
    toolName: "exodus_ui",
    input: {},
    output: { viewId: "room-view" },
  });
  const l3 = toolRow({
    ...turnItemBase("room-html-render", 4),
    type: "dynamic_tool",
    toolName: "html_render",
    input: {},
    output: { htmlRender: { attachmentId: "room-html", title: "Room preview", height: 240 } },
  });
  const view: RichReplayedView = {
    viewId: "room-view" as RichReplayedView["viewId"],
    author: { kind: "system", originBindingId: firstBinding },
    conversationId,
    roomId: message.roomId,
    workItemId: null,
    projectId: null,
    sourceVersion: EntityVersion.make(1),
    title: "Room metrics",
    state: {},
    nodes: [
      [
        "metric",
        {
          id: "room-metric" as RichReplayedView["nodes"][number][1]["id"],
          label: "Latency",
          value: "24ms",
        },
      ],
    ],
    referencedSources: [],
    status: "active",
    savedName: null,
    pinned: false,
    reusable: false,
    savedAt: null,
    createdAt,
    updatedAt: createdAt,
    deletedAt: null,
  };
  const readWindow = vi.fn(async () =>
    timelineWindow([l2, l3, toolRow(secret), toolRow(link, secondBinding)], {
      roomAttachments: [ordinaryFile],
      roomAttachmentsReady: true,
    }),
  );
  const roomRow = (key: string) => (
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        key={key}
        row={{ kind: "room", key: message.messageId, message }}
        environmentId={null}
        onOpenAnchor={() => {}}
        renderRoomContent={() => (
          <RoomTimelineContent
            conversationId={conversationId}
            environmentId={environmentId}
            message={message}
            nativeRuns={[]}
            membersByThread={
              new Map([
                [secret.threadId, "Lin"],
                [link.threadId, "Kai"],
              ])
            }
            readWindow={readWindow}
            renderRichContent={(row) =>
              renderTimelineRichContent({
                row,
                environmentId,
                persistedViewsById: new Map([[view.viewId, view]]),
              })
            }
          />
        )}
      />
    </GTProvider>
  );
  await using screen = await render(roomRow("initial"), { router: false });
  await expect.element(screen.getByText("Room metrics")).toBeVisible();
  await expect.element(screen.getByTitle("Room preview")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Preview report.txt" })).toBeVisible();
  await screen.rerender(roomRow("reopened"));
  await expect.element(screen.getByText("Room metrics")).toBeVisible();
  await expect.element(screen.getByTitle("Room preview")).toBeVisible();
  expect(readWindow).toHaveBeenCalledTimes(2);

  const lin = screen.getByRole("region", { name: "Lin" });
  await lin
    .getByRole("region", { name: "Webhook secret" })
    .getByLabelText("Webhook secret", { exact: true })
    .fill("fixture-secret");
  await lin.getByRole("button", { name: "Save", exact: true }).click();
  await screen
    .getByRole("region", { name: "Kai" })
    .getByRole("button", { name: "Decline" })
    .click();
  expect(fixtures.answer).toHaveBeenCalledTimes(2);
  expect(fixtures.answer).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({ threadId: secret.threadId, turnItemId: secret.id }),
    }),
  );
  expect(fixtures.answer).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({
      environmentId,
      input: expect.objectContaining({ threadId: link.threadId, turnItemId: link.id }),
    }),
  );
});

it("uses the decoded image reveal for an assistant attachment while keeping its thumbnail geometry fixed", async () => {
  const item = nativeAttachmentRow("assistant_message", [image]);
  await using screen = await render(
    <GTProvider locale="en" translations={{ en: {} }}>
      <TimelineRow
        row={{ kind: "item", key: item.turnItemId, item }}
        environmentId={environmentId}
        onOpenAnchor={() => {}}
      />
    </GTProvider>,
    { router: false },
  );
  await expect
    .poll(() => screen.container.querySelector('[data-image-phase="revealing"]'))
    .not.toBeNull();
  const frame = screen.container.querySelector<HTMLElement>('[data-slot="chat-image-frame"]')!;
  const thumb = frame.querySelector("img")!;
  const size = { width: frame.clientWidth, height: frame.clientHeight };
  const animation = thumb
    .getAnimations()
    .find(
      (candidate) =>
        candidate instanceof CSSAnimation && candidate.animationName === "ex-image-wash-in",
    )!;
  expect(animation).toBeDefined();
  animation.pause();
  animation.currentTime = 400;
  expect(getComputedStyle(thumb).filter).toContain("blur(");
  expect(Number(getComputedStyle(thumb).opacity)).toBeLessThan(0.5);
  animation.finish();
  await expect.poll(() => frame.dataset.imagePhase).toBe("ready");
  expect({ width: frame.clientWidth, height: frame.clientHeight }).toEqual(size);
  await expect.element(screen.getByRole("button", { name: "Preview chart.gif" })).toBeVisible();
});
