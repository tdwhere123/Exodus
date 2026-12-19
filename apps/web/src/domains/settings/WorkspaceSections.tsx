import { ProjectAccessSelect } from "~/domains/relations/bot-config/ProjectAccessSelect";
import { T, useGT, Var } from "gt-react";
import { useState, type FormEvent } from "react";

import { FormRow } from "~/ui/form/FormRow";
import {
  DEFAULT_NAVIGATION_SECTIONS,
  type LayoutNode,
  type SpaceLayout,
} from "~/space/spaceLayout";
import {
  ArrowUp,
  ArrowDown,
  ArrowCounterClockwise,
  CaretRight,
  ChatCircle,
  UsersThree,
  PencilSimple,
  Plus,
  Trash,
} from "~/ui/icons";
import { RevealDisclosure } from "~/ui/motion/RevealDisclosure";
import { Badge } from "~/ui/primitives/badge";
import { Button } from "~/ui/primitives/button";
import { Input } from "~/ui/primitives/input";
import { Switch } from "~/ui/primitives/switch";
import { SettingsGroup, SettingsSegmentedRow, SettingsSwitchRow } from "./fields/SettingsFields";
import type { SettingsSurfaceProps } from "./settingsSurfaceProps";
import {
  formatCountValue,
  type AuthorizedProjectItem,
  type SpacesSettingsData,
} from "./settingsTypes";
import { ProjectPreferenceFields, WorktreeCleanupSection } from "./sections/WorktreeCleanupSection";
import { SettingsJumpTarget } from "./navigation/SettingsJumpTarget";
import "./settings.css";

export { DevicesSettingsSection } from "./sections/DevicesSettingsSection";
export { DiagnosticsSettingsSection } from "./sections/DiagnosticsSettingsSection";

function PaneSketch({ node }: { readonly node: LayoutNode }) {
  if (node.kind === "pane") return <span data-slot="space-sketch-pane" />;
  const tracks = `${node.ratio}fr ${1 - node.ratio}fr`;
  return (
    <span
      className="grid min-h-0 min-w-0 gap-px"
      style={
        node.orientation === "horizontal"
          ? { gridTemplateColumns: tracks }
          : { gridTemplateRows: tracks }
      }
    >
      <PaneSketch node={node.first} />
      <PaneSketch node={node.second} />
    </span>
  );
}

function SavedLayoutSketch({ layout }: { readonly layout: SpaceLayout }) {
  return (
    <span data-slot="space-sketch" aria-hidden="true">
      <span data-slot="space-sketch-navigation" data-expanded={layout.navigation.expanded} />
      <span data-slot="space-sketch-conversation" />
      {!layout.resources.collapsed && (
        <span className="grid min-w-0 flex-1">
          <PaneSketch node={layout.resources.root} />
        </span>
      )}
      {layout.floating.some((pane) => !pane.minimized) && <span data-slot="space-sketch-float" />}
    </span>
  );
}

