import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { ArrowCounterClockwise, CaretRight, House, PencilSimple, Plus, Trash } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { SettingsGroup, SettingsSegmentedRow, SettingsSwitchRow } from "./fields/SettingsFields";
import {
  formatCountValue,
  type AuthorizedProjectItem,
  type CatalogFilter,
  type SettingsSurfaceProps,
  type SpacesSettingsData,
} from "./settingsTypes";
import { ProjectPreferenceFields, WorktreeCleanupSection } from "./sections/WorktreeCleanupSection";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import { ViewPluginCatalog } from "./ViewPluginCatalog";
import "./settings.css";

export { DevicesSettingsSection } from "./sections/DevicesSettingsSection";
export { DiagnosticsSettingsSection } from "./sections/DiagnosticsSettingsSection";

function SpaceRow({
  space,
  onRenameSpace,
  onDeleteSpace,
}: {
  readonly space: SpacesSettingsData["spaces"][number];
  readonly onRenameSpace?: SettingsSurfaceProps["onRenameSpace"] | undefined;
  readonly onDeleteSpace?: SettingsSurfaceProps["onDeleteSpace"] | undefined;
}) {
  const gt = useGT();
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState(space.name);

  return (
    <FormRow
      label={
        renaming ? (
          <form
            data-slot="settings-inline-form"
            onSubmit={(e: FormEvent<HTMLFormElement>) => {
              e.preventDefault();
              const t = draftName.trim();
              if (!t) return;
              onRenameSpace?.(space.id, t);
              setRenaming(false);
            }}
          >
            <Input
              size="compact"
              value={draftName}
              aria-label={gt("Space name")}
              onValueChange={setDraftName}
            />
            <Button type="submit" size="xs" variant="default" disabled={!draftName.trim()}>
              <T>Save</T>
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => (setDraftName(space.name), setRenaming(false))}
            >
              <T>Cancel</T>
            </Button>
          </form>
        ) : (
          <span
            className="inline-flex min-w-0 items-center gap-2"
            data-slot="settings-inline-row-lead"
          >
            {space.isDefault ? <House size={15} weight="regular" aria-hidden="true" /> : null}
            <span>{space.isDefault ? gt("Default") : space.name}</span>
            {space.isActive ? (
              <span className="text-(length:--ex-text-caption) text-(--ex-accent)">
                {gt("Current")}
              </span>
            ) : null}
            {space.isDefault ? (
              <span className="sr-only">
                <T>Protected</T>
              </span>
            ) : null}
          </span>
        )
      }
      description={
        <>
          <T>
            <Var>{formatCountValue(space.viewCount)}</Var> views
          </T>
          {space.viewNames?.length ? <span> · {space.viewNames.join(" / ")}</span> : null}
        </>
      }
      control={
        !renaming && !space.isDefault && (onRenameSpace || onDeleteSpace) ? (
          <>
            {onRenameSpace ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Rename {name}", { name: space.name })}
                onClick={() => (setDraftName(space.name), setRenaming(true))}
              >
                <PencilSimple size={13} weight="regular" aria-hidden="true" />
              </Button>
            ) : null}
            {onDeleteSpace ? (
              <Button size="xs" variant="ghost-destructive" onClick={() => onDeleteSpace(space.id)}>
                <T>Remove</T>
              </Button>
            ) : null}
          </>
        ) : undefined
      }
    />
  );
}

export function SpacesSettingsSection({
  catalogFilter,
  spaces,
  onRestoreDefaultSpaces,
  onRenameSpace,
  onDeleteSpace,
  onToggleViewCapability,
}: Pick<
  SettingsSurfaceProps,
  "spaces" | "onRestoreDefaultSpaces" | "onRenameSpace" | "onDeleteSpace" | "onToggleViewCapability"
> & { readonly catalogFilter?: readonly [CatalogFilter, (next: CatalogFilter) => void] }) {
  const gt = useGT();
  return (
    <>
      <SettingsGroup
        title={gt("Saved layouts")}
        description={gt(
          "Arrange your tabs, then save the current layout as a new space from the top-left menu.",
        )}
        action={
          onRestoreDefaultSpaces ? (
            <Button size="xs" variant="ghost-muted" onClick={onRestoreDefaultSpaces}>
              <ArrowCounterClockwise size={13} weight="regular" aria-hidden="true" />
              <T>Restore system default</T>
            </Button>
          ) : undefined
        }
      >
        {spaces.spaces.length === 0 ? (
          <FormRow
            label={<T>No spaces yet</T>}
            description={<T>Restore the default space to reset your layout.</T>}
          />
        ) : (
          spaces.spaces.map((s) => (
            <SpaceRow
              key={s.id}
              space={s}
              onRenameSpace={onRenameSpace}
              onDeleteSpace={onDeleteSpace}
            />
          ))
        )}
      </SettingsGroup>
      <ViewPluginCatalog
        capabilities={spaces.viewCapabilities}
        filter={catalogFilter}
        onToggleViewCapability={onToggleViewCapability}
      />
    </>
  );
}

