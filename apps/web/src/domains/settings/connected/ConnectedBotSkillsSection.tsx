import {
  makeManageSkillPackageEnvelope,
  selectActiveBots,
  selectAvailableSkillsForBot,
} from "@exodus/client-runtime/bot";
import { resolveProviderInstanceDisplayName } from "@exodus/client-runtime/execution";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { deriveBotSkillId, ManageSkillPackageCommand } from "@exodus/contracts/bot";
import { PI_DRIVER_KIND } from "@exodus/contracts/execution";
import type { ServerProvider } from "@exodus/contracts/host";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { randomUUID } from "~/host/identity/clientIds";
import { ManagedSkillPackages } from "../sections/skills/ManagedSkillPackages";
import type { SettingsDispatchCommand } from "./controllers/useSettingsActions";
import { readBotSkillCatalog } from "@exodus/shared/exodusSkills";
import {
  BotSkillsSection,
  type HostSkillCatalog,
  type SkillNeighbor,
} from "../sections/skills/BotSkillsSection";

export function ConnectedBotSkillsSection({
  state,
  providers,
  onManage,
  writer,
  supported,
}: {
  readonly supported?: boolean | undefined;
  readonly writer?:
    | { readonly environmentId: EnvironmentId; readonly dispatchCommand: SettingsDispatchCommand }
    | undefined;
  readonly state: DomainProjectionState | null;
  readonly providers: readonly ServerProvider[];
  readonly onManage?: (botId: BotId) => void;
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
  return (
    <>
      {state && supported !== undefined && (
        <ManagedSkillPackages
          supported={supported}
          includeNeighborGuide={onManage !== undefined}
          installed={Object.values(state.managedSkills)}
          assignments={Object.values(state.skillConfigs).filter((config) => config.enabled)}
          bots={bots ?? []}
          write={
            writer
              ? async (payload, expectedVersion) => {
                  const result = await writer.dispatchCommand(
                    writer.environmentId,
                    makeManageSkillPackageEnvelope({
                      requestId: randomUUID(),
                      payload,
                      expectedVersion,
                    }),
                  );
                  if (
                    result._tag === "Failure" ||
                    result.value.command !== ManageSkillPackageCommand
                  )
                    return "unknown";
                  const outcome = result.value.outcome;
                  if (outcome.kind === "error")
                    return outcome.error._tag === "version_conflict" ||
                      outcome.error._tag === "target_invalidated"
                      ? "stale"
                      : "rejected";
                  if (outcome.value) {
                    return { skillId: outcome.value.skillId, version: outcome.value.version };
                  }
                  return payload.operation === "remove"
                    ? { skillId: payload.skillId, version: null }
                    : "unknown";
                }
              : undefined
          }
        />
      )}
      {onManage && <BotSkillsSection bots={bots} catalogs={catalogs} onManage={onManage} />}
    </>
  );
}
