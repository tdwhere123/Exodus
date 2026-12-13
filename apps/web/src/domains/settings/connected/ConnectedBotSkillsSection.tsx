import { selectActiveBots, selectAvailableSkillsForBot } from "@exodus/client-runtime/bot";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { BotSkillsSection, type SkillNeighbor } from "../sections/BotSkillsSection";

export function ConnectedBotSkillsSection({
  state,
  providers,
  onManage,
}: {
  readonly state: DomainProjectionState | null;
  readonly providers: readonly ServerProvider[];
  readonly onManage: (botId: BotId) => void;
}) {
  const bots =
    state &&
    selectActiveBots(state)
      .filter((bot) => bot.deletionBarrierAt === null)
      .map((bot): SkillNeighbor => {
        const { botId, name, avatar, defaultModel } = bot;
        const identity = { botId, name, avatar };
        if (!defaultModel) return { ...identity, status: "no-model", skills: [] };
        if (providers.length && !providers.some((p) => p.instanceId === defaultModel.instanceId)) {
          return { ...identity, status: "load_failed", skills: [] };
        }
        // Only project-independent availability belongs here. Project overlays stay in the editor.
        const catalog = selectAvailableSkillsForBot({ state, botId, providers, projectId: null });
        return { ...identity, status: catalog.freshness, skills: catalog.entries };
      });
  return <BotSkillsSection bots={bots} onManage={onManage} />;
}
