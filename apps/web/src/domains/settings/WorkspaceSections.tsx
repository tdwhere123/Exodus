import { T, useGT, Var } from "gt-react";
import { useId, useState, type FormEvent } from "react";

import { FormRow } from "~/ui/form/FormRow";
import { ArrowCounterClockwise, CaretRight, House, PencilSimple, Plus, Trash } from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import {
  SettingsGroup,
  SettingsSegmentedRow,
  SettingsSelect,
  SettingsSwitchRow,
} from "./fields/SettingsFields";
import {
  formatCountValue,
  type AuthorizedProjectItem,
  type ProjectsSettingsData,
  type SettingsSurfaceProps,
  type SpacesSettingsData,
} from "./settingsTypes";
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
  spaces,
  onRestoreDefaultSpaces,
  onRenameSpace,
  onDeleteSpace,
  onToggleViewCapability,
}: Pick<
  SettingsSurfaceProps,
  "spaces" | "onRestoreDefaultSpaces" | "onRenameSpace" | "onDeleteSpace" | "onToggleViewCapability"
>) {
  const gt = useGT();
  return (
    <>
      <SettingsGroup
        title={gt("Saved layouts")}
        description={gt(
          "Arrange your tabs, then choose New space at the top left to save that layout.",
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
}: {
  readonly folder: AuthorizedProjectItem;
  readonly onToggleProjectBotGrant?: SettingsSurfaceProps["onToggleProjectBotGrant"] | undefined;
  readonly onRevokeProjectFolder?: SettingsSurfaceProps["onRevokeProjectFolder"] | undefined;
  readonly onDeleteProjectFolder?: SettingsSurfaceProps["onDeleteProjectFolder"] | undefined;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const noGrants = folder.activeGrantCount === 0;
  const botGrants = folder.botGrants ?? [];

  return (
    <div data-slot="project-folder-item">
      <FormRow
        label={
          botGrants.length > 0 ? (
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
        description={<span data-slot="settings-mono-value">{folder.path}</span>}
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
      {botGrants.length > 0 ? (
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
  onUpdateWorktreeDefaults,
}: Pick<
  SettingsSurfaceProps,
  | "projects"
  | "onAddProjectFolder"
  | "onToggleProjectBotGrant"
  | "onRevokeProjectFolder"
  | "onDeleteProjectFolder"
  | "onUpdateWorktreeDefaults"
>) {
  const gt = useGT();
  const cleanupId = useId();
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
        title={<T>Authorized folders</T>}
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
            NonNullable<ProjectsSettingsData["worktreeDefaults"]>["defaultThreadEnvMode"]
          >
            label={<T>Default session workspace</T>}
            ariaLabel={gt("Default session workspace")}
            description={<T>Controls whether new sessions start in-place or in a worktree.</T>}
            value={worktreeDefaults.defaultThreadEnvMode}
            disabled={!onUpdateWorktreeDefaults}
            items={[
              ["inherit", <T key="inherit">Project default</T>],
              ["local", <T key="local">Local checkout</T>],
              ["worktree", <T key="worktree">Worktree</T>],
            ]}
            onValueChange={(defaultThreadEnvMode) =>
              onUpdateWorktreeDefaults?.({ defaultThreadEnvMode })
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
          <SettingsSegmentedRow<typeof worktreeDefaults.worktreeSubmodules>
            label={<T>Git submodules</T>}
            ariaLabel={gt("Git submodules")}
            description={<T>Choose which nested repositories to initialize in a new worktree.</T>}
            value={worktreeDefaults.worktreeSubmodules}
            disabled={!onUpdateWorktreeDefaults}
            items={[
              ["inherit", <T key="inherit">Project default</T>],
              ["recursive", <T key="recursive">All levels</T>],
              ["top-level", <T key="top-level">First level</T>],
              ["none", <T key="none">Skip</T>],
            ]}
            onValueChange={(worktreeSubmodules) =>
              onUpdateWorktreeDefaults?.({ worktreeSubmodules })
            }
          />
          <SettingsSwitchRow
            label={<T>Auto-pull default branch</T>}
            description={<T>Fetch and fast-forward default branches when creating worktrees.</T>}
            disabled={!onUpdateWorktreeDefaults}
            checked={worktreeDefaults.defaultAutoPull}
            onCheckedChange={(defaultAutoPull) => onUpdateWorktreeDefaults?.({ defaultAutoPull })}
          />
          <FormRow
            label={<T>Automatic worktree cleanup</T>}
            description={<T>Clean up merged and inactive worktrees automatically.</T>}
            htmlFor={cleanupId}
            control={
              <>
                {worktreeDefaults.worktreeCleanupEnabled ? (
                  <SettingsSelect
                    ariaLabel={gt("Worktree retention days")}
                    triggerSlot="settings-compact-select"
                    value={String(worktreeDefaults.worktreeCleanupAfterDays)}
                    disabled={!onUpdateWorktreeDefaults}
                    selectedLabel={
                      <T>
                        <Var>{worktreeDefaults.worktreeCleanupAfterDays}</Var>d
                      </T>
                    }
                    options={[7, 14, 30, 60].map((days) => ({
                      value: String(days),
                      label: (
                        <T>
                          <Var>{days}</Var> days
                        </T>
                      ),
                    }))}
                    onValueChange={(v) => {
                      const days = Number(v);
                      if (Number.isFinite(days) && days > 0)
                        onUpdateWorktreeDefaults?.({ worktreeCleanupAfterDays: days });
                    }}
                  />
                ) : null}
                <Switch
                  id={cleanupId}
                  disabled={!onUpdateWorktreeDefaults}
                  checked={worktreeDefaults.worktreeCleanupEnabled}
                  onCheckedChange={(worktreeCleanupEnabled) =>
                    onUpdateWorktreeDefaults?.({ worktreeCleanupEnabled })
                  }
                />
              </>
            }
          />
        </SettingsGroup>
      ) : null}
    </>
  );
}
