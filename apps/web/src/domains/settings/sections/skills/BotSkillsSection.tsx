import type { AvailableSkillEntry } from "@exodus/contracts/bot";
import type { BotId, ProviderInstanceId } from "@exodus/contracts/protocol/identity";
import type { SkillCatalogFreshness } from "@exodus/shared/exodusSkills";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { NeighborAvatar } from "~/domains/relations/avatar/NeighborAvatar";
import { FormSection } from "~/ui/form/FormSection";
import { BookOpen, CaretRight } from "~/ui/icons";
import { Input } from "~/ui/primitives/input";
import "./bot-skills.css";

type Skill = Pick<
  AvailableSkillEntry,
  | "skillId"
  | "name"
  | "displayName"
  | "shortDescription"
  | "description"
  | "effective"
  | "enabled"
  | "providerEnabled"
>;

export interface SkillNeighbor {
  readonly botId: BotId;
  readonly instanceId: ProviderInstanceId | undefined;
  readonly name: string;
  readonly avatar: string | null;
  readonly status: SkillCatalogFreshness | "no-model";
  readonly skills: readonly Skill[];
}

export interface HostSkillCatalog {
  readonly instanceId: ProviderInstanceId;
  readonly source: string;
  readonly status: SkillCatalogFreshness;
  readonly skills: readonly Omit<Skill, "effective" | "enabled">[];
}

interface CatalogItem {
  readonly source: string;
  readonly partial: boolean;
  readonly key: string;
  readonly skill: HostSkillCatalog["skills"][number];
  readonly neighbors: { bot: SkillNeighbor; entry: Skill }[];
}

// Same paths on two provider instances are distinct sources, even for the same skill name.
function collectCatalog(catalogs: readonly HostSkillCatalog[], bots: readonly SkillNeighbor[]) {
  const items = new Map<string, CatalogItem>();
  for (const { source, status, instanceId, skills } of catalogs) {
    if (status !== "fresh") continue;
    const partial = bots.some(
      (bot) =>
        bot.instanceId === instanceId && bot.status !== "fresh" && bot.status !== "valid_empty",
    );
    for (const skill of skills) {
      const key = JSON.stringify([instanceId, skill.skillId]);
      items.set(key, { key, source, skill, partial, neighbors: [] });
    }
  }
  for (const bot of bots) {
    if (bot.status !== "fresh") continue;
    for (const entry of bot.skills) {
      items.get(JSON.stringify([bot.instanceId, entry.skillId]))?.neighbors.push({ bot, entry });
    }
  }
  return [...items.values()];
}

function SkillSummary({ bot }: { readonly bot: SkillNeighbor | HostSkillCatalog }) {
  const gt = useGT();
  switch (bot.status) {
    case "no-model":
      return gt("Choose a model first");
    case "unloaded":
      return gt("Waiting for the skill catalog");
    case "load_failed":
      return <T>Skills unavailable</T>;
    case "stale":
      return gt("Catalog out of date");
    case "valid_empty":
      return gt("No global skills found");
    case "fresh":
      return gt("{count} available globally", {
        count:
          "botId" in bot ? bot.skills.filter((skill) => skill.effective).length : bot.skills.length,
      });
  }
}

function Availability({ skill }: { readonly skill: Skill }) {
  const gt = useGT();
  if (!skill.providerEnabled) return gt("Disabled by provider");
  if (!skill.enabled) return gt("Disabled");
  return skill.effective ? gt("Available globally") : gt("Overridden");
}

type ManageSkills = (botId: BotId) => void;

