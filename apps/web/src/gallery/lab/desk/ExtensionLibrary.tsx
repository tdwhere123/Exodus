import { useState } from "react";
import { SettingsSelect } from "~/domains/settings/SettingsSurface";
import { FormSection } from "~/ui/form/FormSection";
import { IntegrationGrid, IntegrationItem } from "~/ui/form/IntegrationGrid";
import { ServiceMark } from "~/ui/brand/ServiceMark";
import { BookOpen, CalendarBlank, FileText, Files, Folder, GitBranch, Link } from "~/ui/icons";
import { SegmentedControl } from "~/ui/navigation/SegmentedControl";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { pick } from "../../specimen/i18n/localizedCopy";
import {
  extensionCatalog,
  type Extension,
  type ExtensionKind,
} from "../../specimen/settings/extensionCatalog";
import type { SpecimenContext } from "../../specimen/specimenData";

type LibraryProps = Pick<SpecimenContext, "locale" | "fixtures" | "directory">;
const kinds = {
  plugin: { zh: "插件", en: "Plugins" },
  skill: { zh: "技能", en: "Skills" },
  mcp: { zh: "MCP", en: "MCP" },
};
const descriptions = {
  plugin: {
    zh: "给邻伴添加工具，按需选择谁可以使用。",
    en: "Add tools and choose which Bots can use them.",
  },
  skill: {
    zh: "把常用做法保存为技能，启用后也能在邻伴卡里调整。",
    en: "Give Bots reusable instructions. Adjust each skill on the companion card.",
  },
  mcp: {
    zh: "连接工具服务，供邻伴在对话中按需调用。持续订阅请前往「环境监听」。",
    en: "Connect tools for use on demand. For ongoing subscriptions, use Environment monitoring.",
  },
};

function extensionMark(id: string) {
  switch (id) {
    case "gmail":
    case "drive":
    case "docs":
    case "calendar":
    case "sheets":
      return <ServiceMark service={id} />;
  }
  const icons: Record<string, typeof Link> = {
    clippings: Link,
    paper: Files,
    review: GitBranch,
    weekly: CalendarBlank,
    reading: BookOpen,
    library: Folder,
    handbook: FileText,
  };
  const Icon = icons[id] ?? Link;
  return <Icon size={21} weight="duotone" aria-hidden />;
}

function ExtensionForm({
  item,
  fixtures,
  directory,
  locale,
  onClose,
}: LibraryProps & { item: Extension; onClose: () => void }) {
  const { installations, setInstallations } = fixtures;
  const installed = Object.hasOwn(installations, item.id);
  const group = item.kind === "skill" ? "skills" : "integrations";
  const [value, setValue] = useState(installations[item.id] ?? item.endpoint ?? "0");
  const [enabled, setEnabled] = useState(() =>
    Object.fromEntries(
      Object.entries(directory.profiles).map(([id, p]) => [id, installed && !!p[group][item.id]]),
    ),
  );
  const [removing, setRemoving] = useState(false);
  function commit(remove: boolean) {
    setInstallations((current) => {
      const next = { ...current };
      if (remove) delete next[item.id];
      else next[item.id] = value.trim();
      return next;
    });
    for (const [id, profile] of Object.entries(directory.profiles)) {
      const checked = !remove && !!enabled[id];
      if (!!profile[group][item.id] !== checked)
        directory.patch(id, { [group]: { ...profile[group], [item.id]: checked } });
    }
    onClose();
  }
  const endpoint = item.kind === "mcp";
  const address = endpoint && URL.canParse(value) ? new URL(value) : null;
  const invalid =
    endpoint &&
    (!address ||
      !["http:", "https:"].includes(address.protocol) ||
      address.username !== "" ||
      address.password !== "");
  const field = pick(item.option, locale);
  return (
    <div data-library-form="">
      <small>
        {pick(item.name, locale)} · {item.source}
      </small>
      <p>
        {pick({ zh: "示例", en: "Example" }, locale)} · {pick(item.example, locale)}
      </p>
      <div data-library-setting="">
        <span>{field}</span>
        {item.choices ? (
          <SettingsSelect
            ariaLabel={field}
            size="sm"
            value={value}
            options={item.choices.map((label, i) => [String(i), pick(label, locale)] as const)}
            onValueChange={setValue}
          />
        ) : (
          <Input
            size="sm"
            aria-label={field}
            value={value}
            onValueChange={setValue}
            aria-invalid={invalid}
          />
        )}
      </div>
      {invalid && (
        <p role="alert">
          {pick(
            {
              zh: "请填写不含账号和密码的 HTTP 或 HTTPS 地址。",
              en: "Enter an HTTP or HTTPS URL without credentials.",
            },
            locale,
          )}
        </p>
      )}
      <div data-library-bots="">
        <span>{pick({ zh: "允许使用", en: "Available to" }, locale)}</span>
        {directory.bots
          .filter((b) => b.lifecycle !== "archived")
          .map((bot) => (
            <label key={bot.id}>
              <Switch
                size="sm"
                checked={!!enabled[bot.id]}
                onCheckedChange={(checked) => setEnabled({ ...enabled, [bot.id]: checked })}
              />
              {bot.displayName}
            </label>
          ))}
      </div>
      <div data-library-actions="">
        {removing ? (
          <span>
            {pick({ zh: "同时移除所有邻伴的配置？", en: "Remove this for every Bot?" }, locale)}
          </span>
        ) : (
          installed && (
            <Button size="xs" variant="ghost-muted" onClick={() => setRemoving(true)}>
              {pick({ zh: "卸载", en: "Uninstall" }, locale)}
            </Button>
          )
        )}
        <Button
          size="xs"
          variant="ghost"
          onClick={() => (removing ? setRemoving(false) : onClose())}
        >
          {pick({ zh: "取消", en: "Cancel" }, locale)}
        </Button>
        <Button
          size="xs"
          variant="default"
          disabled={!removing && invalid}
          onClick={() => commit(removing)}
        >
          {pick(
            removing
              ? { zh: "确认卸载", en: "Confirm uninstall" }
              : installed
                ? { zh: "保存配置", en: "Save changes" }
                : { zh: "安装到预览", en: "Install in preview" },
            locale,
          )}
        </Button>
      </div>
    </div>
  );
}

