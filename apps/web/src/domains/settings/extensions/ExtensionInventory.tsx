import type { BotId } from "@exodus/contracts/protocol/identity";
import type { ExternalMcpInventory } from "~/domains/work/automation/sources/ExternalAccountsPanel";
import { Checkbox } from "~/ui/primitives/checkbox";
import { Button } from "~/ui/primitives/button";
import type { ManagedSkillPackage } from "@exodus/contracts/bot";
import { T, msg, useGT } from "gt-react";
import { useState, type ReactNode } from "react";
import { BookOpen, CaretRight, Link, PuzzlePiece } from "~/ui/icons";
import type { Kind } from "./ExtensionDirectoryHeader";
import { useInventoryDrop } from "./InventoryAssignment";
import type { Bots } from "./DocumentAuthoring";
export const SOURCES = {
  skill: {
    category: msg("Skills"),
    title: msg("Local Skills"),
    summary: msg("Import a Skill file or folder and choose who can use it."),
    source: msg("Local file"),
    details: msg(
      "Choose a SKILL.md file or a folder with supporting files. Review the contents before assigning it to a Bot.",
    ),
    icon: BookOpen,
  },
  mcp: {
    category: msg("MCP"),
    title: msg("External MCP"),
    summary: msg("Connect an external MCP service by URL and choose which Bots can use its tools."),
    source: msg("Manual connection"),
    details: msg(
      "Add a service URL in the Host connection form. Saving the address does not check the service, run a tool or grant access to a neighbor.",
    ),
    icon: Link,
  },
  plugin: {
    category: msg("Plugins"),
    title: msg("Document extensions"),
    summary: msg(
      "Install a document extension from the local catalog or import a third-party JSON package.",
    ),
    source: msg("Local catalog"),
    details: msg(
      "Review the source and permissions. Packages with isolated JavaScript require your confirmation.",
    ),
    icon: PuzzlePiece,
  },
} as const;
export function KindMark({ kind }: { readonly kind: Kind }) {
  const Icon = SOURCES[kind].icon;
  return (
    <span data-extension-mark="" data-kind={kind} aria-hidden="true">
      <Icon size={23} weight="duotone" />
    </span>
  );
}

export function EmptyResult({ children }: { readonly children: ReactNode }) {
  return (
    <div data-extension-empty="" role="status">
      {children}
    </div>
  );
}

export function SkillState({ skill }: { readonly skill: ManagedSkillPackage }) {
  return (
    <span data-extension-state="" data-active={skill.supported && skill.enabled ? "" : undefined}>
      {skill.supported ? (
        skill.enabled ? (
          <T>Installed · enabled</T>
        ) : (
          <T>Installed · disabled</T>
        )
      ) : (
        <T>Unavailable on this Host</T>
      )}
    </span>
  );
}

export function ExtensionRow({
  kind,
  itemKey,
  title,
  subtitle,
  status,
  mark,
  onOpen,
  active = [],
  assign,
}: {
  readonly kind: Kind;
  readonly itemKey: string;
  readonly title: string;
  readonly subtitle: string;
  readonly status: ReactNode;
  readonly mark?: ReactNode;
  readonly active?: readonly BotId[];
  readonly assign?: ((bot: NonNullable<Bots>[number]) => void) | undefined;
  readonly onOpen: () => void;
}) {
  const gt = useGT();
  const drop = useInventoryDrop(active, assign);
  return (
    <li>
      <button
        type="button"
        data-extension-row=""
        {...drop}
        data-extension-origin={itemKey}
        onClick={onOpen}
      >
        {mark ?? <KindMark kind={kind} />}
        <span data-extension-item-copy="">
          <strong>{title}</strong>
          <span>
            {subtitle}
            {active.length > 0 && <> · {gt("{count} assigned", { count: active.length })}</>}
          </span>
        </span>
        {status}
        <CaretRight size={14} aria-hidden="true" />
      </button>
    </li>
  );
}

export function McpAssignmentRow({
  service,
  bots,
  onOpen,
}: {
  service: ExternalMcpInventory["services"][number];
  bots: Bots;
  onOpen: () => void;
}) {
  const gt = useGT();
  const [candidate, setCandidate] = useState<BotId | null>(null);
  const [tools, setTools] = useState<string[]>([]);
  const available = service.state === "available" && service.tools.length > 0;
  const bot = bots?.find((b) => b.botId === candidate);
  return (
    <>
      <ExtensionRow
        kind="mcp"
        itemKey={"mcp:" + service.serverId}
        title={service.name}
        subtitle={service.endpoint}
        status={
          <span
            data-extension-state=""
            data-active={service.state === "available" ? "" : undefined}
          >
            {service.status}
          </span>
        }
        onOpen={onOpen}
        active={service.botIds}
        assign={
          available
            ? (target) => {
                setCandidate(target.botId);
                setTools([]);
              }
            : undefined
        }
      />
      {available && bot && !service.botIds.includes(bot.botId) && (
        <li>
          <fieldset data-mcp-assign="">
            <legend>{gt("Choose tools for {name}", { name: bot.name })}</legend>
            <div>
              {service.tools.map((tool) => (
                <label key={tool}>
                  <Checkbox
                    checked={tools.includes(tool)}
                    onCheckedChange={(checked) =>
                      setTools((list) =>
                        checked ? [...list, tool] : list.filter((x) => x !== tool),
                      )
                    }
                  />
                  <bdi>{tool}</bdi>
                </label>
              ))}
            </div>
            <p>
              <T>Only this Bot. Workers and automations stay off.</T>
            </p>
            <Button
              size="xs"
              variant="secondary"
              disabled={!tools.length}
              onClick={() => void service.assign(bot.botId, tools)}
            >
              {gt("Allow selected tools")}
            </Button>
            <Button size="xs" variant="ghost" onClick={() => setCandidate(null)}>
              {gt("Cancel")}
            </Button>
          </fieldset>
        </li>
      )}
    </>
  );
}
