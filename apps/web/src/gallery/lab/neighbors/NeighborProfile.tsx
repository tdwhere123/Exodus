import { useState } from "react";
import { getNeighborAvatarById } from "~/assets/avatars/avatarCatalog";
import { CaretLeft, CaretRight } from "~/ui/icons";
import { Button } from "~/ui/primitives/button";
import { Switch } from "~/ui/primitives/switch";
import type { useSpecimenDirectory } from "../../specimen/conversation/useSpecimenDirectory";
import { pick, type SpecimenLocale } from "../../specimen/i18n/localizedCopy";
import { extensionCatalog } from "../../specimen/settings/extensionCatalog";
import type { useSpecimenSettings } from "../../specimen/settings/useSpecimenSettings";
import { useLabConversation } from "../LabComposer";
import { useScene } from "../labScene";
import { useLabScript } from "../streaming/WorkReplay";
import "./neighborProfile.css";

export interface ProfileProps {
  locale: SpecimenLocale;
  directory: ReturnType<typeof useSpecimenDirectory>;
  fixtures: ReturnType<typeof useSpecimenSettings>;
  openSettings: (section: "projects" | "automations" | "extensions") => void;
}

const sections = {
  tools: { zh: "能力", en: "Tools" },
  projects: { zh: "项目权限", en: "Project access" },
  automations: { zh: "自动化", en: "Automations" },
};
const kinds = {
  skill: { zh: "技能", en: "Skills" },
  plugin: { zh: "插件", en: "Plugins" },
  mcp: { zh: "MCP", en: "MCP" },
};

function RecordHistory({
  directory,
  locale,
  kind,
}: Pick<ProfileProps, "directory" | "locale"> & { kind: "self_agreement" | "self_habits" }) {
  const { target } = useLabConversation();
  const versions = directory.profiles[target.botId]!.documents[kind];
  const current = versions.at(-1);
  const [action, setAction] = useState<"reset" | "restore" | null>(null);
  const previous = versions.at(-2);
  const empty = pick({ zh: "暂无记录", en: "No entries yet" }, locale);
  if (!current) return null;
  return (
    <details
      onToggle={(e) => {
        if (!e.currentTarget.open) setAction(null);
      }}
    >
      <summary>
        {kind === "self_habits"
          ? pick({ zh: "习惯的变化", en: "How my habits changed" }, locale)
          : pick({ zh: "改动记录", en: "Changes" }, locale)}{" "}
        · v{current.id}
      </summary>
      {versions
        .slice(0, -1)
        .reverse()
        .map((v) => (
          <p key={v.id}>
            <small>v{v.id}</small>　{v.body[locale] || empty}
          </p>
        ))}
      {action ? (
        <>
          <p>
            {action === "reset"
              ? pick(
                  {
                    zh: "清空当前内容？历史版本仍会保留。",
                    en: "Clear the current entry and keep its history?",
                  },
                  locale,
                )
              : pick({ zh: "回退到上一版？", en: "Restore the preceding version?" }, locale)}
          </p>
          <footer>
            <Button size="compact" variant="ghost" onClick={() => setAction(null)}>
              {pick({ zh: "取消", en: "Cancel" }, locale)}
            </Button>
            <Button
              size="compact"
              onClick={() => {
                directory.revise(target.botId, kind, current.id, action === "reset");
                setAction(null);
              }}
            >
              {pick({ zh: "确认", en: "Confirm" }, locale)}
            </Button>
          </footer>
        </>
      ) : (
        <footer>
          {previous && (
            <Button size="compact" variant="ghost" onClick={() => setAction("restore")}>
              {pick({ zh: "回退上一版", en: "Restore previous" }, locale)}
            </Button>
          )}
          {current.body[locale] && (
            <Button size="compact" variant="ghost" onClick={() => setAction("reset")}>
              {pick({ zh: "重置", en: "Reset" }, locale)}
            </Button>
          )}
        </footer>
      )}
    </details>
  );
}

