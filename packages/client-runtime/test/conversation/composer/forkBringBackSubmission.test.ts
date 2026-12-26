import { createInteractionTargetStore } from "@exodus/client-runtime/conversation/composer";
import { ForkBringBackConclusionCommand } from "@exodus/contracts/conversation";
import type { CommandEnvelope } from "@exodus/contracts/protocol/command";
import {
  ConversationId,
  EnvironmentId,
  RequestId,
  Revision,
  SourceId,
} from "@exodus/contracts/protocol/identity";
import { expect, it } from "vite-plus/test";

const conversationId = ConversationId.make("fork-citation");
const envelope: CommandEnvelope<typeof ForkBringBackConclusionCommand> = {
  requestId: RequestId.make("pending-citation"),
  command: ForkBringBackConclusionCommand,
  payload: {
    forkConversationId: conversationId,
    citedSource: { sourceId: SourceId.make("original"), revision: Revision.make(2) },
    note: "Original edit",
  },
};

it("persists one immutable conclusion per authenticated environment and subject", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
  };
  const session = {
    environmentId: EnvironmentId.make("host-one"),
    localSubjectId: "human-one",
    canSend: true,
  };
  const first = createInteractionTargetStore({ storage, session });
  first.freezeForkBringBackSubmission(envelope);
  const second = createInteractionTargetStore({ storage, session });
  expect(second.getForkBringBackSubmission(conversationId)).toEqual(envelope);
  expect(Object.isFrozen(second.getForkBringBackSubmission(conversationId)?.payload)).toBe(true);
  expect(
    second.freezeForkBringBackSubmission({
      ...envelope,
      requestId: RequestId.make("replacement"),
      payload: { ...envelope.payload, note: "changed" },
    }),
  ).toEqual(envelope);
  second.setSession({ ...session, localSubjectId: "human-two" });
  expect(second.getForkBringBackSubmission(conversationId)).toBeUndefined();
  second.setSession({ ...session, environmentId: EnvironmentId.make("host-two") });
  expect(second.getForkBringBackSubmission(conversationId)).toBeUndefined();
  second.setSession(session);
  second.clearForkBringBackSubmission(conversationId, RequestId.make("stale-receipt"));
  expect(second.getForkBringBackSubmission(conversationId)).toEqual(envelope);
  second.clearForkBringBackSubmission(conversationId, envelope.requestId);
  expect(first.getForkBringBackSubmission(conversationId)).toBeUndefined();
});

it("blocks unavailable, unreadable, corrupt and unwritable request storage", () => {
  expect(() =>
    createInteractionTargetStore({ storage: "unavailable" }).freezeForkBringBackSubmission(
      envelope,
    ),
  ).toThrow();
  expect(() =>
    createInteractionTargetStore({
      storage: {
        getItem: () => null,
        setItem: () => {
          throw new Error("disk full");
        },
        removeItem: () => {},
      },
    }).freezeForkBringBackSubmission(envelope),
  ).toThrow("disk full");
  expect(() =>
    createInteractionTargetStore({
      storage: { getItem: () => "broken", setItem: () => {}, removeItem: () => {} },
    }).getForkBringBackSubmission(conversationId),
  ).toThrow();
  const store = createInteractionTargetStore({ storage: null, session: "unauthenticated" });
  expect(() => store.freezeForkBringBackSubmission(envelope)).toThrow();
});
