import { roomMemberKey } from "@exodus/client-runtime/protocol/projection";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  PositiveInt,
  ProjectId,
  ProviderSessionId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
} from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

import {
  buildRetryFailedRecipientsEnvelope,
  buildRoomSendEnvelope,
  buildStopRoomMemberEnvelope,
  clearRoomDeliveryAttempt,
  projectRoomDeliveryRuns,
  projectRoomMessageDeliveries,
  projectRoomTimelineMessages,
  readRoomDeliveryAttempt,
  rememberRoomDeliveryAttempt,
  resolveRoomRecipientsState,
  roomDeliveryActionKey,
  roomDeliveryAttemptSettled,
  unresolvedRoomDeliveryAttempt,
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

const send = { requestId: "send", roomId, text: "Room message" };

it("scopes pending retry feedback to the server delivery version that started it", () => {
  const environment = EnvironmentId.make("environment");
  const initial = makeRoomState([makeDelivery(adaId, "rejected", 1)]);
  const newer = makeRoomState([makeDelivery(adaId, "rejected", 2)]);
  const project = (state: typeof initial) =>
    projectRoomMessageDeliveries(state, roomId, message.messageId)[0]!;
  const initialKey = roomDeliveryActionKey(environment, "retry", project(initial));
  expect(roomDeliveryActionKey(environment, "retry", project(initial))).toBe(initialKey);
  expect(roomDeliveryActionKey(environment, "retry", project(newer))).not.toBe(initialKey);
  const accepted = makeRoomState([makeDelivery(adaId, "native_accepted", 3)]);
  expect(project(accepted)).toMatchObject({
    delivery: { status: "native_accepted" },
    canRetry: false,
  });
});

it("routes an unmentioned message only to the active Coordinator", () => {
  const state = makeRoomState();
  expect(resolveRoomRecipientsState(state, roomId, [])).toMatchObject({
    recipientBotIds: [coordinatorId],
    canSendWithoutMention: true,
    canSend: true,
    blockedReason: null,
  });
  const resourceMention = { kind: "resource", resourceKind: "file", path: "notes.md" } as const;
  expect(
    buildRoomSendEnvelope({ ...send, state, mentions: [resourceMention] })?.payload,
  ).toMatchObject({ mentions: [resourceMention] });
});

it("routes only to explicit active members and filters inactive or removed selections", () => {
  const state = makeRoomState();
  const routedState = {
    ...state,
    bots: {
      ...state.bots,
      [coordinatorId]: {
        ...state.bots[coordinatorId]!,
        lifecycle: "archived" as const,
        isMain: false as const,
        deletionBarrierAt: null,
      },
    },
    roomMembers: {
      ...state.roomMembers,
      [roomMemberKey(roomId, renId)]: makeRoomMember(renId, "removed"),
    },
  };
  expect(
    resolveRoomRecipientsState(routedState, roomId, [adaId, renId, linId, coordinatorId, adaId]),
  ).toMatchObject({
    recipientBotIds: [adaId, linId],
    unavailableBotIds: [renId, coordinatorId],
    canSend: true,
  });
  expect(
    buildRoomSendEnvelope({
      ...send,
      state: routedState,
      selectedBotIds: [adaId, linId],
      mentions: [
        { kind: "bot", botId: renId },
        { kind: "bot", botId: adaId, label: "Ada" },
      ],
    })?.payload,
  ).toMatchObject({
    mentions: [
      { kind: "bot", botId: adaId, label: "Ada" },
      { kind: "bot", botId: linId },
    ],
  });
});

it("blocks unmentioned send without an active Coordinator and never falls back after invalid mentions", () => {
  const state = makeRoomState();
  const missing = { ...state, bots: { [adaId]: state.bots[adaId]! } };
  const removed = {
    ...state,
    roomMembers: {
      ...state.roomMembers,
      [roomMemberKey(roomId, coordinatorId)]: makeRoomMember(coordinatorId, "removed"),
    },
  };
  for (const invalid of [missing, removed]) {
    expect(resolveRoomRecipientsState(invalid, roomId, [])).toMatchObject({
      recipientBotIds: [],
      canSendWithoutMention: false,
      canSend: false,
      blockedReason: "no_active_coordinator",
    });
    expect(buildRoomSendEnvelope({ ...send, state: invalid })).toBeNull();
  }
  const outsideBot = makeRoomMember(linId, "removed");
  const explicitInvalid = {
    ...state,
    roomMembers: { ...state.roomMembers, [roomMemberKey(roomId, linId)]: outsideBot },
  };
  expect(resolveRoomRecipientsState(explicitInvalid, roomId, [linId])).toMatchObject({
    recipientBotIds: [],
    canSendWithoutMention: true,
    canSend: false,
    blockedReason: "no_active_recipients",
  });
  expect(
    buildRoomSendEnvelope({ ...send, state: explicitInvalid, selectedBotIds: [linId] }),
  ).toBeNull();
});

it("retries only selected rejected deliveries with their own IDs and versions", () => {
  const deliveries = [
    makeDelivery(adaId, "rejected", 3),
    makeDelivery(linId, "unknown"),
    makeDelivery(renId, "native_accepted"),
    makeDelivery(coordinatorId, "accepted"),
  ];
  const [rejected, unknown] = deliveries;
  const state = makeRoomState(deliveries);
  expect(
    projectRoomMessageDeliveries(state, roomId, message.messageId).find(
      (row) => row.delivery === unknown,
    ),
  ).toMatchObject({ canRetry: false, delivery: { status: "unknown" } });
  let requestCount = 0;
  const envelopes = buildRetryFailedRecipientsEnvelope({
    state,
    roomId,
    messageId: message.messageId,
    deliveryIds: [...deliveries.map(({ deliveryId }) => deliveryId), rejected!.deliveryId],
    createRequestId: () => `retry-${++requestCount}`,
  });
  expect(envelopes).toMatchObject([
    {
      requestId: "retry-1",
      command: "room.retryDelivery",
      payload: { roomId, deliveryId: rejected!.deliveryId, expectedVersion: 3 },
    },
  ]);
});

it("stops only the selected member's exact binding, run and attempt", () => {
  const adaDelivery = makeDelivery(adaId, "native_accepted");
  const linDelivery = makeDelivery(linId, "native_accepted");
  const state = makeRoomState([adaDelivery, linDelivery]);
  const adaRun = makeRun(adaId);
  const linRun = makeRun(linId);
  const runsByThread = new Map([
    [adaRun.threadId, [adaRun]],
    [linRun.threadId, [linRun]],
  ]);
  const target = {
    state,
    roomId,
    messageId: message.messageId,
    deliveryId: adaDelivery.deliveryId,
    createRequestId: () => "stop-ada",
  };
  expect(buildStopRoomMemberEnvelope({ ...target, runsByThread })).toMatchObject({
    command: "room.stopMemberRun",
    payload: { roomId, botId: adaId, runId: adaRun.id, expectedVersion: adaRun.activeAttemptId },
  });
  expect(
    buildStopRoomMemberEnvelope({
      ...target,
      runsByThread: new Map([[adaRun.threadId, [linRun]]]),
    }),
  ).toBeNull();
  expect(
    buildStopRoomMemberEnvelope({
      ...target,
      runsByThread: new Map([[adaRun.threadId, [{ ...adaRun, status: "queued" }]]]),
    }),
  ).toBeNull();
  expect(
    projectRoomMessageDeliveries(state, roomId, message.messageId, runsByThread).find(
      (row) => row.botId === linId,
    ),
  ).toMatchObject({ run: linRun, canStop: true, canRetry: false });
});

it("keeps committed sequence order and marks a removed author's unfinished reply interrupted", () => {
  const initialState = makeRoomState();
  const lateFinisher = makeRoomMessage(2, {
    author: { kind: "bot", botId: adaId },
    updatedAt: "2026-11-30T00:03:00.000Z",
  });
  const removedAuthor = makeRoomMessage(3, {
    author: { kind: "bot", botId: adaId },
    publicationStatus: "publishing",
  });
  const fastFinisher = makeRoomMessage(4, {
    author: { kind: "bot", botId: linId },
    updatedAt: "2026-11-30T00:02:00.000Z",
  });
  const state = {
    ...initialState,
    roomMembers: {
      ...initialState.roomMembers,
      [roomMemberKey(roomId, adaId)]: makeRoomMember(adaId, "removed"),
    },
    roomMessages: Object.fromEntries(
      [fastFinisher, lateFinisher, removedAuthor, message].map((row) => [row.messageId, row]),
    ),
  };
  expect(projectRoomTimelineMessages(state, roomId)).toEqual([
    message,
    lateFinisher,
    { ...removedAuthor, publicationStatus: "interrupted" },
    fastFinisher,
  ]);
});

it("keeps an unresolved recipient action on that recipient", () => {
  const environment = EnvironmentId.make("environment");
  const state = makeRoomState([
    makeDelivery(adaId, "rejected", 1),
    makeDelivery(linId, "rejected", 1),
  ]);
  const projected = projectRoomMessageDeliveries(state, roomId, message.messageId);
  const ada = projected.find((row) => row.botId === adaId)!;
  const lin = projected.find((row) => row.botId === linId)!;
  const envelope = buildRetryFailedRecipientsEnvelope({
    state,
    roomId,
    messageId: message.messageId,
    deliveryIds: [lin.delivery.deliveryId],
    createRequestId: () => "same-request",
  })[0]!;
  rememberRoomDeliveryAttempt(environment, {
    action: "retry",
    deliveryId: lin.delivery.deliveryId,
    requestId: envelope.requestId,
    envelope,
  });
  expect(readRoomDeliveryAttempt(environment, "retry", ada.delivery.deliveryId)).toBeNull();
  expect(readRoomDeliveryAttempt(environment, "retry", lin.delivery.deliveryId)?.requestId).toBe(
    envelope.requestId,
  );
  expect(roomDeliveryAttemptSettled("unknown")).toBe(false);
  expect(roomDeliveryAttemptSettled(null)).toBe(false);
  expect(unresolvedRoomDeliveryAttempt(environment, ada.delivery.deliveryId)).toBeNull();
  const accepted = projectRoomMessageDeliveries(
    makeRoomState([makeDelivery(linId, "accepted", 2)]),
    roomId,
    message.messageId,
  )[0]!;
  expect(accepted.canRetry).toBe(false);
  expect(roomDeliveryAttemptSettled("accepted")).toBe(true);
  expect(readRoomDeliveryAttempt(environment, "retry", lin.delivery.deliveryId)?.requestId).toBe(
    envelope.requestId,
  );
  clearRoomDeliveryAttempt(environment, "retry", lin.delivery.deliveryId);
  expect(readRoomDeliveryAttempt(environment, "retry", lin.delivery.deliveryId)).toBeNull();
});

it("receipt not received, projection briefly missing, then restored", () => {
  const environment = EnvironmentId.make("environment-stop");
  const adaDelivery = makeDelivery(adaId, "native_accepted");
  const linDelivery = makeDelivery(linId, "native_accepted");
  const state = makeRoomState([adaDelivery, linDelivery]);
  const adaRun = makeRun(adaId);
  const linRun = makeRun(linId);
  const running = new Map([
    [adaRun.threadId, [adaRun]],
    [linRun.threadId, [linRun]],
  ]);
  const ada = projectRoomMessageDeliveries(state, roomId, message.messageId, running).find(
    (row) => row.botId === adaId,
  )!;
  const lin = projectRoomMessageDeliveries(state, roomId, message.messageId, running).find(
    (row) => row.botId === linId,
  )!;
  const envelope = buildStopRoomMemberEnvelope({
    state,
    roomId,
    messageId: message.messageId,
    deliveryId: ada.delivery.deliveryId,
    runsByThread: running,
    createRequestId: () => "stop-ada-once",
  })!;
  rememberRoomDeliveryAttempt(environment, {
    action: "stop",
    deliveryId: ada.delivery.deliveryId,
    requestId: envelope.requestId,
    envelope,
  });
  const missing = projectRoomMessageDeliveries(state, roomId, message.messageId).find(
    (row) => row.botId === adaId,
  )!;
  expect(missing.canStop).toBe(false);
  expect(missing.run).toBeUndefined();
  expect(roomDeliveryAttemptSettled("unknown")).toBe(false);
  expect(unresolvedRoomDeliveryAttempt(environment, ada.delivery.deliveryId)?.requestId).toBe(
    "stop-ada-once",
  );
  expect(unresolvedRoomDeliveryAttempt(environment, lin.delivery.deliveryId)).toBeNull();
  const restored = projectRoomMessageDeliveries(state, roomId, message.messageId, running).find(
    (row) => row.botId === adaId,
  )!;
  expect(restored.canStop).toBe(true);
  expect(restored.run?.id).toBe(adaRun.id);
  expect(readRoomDeliveryAttempt(environment, "stop", ada.delivery.deliveryId)?.envelope).toEqual(
    envelope,
  );
  expect(readRoomDeliveryAttempt(environment, "stop", lin.delivery.deliveryId)).toBeNull();
  const finished = projectRoomMessageDeliveries(
    state,
    roomId,
    message.messageId,
    new Map([[adaRun.threadId, [{ ...adaRun, status: "completed" }]]]),
  ).find((row) => row.botId === adaId)!;
  expect(finished.canStop).toBe(false);
  expect(readRoomDeliveryAttempt(environment, "stop", ada.delivery.deliveryId)?.requestId).toBe(
    "stop-ada-once",
  );
  clearRoomDeliveryAttempt(environment, "stop", ada.delivery.deliveryId);
});

it("marks only the live request's current Room attempt, never another run or recipient", () => {
  const earlier = { ...makeRun(adaId, "completed"), id: RunId.make("earlier") };
  const current = { ...makeRun(adaId), activeAttemptId: RunAttemptId.make("current") };
  const other = makeRun(linId, "waiting");
  const nodeId = NodeId.make("room-approval");
  const requestId = RuntimeRequestId.make("room-request");
  const turnId = ProviderTurnId.make("room-turn");
  const input = {
    runs: [earlier, current, other],
    nodes: [
      {
        id: nodeId,
        runId: current.id,
        threadId: current.threadId,
        runtimeRequestId: requestId,
        providerTurnId: turnId,
        kind: "approval_request" as const,
        status: "waiting" as const,
      },
    ],
    providerTurns: [
      {
        id: turnId,
        runAttemptId: current.activeAttemptId,
        ordinal: PositiveInt.make(1),
        status: "running" as const,
      },
    ],
    runtimeRequests: [
      {
        id: requestId,
        nodeId,
        providerTurnId: turnId,
        kind: "command" as const,
        status: "pending" as const,
        responseCapability: {
          type: "live" as const,
          providerSessionId: ProviderSessionId.make("room-session"),
        },
      },
    ],
  };
  expect(projectRoomDeliveryRuns(input)).toEqual([
    earlier,
    { ...current, approvalRequestIds: [requestId] },
    other,
  ]);
  expect(
    projectRoomDeliveryRuns({
      ...input,
      providerTurns: [
        {
          id: turnId,
          runAttemptId: RunAttemptId.make("old"),
          ordinal: PositiveInt.make(1),
          status: "running" as const,
        },
      ],
    }),
  ).toEqual(input.runs);
  expect(
    projectRoomDeliveryRuns({
      ...input,
      runtimeRequests: input.runtimeRequests.map((request) => ({
        ...request,
        status: "resolved" as const,
      })),
    }),
  ).toEqual(input.runs);
  expect(
    projectRoomDeliveryRuns({
      ...input,
      runtimeRequests: input.runtimeRequests.map((request) => ({
        ...request,
        kind: "user_input" as const,
      })),
    }),
  ).toEqual(input.runs);
});

it("drops Room approval subjects after member removal, binding invalidation, or project grant withdrawal", () => {
  const delivery = makeDelivery(adaId, "native_accepted");
  const state = makeRoomState([delivery]);
  const binding = state.bindings[delivery.bindingId]!;
  const run = { ...makeRun(adaId), approvalRequestIds: [RuntimeRequestId.make("approval-ada")] };
  const runs = new Map([[run.threadId, [run]]]);
  const approvals = (s: typeof state) =>
    projectRoomMessageDeliveries(s, roomId, message.messageId, runs)[0]?.run?.approvalRequestIds;
  expect(approvals(state)).toEqual(run.approvalRequestIds);
  expect(
    approvals({
      ...state,
      roomMembers: {
        ...state.roomMembers,
        [roomMemberKey(roomId, adaId)]: makeRoomMember(adaId, "removed"),
      },
    }),
  ).toBeUndefined();
  expect(
    approvals({
      ...state,
      bindings: {
        ...state.bindings,
        [binding.bindingId]: { ...binding, status: "invalidated", invalidationReason: "withdrawn" },
      },
    }),
  ).toBeUndefined();
  expect(
    approvals({
      ...state,
      bindings: {
        ...state.bindings,
        [binding.bindingId]: { ...binding, projectId: ProjectId.make("ungranted") },
      },
    }),
  ).toBeUndefined();
});

it("matches peer approvals only to a live, published invitation and its exact recipient", () => {
  const { state, invitation, receipt } = makeInvitationState();
  const run = { ...makeRun(adaId), approvalRequestIds: [RuntimeRequestId.make("approval-ada")] };
  const other = { ...makeRun(linId), approvalRequestIds: [RuntimeRequestId.make("approval-lin")] };
  const runs = new Map([
    [run.threadId, [run]],
    [other.threadId, [other]],
  ]);
  const visible = (domain: typeof state) =>
    projectRoomMessageDeliveries(domain, roomId, invitation.messageId, runs).flatMap(
      ({ run }) => run?.approvalRequestIds ?? [],
    );
  expect(visible(state)).toEqual(run.approvalRequestIds);
  expect(visible({ ...state, currentBindings: {} })).toEqual([]);
  for (const botId of [coordinatorId, adaId]) {
    expect(
      visible({
        ...state,
        roomMembers: {
          ...state.roomMembers,
          [roomMemberKey(roomId, botId)]: makeRoomMember(botId, "removed"),
        },
      }),
    ).toEqual([]);
  }
  for (const changed of [
    { ...message, publicationStatus: "deleted" as const },
    { ...invitation, mentions: [{ kind: "bot" as const, botId: linId }] },
    { ...invitation, mentions: [], bodyText: "@Ada" },
    { ...invitation, publicationStatus: "interrupted" as const },
    { ...invitation, nativeSource: { threadId: run.threadId, runId: run.id, messageId: null } },
  ]) {
    expect(
      visible({ ...state, roomMessages: { ...state.roomMessages, [changed.messageId]: changed } }),
    ).toEqual([]);
  }
  for (const changed of [
    { ...receipt, frozenInput: { ...receipt.frozenInput, sources: [] } },
    { ...receipt, recipientBotId: linId },
    { ...receipt, bindingId: makeDelivery(linId, "accepted").bindingId },
  ]) {
    expect(visible({ ...state, recipientDeliveries: { [receipt.deliveryId]: changed } })).toEqual(
      [],
    );
  }
});

it("projects the exact promoted Room input instead of its cancelled queue container", () => {
  const predecessor = makeRun(adaId);
  const queued = {
    ...predecessor,
    id: RunId.make("queued-room"),
    status: "cancelled" as const,
    userMessageId: MessageId.make("room-delivery-message"),
  };
  const promoted = {
    status: "completed" as "completed" | "pending" | "interrupted",
    type: "user_message" as const,
    inputIntent: "promoted_queued_to_steer" as const,
    threadId: queued.threadId,
    runId: predecessor.id,
    messageId: queued.userMessageId,
  };
  const project = (...turnItems: (typeof promoted)[]) =>
    projectRoomDeliveryRuns({
      runs: [predecessor, queued],
      turnItems,
      nodes: [],
      providerTurns: [],
      runtimeRequests: [],
    }).find((run) => run.id === queued.id);
  expect(project(promoted)?.steerDeliveryStatus).toBe("completed");
  expect(project({ ...promoted, status: "pending" })?.steerDeliveryStatus).toBe("accepted");
  expect(project({ ...promoted, status: "interrupted" })?.steerDeliveryStatus).toBe("stopped");
  expect(
    project({ ...promoted, threadId: makeRun(linId).threadId })?.steerDeliveryStatus,
  ).toBeUndefined();
  expect(
    project({ ...promoted, messageId: MessageId.make("different-input") })?.steerDeliveryStatus,
  ).toBeUndefined();
  expect(
    project(promoted, { ...promoted, status: "interrupted" })?.steerDeliveryStatus,
  ).toBeUndefined();
  expect(project()?.status).toBe("cancelled");
});

it("shows usage only on inspection and only for the matching member run", () => {
  const ada = makeRun(adaId, "completed");
  const lin = makeRun(linId);
  const turnTokenUsage = {
    usageScope: "main_agent",
    usageStatus: "partial",
    inputTokens: 12,
    hasSubagents: false,
  } as const;
  const projection = {
    runs: [ada, lin],
    nodes: [],
    runtimeRequests: [],
    attempts: [{ id: ada.activeAttemptId!, runId: ada.id }],
    providerTurns: [
      {
        id: ProviderTurnId.make("ada-turn"),
        status: "completed",
        ordinal: PositiveInt.make(1),
        runAttemptId: ada.activeAttemptId,
        turnTokenUsage,
      },
    ],
  } as const;
  expect(projectRoomDeliveryRuns(projection)[0]?.turnUsage).toBeUndefined();
  const inspected = projectRoomDeliveryRuns(projection, true);
  expect(inspected[0]?.turnUsage?.[0]?.turnTokenUsage).toEqual(turnTokenUsage);
  expect(inspected[1]?.turnUsage).toBeUndefined();
});