function SpaceRow({
  space,
  moveUp,
  moveDown,
  onRenameSpace,
  onDeleteSpace,
}: {
  readonly moveUp: (() => void) | undefined;
  readonly moveDown: (() => void) | undefined;
  readonly space: SpacesSettingsData["spaces"][number];
  readonly onRenameSpace?: SettingsSurfaceProps["onRenameSpace"] | undefined;
  readonly onDeleteSpace?: SettingsSurfaceProps["onDeleteSpace"] | undefined;
}) {
  const gt = useGT();
  const name = space.isDefault ? gt("Default") : space.name;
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
            {space.layout && <SavedLayoutSketch layout={space.layout} />}
            <span className="grid min-w-0 gap-1">
              <span className="flex flex-wrap items-baseline gap-x-2">
                <span className="wrap-anywhere">{name}</span>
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
              <span className="text-(length:--ex-text-caption) font-normal text-(--ex-text-muted) wrap-anywhere">
                <T>Conversation</T>
                {space.viewNames?.length ? (
                  <span> · {space.viewNames.join(" · ")}</span>
                ) : space.viewCount > 0 ? (
                  <T>
                    {" "}
                    + <Var>{formatCountValue(space.viewCount)}</Var> views
                  </T>
                ) : null}
              </span>
            </span>
          </span>
        )
      }
      control={
        !renaming &&
        (moveUp || moveDown || (!space.isDefault && (onRenameSpace || onDeleteSpace))) ? (
          <>
            {moveUp && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Move {name} up", { name })}
                onClick={moveUp}
              >
                <ArrowUp size={14} aria-hidden />
              </Button>
            )}
            {moveDown && (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Move {name} down", { name })}
                onClick={moveDown}
              >
                <ArrowDown size={14} aria-hidden />
              </Button>
            )}
            {!space.isDefault && onRenameSpace ? (
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={gt("Rename {name}", { name })}
                onClick={() => (setDraftName(space.name), setRenaming(true))}
              >
                <PencilSimple size={13} weight="regular" aria-hidden="true" />
              </Button>
            ) : null}
            {!space.isDefault && onDeleteSpace ? (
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
  onMoveSpace,
  spaces,
  spaceNavigation,
  onRestoreDefaultSpaces,
  onRenameSpace,
  onDeleteSpace,
  onManageViews,
}: Pick<
  SettingsSurfaceProps,
  | "spaces"
  | "spaceNavigation"
  | "onRestoreDefaultSpaces"
  | "onRenameSpace"
  | "onDeleteSpace"
  | "onMoveSpace"
  | "onManageViews"
>) {
  const gt = useGT();
  return (
    <>
      <SettingsGroup
        title={gt("Saved layouts")}
        description={gt(
          "Save a layout from the top-left space menu. Switching spaces keeps your conversation and project.",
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
          spaces.spaces.map((s, index) => (
            <SpaceRow
              key={s.id}
              space={s}
              moveUp={onMoveSpace && index > 0 ? () => onMoveSpace(s.id, -1) : undefined}
              moveDown={
                onMoveSpace && index < spaces.spaces.length - 1
                  ? () => onMoveSpace(s.id, 1)
                  : undefined
              }
              onRenameSpace={onRenameSpace}
              onDeleteSpace={onDeleteSpace}
            />
          ))
        )}
      </SettingsGroup>
      {spaceNavigation && (
        <SettingsGroup
          title={
            <SettingsJumpTarget id="space-navigation">
              {gt("Customize navigation")}
            </SettingsJumpTarget>
          }
          description={
            spaceNavigation.syncPending ? (
              <span role="status">{gt("Layout not yet synced")}</span>
            ) : (
              gt("Choose which groups appear in the sidebar of this space and in what order.")
            )
          }
          action={
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => spaceNavigation.edit({ action: "reset" })}
            >
              <ArrowCounterClockwise size={13} aria-hidden />
              {gt("Restore default navigation")}
            </Button>
          }
        >
          {(spaceNavigation.sections ?? DEFAULT_NAVIGATION_SECTIONS).map(
            ({ id, visible }, index) => {
              const name = id === "neighbors" ? gt("Neighbors") : gt("Rooms");
              const up = index > 0;
              const Arrow = up ? ArrowUp : ArrowDown;
              return (
                <FormRow
                  key={id}
                  label={
                    <span className="inline-flex items-center gap-2">
                      {id === "neighbors" ? (
                        <ChatCircle size={15} aria-hidden />
                      ) : (
                        <UsersThree size={15} aria-hidden />
                      )}
                      {name}
                    </span>
                  }
                  control={
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost-muted"
                        aria-label={
                          up ? gt("Move {name} up", { name }) : gt("Move {name} down", { name })
                        }
                        onClick={() => spaceNavigation.edit({ action: up ? "up" : "down", id })}
                      >
                        <Arrow size={14} aria-hidden />
                      </Button>
                      <Switch
                        aria-label={name}
                        checked={visible}
                        onCheckedChange={() =>
                          spaceNavigation.edit({ action: "toggleVisible", id })
                        }
                      />
                    </>
                  }
                />
              );
            },
          )}
        </SettingsGroup>
      )}
      <SettingsGroup
        title={<SettingsJumpTarget id="view-catalog">{gt("Views")}</SettingsJumpTarget>}
      >
        <FormRow
          label={gt("Workspace views")}
          description={gt(
            "Enable or disable views for all spaces in Extensions. Saved layouts and Bot permissions stay unchanged.",
          )}
          control={
            onManageViews && (
              <Button size="xs" variant="ghost-muted" onClick={onManageViews}>
                <T>Manage views</T>
                <CaretRight size={14} aria-hidden />
              </Button>
            )
          }
        />
      </SettingsGroup>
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
                <div className="flex flex-col items-end gap-1">
                  <ProjectAccessSelect
                    label={gt("Grant {bot} access to {project}", {
                      bot: bg.botName,
                      project: folder.name,
                    })}
                    value={bg.access}
                    disabled={!onToggleProjectBotGrant}
                    onChange={(next) => onToggleProjectBotGrant?.(folder.id, bg.botId, next)}
                    onRemove={() => onToggleProjectBotGrant?.(folder.id, bg.botId, null)}
                  />
                  {bg.pending?.map((request) => (
                    <ProjectAccessSelect
                      key={request.id}
                      label={request.label}
                      placeholder={request.label}
                      value={null}
                      disabled={!onToggleProjectBotGrant}
                      onChange={(next) =>
                        onToggleProjectBotGrant?.(folder.id, bg.botId, next, request.id)
                      }
                    />
                  ))}
                </div>
              </div>
            ))}
            {expanded && folder.preferences ? (
              <details>
                <summary>
                  <T>Advanced development settings</T>
                </summary>
                <ProjectPreferenceFields
                  preferences={folder.preferences}
                  folder={folder.name}
                  onUpdate={onUpdateProjectPreference}
                />
              </details>
            ) : null}
          </div>
        </RevealDisclosure>
      ) : null}
    </div>
  );
}