function ProjectFolderRow({
  folder,
  onToggleProjectBotGrant,
  onRevokeProjectFolder,
  onDeleteProjectFolder,
  onUpdateProjectPreference,
}: {
  readonly folder: AuthorizedProjectItem;
  readonly onUpdateProjectPreference: SettingsSurfaceProps["onUpdateProjectPreference"];
  readonly onToggleProjectBotGrant?: SettingsSurfaceProps["onToggleProjectBotGrant"] | undefined;
  readonly onRevokeProjectFolder?: SettingsSurfaceProps["onRevokeProjectFolder"] | undefined;
  readonly onDeleteProjectFolder?: SettingsSurfaceProps["onDeleteProjectFolder"] | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const noGrants = folder.activeGrantCount === 0;
  const botGrants = folder.botGrants ?? [];
  const expandable = botGrants.length > 0 || Boolean(folder.preferences);

  return (
    <div data-slot="project-folder-item">
      <FormRow
        label={
          expandable ? (
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-inherit"
              data-slot="project-folder-expand"
              aria-expanded={expanded}
              onClick={() => setExpanded((c) => !c)}
            >
              <CaretRight
                size={12}
                weight="regular"
                aria-hidden="true"
                data-slot="project-folder-caret"
                data-expanded={expanded ? "" : undefined}
              />
              <span>{folder.name}</span>
            </button>
          ) : (
            folder.name
          )
        }
        description={
          <>
            <span data-slot="settings-mono-value">{folder.path}</span>
            {folder.preferences && (
              <span className="block">
                {folder.preferences.reply === "inherit" && folder.preferences.cleanup === "inherit"
                  ? gt("Reply display and cleanup follow the host")
                  : gt("This project overrides host preferences")}
              </span>
            )}
          </>
        }
        control={
          <>
            {noGrants || folder.scopeLabel ? (
              <Badge size="sm" variant="secondary">
                {noGrants ? <T>No Bots granted</T> : folder.scopeLabel}
              </Badge>
            ) : null}
            {onRevokeProjectFolder && !noGrants ? (
              <Button
                size="xs"
                variant="ghost-destructive"
                onClick={() => onRevokeProjectFolder(folder.id)}
              >
                <T>Revoke</T>
              </Button>
            ) : null}
            {onDeleteProjectFolder ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Remove folder {name}", { name: folder.name })}
                onClick={() => onDeleteProjectFolder(folder.id)}
              >
                <Trash size={13} weight="regular" aria-hidden="true" />
              </Button>
            ) : null}
          </>
        }
      />
      {expandable ? (
        <RevealDisclosure open={expanded}>
          <div
            className="flex min-w-0 flex-col gap-0.5 rounded-(--ex-radius-card) bg-(--ex-well-bg) py-2 pr-3 pl-6"
            data-slot="project-bot-grants-list"
          >
            {botGrants.map((bg) => (
              <div
                key={bg.botId}
                className="flex min-h-8 items-center justify-between gap-3 rounded-(--ex-radius-control) px-1.5 py-0.5"
                data-slot="project-bot-grant-row"
              >
                <span
                  className="text-(length:--ex-text-caption) leading-(--ex-leading-caption) text-(--ex-text)"
                  data-slot="project-bot-grant-name"
                >
                  {bg.botName}
                </span>
                <Switch
                  size="sm"
                  checked={bg.granted}
                  disabled={!onToggleProjectBotGrant}
                  aria-label={gt("Grant {bot} access to {project}", {
                    bot: bg.botName,
                    project: folder.name,
                  })}
                  onCheckedChange={(checked) =>
                    onToggleProjectBotGrant?.(folder.id, bg.botId, checked)
                  }
                />
              </div>
            ))}
            {expanded && folder.preferences ? (
              <ProjectPreferenceFields
                preferences={folder.preferences}
                folder={folder.name}
                onUpdate={onUpdateProjectPreference}
              />
            ) : null}
          </div>
        </RevealDisclosure>
      ) : null}
    </div>
  );
}

