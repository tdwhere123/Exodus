import { selectActiveBots, selectAvailableSkillsForBot } from "@exodus/client-runtime/bot";
import { resolveProviderInstanceDisplayName } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { deriveBotSkillId } from "@exodus/contracts/bot";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotId } from "@exodus/contracts/protocol/identity";
import { readBotSkillCatalog } from "@exodus/shared/exodusSkills";
import {
  BotSkillsSection,
  type HostSkillCatalog,
  type SkillNeighbor,
} from "../sections/BotSkillsSection";

export function ConnectedBotSkillsSection({
  state,
  providers,
  onManage,
}: {
  readonly state: DomainProjectionState | null;
  readonly providers: readonly ServerProvider[];
  readonly onManage: (botId: BotId) => void;
}) {
  const catalogs = providers
    .filter((provider) => provider.driver === PI_DRIVER_KIND)
    .map((provider): HostSkillCatalog => {
      // Only workspace snapshots expire by clock. The host list is current by digest.
      const { freshness, discovered } = readBotSkillCatalog(provider, null, undefined, 0);
      return {
        instanceId: provider.instanceId,
        source: resolveProviderInstanceDisplayName(provider),
        status: freshness,
        skills:
          freshness !== "fresh"
            ? []
            : discovered.map((entry) => ({
                ...entry,
                skillId: entry.skillId ?? deriveBotSkillId(entry),
                providerEnabled: entry.providerEnabled ?? true,
              })),
      };
    });
  const bots =
    state &&
    selectActiveBots(state)
      .filter((bot) => bot.deletionBarrierAt === null)
      .map((bot): SkillNeighbor => {
        const { botId, name, avatar, defaultModel } = bot;
        const identity = { botId, name, avatar, instanceId: defaultModel?.instanceId };
        if (!defaultModel) return { ...identity, status: "no-model", skills: [] };
        if (providers.length && !providers.some((p) => p.instanceId === defaultModel.instanceId)) {
          return { ...identity, status: "load_failed", skills: [] };
        }
        // Only project-independent availability belongs here. Project overlays stay in the editor.
        const catalog = selectAvailableSkillsForBot({ state, botId, providers, projectId: null });
        return { ...identity, status: catalog.freshness, skills: catalog.entries };
      });
  return <BotSkillsSection bots={bots} catalogs={catalogs} onManage={onManage} />;
}
