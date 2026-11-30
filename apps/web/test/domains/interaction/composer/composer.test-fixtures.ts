import {
  BindingId,
  BotId,
  ConversationId,
  EntityVersion,
  ProjectId,
  ProviderInstanceId,
  RequestId,
  RoomId,
  RunId,
} from "@exodus/contracts/protocol/identity";

import type {
  ForkComposerTargetBinding,
  MainComposerTargetBinding,
  RoomComposerTargetBinding,
} from "~/domains/interaction/composer/composerTypes";

export function makeMemoryStorage() {
  const entries = new Map<string, string>();
  return {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => {
      entries.set(key, value);
    },
    removeItem: (key: string) => {
      entries.delete(key);
    },
  };
}

export const BOT_ALPHA = BotId.make("bot-alpha");
export const BOT_BETA = BotId.make("bot-beta");
export const CONV_MAIN = ConversationId.make("conv-main");
export const CONV_FORK = ConversationId.make("conv-fork");
export const CONV_ROOM = ConversationId.make("conv-room");
export const ROOM_ONE = RoomId.make("room-one");
export const PROJECT_ONE = ProjectId.make("project-one");
export const BINDING_ALPHA = BindingId.make("binding-alpha");
export const RUN_ACTIVE = RunId.make("run-active");
export const REQ_1 = RequestId.make("req-1");
export const PROVIDER_MAIN = ProviderInstanceId.make("provider-pi");

export const MAIN_PROJECTLESS_TARGET: MainComposerTargetBinding = {
  kind: "main",
  conversationId: CONV_MAIN,
  botId: BOT_ALPHA,
  targetLabel: "Alpha",
  projectName: null,
  projectId: null,
};

export const MAIN_TARGET: MainComposerTargetBinding = {
  ...MAIN_PROJECTLESS_TARGET,
  expectedVersion: 3,
  botVersion: 7,
};

export const FORK_TARGET: ForkComposerTargetBinding = {
  kind: "fork",
  conversationId: CONV_FORK,
  forkConversationId: CONV_FORK,
  botId: BOT_ALPHA,
  targetLabel: "Research fork",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  expectedVersion: EntityVersion.make(2),
};

export const ROOM_PROJECT_TARGET: RoomComposerTargetBinding = {
  kind: "room",
  conversationId: CONV_ROOM,
  roomId: ROOM_ONE,
  targetLabel: "Design Studio",
  projectName: "Exodus",
  projectId: PROJECT_ONE,
  activeMemberBotIds: [BOT_ALPHA, BOT_BETA],
  coordinatorBotId: BOT_ALPHA,
  explicitRecipientBotIds: [BOT_ALPHA, BOT_BETA],
  recipientBotIds: [BOT_ALPHA, BOT_BETA],
};

export const ROOM_TARGET: RoomComposerTargetBinding = {
  ...ROOM_PROJECT_TARGET,
  recipientBindings: [{ botId: BOT_ALPHA, bindingId: BINDING_ALPHA }],
};
