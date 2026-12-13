import type { AvailableSkillEntry } from "@exodus/contracts/bot";
import type { BotId } from "@exodus/contracts/protocol/identity";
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
  readonly name: string;
  readonly avatar: string | null;
  readonly status: SkillCatalogFreshness | "no-model";
  readonly skills: readonly Skill[];
}

interface CatalogItem {
  readonly skill: Skill;
  readonly neighbors: { bot: SkillNeighbor; entry: Skill }[];
}

function collectCatalog(bots: readonly SkillNeighbor[]) {
  const catalog = new Map<Skill["skillId"], CatalogItem>();
  for (const bot of bots) {
    if (bot.status !== "fresh") continue;
    for (const skill of bot.skills) {
      const item: CatalogItem = catalog.get(skill.skillId) ?? { skill, neighbors: [] };
      item.neighbors.push({ bot, entry: skill });
      catalog.set(skill.skillId, item);
    }
  }
  return [...catalog.values()];
}

function SkillSummary({ bot }: { readonly bot: SkillNeighbor }) {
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
        count: bot.skills.filter((skill) => skill.effective).length,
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
  onManage,
}: {
  readonly items: readonly CatalogItem[];
  readonly onManage: ManageSkills;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const term = search.trim().toLowerCase();
  const filtered = items.filter(
    ({ skill }) =>
      !term ||
      [skill.name, skill.displayName, skill.shortDescription, skill.description].some((text) =>
        text?.toLowerCase().includes(term),
      ),
  );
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
          />
        </div>
      }
    >
      <div data-slot="skill-catalog">
        {filtered.length === 0 ? (
          <p role="status">{gt("No matching skills")}</p>
        ) : (
          filtered.map(({ skill, neighbors }) => {
            const available = neighbors.filter(({ entry }) => entry.effective);
            const description = skill.shortDescription ?? skill.description;
            return (
              <details key={skill.skillId}>
                <summary>
                  <BookOpen size={16} aria-hidden="true" />
                  <span data-slot="skill-label">
                    <strong>{skill.displayName ?? skill.name}</strong>
                    {description && <span>{description}</span>}
                  </span>
                  <span data-slot="skill-count" data-empty={!available.length || undefined}>
                    {gt("Available to {count}", { count: available.length })}
                  </span>
                  <CaretRight size={12} aria-hidden="true" />
                </summary>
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
  bots,
  onManage,
}: {
  readonly bots: readonly SkillNeighbor[] | null;
  readonly onManage: ManageSkills;
}) {
  const gt = useGT();
  if (!bots)
    return (
      <p role="status">
        <T>Skills unavailable</T>
      </p>
    );
  if (!bots.length)
    return (
      <p>
        <T>No Bots available</T>
      </p>
    );
  const items = collectCatalog(bots);
  return (
    <>
      <FormSection
        title={gt("Manage by neighbor")}
        description={gt(
          "Choose a neighbor to change global and project skills. Enabling a skill grants no new permissions.",
        )}
      >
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
      </FormSection>
      {items.length > 0 && <SkillDirectory items={items} onManage={onManage} />}
    </>
  );
}
