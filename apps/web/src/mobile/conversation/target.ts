import type {
  BotId,
  ConversationId,
  ProjectId,
  RoomId,
  ThreadId,
} from "@exodus/contracts/protocol/identity";
import type { MobileActiveConversation } from "../mobileState";
export interface ResolvedMobileConversationTarget {
  readonly kind: "main" | "room";
  readonly conversationId: ConversationId | null;
  readonly botId: BotId | null;
  readonly roomId: RoomId | null;
  readonly threadId: ThreadId | null;
  readonly bindingVersion: number | null;
  readonly botVersion: number | null;
  readonly projectId: ProjectId | null;
  readonly projectName: string | null;
  readonly activeConversation: MobileActiveConversation | null;
  readonly roomCoordinatorBotId: BotId | null;
  readonly roomCoordinatorName: string | null;
  readonly roomMemberBotIds: readonly BotId[];
}