export function ProjectsSettingsSection({
  projects,
  onAddProjectFolder,
  onToggleProjectBotGrant,
  onRevokeProjectFolder,
  onDeleteProjectFolder,
  onUpdateProjectPreference,
  onUpdateWorktreeDefaults,
}: Pick<
  SettingsSurfaceProps,
  | "projects"
  | "onAddProjectFolder"
  | "onToggleProjectBotGrant"
  | "onRevokeProjectFolder"
  | "onDeleteProjectFolder"
  | "onUpdateProjectPreference"
  | "onUpdateWorktreeDefaults"
>) {
  const gt = useGT();
  const worktreeDefaults = projects.worktreeDefaults;
  const [dirDraft, setDirDraft] = useState(worktreeDefaults?.worktreesDirectory ?? "");
  const [syncedDir, setSyncedDir] = useState(worktreeDefaults?.worktreesDirectory ?? "");
  if ((worktreeDefaults?.worktreesDirectory ?? "") !== syncedDir) {
    const nextDir = worktreeDefaults?.worktreesDirectory ?? "";
    setSyncedDir(nextDir);
    setDirDraft(nextDir);
  }

  return (
    <>
      <SettingsGroup
        title={
          <SettingsJumpTarget id="authorized-folders">
            <T>Authorized folders</T>
          </SettingsJumpTarget>
        }
        description={<T>Folders bots can access when attached to a conversation.</T>}
        action={
          onAddProjectFolder ? (
            <Button size="xs" variant="ghost-muted" onClick={onAddProjectFolder}>
              <Plus size={13} weight="regular" aria-hidden="true" />
              <T>Add folder</T>
            </Button>
          ) : undefined
        }
      >
        {projects.folders.length === 0 ? (
          <FormRow
            label={<T>No folders authorized</T>}
            description={<T>Add a project folder to enable file and Git tools.</T>}
          />
        ) : (
          projects.folders.map((folder) => (
            <ProjectFolderRow
              key={folder.id}
              folder={folder}
              onToggleProjectBotGrant={onToggleProjectBotGrant}
              onRevokeProjectFolder={onRevokeProjectFolder}
              onDeleteProjectFolder={onDeleteProjectFolder}
              onUpdateProjectPreference={onUpdateProjectPreference}
            />
          ))
        )}
      </SettingsGroup>

      {worktreeDefaults ? (
        <SettingsGroup title={<T>Git &amp; worktree defaults</T>}>
          <FormRow
            label={<T>Worktrees directory</T>}
            description={<T>Leave blank to use the host default worktree location.</T>}
            control={
              <Input
                size="sm"
                font="mono"
                value={dirDraft}
                disabled={!onUpdateWorktreeDefaults}
                aria-label={gt("Worktrees directory")}
                placeholder={gt("Host default")}
                onValueChange={setDirDraft}
                onBlur={() => {
                  const trimmed = dirDraft.trim();
                  if (trimmed !== (worktreeDefaults.worktreesDirectory ?? ""))
                    onUpdateWorktreeDefaults?.({ worktreesDirectory: trimmed });
                }}
                onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
              />
            }
          />
          <SettingsSegmentedRow<
            "inherit" | NonNullable<typeof worktreeDefaults.defaultThreadEnvMode>
          >
            label={<T>Default session workspace</T>}
            optimistic={false}
            ariaLabel={gt("Default session workspace")}
            description={<T>Controls whether new sessions start in-place or in a worktree.</T>}
            value={worktreeDefaults.defaultThreadEnvMode ?? "inherit"}
            disabled={!onUpdateWorktreeDefaults}
            items={[
              ["inherit", <T key="inherit">Project default</T>],
              ["local", <T key="local">Local checkout</T>],
              ["worktree", <T key="worktree">Worktree</T>],
            ]}
            onValueChange={(defaultThreadEnvMode) =>
              onUpdateWorktreeDefaults?.({
                defaultThreadEnvMode:
                  defaultThreadEnvMode === "inherit" ? null : defaultThreadEnvMode,
              })
            }
          />
          <SettingsSwitchRow
            label={<T>Start new worktrees from origin</T>}
            description={<T>Prefer the remote branch when it exists, for example origin/main.</T>}
            disabled={!onUpdateWorktreeDefaults}
            checked={worktreeDefaults.newWorktreesStartFromOrigin}
            onCheckedChange={(newWorktreesStartFromOrigin) =>
              onUpdateWorktreeDefaults?.({ newWorktreesStartFromOrigin })
            }
          />
          <SettingsSegmentedRow<"inherit" | NonNullable<typeof worktreeDefaults.worktreeSubmodules>>
            label={<T>Git submodules</T>}
            optimistic={false}
            ariaLabel={gt("Git submodules")}
            description={<T>Choose which nested repositories to initialize in a new worktree.</T>}
            value={worktreeDefaults.worktreeSubmodules ?? "inherit"}
            disabled={!onUpdateWorktreeDefaults}
            items={[
              ["inherit", <T key="inherit">Project default</T>],
              ["recursive", <T key="recursive">All levels</T>],
              ["top-level", <T key="top-level">First level</T>],
              ["none", <T key="none">Skip</T>],
            ]}
            onValueChange={(worktreeSubmodules) =>
              onUpdateWorktreeDefaults?.({
                worktreeSubmodules: worktreeSubmodules === "inherit" ? null : worktreeSubmodules,
              })
            }
          />
          <SettingsSwitchRow
            label={<T>Auto-pull default branch</T>}
            description={<T>Fetch and fast-forward default branches when creating worktrees.</T>}
            disabled={!onUpdateWorktreeDefaults}
            checked={worktreeDefaults.defaultAutoPull}
            onCheckedChange={(defaultAutoPull) => onUpdateWorktreeDefaults?.({ defaultAutoPull })}
          />
        </SettingsGroup>
      ) : null}
      {worktreeDefaults ? (
        <WorktreeCleanupSection defaults={worktreeDefaults} onUpdate={onUpdateWorktreeDefaults} />
      ) : null}
    </>
  );
}