export function ExtensionLibrary(props: LibraryProps) {
  const { locale, directory, fixtures } = props;
  const [kind, setKind] = useState<ExtensionKind>("plugin");
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<string>();
  const items = extensionCatalog.filter(
    (item) =>
      item.kind === kind &&
      [item.name.zh, item.name.en, pick(item.description, locale), item.source]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  const search = pick({ zh: "搜索", en: "Search" }, locale);
  return (
    <div data-extension-library="">
      <div data-library-tools="">
        <SegmentedControl<ExtensionKind>
          ariaLabel={pick({ zh: "扩展类型", en: "Extension type" }, locale)}
          value={kind}
          items={(Object.keys(kinds) as ExtensionKind[]).map((id) => ({
            id,
            label: pick(kinds[id], locale),
          }))}
          onValueChange={(next) => {
            setKind(next);
            setQuery("");
            setEditing(undefined);
          }}
        />
        <Input
          type="search"
          size="sm"
          placeholder={search}
          aria-label={search}
          value={query}
          onValueChange={(value) => {
            setQuery(value);
            setEditing(undefined);
          }}
        />
      </div>
      <p>{pick(descriptions[kind], locale)}</p>
      {[true, false].map((installed) => {
        const rows = items.filter(
          (item) => Object.hasOwn(fixtures.installations, item.id) === installed,
        );
        if (!rows.length) return null;
        return (
          <FormSection
            key={String(installed)}
            title={pick(
              installed ? { zh: "已安装", en: "Installed" } : { zh: "发现", en: "Discover" },
              locale,
            )}
          >
            <IntegrationGrid>
              {rows.map((item) => {
                const group = kind === "skill" ? "skills" : "integrations";
                const names = directory.bots
                  .filter(
                    (b) => b.lifecycle !== "archived" && directory.profiles[b.id]?.[group][item.id],
                  )
                  .map((b) => b.displayName);
                const action = pick(
                  installed ? { zh: "配置", en: "Configure" } : { zh: "安装", en: "Install" },
                  locale,
                );
                const open = editing === item.id;
                return (
                  <IntegrationItem
                    key={item.id}
                    icon={extensionMark(item.id)}
                    title={pick(item.name, locale)}
                    description={
                      installed
                        ? names.join(" · ") || pick({ zh: "未启用", en: "Not enabled" }, locale)
                        : pick(item.description, locale)
                    }
                    label={action + " · " + pick(item.name, locale)}
                    installed={installed}
                    open={open}
                    onToggle={() => setEditing(open ? undefined : item.id)}
                  >
                    <ExtensionForm {...props} item={item} onClose={() => setEditing(undefined)} />
                  </IntegrationItem>
                );
              })}
            </IntegrationGrid>
          </FormSection>
        );
      })}
      {!items.length && (
        <p role="status">
          {pick({ zh: "没有找到匹配的扩展", en: "No matching extensions" }, locale)}
        </p>
      )}
      <p>
        {pick(
          {
            zh: "实验室示例，仅在本次预览中生效。不会下载、执行或连接外部服务。",
            en: "Preview only. Nothing is downloaded, executed or connected.",
          },
          locale,
        )}
      </p>
    </div>
  );
}
