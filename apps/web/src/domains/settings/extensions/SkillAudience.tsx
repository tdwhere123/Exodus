import { publisherForSkill } from "./SkillSources";
import { Checkbox } from "~/ui/primitives/checkbox";
import { makeSetBotSkillEnabledEnvelope, selectActiveBots } from "@exodus/client-runtime/bot";
import { extensionDirectory } from "@exodus/client-runtime/observation";
import type { DomainProjectionState } from "@exodus/client-runtime/protocol/projection";
import { SetBotSkillEnabledCommand, type ManagedSkillPackage } from "@exodus/contracts/bot";
import type { BotId, EnvironmentId } from "@exodus/contracts/protocol/identity";
import { useState } from "react";
import { T, useGT, useMessages } from "gt-react";
import { randomUUID } from "~/host/identity/clientIds";
import type { SettingsDispatchCommand } from "../connected/controllers/useSettingsActions";
import { Button } from "~/ui/primitives/button";
import type { Filter } from "./ExtensionDirectoryHeader";
import { ExtensionRow, SkillState, SOURCES } from "./ExtensionInventory";
import { ExtensionAudience } from "./ExtensionAudience";

type SkillAudienceProps = {
  row?: { subtitle: string; open: () => void };
  state: DomainProjectionState;
  skill: ManagedSkillPackage;
  writer: { environmentId: EnvironmentId; dispatchCommand: SettingsDispatchCommand } | undefined;
};

function useSkillAssignment({ state, skill, writer }: SkillAudienceProps) {
  const configs = Object.values(state.skillConfigs).filter(
    (config) => config.skillId === skill.skillId,
  );
  const entry = extensionDirectory({
    host: undefined,
    packages: undefined,
    servers: undefined,
    skills: [skill],
    skillGrants: configs,
  }).entries.find((item) => item.kind === "skill");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [receipt, setReceipt] = useState<{ botId: BotId; version: number } | null>(null);
  const waiting =
    receipt &&
    !configs.some((config) => config.botId === receipt.botId && config.version >= receipt.version);
  if (receipt && !waiting) setReceipt(null);
  const disabled = busy || !!waiting || !writer || !skill.supported || !skill.enabled;
  async function update(
    botId: BotId,
    enabled: boolean,
    scope?: { delegatedWorkers: boolean } | { automation: boolean },
  ) {
    if (disabled || !writer) return;
    const current = configs.find((config) => config.botId === botId);
    setBusy(true);
    setError(false);
    try {
      const result = await writer.dispatchCommand(
        writer.environmentId,
        makeSetBotSkillEnabledEnvelope({
          requestId: randomUUID(),
          botId,
          skillId: skill.skillId,
          expectedVersion: current?.version ?? null,
          enabled,
          ...scope,
        }),
      );
      if (
        result._tag === "Failure" ||
        result.value.command !== SetBotSkillEnabledCommand ||
        result.value.outcome.kind === "error"
      ) {
        setError(true);
      } else {
        setReceipt({ botId, version: result.value.outcome.value.version });
      }
    } catch {
      setError(true);
    }
    setBusy(false);
  }
  return { configs, entry, disabled, update, error, waiting };
}