function SharedHistory({ locale }: { locale: SpecimenLocale }) {
  const { playback, turns } = useLabConversation();
  const primary = useLabScript(locale);
  const script = playback?.script ?? primary;
  const prompts = script.history.filter((t) => t.role === "user").map((t) => t.body);
  // After the first send, turns already includes the opening prompt.
  if (turns.length) prompts.push(...turns.map((t) => t.prompt));
  else if (!playback?.introduction) prompts.push(script.prompt);
  if (!prompts.length) return null;
  return (
    <section>
      <h3>{pick({ zh: "一起聊过", en: "Shared conversations" }, locale)}</h3>
      <ul>
        {[...new Set(prompts.reverse())].slice(0, 3).map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </section>
  );
}

export function NeighborProfile({ directory, fixtures, locale, openSettings }: ProfileProps) {
  const { isReference } = useScene();
  const {
    target: { botId },
  } = useLabConversation();
  const profile = directory.profiles[botId]!;
  const [section, setSection] = useState<keyof typeof sections | null>(null);
  const rules = fixtures.rules.filter((rule) => rule.responsibleBotId === botId);
  const installed = extensionCatalog.filter((item) =>
    Object.hasOwn(fixtures.installations, item.id),
  );
  const summary = {
    tools: installed
      .filter((item) => profile[item.kind === "skill" ? "skills" : "integrations"][item.id])
      .map((item) => pick(item.name, locale))
      .join(" · "),
    projects: fixtures.projects
      .filter((p) => profile.grants[p.id])
      .map((p) => p.name)
      .join(" · "),
    automations:
      pick({ zh: "已启用", en: "Enabled" }, locale) +
      " " +
      rules.filter((r) => r.enabled).length +
      " / " +
      rules.length,
  };
  const none = pick({ zh: "暂无", en: "None" }, locale);
  const portrait = profile.avatarId && getNeighborAvatarById(profile.avatarId)?.halfBody.src;
  return (
    <article data-neighbor-profile="" aria-label={profile.name}>
      {section === null ? (
        <>
          <header>
            <div>
              <h2>{profile.name}</h2>
              <p>{profile.documents.self_habits.at(-1)?.body[locale]}</p>
              <RecordHistory kind="self_habits" directory={directory} locale={locale} />
            </div>
            <img src={portrait || profile.portraitSrc} alt="" />
          </header>
          <SharedHistory locale={locale} />
          <section>
            <h3>{pick({ zh: "相处约定", en: "Agreements" }, locale)}</h3>
            <p>
              {profile.documents.self_agreement.at(-1)?.body[locale] ||
                pick({ zh: "暂无约定", en: "No agreements yet" }, locale)}
            </p>
            <RecordHistory kind="self_agreement" directory={directory} locale={locale} />
          </section>
          <div data-island-info="">
            {(Object.keys(sections) as (keyof typeof sections)[]).map((k) => (
              <button key={k} type="button" onClick={() => setSection(k)}>
                {pick(sections[k], locale)}
                <span>{summary[k] || none}</span>
                <CaretRight size={12} />
              </button>
            ))}
          </div>
        </>
      ) : (
        <div data-island-info="">
          <button type="button" data-island-back="" onClick={() => setSection(null)}>
            <CaretLeft size={13} />
            {profile.name} · {pick(sections[section], locale)}
          </button>
          {section === "tools" &&
            (Object.keys(kinds) as (keyof typeof kinds)[]).map((kind) => {
              const items = installed.filter((item) => item.kind === kind);
              const group = kind === "skill" ? "skills" : "integrations";
              return (
                <section key={kind}>
                  <h3>{pick(kinds[kind], locale)}</h3>
                  {!items.length && (
                    <small>{pick({ zh: "尚未添加", en: "Nothing added yet" }, locale)}</small>
                  )}
                  {items.map((item) => (
                    <label key={item.id}>
                      {pick(item.name, locale)}
                      <Switch
                        size="sm"
                        checked={!!profile[group][item.id]}
                        onCheckedChange={(checked) =>
                          directory.patch(botId, {
                            [group]: { ...profile[group], [item.id]: checked },
                          })
                        }
                      />
                    </label>
                  ))}
                </section>
              );
            })}
          {section === "projects" &&
            fixtures.projects.map((project) => (
              <label key={project.id}>
                <span>
                  {project.name}
                  <small>{project.path}</small>
                </span>
                <Switch
                  size="sm"
                  checked={!!profile.grants[project.id]}
                  onCheckedChange={(checked) =>
                    directory.patch(botId, { grants: { ...profile.grants, [project.id]: checked } })
                  }
                />
              </label>
            ))}
          {section === "automations" &&
            rules.map((rule) => (
              <label key={rule.id}>
                <span>
                  {rule.title}
                  <small>{rule.scheduleSummary}</small>
                </span>
                <Switch
                  size="sm"
                  checked={rule.enabled}
                  onCheckedChange={(checked) => fixtures.toggleRule(rule.id, checked)}
                />
              </label>
            ))}
          {(section !== "tools" || !isReference) && (
            <button
              type="button"
              data-island-manage=""
              onClick={() => openSettings(section === "tools" ? "extensions" : section)}
            >
              {section === "tools"
                ? pick({ zh: "管理插件与技能", en: "Manage plugins & skills" }, locale)
                : section === "projects"
                  ? pick({ zh: "管理项目", en: "Manage projects" }, locale)
                  : pick({ zh: "管理自动化", en: "Manage automations" }, locale)}
              <CaretRight size={12} />
            </button>
          )}
        </div>
      )}
    </article>
  );
}
