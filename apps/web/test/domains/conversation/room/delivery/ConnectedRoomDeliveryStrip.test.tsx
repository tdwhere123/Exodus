import { RegistryContext } from "@effect/atom-react";
import {
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";
import { EnvironmentId, type BotId, type ThreadId } from "@exodus/contracts/protocol/identity";
import { Atom, AtomRegistry } from "effect/reactivity";
import { GTProvider, initializeGT } from "gt-react";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vite-plus/test";

import { TimelineRow } from "~/domains/conversation/timeline/TimelineRow";
import {
  ConnectedRoomDeliveryStrip,
  RoomComposerActivity,
} from "~/domains/conversation/room/delivery/ConnectedRoomDeliveryStrip";
import { ConnectedRoomRecipientBar } from "~/domains/conversation/room/delivery/ConnectedRoomRecipientBar";
import {
  buildRetryFailedRecipientsEnvelope,
  clearRoomDeliveryAttempt,
  projectRoomTimelineMessages,
  readRoomDeliveryAttempt,
  rememberRoomDeliveryAttempt,
  type RoomDeliveryRun,
} from "~/domains/conversation/room/delivery/roomDeliveryController";
import {
  adaId,
  coordinatorId,
  linId,
  makeDelivery,
  makeInvitationState,
  makeRoomMember,
  makeRoomMessage,
  makeRoomState,
  makeRun,
  message,
  renId,
  roomId,
} from "./roomDeliveryFixtures";

const mock = vi.hoisted(() => ({
  status: "ready" as "idle" | "loading" | "syncing" | "ready" | "error",
  state: undefined as DomainProjectionState | undefined,
  runs: new Map<ThreadId, readonly RoomDeliveryRun[]>(),
}));

vi.mock("~/environments/exodus", () => ({
  exodusStreams: undefined,
  newExodusRequestId: vi.fn(),
  useExodusDispatchCommand: vi.fn(),
}));
vi.mock("~/domains/conversation/room/delivery/roomDeliveryProjection", () => ({
  useRoomDeliveryProjection: () => ({ status: mock.status, state: mock.state, error: null }),
}));

vi.mock("~/environments/threads", () => ({
  environmentThreadDetails: {
    quietThreadAtom: ({ threadId }: { threadId: ThreadId }) =>
      Atom.make(() => ({
        projection: {
          runs: mock.runs.get(threadId) ?? [],
          runtimeRequests: [],
          nodes: [],
          providerTurns: [],
        },
      })),
  },
}));

initializeGT({ defaultLocale: "en", locales: ["en"], loadTranslations: async () => ({}) });

const environmentId = EnvironmentId.make("environment");

beforeEach(() => {
  mock.status = "ready";
  mock.runs.clear();
});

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
      <RegistryContext.Provider value={AtomRegistry.make()}>{node}</RegistryContext.Provider>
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
  expect(html).toContain("Check delivery to Ada");
  expect(html).not.toContain("Retry delivery to Ada");
  expect(html).not.toContain("Retry delivery to Ren");
  expect(html).toContain("Retry delivery to Lin");
});

it("withholds cancellation while dispatching and labels only an explicit record", () => {
  mock.state = makeRoomState([makeDelivery(adaId, "dispatching")]);
  expect(render()).not.toContain("Cancel delivery to Ada");
  const show = (item: typeof message) =>
    render(
      <TimelineRow
        row={{ kind: "room", key: item.messageId, message: item }}
        environmentId={null}
        onOpenAnchor={() => {}}
      />,
    );
  expect(show({ ...message, recordOnly: true })).toContain("Record only");
  expect(show(message)).not.toContain("Record only");
});

it("keeps a lone thinking member and its stop control on one line", () => {
  const ada = makeRun(adaId, "running");
  mock.runs.set(ada.threadId, [ada]);
  mock.state = makeRoomState([makeDelivery(adaId, "native_accepted")]);
  const html = render(
    <ConnectedRoomDeliveryStrip {...{ environmentId, roomId }} messageId={message.messageId} />,
  );
  expect(html).toContain("Ada Thinking…");
  expect(html).toContain('data-slot="thinking-dots"');
  expect(html).not.toContain('data-slot="spinner"');
  expect(html).toContain("Stop Ada");
  expect(html).not.toContain('data-slot="room-activity-toggle"');
});

