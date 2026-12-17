import type { ExecutionCallerContext } from "@exodus/contracts/access";
import { CreateBotsToolName } from "@exodus/contracts/bot";
import type { ToolId } from "@exodus/contracts/execution";
import { canonicalizeToolId } from "@exodus/provider-core/server/toolCeiling";
import * as Effect from "effect/Effect";
import { readGrant } from "../project-grants/ProjectGrants.ts";
import { restrictProjectTools } from "../project-grants/projectTools.ts";

export const restrictLiveTools = Effect.fn("ToolAccess.restrictLiveTools")(function* (
  frozen: readonly ToolId[],
  live: {
    readonly caller: ExecutionCallerContext;
    readonly isMain: number;
    readonly deletionBarrierAt: string | null;
  },
) {
  const tools =
    live.caller.projectId === null
      ? frozen
      : restrictProjectTools(frozen, yield* readGrant(live.caller.botId, live.caller.projectId));
  const createBotsId = canonicalizeToolId(CreateBotsToolName);
  if (!tools.some((id) => canonicalizeToolId(id) === createBotsId)) {
    return tools;
  }
  return live.isMain === 1 &&
    live.deletionBarrierAt === null &&
    live.caller.kind !== "ephemeral_worker"
    ? tools
    : tools.filter((id) => canonicalizeToolId(id) !== createBotsId);
});
