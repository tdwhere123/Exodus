import {
  CreateBotsToolName,
  UpdateSelfAgreementToolName,
  UpdateSelfHabitsToolName,
} from "@exodus/contracts/bot";
import { BotHistoryToolNames } from "@exodus/contracts/conversation";
import { DEFAULT_NO_PROJECT_TOOL_IDS, ToolId } from "@exodus/contracts/execution";
import type { ExecutionCallerContext } from "@exodus/contracts/access";
import type { ProjectId } from "@exodus/contracts/protocol/identity";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import { HTML_RENDER_TOOL_NAME } from "@exodus/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  StartWorkerToolName,
  TOOL_SEARCH_NAME,
} from "../../access/tool-policy/toolExposurePolicy.ts";
import { ServerSettingsService } from "../../host/settings/serverSettings.ts";

const mcp = (name: string) => ToolId.make(`mcp__exodus__${name}`);
const discoveryTools = [...DEFAULT_NO_PROJECT_TOOL_IDS, mcp(TOOL_SEARCH_NAME)];
const nativeProjectTools = ["read", "write", "edit", "grep", "find", "ls", "bash"].map((id) =>
  ToolId.make(id),
);
const presentationTools = [mcp(HTML_RENDER_TOOL_NAME), mcp("html_preview")];
const conversationTools = [
  mcp(UpdateSelfAgreementToolName),
  mcp(UpdateSelfHabitsToolName),
  ...BotHistoryToolNames.map(mcp),
  mcp(StartWorkerToolName),
];
const linkedEnvironmentTools = [mcp("exodus_environment_links"), mcp("exodus_environment_link")];

export const resolveFrozenToolIds = Effect.fn("FrozenToolAdmission.resolve")(function* (input: {
  readonly kind: ExecutionCallerContext["kind"];
  /** Only pass a project after checking its grant at the trusted admission entry. */
  readonly grantedProjectId: ProjectId | null;
  readonly isMainBot?: boolean;
  readonly hasConversation?: boolean;
  readonly requestedToolIds?: ReadonlyArray<ToolId> | undefined;
}) {
  const worker = input.kind === "ephemeral_worker";
  const tools = [...discoveryTools, ...presentationTools, mcp("request_secret")];
  if (!worker || input.hasConversation === true) tools.push(mcp("exodus_ui"));
  if (!worker) tools.push(...conversationTools);
  if (input.kind === "bot_main" && input.isMainBot === true) tools.push(mcp(CreateBotsToolName));
  if (input.grantedProjectId !== null) {
    tools.push(...nativeProjectTools);
    if (!worker) {
      const settings = Option.getOrUndefined(yield* Effect.serviceOption(ServerSettingsService));
      const linksEnabled = yield* (
        settings?.getSettings.pipe(
          Effect.map((current) => current.linkedEnvironmentsEnabled),
          Effect.orElseSucceed(() => false),
        ) ?? Effect.succeed(false)
      );
      if (linksEnabled) tools.push(...linkedEnvironmentTools);
    }
  }
  const requested = input.requestedToolIds?.map(canonicalizeToolId);
  return requested === undefined ? tools : tools.filter((tool) => requested.includes(tool));
});
