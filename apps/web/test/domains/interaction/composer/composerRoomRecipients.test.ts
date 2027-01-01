import { MessageId } from "@exodus/contracts/conversation";
import {
  currentBindingKey,
  grantKey,
  emptyDomainProjectionState,
  roomMemberKey,
  type DomainProjectionState,
} from "@exodus/client-runtime/protocol/projection";

import {
  BindingId,
  BotId,
  EntityVersion,
  PositiveInt,
  Revision,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";

import { describe, expect, it, vi } from "vite-plus/test";

import {
  deriveComposerTargetBinding,
  resolveComposerThreadId,
  showFileTaskReview,
} from "~/domains/interaction/composer/composerProjection";
import { resolveEffectiveRoomRecipients } from "~/domains/interaction/composer/composerRoomRecipients";
import {
  buildComposerSendEnvelope,
  createDefaultQueueState,
  resolveComposerSubmitEligibility,
} from "~/domains/interaction/composer/composerSendState";
import type { RoomComposerTargetBinding } from "~/domains/interaction/composer/composerTypes";
import { executeComposerSend } from "~/domains/interaction/send/composerSubmission";
import { createInteractionTargetStore } from "~/domains/interaction/target/interactionTargetStore";
import {
  BOT_ALPHA,
  BOT_BETA,
  CONV_ROOM,
  FORK_TARGET,
  MAIN_TARGET,
  PROJECT_ONE,
  ROOM_ONE,
  REQ_1,
  ROOM_TARGET,
  makeMemoryStorage,
} from "./composer.test-fixtures";

it("shows the file-task review control only for an online bound Main with a matching work grant", () => {
  const target = { ...MAIN_TARGET, projectId: PROJECT_ONE };
  const grant = {
    botId: BOT_ALPHA,
    projectId: PROJECT_ONE,
    status: "active" as const,
    access: "work" as const,
    revision: Revision.make(1),
    createdAt: "2026-11-30T10:00:00.000Z",
    updatedAt: "2026-11-30T10:00:00.000Z",
  };
  const grants = { [grantKey(BOT_ALPHA, PROJECT_ONE)]: grant };
  expect(showFileTaskReview(true, true, "/repo", target, grants)).toBe(true);
  expect(showFileTaskReview(false, true, "/repo", target, grants)).toBe(false);
  expect(showFileTaskReview(true, false, "/repo", target, grants)).toBe(false);
  expect(showFileTaskReview(true, true, null, target, grants)).toBe(false);
  expect(showFileTaskReview(true, true, "/repo", FORK_TARGET, grants)).toBe(false);
  expect(showFileTaskReview(true, true, "/repo", ROOM_TARGET, grants)).toBe(false);
  expect(showFileTaskReview(true, true, "/repo", null, grants)).toBe(false);
  expect(showFileTaskReview(true, true, "/repo", MAIN_TARGET, grants)).toBe(false);
  expect(showFileTaskReview(true, true, "/repo", target, {})).toBe(false);
  expect(
    showFileTaskReview(true, true, "/repo", target, { other: { ...grant, botId: BOT_BETA } }),
  ).toBe(false);
  expect(
    showFileTaskReview(true, true, "/repo", target, { read: { ...grant, access: "read" } }),
  ).toBe(false);
  expect(
    showFileTaskReview(true, true, "/repo", target, { revoked: { ...grant, status: "revoked" } }),
  ).toBe(false);
});

const defaultRoomTarget: RoomComposerTargetBinding = {
  ...ROOM_TARGET,
  explicitRecipientBotIds: [],
  recipientBotIds: [BOT_ALPHA],
};

function loadRoomDraft(recipientFields: {
  readonly roomRecipientBotIds?: unknown;
  readonly replyToMessageId?: string;
}) {
  const storage = makeMemoryStorage();
  storage.setItem(
    `exodus:interaction-draft:v1:${CONV_ROOM}`,
    JSON.stringify({
      version: 1,
      conversationId: CONV_ROOM,
      text: "Keep this draft",
      attachments: [],
      updatedAtMs: 1,
      revision: 1,
      ...recipientFields,
    }),
  );
  return createInteractionTargetStore({ storage, persistDebounceMs: 0 });
}

describe("Room composer recipient routing", () => {
  it("requires a target before resuming a damaged direct reply", () => {
    const store = loadRoomDraft({ replyToMessageId: "original" });
    expect(store.getDraft(CONV_ROOM)?.roomRecipientSelectionInvalid).toBe(true);
    store.setDraftRoomReply(CONV_ROOM, null);
    expect(store.getDraft(CONV_ROOM)).not.toHaveProperty("roomRecipientSelectionInvalid");
  });

  it("routes structured Bot IDs and preserves plain Room text across Bot name changes", () => {
    const now = "2026-11-30T10:00:00.000Z";
    const botRemoved = BotId.make("bot-removed");
    const memberBindings = [BOT_ALPHA, BOT_BETA].map(
      (botId) =>
        ({
          bindingId: BindingId.make(`binding-${botId}`),
          conversationId: CONV_ROOM,
          botId,
          kind: "room_member",
          generation: PositiveInt.make(1),
          projectId: null,
          threadId: ThreadId.make(`thread-${botId}`),
          status: "valid",
          invalidationReason: null,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        }) as const,
    );
    const makeRoomProjection = (coordinatorBotId: BotId): DomainProjectionState => ({
      ...emptyDomainProjectionState,
      bindings: Object.fromEntries(memberBindings.map((binding) => [binding.bindingId, binding])),
      currentBindings: Object.fromEntries(
        memberBindings.map(({ botId, bindingId }) => {
          const scope = {
            kind: "room_member",
            roomId: ROOM_ONE,
            botId,
            scopeProjectId: null,
          } as const;
          return [
            currentBindingKey(scope),
            { scope, bindingId, version: EntityVersion.make(1), updatedAt: now },
          ];
        }),
      ),
      bots: {
        [BOT_ALPHA]: {
          botId: BOT_ALPHA,
          name: "Alpha",
          avatar: "alpha",
          identityColor: "ember",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: true,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
        [BOT_BETA]: {
          botId: BOT_BETA,
          name: "Beta",
          avatar: "beta",
          identityColor: "sage",
          defaultModel: null,
          lifecycle: "active",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
        [botRemoved]: {
          botId: botRemoved,
          name: "Removed",
          avatar: "removed",
          identityColor: "slate",
          defaultModel: null,
          lifecycle: "archived",
          deletionBarrierAt: null,
          isMain: false,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      conversations: {
        [CONV_ROOM]: {
          conversationId: CONV_ROOM,
          kind: "room",
          roomId: ROOM_ONE,
          version: EntityVersion.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      rooms: {
        [ROOM_ONE]: {
          roomId: ROOM_ONE,
          conversationId: CONV_ROOM,
          name: "Study",
          coordinatorBotId,
          projectId: null,
          nextSeq: PositiveInt.make(1),
          revision: Revision.make(1),
          createdAt: now,
          updatedAt: now,
        },
      },
      roomMembers: {
        [roomMemberKey(ROOM_ONE, BOT_ALPHA)]: {
          roomId: ROOM_ONE,
          botId: BOT_ALPHA,
          status: "active",
          revision: Revision.make(1),
          joinedAt: now,
          removedAt: null,
          updatedAt: now,
        },
        [roomMemberKey(ROOM_ONE, BOT_BETA)]: {
          roomId: ROOM_ONE,
          botId: BOT_BETA,
          status: "active",
          revision: Revision.make(1),
          joinedAt: now,
          removedAt: null,
          updatedAt: now,
        },
      },
    });

    // An inactive coordinator leaves implicit recipients empty.
    const noCoordinatorTarget = deriveComposerTargetBinding({
      domainState: makeRoomProjection(botRemoved),
      activeTarget: { conversationId: CONV_ROOM },
      projects: [],
      roomRecipientBotIds: [],
    }) as RoomComposerTargetBinding;
    expect(noCoordinatorTarget.recipientBotIds).toEqual([]);
    const store = createInteractionTargetStore({ storage: null });
    store.setDraftText(CONV_ROOM, "Hello everyone");
    expect(
      resolveComposerSubmitEligibility({
        target: noCoordinatorTarget,
        draft: store.getDraft(CONV_ROOM),
        sendPhase: "idle",
        queueState: createDefaultQueueState(noCoordinatorTarget, null, { status: "unbound" }),
      }).canSubmit,
    ).toBe(false);
    expect(
      buildComposerSendEnvelope({
        target: noCoordinatorTarget,
        requestId: REQ_1,
        text: "Hello everyone",
        queueState: createDefaultQueueState(noCoordinatorTarget, null, { status: "unbound" }),
      }),
    ).toEqual({
      kind: "error",
      reason: "no_active_coordinator",
      scopeKey: `${CONV_ROOM}:room:${ROOM_ONE}:member:`,
    });

    // Unavailable chip blocks the entire send, even with an active mention.
    const mixedTarget = deriveComposerTargetBinding({
      domainState: makeRoomProjection(botRemoved),
      activeTarget: { conversationId: CONV_ROOM },
      projects: [],
      roomRecipientBotIds: [botRemoved],
    }) as RoomComposerTargetBinding;
    expect(mixedTarget.recipientBotIds).toEqual([]);
    const onlyUnavailable = buildComposerSendEnvelope({
      target: mixedTarget,
      requestId: REQ_1,
      text: "Ping @{bot:bot-removed:Removed}",
      knownBotIds: [BOT_ALPHA, BOT_BETA, botRemoved],
      queueState: createDefaultQueueState(mixedTarget, null, { status: "unbound" }),
    });
    expect(onlyUnavailable).toEqual({
      kind: "error",
      reason: "blocked_removed_recipient",
      scopeKey: `${CONV_ROOM}:room:${ROOM_ONE}:member:`,
    });

    const mixedWithActiveMention = buildComposerSendEnvelope({
      target: mixedTarget,
      requestId: REQ_1,
      text: "Ask @{bot:bot-alpha:Alpha} and @{bot:bot-removed:Removed}",
      knownBotIds: [BOT_ALPHA, BOT_BETA, botRemoved],
      botLabelsById: { [BOT_ALPHA]: "Alpha", [botRemoved]: "Removed" },
      queueState: createDefaultQueueState(mixedTarget, null, { status: "unbound" }),
    });
    expect(mixedWithActiveMention).toMatchObject({
      kind: "error",
      reason: "blocked_removed_recipient",
    });

    const roomState = makeRoomProjection(BOT_ALPHA);
    const projectTarget = deriveComposerTargetBinding({
      domainState: {
        ...roomState,
        rooms: { [ROOM_ONE]: { ...roomState.rooms[ROOM_ONE]!, projectId: PROJECT_ONE } },
        grants: {
          [grantKey(BOT_ALPHA, PROJECT_ONE)]: {
            botId: BOT_ALPHA,
            projectId: PROJECT_ONE,
            status: "active",
            revision: Revision.make(1),
            createdAt: now,
            updatedAt: now,
          },
        },
      },
      activeTarget: { conversationId: CONV_ROOM },
      projects: [{ id: PROJECT_ONE, title: "Project" }],
      roomRecipientBotIds: [BOT_ALPHA],
      draftText: "Ask @{bot:bot-beta:Beta}",
    });
    expect(projectTarget).toMatchObject({
      recipientBotIds: [BOT_BETA, BOT_ALPHA],
      projectMemberBotIds: new Set([BOT_ALPHA, BOT_BETA]),
    });
    const renamedState: DomainProjectionState = {
      ...roomState,
      bots: {
        ...roomState.bots,
        [BOT_BETA]: { ...roomState.bots[BOT_BETA]!, name: "Renamed" },
      },
    };
    const duplicateNameState: DomainProjectionState = {
      ...roomState,
      bots: {
        ...roomState.bots,
        [BOT_ALPHA]: { ...roomState.bots[BOT_ALPHA]!, name: "Beta" },
      },
    };
    const removedKey = roomMemberKey(ROOM_ONE, BOT_BETA);
    const removedState: DomainProjectionState = {
      ...roomState,
      roomMembers: {
        ...roomState.roomMembers,
        [removedKey]: {
          ...roomState.roomMembers[removedKey]!,
          status: "removed",
          removedAt: now,
        },
      },
    };
    const resolveDraft = (text: string, domainState = roomState) => {
      store.setDraftText(CONV_ROOM, text);
      const target = deriveComposerTargetBinding({
        domainState,
        activeTarget: { conversationId: CONV_ROOM },
        projects: [],
        draftText: text,
      }) as RoomComposerTargetBinding;
      const queueState = createDefaultQueueState(target);
      const eligibility = resolveComposerSubmitEligibility({
        target,
        draft: store.getDraft(CONV_ROOM),
        queueState,
        sendPhase: "idle",
      });
      return {
        routing: resolveEffectiveRoomRecipients(target, text),
        threadId: resolveComposerThreadId(domainState, target),
        queueState,
        eligibility,
        built: buildComposerSendEnvelope({ target, requestId: REQ_1, text, queueState }),
      };
    };
    const plainText = "Ask @Beta and @bot-beta, please";
    for (const state of [roomState, renamedState, duplicateNameState, removedState]) {
      const plain = resolveDraft(plainText, state);
      expect(plain.routing.recipientBotIds).toEqual([BOT_ALPHA]);
      expect(plain.eligibility.canSubmit).toBe(true);
      expect(plain.built).toMatchObject({
        kind: "ready",
        envelope: { command: "room.sendMessage", payload: { text: plainText } },
      });
      expect(plain.routing.extracted.roomMentions).toEqual([]);
    }

    const typed = resolveDraft("Ask @{bot:bot-beta:Beta}, please", renamedState);
    expect(typed.routing.recipientBotIds).toEqual([BOT_BETA]);
    expect(typed.threadId).toBe(ThreadId.make("thread-bot-beta"));
    expect(typed.queueState.scope).toEqual({
      kind: "room_member",
      roomId: ROOM_ONE,
      botId: BOT_BETA,
    });
    expect(typed.eligibility.canSubmit).toBe(true);
    expect(typed.built).toMatchObject({
      kind: "ready",
      envelope: {
        command: "room.sendMessage",
        payload: { mentions: [{ kind: "bot", botId: BOT_BETA, label: "Beta" }] },
      },
    });

    for (const [text, id] of [
      ["Ask @{bot:bot-beta:Beta} for help", BOT_BETA],
      ["Ask @{bot:bot-missing:Missing} for help", BotId.make("bot-missing")],
    ] as const) {
      const removed = resolveDraft(text, removedState);
      expect(removed.routing).toMatchObject({ unavailableBotIds: [id], recipientBotIds: [] });
      expect(removed.threadId).toBeNull();
      expect(removed.eligibility.canSubmit).toBe(false);
      expect(removed.built).toMatchObject({ kind: "error", reason: "blocked_removed_recipient" });
    }
    const cleared = resolveDraft("Ask for help", removedState);
    expect(cleared.eligibility.canSubmit).toBe(true);
    expect(cleared.routing.recipientBotIds).toEqual([BOT_ALPHA]);
    expect(cleared.threadId).toBe(ThreadId.make("thread-bot-alpha"));
    expect(cleared.queueState.scope).toMatchObject({ botId: BOT_ALPHA });

    // Valid coordinator + zero explicit recipients leaves bot mentions empty for server coordinator routing.
    const coordinatorTarget = deriveComposerTargetBinding({
      domainState: makeRoomProjection(BOT_ALPHA),
      activeTarget: { conversationId: CONV_ROOM },
      projects: [],
      roomRecipientBotIds: [],
    }) as RoomComposerTargetBinding;
    expect(coordinatorTarget.recipientBotIds).toEqual([BOT_ALPHA]);
    const coordBuilt = buildComposerSendEnvelope({
      target: coordinatorTarget,
      requestId: REQ_1,
      text: "Route to coordinator",
      queueState: createDefaultQueueState(coordinatorTarget, null, { status: "ready" }),
    });
    expect(coordBuilt.kind).toBe("ready");
    if (coordBuilt.kind === "ready" && coordBuilt.envelope.command === "room.sendMessage") {
      expect(coordBuilt.envelope.payload.mentions).toBeUndefined();
    }
  });

  it.each([
    { saved: [null], next: [BOT_BETA], recipient: BOT_BETA },
    { saved: "bad", next: [], recipient: BOT_ALPHA },
    { saved: [BOT_ALPHA, null], next: [BOT_ALPHA], recipient: BOT_ALPHA },
  ])("blocks malformed saved selection $saved until edited", async ({ saved, next, recipient }) => {
    const store = loadRoomDraft({ roomRecipientBotIds: saved });
    const draft = store.getDraft(CONV_ROOM)!;
    const queueState = createDefaultQueueState(defaultRoomTarget);
    expect(draft.roomRecipientSelectionInvalid).toBe(true);
    expect(
      resolveComposerSubmitEligibility({
        target: defaultRoomTarget,
        draft,
        queueState,
        sendPhase: "idle",
      }).canSubmit,
    ).toBe(false);
    expect(
      buildComposerSendEnvelope({
        target: { ...defaultRoomTarget, roomRecipientSelectionInvalid: true },
        text: draft.text,
        requestId: REQ_1,
        queueState,
      }),
    ).toMatchObject({ kind: "error", reason: "blocked_invalid_recipient_selection" });

    const dispatchEnvelope = vi.fn(async (_envelope: CommandEnvelope) => ({
      kind: "accepted_running" as const,
      accepted: true as const,
    }));
    const submit = (target: RoomComposerTargetBinding) =>
      executeComposerSend({
        target,
        store,
        requestId: REQ_1,
        queueState: createDefaultQueueState(target),
        dispatchEnvelope,
      });
    expect(await submit(defaultRoomTarget)).toMatchObject({
      status: "error",
      reason: "blocked_invalid_recipient_selection",
    });
    expect(dispatchEnvelope).not.toHaveBeenCalled();
    store.setDraftRoomRecipientBotIds(CONV_ROOM, next);
    expect(store.getDraft(CONV_ROOM)).not.toHaveProperty("roomRecipientSelectionInvalid");
    const repairedTarget = {
      ...defaultRoomTarget,
      explicitRecipientBotIds: next,
      recipientBotIds: [recipient],
    };
    expect(
      resolveComposerSubmitEligibility({
        target: repairedTarget,
        draft: store.getDraft(CONV_ROOM),
        queueState: createDefaultQueueState(repairedTarget),
        sendPhase: "idle",
      }).canSubmit,
    ).toBe(true);
    expect(await submit(repairedTarget)).toMatchObject({
      status: "dispatched",
      classification: { accepted: true },
    });
    expect(dispatchEnvelope).toHaveBeenCalledOnce();
    const sent = dispatchEnvelope.mock.calls[0]?.[0];
    if (sent?.command !== "room.sendMessage") throw new Error("Expected a Room submission");
    expect(sent.payload.mentions).toEqual(
      next.length === 0 ? undefined : [{ kind: "bot", botId: recipient }],
    );
    expect(store.getDraft(CONV_ROOM)).toBeUndefined();
  });

  it.each([{}, { roomRecipientBotIds: [] }])(
    "keeps the coordinator default for a draft with recipient fields %j",
    (saved) => {
      const draft = loadRoomDraft(saved).getDraft(CONV_ROOM)!;
      const queueState = createDefaultQueueState(defaultRoomTarget);
      expect(draft).not.toHaveProperty("roomRecipientSelectionInvalid");
      expect(draft).not.toHaveProperty("roomRecipientBotIds");
      expect(resolveEffectiveRoomRecipients(defaultRoomTarget, draft.text).recipientBotIds).toEqual(
        [BOT_ALPHA],
      );
      expect(
        resolveComposerSubmitEligibility({
          target: defaultRoomTarget,
          draft,
          queueState,
          sendPhase: "idle",
        }).canSubmit,
      ).toBe(true);
      const built = buildComposerSendEnvelope({
        target: defaultRoomTarget,
        text: draft.text,
        requestId: REQ_1,
        queueState,
      });
      expect(built.kind).toBe("ready");
      if (built.kind === "ready" && built.envelope.command === "room.sendMessage") {
        expect(built.envelope.payload.mentions).toBeUndefined();
      }
    },
  );

  it("blocks a reloaded unavailable chip even before the target updates, then clears recipients on acceptance", async () => {
    const storage = makeMemoryStorage();
    const original = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    original.setDraftRoomRecipientBotIds(CONV_ROOM, [BOT_BETA]);
    original.setDraftText(CONV_ROOM, "Keep this selection");
    const store = createInteractionTargetStore({ storage, persistDebounceMs: 0 });
    const coordinatorTarget = {
      ...ROOM_TARGET,
      activeMemberBotIds: [BOT_ALPHA],
      explicitRecipientBotIds: [],
      recipientBotIds: [BOT_ALPHA],
    };
    const dispatchEnvelope = vi.fn(async () => ({
      kind: "accepted_running" as const,
      accepted: true as const,
    }));
    const submit = (target: RoomComposerTargetBinding) =>
      executeComposerSend({
        store,
        target,
        requestId: REQ_1,
        queueState: createDefaultQueueState(target),
        dispatchEnvelope,
      });
    expect(await submit(coordinatorTarget)).toMatchObject({
      status: "error",
      reason: "blocked_removed_recipient",
    });
    expect(dispatchEnvelope).not.toHaveBeenCalled();
    expect(store.getDraft(CONV_ROOM)?.roomRecipientBotIds).toEqual([BOT_BETA]);

    const restoredTarget = {
      ...ROOM_TARGET,
      explicitRecipientBotIds: [BOT_BETA],
      recipientBotIds: [BOT_BETA],
    };
    expect(await submit(restoredTarget)).toMatchObject({
      status: "dispatched",
      classification: { accepted: true },
    });
    expect(dispatchEnvelope).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        command: "room.sendMessage",
        payload: expect.objectContaining({ mentions: [{ kind: "bot", botId: BOT_BETA }] }),
      }),
    );
    expect(createInteractionTargetStore({ storage }).getDraft(CONV_ROOM)).toBeUndefined();
  });
});

it("records text without a coordinator or a member queue and rejects delivery inputs", () => {
  const target = { ...defaultRoomTarget, coordinatorBotId: null, recipientBotIds: [] };
  const input = {
    target,
    text: "note",
    recordOnly: true,
    requestId: REQ_1,
    queueState: createDefaultQueueState(target, null, { status: "unbound" }),
  };
  const result = buildComposerSendEnvelope(input);
  expect(result).toMatchObject({
    kind: "ready",
    envelope: { command: "room.sendMessage", payload: { recordOnly: true, text: "note" } },
  });
  for (const conflicting of [
    { target: ROOM_TARGET },
    { target: { ...target, roomRecipientSelectionInvalid: true as const } },
    { chosenDisposition: { kind: "clear_and_send" as const, expectedPauseVersion: 1 } },
    { composerContext: { version: 1 as const, records: [] } },
  ])
    expect(buildComposerSendEnvelope({ ...input, ...conflicting })).toMatchObject({
      kind: "error",
      reason: "record_only_conflict",
    });
});

it("holds recording for attachments, editor context and pending pause choices until resolved", () => {
  const store = createInteractionTargetStore({ storage: null });
  const eligibility = (pendingRoomChoice = false) =>
    resolveComposerSubmitEligibility({
      draft: store.getDraft(CONV_ROOM),
      target: defaultRoomTarget,
      sendPhase: "idle",
      queueState: createDefaultQueueState(defaultRoomTarget),
      pendingRoomChoice,
      attachmentsReady: true,
    });
  store.setDraftText(CONV_ROOM, "My note");
  store.setDraftRoomRecordOnly(CONV_ROOM, true);
  expect(eligibility(true)).toMatchObject({ recordConflict: true, canSubmit: false });
  store.addDraftAttachment(CONV_ROOM, {
    id: "att-1",
    name: "draft.txt",
    mimeType: "text/plain",
    sizeBytes: 2,
  });
  expect(eligibility()).toMatchObject({ recordConflict: true, canSubmit: false });
  const older = store.getDraft(CONV_ROOM)!;
  store.setDraftSelection(CONV_ROOM, {
    resource: { kind: "file", projectId: PROJECT_ONE, path: "note.ts" },
    label: "note.ts",
    excerpt: "abc",
  });
  store.keepRoomDraftTextOnly(older, "old");
  expect(store.getDraft(CONV_ROOM)?.selection?.excerpt).toBe("abc");
  store.keepRoomDraftTextOnly(store.getDraft(CONV_ROOM)!, "My note");
  expect(store.getDraft(CONV_ROOM)).toMatchObject({
    recordOnly: true,
    text: "My note",
    selection: null,
    attachments: [],
  });
  expect(eligibility()).toMatchObject({ recordConflict: false, canSubmit: true });
});

it("sends a changed direct reply only to the final selection and clears the link with the draft", async () => {
  const storage = makeMemoryStorage();
  const original = createInteractionTargetStore({ storage });
  const messageId = MessageId.make("reply-source");
  original.setDraftRoomReply(CONV_ROOM, { messageId, botId: BOT_ALPHA });
  original.setDraftText(CONV_ROOM, "follow up");
  original.flushPersistence();
  const store = createInteractionTargetStore({ storage });
  expect(store.getDraft(CONV_ROOM)?.replyToMessageId).toBe(messageId);
  store.setDraftRoomReply(CONV_ROOM, { messageId, botId: BOT_BETA });
  const target = { ...defaultRoomTarget, recipientBotIds: [BOT_BETA] };
  const dispatchEnvelope = vi.fn(async () => ({
    kind: "accepted_running" as const,
    accepted: true as const,
  }));
  await executeComposerSend({
    store,
    target,
    requestId: REQ_1,
    queueState: createDefaultQueueState(target),
    dispatchEnvelope,
  });
  expect(dispatchEnvelope).toHaveBeenCalledWith(
    expect.objectContaining({
      payload: {
        roomId: ROOM_ONE,
        text: "follow up",
        replyToMessageId: messageId,
        mentions: [{ kind: "bot", botId: BOT_BETA }],
      },
    }),
  );
  expect(store.getDraft(CONV_ROOM)).toBeUndefined();
});