export function SkillAudience(props: SkillAudienceProps) {
  const { state, skill, row } = props;
  const gt = useGT();
  const { configs, entry, disabled, update, error, waiting } = useSkillAssignment(props);
  const publisher = publisherForSkill(skill);
  if (row)
    return (
      <>
        <ExtensionRow
          kind={skill.source === "pi_package" ? "plugin" : "skill"}
          itemKey={"skill:" + skill.skillId}
          title={publisher?.name ?? skill.name}
          mark={
            publisher && (
              <span data-view-mark={publisher.mark}>
                <publisher.icon size="1em" />
              </span>
            )
          }
          subtitle={
            publisher
              ? publisher.author + " · " + (skill.components?.name ?? skill.name)
              : row.subtitle
          }
          status={<SkillState skill={skill} />}
          onOpen={row.open}
          active={entry?.botIds ?? []}
          assign={disabled ? undefined : (bot) => void update(bot.botId, true)}
        />
        {error && (
          <li role="alert">
            <T>Could not verify this change. Check access before trying again.</T>
          </li>
        )}
        {waiting && <li role="status">{gt("Waiting for the Host to confirm…")}</li>}
      </>
    );
  const bots = selectActiveBots(state).filter((bot) => bot.deletionBarrierAt === null);
  return (
    <>
      <ExtensionAudience
        title={publisher?.name ?? skill.name}
        bots={bots}
        active={entry?.botIds ?? []}
        disabled={disabled}
        onChange={(id, enabled) => void update(id, enabled)}
      />
      {error && (
        <p role="alert">
          <T>Could not verify this change. Check access before trying again.</T>
        </p>
      )}
      {waiting && <p role="status">{gt("Waiting for the Host to confirm…")}</p>}
      {bots.map((bot) => {
        const config = configs.find((c) => c.botId === bot.botId);
        return (
          config?.enabled && (
            <fieldset data-extension-scope="" key={bot.botId} disabled={disabled}>
              <legend>{bot.name}</legend>
              <label>
                <Checkbox
                  disabled={disabled}
                  checked={config.delegatedWorkers ?? true}
                  onCheckedChange={(checked) =>
                    void update(bot.botId, true, { delegatedWorkers: checked })
                  }
                />
                <T>Delegated Workers</T>
              </label>
              <label>
                <Checkbox
                  disabled={disabled}
                  checked={config.automation ?? false}
                  onCheckedChange={(checked) =>
                    void update(bot.botId, true, { automation: checked })
                  }
                />
                <T>Automations</T>
              </label>
            </fieldset>
          )
        );
      })}
    </>
  );
}

export function InstalledSkillShelves({
  skillRows,
  hasSkills,
  filter,
  state,
  canRead,
  supported,
  writer,
  skillSource,
  open,
  manage,
}: {
  skillRows: readonly ManagedSkillPackage[];
  hasSkills: boolean;
  filter: Filter;
  state: DomainProjectionState | undefined;
  canRead: boolean;
  supported: boolean;
  writer: Parameters<typeof SkillAudience>[0]["writer"];
  skillSource: (skill: ManagedSkillPackage) => string;
  open: (skill: ManagedSkillPackage) => void;
  manage: () => void;
}) {
  const t = useMessages();
  const gt = useGT();
  return (
    <>
      {(["plugin", "skill"] as const).map((kind) => {
        const rows = skillRows.filter(
          (skill) => (skill.source === "pi_package") === (kind === "plugin"),
        );
        if ((filter !== "all" && filter !== kind) || (kind === "plugin" && !rows.length))
          return null;
        return (
          <section key={kind} aria-label={t(SOURCES[kind].category)} data-extension-shelf="">
            <div data-extension-shelf-header="">
              <h2>{t(SOURCES[kind].category)}</h2>
              {kind === "skill" && canRead && supported && (
                <Button
                  variant={hasSkills ? "ghost-muted" : "secondary"}
                  size="xs"
                  data-extension-origin="skill-manage"
                  onClick={manage}
                >
                  {hasSkills ? gt("Open Skills manager") : gt("Manage local skills")}
                </Button>
              )}
            </div>
            {!canRead ? (
              <p>
                <T>Reading skills requires workspace read access.</T>
              </p>
            ) : !state ? (
              <p role="status">
                <T>Waiting for host capability information…</T>
              </p>
            ) : rows.length > 0 ? (
              <ul>
                {rows.map((skill) => (
                  <SkillAudience
                    key={skill.skillId}
                    state={state}
                    skill={skill}
                    writer={writer}
                    row={{
                      subtitle: skillSource(skill) + " · " + skill.release,
                      open: () => open(skill),
                    }}
                  />
                ))}
              </ul>
            ) : (
              <p>{hasSkills ? gt("No matching extensions.") : gt("No local skills installed")}</p>
            )}
          </section>
        );
      })}
    </>
  );
}