function SkillDirectory({
  items,
  assignmentsKnown,
  onManage,
}: {
  readonly items: readonly CatalogItem[];
  readonly assignmentsKnown: boolean;
  readonly onManage: ManageSkills;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const terms = search.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const filtered = items.filter(({ skill, source, neighbors }) => {
    const text = [
      source,
      skill.name,
      skill.displayName,
      skill.shortDescription,
      skill.description,
      ...neighbors.map(({ bot }) => bot.name),
    ]
      .join(" ")
      .toLowerCase();
    return terms.every((term) => text.includes(term));
  });
  return (
    <FormSection
      title={gt("Global skills")}
      description={gt(
        "Expand a skill to see which neighbors can use it. A project can override a global skill.",
      )}
      action={
        <div data-slot="skill-search">
          <Input
            type="search"
            size="sm"
            aria-label={gt("Search skills")}
            placeholder={gt("Search skills")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !search || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              setSearch("");
            }}
          />
        </div>
      }
    >
      <div data-slot="skill-catalog">
        {filtered.length === 0 ? (
          <p role="status">{gt("No matching skills")}</p>
        ) : (
          filtered.map(({ key, source, skill, neighbors, partial }) => {
            const available = neighbors.filter(({ entry }) => entry.effective);
            const description = skill.shortDescription ?? skill.description;
            return (
              <details key={key}>
                <summary>
                  <BookOpen size={16} aria-hidden="true" />
                  <span data-slot="skill-label">
                    <strong>{skill.displayName ?? skill.name}</strong>
                    <span>{gt("Discovered by {provider}", { provider: source })}</span>
                    {description && <span>{description}</span>}
                  </span>
                  <span data-slot="skill-count" data-empty={!available.length || undefined}>
                    {assignmentsKnown && (!partial || available.length)
                      ? gt("Available to {count}", { count: available.length })
                      : gt("Availability unknown")}
                  </span>
                  <CaretRight size={12} aria-hidden="true" />
                </summary>
                {partial && <p>{gt("Only neighbors with a current catalog are shown.")}</p>}
                {neighbors.length === 0 && assignmentsKnown && !partial && (
                  <p>
                    {skill.providerEnabled
                      ? gt("No neighbor uses this skill provider")
                      : gt("Disabled by provider")}
                  </p>
                )}
                {neighbors.map(({ bot, entry }) => (
                  <button key={bot.botId} type="button" onClick={() => onManage(bot.botId)}>
                    <NeighborAvatar avatar={bot.avatar} name={bot.name} size={24} />
                    <span>{bot.name}</span>
                    <span>
                      <Availability skill={entry} />
                    </span>
                    <CaretRight size={12} aria-hidden="true" />
                  </button>
                ))}
              </details>
            );
          })
        )}
      </div>
    </FormSection>
  );
}

export function BotSkillsSection({
  catalogs,
  bots,
  onManage,
}: {
  readonly catalogs: readonly HostSkillCatalog[];
  readonly bots: readonly SkillNeighbor[] | null;
  readonly onManage: ManageSkills;
}) {
  const gt = useGT();
  const items = collectCatalog(catalogs, bots ?? []);
  return (
    <>
      <FormSection
        title={gt("Manage by neighbor")}
        description={gt(
          "Choose a neighbor to change global and project skills. Enabling a skill grants no new permissions.",
        )}
      >
        {!bots ? (
          <p role="status">
            <T>Skills unavailable</T>
          </p>
        ) : !bots.length ? (
          <p>
            <T>No Bots available</T>
          </p>
        ) : (
          <div data-slot="skill-neighbors">
            {bots.map((bot) => (
              <button key={bot.botId} type="button" onClick={() => onManage(bot.botId)}>
                <NeighborAvatar avatar={bot.avatar} name={bot.name} size={40} />
                <span data-slot="skill-label">
                  <strong>{bot.name}</strong>
                  <span>
                    <SkillSummary bot={bot} />
                  </span>
                </span>
                <span data-slot="skill-manage">
                  <T>Manage</T>
                  <CaretRight size={11} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
        )}
      </FormSection>
      {catalogs
        .filter((catalog) => catalog.status !== "fresh")
        .map((catalog) => (
          <p role="status" key={catalog.instanceId}>
            {catalog.source} · <SkillSummary bot={catalog} />
          </p>
        ))}
      {items.length > 0 && (
        <SkillDirectory items={items} assignmentsKnown={bots !== null} onManage={onManage} />
      )}
    </>
  );
}