export function ProjectsSettingsSection({
  issueTrackersSlot,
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
  | "issueTrackersSlot"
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
            <T>External projects</T>
          </SettingsJumpTarget>
        }
        description={
          <span className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
            <strong className="font-medium text-(--ex-text)">
              <T>Read only</T>
            </strong>
            <span>
              <T>Browse and search files.</T>
            </span>
            <strong className="font-medium text-(--ex-text)">
              <T>Can work</T>
            </strong>
            <span>
              <T>Also edit files and run commands, subject to tool approvals.</T>
            </span>
          </span>
        }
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

      {worktreeDefaults || issueTrackersSlot ? (
        <details className="mt-3 space-y-4 [&:not(:has(section))]:hidden">
          <summary className="cursor-pointer font-medium text-(--ex-text-muted)">
            <T>Advanced development settings</T>
          </summary>
          {worktreeDefaults ? (
            <>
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
                  description={
                    <T>Controls whether new sessions start in-place or in a worktree.</T>
                  }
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
                  description={
                    <T>Prefer the remote branch when it exists, for example origin/main.</T>
                  }
                  disabled={!onUpdateWorktreeDefaults}
                  checked={worktreeDefaults.newWorktreesStartFromOrigin}
                  onCheckedChange={(newWorktreesStartFromOrigin) =>
                    onUpdateWorktreeDefaults?.({ newWorktreesStartFromOrigin })
                  }
                />
                <SettingsSegmentedRow<
                  "inherit" | NonNullable<typeof worktreeDefaults.worktreeSubmodules>
                >
                  label={<T>Git submodules</T>}
                  optimistic={false}
                  ariaLabel={gt("Git submodules")}
                  description={
                    <T>Choose which nested repositories to initialize in a new worktree.</T>
                  }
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
                      worktreeSubmodules:
                        worktreeSubmodules === "inherit" ? null : worktreeSubmodules,
                    })
                  }
                />
                <SettingsSwitchRow
                  label={<T>Auto-pull default branch</T>}
                  description={
                    <T>Fetch and fast-forward default branches when creating worktrees.</T>
                  }
                  disabled={!onUpdateWorktreeDefaults}
                  checked={worktreeDefaults.defaultAutoPull}
                  onCheckedChange={(defaultAutoPull) =>
                    onUpdateWorktreeDefaults?.({ defaultAutoPull })
                  }
                />
              </SettingsGroup>

              <WorktreeCleanupSection
                defaults={worktreeDefaults}
                onUpdate={onUpdateWorktreeDefaults}
              />
            </>
          ) : null}
          {issueTrackersSlot}
        </details>
      ) : null}
    </>
  );
}