it("names confirmed Room statuses before expansion and keeps the recipient actions collapsed", () => {
  const ada = makeRun(adaId, "running");
  const lin = makeRun(linId, "queued");
  mock.runs.set(ada.threadId, [ada]);
  mock.runs.set(lin.threadId, [lin]);
  mock.state = makeRoomState([
    makeDelivery(adaId, "native_accepted"),
    makeDelivery(linId, "native_accepted"),
  ]);
  const collapsed = render(
    <ConnectedRoomDeliveryStrip {...{ environmentId, roomId }} messageId={message.messageId} />,
  );
  expect(collapsed).toContain("Lin queued · Ada Thinking…");
  expect(collapsed.match(/data-slot="thinking-dots"/g)).toHaveLength(1);
  expect(collapsed).toContain('aria-expanded="false"');
  expect(collapsed).toMatch(/data-slot="room-activity-list"[^>]*hidden=""/);

  const expanded = render();
  expect(expanded).toContain('aria-expanded="true"');
  expect(expanded).not.toMatch(/data-slot="room-activity-list"[^>]*hidden=""/);
  expect(expanded).toContain('data-target-status="queued"');
  expect(expanded.match(/>Queued<\//g)).toHaveLength(1);
  expect(expanded).toContain("Stop Ada");
  expect(expanded).not.toContain("Stop Lin");
  expect(expanded).toContain("Cancel delivery to Lin");
});

it("does not call a missing or unrelated Run queued, and keeps unclaimed delivery accepted", () => {
  const ada = makeRun(adaId, "queued");
  mock.runs.set(ada.threadId, [{ ...ada, id: makeRun(linId).id }]);
  mock.state = makeRoomState([
    makeDelivery(adaId, "native_accepted"),
    makeDelivery(renId, "accepted"),
  ]);
  const html = render();
  expect(html).toContain("Ada: Checking status… · Ren: Accepted");
  expect(html).toContain('data-target-status="unknown"');
  expect(html).toContain('data-target-status="accepted"');
  expect(html).not.toContain('data-target-status="queued"');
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

it("keeps stop at the composer and offers history only on the original invitation", () => {
  const { invitation, state } = makeInvitationState();
  const run = makeRun(adaId);
  const reply = makeRoomMessage(3, {
    author: { kind: "bot", botId: adaId },
    replyToMessageId: invitation.messageId,
    bodyText: "@Lin is plain text.",
    nativeSource: { threadId: run.threadId, runId: run.id, messageId: null },
  });
  mock.runs.set(run.threadId, [run]);
  mock.state = {
    ...state,
    roomMessages: {
      ...state.roomMessages,
      [invitation.messageId]: invitation,
      [reply.messageId]: reply,
    },
  };
  const show = (item: typeof message) =>
    render(
      <TimelineRow
        row={{ kind: "room", key: item.messageId, message: item }}
        environmentId={environmentId}
        onOpenAnchor={() => {}}
      />,
    );
  expect(show(invitation)).toContain("Delivery details");
  expect(show(invitation)).not.toContain("Stop Ada");
  const activity = render(<RoomComposerActivity {...{ environmentId, roomId }} />);
  expect(activity).toContain("Stop Ada");
  expect(activity).toContain("Replying…");
  expect(activity).not.toContain("Thinking");
  expect(show(message)).not.toContain("Stop Ada");
  expect(show(reply)).not.toContain("Delivery details");
});

it("excludes deleted rounds and only hands off thinking to matching readable replies", () => {
  const run = makeRun(adaId);
  const state = makeRoomState([makeDelivery(adaId, "native_accepted")]);
  const reply = makeRoomMessage(2, {
    author: { kind: "bot", botId: adaId },
    replyToMessageId: message.messageId,
    nativeSource: { threadId: run.threadId, runId: run.id, messageId: null },
  });
  mock.runs.set(run.threadId, [run]);
  const show = (item: typeof message, source = message) => {
    mock.state = { ...state, roomMessages: { [source.messageId]: source, [item.messageId]: item } };
    return render(<RoomComposerActivity {...{ environmentId, roomId }} />);
  };
  expect(show({ ...reply, bodyText: " " })).toContain("Thinking");
  expect(show({ ...reply, replyToMessageId: null })).toContain("Thinking");
  expect(
    show({ ...reply, nativeSource: { ...reply.nativeSource!, runId: makeRun(linId).id } }),
  ).toContain("Thinking");
  expect(show(reply)).toContain("Replying…");
  expect(show(reply)).not.toContain("thinking-dots");
  expect(show(reply, { ...message, publicationStatus: "deleted" })).toBe("");
  mock.runs.set(run.threadId, [makeRun(adaId, "completed")]);
  expect(show(reply)).toBe("");
  expect(
    render(
      <ConnectedRoomDeliveryStrip
        environmentId={environmentId}
        roomId={roomId}
        messageId={message.messageId}
        placement="history"
      />,
    ),
  ).toContain("Checking delivery status…");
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
  const projected = projectRoomTimelineMessages(mock.state, roomId).find(
    (item) => item.messageId === reply.messageId,
  )!;
  const html = render(
    <TimelineRow
      row={{ kind: "room", key: reply.messageId, message: projected }}
      environmentId={environmentId}
      onOpenAnchor={() => {}}
    />,
  );
  expect(html).toContain("Interrupted");
});

it("shows the Coordinator default, explicit chips and unavailable-recipient feedback", () => {
  const state = makeRoomState();
  const coordinator = state.bots[coordinatorId]!;
  const ada = state.bots[adaId]!;
  const lin = state.bots[linId]!;
  const show = (
    selectedBotIds: readonly BotId[],
    props: Partial<Parameters<typeof ConnectedRoomRecipientBar>[0]> = {},
  ) =>
    render(
      <ConnectedRoomRecipientBar
        members={[coordinator, ada, lin]}
        coordinator={coordinator}
        selectedBotIds={selectedBotIds}
        unavailableRecipientLabels={[]}
        onToggleMember={() => {}}
        {...props}
      />,
    );
  const defaultHint = `${coordinator.name} replies by default`;
  expect(show([])).toBe("");
  expect(show([], { composing: true })).toContain(defaultHint);
  const explicit = show([adaId, linId]);
  expect(explicit).not.toContain(defaultHint);
  expect(explicit).toContain("Remove Ada from recipients");
  expect(explicit).toContain("Remove Lin from recipients");

  const invalid = show([linId], {
    members: [coordinator, ada],
    unavailableRecipientLabels: [lin.name],
  });
  expect(invalid).toContain("Remove unavailable recipients before sending.");
  expect(invalid).toContain("Remove unavailable recipient");
  expect(invalid).toContain(lin.name);
  expect(invalid).not.toContain(defaultHint);
  expect(show([], { coordinator: null })).toContain("No coordinator. Choose a recipient.");

  const corrupt = show([], { onRemoveInvalidRecipients: () => {} });
  expect(corrupt).toContain("Remove invalid saved recipients before sending.");
  expect(corrupt).toContain("Remove invalid recipients</button>");
  expect(corrupt).not.toContain(defaultHint);
});

it("keeps an unresolved request when the control is no longer offered", () => {
  const adaRejected = makeDelivery(adaId, "rejected", 1);
  const linRejected = makeDelivery(linId, "rejected", 1);
  mock.state = makeRoomState([adaRejected, linRejected]);
  clearRoomDeliveryAttempt(environmentId, "retry", adaRejected.deliveryId);
  const envelope = buildRetryFailedRecipientsEnvelope({
    state: mock.state,
    roomId,
    messageId: message.messageId,
    deliveryIds: [adaRejected.deliveryId],
    createRequestId: () => "retry-ada-once",
  })[0]!;
  rememberRoomDeliveryAttempt(environmentId, {
    action: "retry",
    deliveryId: adaRejected.deliveryId,
    requestId: envelope.requestId,
    envelope,
  });

  const open = render();
  expect(open).toContain('data-target-status="failed"');
  expect(open).toContain("The same request is still unresolved.");
  expect(open).toContain("Retry delivery to Ada");
  expect(open).not.toContain("Request accepted.");
  expect(open).toContain("Retry delivery to Lin");

  mock.state = makeRoomState([makeDelivery(adaId, "accepted", 2), linRejected]);
  const settledProjection = render();
  expect(settledProjection).toContain('data-target-status="accepted"');
  expect(settledProjection).toContain("The same request is still unresolved.");
  expect(settledProjection).toContain("Retry delivery to Ada");
  expect(settledProjection).not.toContain("Request accepted.");
  expect(settledProjection).toContain("Retry delivery to Lin");
  const run = makeRun(adaId);
  mock.runs.set(run.threadId, [run]);
  mock.state = makeRoomState([makeDelivery(adaId, "native_accepted", 3), linRejected]);
  const running = render(<RoomComposerActivity {...{ environmentId, roomId }} />);
  expect(running).toContain("Stop Ada");
  expect(running).toContain("Retry delivery to Ada");
  expect(running).toContain("The same request is still unresolved.");
  expect(readRoomDeliveryAttempt(environmentId, "retry", adaRejected.deliveryId)?.envelope).toEqual(
    envelope,
  );
  expect(readRoomDeliveryAttempt(environmentId, "retry", linRejected.deliveryId)).toBeNull();
  clearRoomDeliveryAttempt(environmentId, "retry", adaRejected.deliveryId);
});

it("retains delivery rows while withholding retry, stop, and cancel controls during reconnect catch-up", () => {
  const adaRun = makeRun(adaId, "running");
  mock.runs.set(adaRun.threadId, [adaRun]);
  const base = makeRoomState([
    makeDelivery(adaId, "native_accepted"),
    makeDelivery(linId, "rejected"),
    makeDelivery(renId, "accepted"),
  ]);

  mock.status = "syncing";
  mock.state = { ...base, replaying: true };
  const syncingHtml = render();
  expect(syncingHtml).toContain("Ada");
  expect(syncingHtml).toContain("Lin");
  expect(syncingHtml).toContain("Ren");
  expect(syncingHtml).not.toContain("Retry delivery to Lin");
  expect(syncingHtml).not.toContain("Stop Ada");
  expect(syncingHtml).not.toContain("Cancel delivery to Ren");

  mock.state = { ...makeRoomState([]), replaying: true };
  const syncingEmptyHistory = render(
    <ConnectedRoomDeliveryStrip
      environmentId={environmentId}
      roomId={roomId}
      messageId={message.messageId}
      placement="history"
    />,
  );
  expect(syncingEmptyHistory).toContain("Checking delivery status…");
  expect(syncingEmptyHistory).not.toContain("Not delivered to members");

  mock.status = "ready";
  mock.state = base;
  const readyHtml = render();
  expect(readyHtml).toContain("Retry delivery to Lin");
  expect(readyHtml).toContain("Stop Ada");
  expect(readyHtml).toContain("Cancel delivery to Ren");
});
